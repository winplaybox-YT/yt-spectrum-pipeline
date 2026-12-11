import crypto from "node:crypto";
import { reportProgress } from "./progress.js";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DateTime } from "luxon";
import { google, type youtube_v3 } from "googleapis";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { ensureDir, writeJsonAtomic } from "./lib/fsx.js";
import { PermanentError } from "./lib/retry.js";
import { isFutureSchedule, resolveScheduleFallback } from "./lib/time.js";
import type { GeneratedMetadata, InspectedYouTubeVideo } from "./types.js";
import { YOUTUBE_SCOPES, youtubeOAuthClient } from "./youtubeAuth.js";
import { toInspectedVideo } from "./youtubeSource.js";

export type DeferKind = "quota" | "rate_limit" | "transient";

/** Upload is deferred (not failed) when the daily cap, YouTube API quota/rate limit, or a 5xx error occurs. */
export class QuotaDeferredError extends Error {
  readonly nonRetryable = true;
  constructor(
    message: string,
    readonly retryAt: string,
    readonly kind: DeferKind = "quota",
  ) {
    super(message);
    this.name = "QuotaDeferredError";
  }
}

/** YouTube Data API quota resets at midnight America/Los_Angeles. */
export function quotaDay(now = DateTime.now()): string {
  return now.setZone("America/Los_Angeles").toISODate() as string;
}
export function nextQuotaReset(now = DateTime.now()): string {
  return now.setZone("America/Los_Angeles").plus({ days: 1 }).startOf("day").plus({ minutes: 5 }).toUTC().toISO() as string;
}
export function nextRecoveryCheck(now = Date.now(), intervalMs = 15 * 60_000): string {
  return new Date(now + Math.max(60_000, intervalMs)).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export class UploadQuota {
  private readonly file: string;
  constructor(dataDir: string, private readonly max: number) {
    this.file = path.join(dataDir, "upload-quota.json");
  }
  private read(): Record<string, number> {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return {};
    }
  }
  used(day = quotaDay()): number {
    return this.read()[day] ?? 0;
  }
  assertAvailable(): void {
    if (this.max > 0 && this.used() >= this.max) throw new QuotaDeferredError(`Daily upload cap reached (${this.max}/day, MAX_UPLOADS_PER_DAY)`, nextQuotaReset());
  }
  record(): void {
    const day = quotaDay();
    const all = this.read();
    writeJsonAtomic(this.file, { [day]: (all[day] ?? 0) + 1 });
  }
}

export interface UploadInput {
  videoPath: string;
  thumbnailPath?: string;
  metadata: GeneratedMetadata;
  publishAt?: string;
  /** Visibility when published now (default YT_IMMEDIATE_PRIVACY); a scheduled upload is private until publishAt. */
  privacy?: "public" | "unlisted" | "private";
  existingVideoId?: string;
  language?: string;
  /** Only reuse a same-title upload added on/after this time (the job's creation). */
  notBefore?: string;
  /** Sets status.containsSyntheticMedia (altered or synthetic content disclosure). */
  aiDisclosure?: boolean;
  /** Called as soon as YouTube returns the new video's id. */
  onUploaded?: (videoId: string) => void;
  /** Called if a stale/passed publishAt was adjusted to prevent invalidPublishAt. */
  onScheduleAdjusted?: (publishAt: string | undefined) => void;
}

export interface UploadResult {
  videoId: string;
  url: string;
  privacyStatus: string;
  publishAt?: string;
  reused: boolean;
}

const LIMIT_REASONS = new Set([
  "quotaExceeded",
  "uploadLimitExceeded",
  "dailyLimitExceeded",
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "servingLimitExceeded",
]);
const TRANSIENT_REASONS = new Set(["backendError", "internalError"]);

interface GaxiosLikeError {
  code?: number;
  status?: number;
  message?: string;
  errors?: Array<{ reason?: string }>;
  response?: { status?: number; data?: { error?: { code?: number; message?: string; errors?: Array<{ reason?: string }> } } };
}

