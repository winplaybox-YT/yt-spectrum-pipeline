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
import { isFutureSchedule } from "./lib/time.js";
import type { GeneratedMetadata } from "./types.js";
import { YOUTUBE_SCOPES, youtubeOAuthClient } from "./youtubeAuth.js";

/** Upload is deferred (not failed) when the daily cap or YouTube's quota is reached. */
export class QuotaDeferredError extends Error {
  constructor(
    message: string,
    readonly retryAt: string,
  ) {
    super(message);
  }
}

/** YouTube Data API quota resets at midnight America/Los_Angeles. */
export function quotaDay(now = DateTime.now()): string {
  return now.setZone("America/Los_Angeles").toISODate() as string;
}
export function nextQuotaReset(now = DateTime.now()): string {
  return now.setZone("America/Los_Angeles").plus({ days: 1 }).startOf("day").plus({ minutes: 5 }).toUTC().toISO() as string;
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
}

export interface UploadResult {
  videoId: string;
  url: string;
  privacyStatus: string;
  publishAt?: string;
  reused: boolean;
}

function quotaReason(err: unknown): string | undefined {
  const reasons = ((err as { errors?: Array<{ reason?: string }> })?.errors ?? []).map((e) => e.reason ?? "");
  return reasons.find((r) => ["quotaExceeded", "uploadLimitExceeded", "dailyLimitExceeded", "rateLimitExceeded"].includes(r));
}

/** Turn a YouTube quota error into a deferral (retry after the daily reset) instead of a failure. */
export async function deferOnQuota<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const reason = quotaReason(err);
    if (reason && !(err instanceof QuotaDeferredError)) throw new QuotaDeferredError(`YouTube ${reason}`, nextQuotaReset());
    throw err;
  }
}

export class YouTubePublisher {
  private readonly yt: youtube_v3.Youtube;
  readonly quota: UploadQuota;

  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {
    this.yt = google.youtube({ version: "v3", auth: youtubeOAuthClient(cfg) });
    this.quota = new UploadQuota(cfg.DATA_DIR, cfg.MAX_UPLOADS_PER_DAY);
  }

  async exists(videoId: string): Promise<boolean> {
    return deferOnQuota(async () => !!(await this.yt.videos.list({ part: ["id"], id: [videoId] })).data.items?.length);
  }

  /** Find a video already uploaded by an earlier attempt (by stored id, else by exact title among recent uploads). */
  async findExisting(input: UploadInput): Promise<string | undefined> {
    if (input.existingVideoId) {
      if (await this.exists(input.existingVideoId)) return input.existingVideoId;
    }
    const ch = await this.yt.channels.list({ part: ["contentDetails", "snippet"], mine: true });
    const me = ch.data.items?.[0];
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
    return deferOnQuota(() => this.uploadOnce(input));
  }

  private async uploadOnce(input: UploadInput): Promise<UploadResult> {
    const existing = await this.findExisting(input);
    if (existing) {
      this.log.info({ videoId: existing }, "video already on channel; reusing (idempotent)");
      const st = (await this.yt.videos.list({ part: ["status"], id: [existing] })).data.items?.[0]?.status;
      return { videoId: existing, url: `https://youtu.be/${existing}`, privacyStatus: st?.privacyStatus ?? "unknown", publishAt: st?.publishAt ?? undefined, reused: true };
    }
    this.quota.assertAvailable();

    const scheduled = isFutureSchedule(input.publishAt);
    if (input.publishAt && !scheduled) this.log.warn({ publishAt: input.publishAt }, "schedule is in the past or <10 min away; publishing immediately");
    const status: youtube_v3.Schema$VideoStatus = scheduled
      ? { privacyStatus: "private", publishAt: input.publishAt, selfDeclaredMadeForKids: this.cfg.YT_MADE_FOR_KIDS === true, embeddable: true }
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
      const reason = quotaReason(err);
      if (reason) throw new QuotaDeferredError(`YouTube ${reason}`, nextQuotaReset());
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
      const reason = quotaReason(err);
      if (reason) throw new QuotaDeferredError(`YouTube ${reason}`, nextQuotaReset());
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