export function classifyYouTubeLimit(err: unknown): { reason: string; kind: DeferKind } | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as GaxiosLikeError;
  const nested = e.response?.data?.error;
  const reasons = [...(e.errors ?? []), ...(nested?.errors ?? [])].map((x) => x.reason ?? "").filter(Boolean);
  const limitReason = reasons.find((r) => LIMIT_REASONS.has(r));
  if (limitReason) {
    return { reason: limitReason, kind: limitReason.includes("rateLimit") || limitReason === "userRateLimitExceeded" ? "rate_limit" : "quota" };
  }
  const transReason = reasons.find((r) => TRANSIENT_REASONS.has(r));
  if (transReason) return { reason: transReason, kind: "transient" };
  const msg = `${e.message ?? ""} ${nested?.message ?? ""}`;
  const msgMatch = /\b(quotaExceeded|uploadLimitExceeded|dailyLimitExceeded|rateLimitExceeded|userRateLimitExceeded)\b/i.exec(msg);
  if (msgMatch?.[1]) {
    const r = msgMatch[1];
    return { reason: r, kind: r.toLowerCase().includes("ratelimit") ? "rate_limit" : "quota" };
  }
  const status = Number(e.status ?? e.response?.status ?? (typeof e.code === "number" ? e.code : nested?.code));
  if (status === 429) return { reason: "rateLimitExceeded", kind: "rate_limit" };
  if (status >= 500 && status < 600) return { reason: `http_${status}`, kind: "transient" };
  return undefined;
}

/** Turn a YouTube quota, rate-limit, or 5xx error into a deferral instead of a failure. */
export async function deferOnQuota<T>(fn: () => Promise<T>, recoveryIntervalMs = 15 * 60_000): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof QuotaDeferredError) throw err;
    const hit = classifyYouTubeLimit(err);
    if (hit) throw new QuotaDeferredError(`YouTube ${hit.reason}`, nextRecoveryCheck(Date.now(), recoveryIntervalMs), hit.kind);
    throw err;
  }
}

export class YouTubePublisher {
  private readonly yt: youtube_v3.Youtube;
  readonly quota: UploadQuota;
  private cachedChannelId?: string;

  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {
    this.yt = google.youtube({ version: "v3", auth: youtubeOAuthClient(cfg) });
    this.quota = new UploadQuota(cfg.DATA_DIR, cfg.MAX_UPLOADS_PER_DAY);
  }

  /** Cheap 1-unit API call to verify if YouTube quota/rate limit has reset before attempting a heavy upload. */
  async checkApiHealth(): Promise<{ ok: boolean; reason?: string; retryAt?: string }> {
    try {
      const ch = await this.yt.channels.list({ part: ["id"], mine: true });
      this.cachedChannelId = ch.data.items?.[0]?.id ?? this.cachedChannelId;
      return { ok: true };
    } catch (err) {
      const hit = classifyYouTubeLimit(err);
      if (hit) {
        return { ok: false, reason: `YouTube ${hit.reason}`, retryAt: nextRecoveryCheck(Date.now(), this.cfg.YT_RECOVERY_INTERVAL_MS) };
      }
      throw err;
    }
  }

  /** Single 1-unit videos.list lookup to verify upload status and fetch current snippet, status, stats, and thumbnails. */
  async inspectVideo(videoId: string): Promise<InspectedYouTubeVideo> {
    if (!this.cachedChannelId && typeof this.yt.channels?.list === "function") {
      try {
        const ch = await this.yt.channels.list({ part: ["id"], mine: true });
        this.cachedChannelId = ch.data.items?.[0]?.id ?? this.cachedChannelId;
      } catch {
        /* non-fatal: keep videos.list lookup working even without channels.list */
      }
    }
    const res = await deferOnQuota(
      () => this.yt.videos.list({ part: ["snippet", "status", "statistics", "contentDetails"], id: [videoId] }),
      this.cfg.YT_RECOVERY_INTERVAL_MS,
    );
    const item = res.data.items?.[0];
    if (!item) {
      return { videoId, url: `https://youtu.be/${videoId}`, exists: false, title: "", description: "", tags: [] };
    }
    return toInspectedVideo(item, this.cachedChannelId);
  }

  /** Update an existing YouTube video's title, description, tags, and categoryId without re-uploading media. */
  async updateVideo(input: { videoId: string; title: string; description: string; tags: string[]; categoryId?: string }): Promise<{ videoId: string; url: string; title: string; categoryId: string }> {
    return deferOnQuota(async () => {
      const categoryId = input.categoryId || this.cfg.YT_CATEGORY_ID;
      try {
        await this.yt.videos.update({
          part: ["snippet"],
          requestBody: {
            id: input.videoId,
            snippet: {
              title: input.title,
              description: input.description,
              tags: input.tags,
              categoryId,
            },
          },
        });
        return { videoId: input.videoId, url: `https://youtu.be/${input.videoId}`, title: input.title, categoryId };
      } catch (err) {
        const hit = classifyYouTubeLimit(err);
        if (hit) throw new QuotaDeferredError(`YouTube ${hit.reason}`, nextRecoveryCheck(Date.now(), this.cfg.YT_RECOVERY_INTERVAL_MS), hit.kind);
        const code = Number((err as { code?: number; status?: number; response?: { status?: number } }).status ?? (err as { code?: number }).code ?? (err as { response?: { status?: number } }).response?.status);
        if (code === 400 || code === 401 || code === 403 || code === 404) {
          throw new PermanentError(`YouTube update rejected (${code}): ${(err as Error).message}`);
        }
        throw err;
      }
    }, this.cfg.YT_RECOVERY_INTERVAL_MS);
  }

  async exists(videoId: string): Promise<boolean> {
    return deferOnQuota(async () => !!(await this.yt.videos.list({ part: ["id"], id: [videoId] })).data.items?.length, this.cfg.YT_RECOVERY_INTERVAL_MS);
  }

  /** Find a video already uploaded by an earlier attempt (by stored id, else by exact title among recent uploads). */
  async findExisting(input: UploadInput): Promise<string | undefined> {
    if (input.existingVideoId) {
      if (await this.exists(input.existingVideoId)) return input.existingVideoId;
    }
    const ch = await this.yt.channels.list({ part: ["contentDetails", "snippet"], mine: true });
    const me = ch.data.items?.[0];
    this.cachedChannelId = me?.id ?? this.cachedChannelId;
    this.log.info({ channelId: me?.id, channel: me?.snippet?.title }, "uploading to channel");
    const uploads = me?.contentDetails?.relatedPlaylists?.uploads;
    if (!uploads) return undefined;
    const recent = await this.yt.playlistItems.list({ part: ["snippet"], playlistId: uploads, maxResults: 50 });
    const after = input.notBefore ? Date.parse(input.notBefore) : 0;
    return (
      recent.data.items?.find((i) => i.snippet?.title === input.metadata.title && Date.parse(i.snippet?.publishedAt ?? "") >= after)?.snippet?.resourceId?.videoId ?? undefined
    );
  }

  async upload(input: UploadInput): Promise<UploadResult> {
    return deferOnQuota(() => this.uploadOnce(input), this.cfg.YT_RECOVERY_INTERVAL_MS);
  }

  private async uploadOnce(input: UploadInput): Promise<UploadResult> {
    const existing = await this.findExisting(input);
    if (existing) {
      this.log.info({ videoId: existing }, "video already on channel; reusing (idempotent)");
      const st = (await this.yt.videos.list({ part: ["status"], id: [existing] })).data.items?.[0]?.status;
      return { videoId: existing, url: `https://youtu.be/${existing}`, privacyStatus: st?.privacyStatus ?? "unknown", publishAt: st?.publishAt ?? undefined, reused: true };
    }
    this.quota.assertAvailable();

    const fallback = resolveScheduleFallback(input.publishAt, this.cfg.YT_PAST_SCHEDULE_MODE ?? "reschedule");
    if (fallback.rescheduled) {
      this.log.warn({ previousPublishAt: input.publishAt, nextPublishAt: fallback.publishAt ?? "immediate" }, "stored publishAt passed or <15m away; applied dynamic schedule fallback");
      input.onScheduleAdjusted?.(fallback.publishAt);
    }
    const effectivePublishAt = fallback.publishAt;
    const scheduled = isFutureSchedule(effectivePublishAt, 10 * 60_000);
    const status: youtube_v3.Schema$VideoStatus = scheduled
      ? { privacyStatus: "private", publishAt: effectivePublishAt, selfDeclaredMadeForKids: this.cfg.YT_MADE_FOR_KIDS === true, embeddable: true }
      : { privacyStatus: input.privacy ?? this.cfg.YT_IMMEDIATE_PRIVACY, selfDeclaredMadeForKids: this.cfg.YT_MADE_FOR_KIDS === true, embeddable: true };
    if (input.aiDisclosure !== undefined) Object.assign(status, { containsSyntheticMedia: input.aiDisclosure });
    const size = fs.statSync(input.videoPath).size;
    let lastPct = -10;
    let res;
    try {
      res = await this.yt.videos.insert(
        {
          part: ["snippet", "status"],
          notifySubscribers: this.cfg.YT_NOTIFY_SUBSCRIBERS !== false,
          requestBody: {
            snippet: {
              title: input.metadata.title,
              description: input.metadata.description,
              tags: input.metadata.tags,
              categoryId: this.cfg.YT_CATEGORY_ID,
              defaultLanguage: input.language,
              defaultAudioLanguage: input.language,
            },
            status,
          },
          media: { mimeType: "video/mp4", body: fs.createReadStream(input.videoPath) },
        },
        {
          onUploadProgress: (e: { bytesRead: number }) => {
            const pct = Math.floor((e.bytesRead / size) * 100);
            reportProgress("upload", pct);
            if (pct >= lastPct + 10) {
              lastPct = pct;
              this.log.info({ pct }, "youtube upload progress");
            }
          },
        },
      );
    } catch (err) {
      const hit = classifyYouTubeLimit(err);
      if (hit) throw new QuotaDeferredError(`YouTube ${hit.reason}`, nextRecoveryCheck(Date.now(), this.cfg.YT_RECOVERY_INTERVAL_MS), hit.kind);
      const code = (err as { code?: number }).code;
      if (code === 400 || code === 401 || code === 403) throw new PermanentError(`YouTube upload rejected (${code}): ${(err as Error).message}`);
      throw err;
    }
    const videoId = res.data.id;
    if (!videoId) throw new Error("YouTube upload returned no video id");
    input.onUploaded?.(videoId);
    this.quota.record();
    const st = (await this.yt.videos.list({ part: ["status"], id: [videoId] })).data.items?.[0]?.status;
    if (scheduled && (st?.privacyStatus !== "private" || !st?.publishAt)) throw new Error(`Uploaded ${videoId} but the schedule was not confirmed`);
    return { videoId, url: `https://youtu.be/${videoId}`, privacyStatus: st?.privacyStatus ?? status.privacyStatus ?? "", publishAt: st?.publishAt ?? undefined, reused: false };
  }

  /** thumbnails.set needs a verified channel (phone verification) for custom thumbnails. */
  async setThumbnail(videoId: string, file: string): Promise<void> {
    try {
      await this.yt.thumbnails.set({ videoId, media: { mimeType: "image/jpeg", body: fs.createReadStream(file) } });
    } catch (err) {
      const hit = classifyYouTubeLimit(err);
      if (hit) throw new QuotaDeferredError(`YouTube ${hit.reason}`, nextRecoveryCheck(Date.now(), this.cfg.YT_RECOVERY_INTERVAL_MS), hit.kind);
      const code = (err as { code?: number }).code;
      if (code === 403) throw new PermanentError(`thumbnails.set forbidden: verify the channel for custom thumbnails (${(err as Error).message})`);
      throw err;
    }
  }
}

/** One-time consent flow on a loopback port; prints the refresh token to store as YT_REFRESH_TOKEN. */
export async function authorizeInteractive(cfg: Config, log: Logger): Promise<string> {
  const redirect = `http://127.0.0.1:${cfg.YT_OAUTH_REDIRECT_PORT}/oauth2callback`;
  const auth = youtubeOAuthClient({ ...cfg, YT_REFRESH_TOKEN: undefined, YT_TOKEN_JSON: undefined }, redirect);
  const state = crypto.randomBytes(16).toString("hex");
  const url = auth.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: YOUTUBE_SCOPES, state });
  log.info("Open this URL, pick the channel to upload to, and approve:");
  console.log(`\n${url}\n`);
  const code = await new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", redirect);
      if (u.pathname !== "/oauth2callback" || u.searchParams.get("state") !== state) {
        res.statusCode = 400;
        return res.end("Unexpected request");
      }
      const c = u.searchParams.get("code");
      res.end(c ? "Authorized. You can close this tab." : `Error: ${u.searchParams.get("error") ?? "no code"}`);
      server.close();
      if (c) resolve(c);
      else reject(new Error(u.searchParams.get("error") ?? "no code"));
    });
    server.listen(cfg.YT_OAUTH_REDIRECT_PORT, "127.0.0.1");
  });
  const { tokens } = await auth.getToken(code);
  if (!tokens.refresh_token) throw new Error("Google returned no refresh_token; revoke the app at myaccount.google.com/permissions and retry");
  auth.setCredentials(tokens);
  const me = await google.youtube({ version: "v3", auth }).channels.list({ part: ["snippet"], mine: true });
  log.info({ channel: me.data.items?.[0]?.snippet?.title }, "authorized channel");
  ensureDir(cfg.DATA_DIR);
  return tokens.refresh_token;
}
