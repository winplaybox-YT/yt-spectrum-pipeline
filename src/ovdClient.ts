import fs from "node:fs";
import { reportProgress } from "./progress.js";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { fetchWithTimeout, jsonOrThrow } from "./lib/http.js";
import { HttpError, PermanentError, sleep } from "./lib/retry.js";
import { streamToFile } from "./lib/fsx.js";
import type { SourceMetadata } from "./types.js";

/** Subset of backend/schema.py NormalizedResult that this pipeline uses. */
export interface OvdResolved {
  platform: string;
  contentType: string;
  id: string;
  url: string;
  title?: string;
  description?: string;
  caption?: string;
  tags?: string[];
  hashtags?: string[];
  duration?: number;
  author?: { displayName?: string; username?: string };
  videos?: Array<{ label: string; token: string; ext?: string; height?: number; hasAudio?: boolean; filesize?: number }>;
  audios?: Array<{ label: string; token: string; ext?: string; bitrate?: number; filesize?: number }>;
  thumbnails?: Array<{ label: string; token: string; url?: string; width?: number }>;
  warnings?: string[];
}

interface OvdJob {
  id: string;
  status: "queued" | "processing" | "done" | "failed" | "cancelled" | string;
  progress?: number;
  error?: string;
  filename?: string;
}

/**
 * Client for the existing OVD backend (Winplaybox/anydownloader, api.winplaybox.in):
 *   POST /api/resolve {url}                 -> signed media tokens + metadata
 *   POST /api/jobs {tokens, action:"mp3"}   -> {job_id, access_token}   (ffmpeg -vn libmp3lame on the server)
 *   GET  /api/jobs/{id}      X-Job-Token    -> status/progress
 *   GET  /api/jobs/{id}/file X-Job-Token    -> the .mp3 (or 302 to the worker's HTTPS result)
 * Server-to-server auth: X-API-Key (AUTOMATION_API_KEY or an ovd_st_ service token).
 *
 * Without OVD_API_KEY it uses the OVD download worker (anydownloader pc-worker) instead:
 *   POST {OVD_WORKER_URL}/extract  {url}                              -> {ok, id, title, description, author, duration}
 *   POST {OVD_WORKER_URL}/download {url, kind:"audio", quality:"320"} -> {ok, url}  (signed 15-min link to the .mp3)
 * Auth: X-Worker-Key. The worker runs one download at a time and answers 429 while busy.
 */
export class OvdClient {
  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {}

  /** True when the worker should be used (no API key, worker configured). */
  get usesWorker(): boolean {
    return !this.cfg.OVD_API_KEY && !!this.cfg.OVD_WORKER_URL && !!this.cfg.OVD_WORKER_KEY;
  }

  static configured(cfg: Config): boolean {
    return !!cfg.OVD_API_KEY || (!!cfg.OVD_WORKER_URL && !!cfg.OVD_WORKER_KEY);
  }

  private async workerPost<T>(p: string, body: unknown, timeoutMs: number): Promise<T> {
    const base = this.cfg.OVD_WORKER_URL!.replace(/\/+$/, "");
    for (let attempt = 1; ; attempt++) {
      const res = await fetchWithTimeout(`${base}${p}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Worker-Key": this.cfg.OVD_WORKER_KEY!, "User-Agent": "yt-spectrum-pipeline/0.1", Accept: "application/json" },
        body: JSON.stringify(body),
        timeoutMs,
      });
      if (res.status === 401 || res.status === 403) throw new PermanentError(`OVD worker rejected the key (HTTP ${res.status})`);
      if (res.status === 429 && attempt < 30) {
        this.log.info({ attempt }, "ovd worker busy; waiting");
        await sleep(20_000);
        continue;
      }
      const data = await jsonOrThrow<T & { ok?: boolean; error?: string }>(res, `OVD worker ${p}`);
      if (data.ok === false) throw new HttpError(`OVD worker ${p}: ${data.error ?? "failed"}`, 502);
      return data;
    }
  }

  async workerResolve(sourceUrl: string): Promise<OvdResolved> {
    const r = await this.workerPost<{ id?: string; title?: string; description?: string; author?: { displayName?: string; username?: string }; duration?: number }>(
      "/extract",
      { url: sourceUrl },
      this.cfg.OVD_REQUEST_TIMEOUT_MS,
    );
    return { platform: "youtube", contentType: /\/shorts\//.test(sourceUrl) ? "short" : "video", id: r.id ?? "", url: sourceUrl, title: r.title, description: r.description, author: r.author, duration: r.duration };
  }

  async workerDownloadMp3(sourceUrl: string, dest: string): Promise<number> {
    const { url } = await this.workerPost<{ url?: string }>("/download", { url: sourceUrl, kind: "audio", quality: "320" }, this.cfg.OVD_JOB_TIMEOUT_MS);
    if (!url) throw new HttpError("OVD worker returned no file URL", 502);
    const file = await fetchWithTimeout(url, { timeoutMs: this.cfg.OVD_JOB_TIMEOUT_MS });
    if (!file.ok) throw new HttpError(`OVD worker file: HTTP ${file.status}`, file.status);
    return streamToFile(file.body, dest);
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    if (!this.cfg.OVD_API_KEY) throw new PermanentError("OVD is not configured: set OVD_API_KEY (AUTOMATION_API_KEY or an ovd_st_ service token) or OVD_WORKER_URL + OVD_WORKER_KEY");
    return { "X-API-Key": this.cfg.OVD_API_KEY, "User-Agent": "yt-spectrum-pipeline/0.1", Accept: "application/json", ...extra };
  }

  private url(p: string): string {
    return new URL(p, this.cfg.OVD_BASE_URL).toString();
  }

  async resolve(sourceUrl: string): Promise<OvdResolved> {
    if (this.usesWorker) return this.workerResolve(sourceUrl);
    const res = await fetchWithTimeout(this.url("/api/resolve"), {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ url: sourceUrl }),
      timeoutMs: this.cfg.OVD_REQUEST_TIMEOUT_MS,
    });
    if (res.status === 401 || res.status === 403) throw new PermanentError(`OVD rejected the API key (HTTP ${res.status})`);
    const body = await jsonOrThrow<{ ok?: boolean; success?: boolean; data?: OvdResolved; error?: string | { message?: string }; code?: string }>(res, "OVD resolve");
    if (!body.data || body.ok === false) {
      const msg = typeof body.error === "string" ? body.error : body.error?.message ?? "no media returned";
      throw new HttpError(`OVD resolve failed: ${msg}`, 502);
    }
    return body.data;
  }

  /** Best audio token; falls back to the smallest video variant that carries audio (OVD's mp3 job strips video). */
  static pickAudioToken(r: OvdResolved): string {
    const audios = [...(r.audios ?? [])].sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
    if (audios[0]) return audios[0].token;
    const videos = (r.videos ?? []).filter((v) => v.hasAudio !== false).sort((a, b) => (a.height ?? 9999) - (b.height ?? 9999));
    if (videos[0]) return videos[0].token;
    throw new HttpError("OVD returned no audio or muxed video variant for this URL", 502);
  }

  static toSourceMetadata(r: OvdResolved, videoId: string, sourceUrl: string): SourceMetadata {
    return {
      videoId,
      url: sourceUrl,
      title: r.title ?? r.caption ?? "",
      description: r.description ?? r.caption ?? "",
      tags: [...new Set([...(r.tags ?? []), ...(r.hashtags ?? []).map((h) => h.replace(/^#/, ""))])],
      channelTitle: r.author?.displayName ?? r.author?.username,
      durationSec: r.duration,
      isShort: r.contentType === "short",
      thumbnailUrl: r.thumbnails?.[0]?.url,
    };
  }

  async createMp3Job(token: string, sourceUrl: string, title: string | undefined, idempotencyKey: string): Promise<{ jobId: string; accessToken: string }> {
    const res = await fetchWithTimeout(this.url("/api/jobs"), {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json", "Idempotency-Key": idempotencyKey }),
      body: JSON.stringify({ tokens: [token], action: "mp3", url: sourceUrl, title }),
      timeoutMs: this.cfg.OVD_REQUEST_TIMEOUT_MS,
    });
    const body = await jsonOrThrow<{ ok: boolean; job_id: string; access_token: string; error?: string }>(res, "OVD create mp3 job");
    if (!body.job_id || !body.access_token) throw new HttpError(`OVD create job: ${body.error ?? "missing job_id"}`, 502);
    return { jobId: body.job_id, accessToken: body.access_token };
  }

  async getJob(jobId: string, accessToken: string): Promise<OvdJob> {
    const res = await fetchWithTimeout(this.url(`/api/jobs/${encodeURIComponent(jobId)}`), {
      headers: this.headers({ "X-Job-Token": accessToken }),
      timeoutMs: this.cfg.OVD_REQUEST_TIMEOUT_MS,
    });
    const body = await jsonOrThrow<{ ok: boolean; job: OvdJob }>(res, "OVD job status");
    return body.job;
  }

  async waitForJob(jobId: string, accessToken: string): Promise<OvdJob> {
    const deadline = Date.now() + this.cfg.OVD_JOB_TIMEOUT_MS;
    let last = -1;
    for (;;) {
      const job = await this.getJob(jobId, accessToken);
      if (job.progress !== undefined && job.progress !== last) {
        last = job.progress;
        this.log.debug({ ovdJob: jobId, status: job.status, progress: job.progress }, "ovd job progress");
        reportProgress("audio", job.progress, `OVD ${job.status}`);
      }
      if (job.status === "done") return job;
      if (job.status === "failed" || job.status === "cancelled") throw new HttpError(`OVD job ${jobId} ${job.status}: ${job.error ?? ""}`, 502);
      if (Date.now() > deadline) throw new HttpError(`OVD job ${jobId} timed out (${job.status} ${job.progress ?? 0}%)`, 504);
      await sleep(this.cfg.OVD_POLL_INTERVAL_MS);
    }
  }

  async downloadJobFile(jobId: string, accessToken: string, dest: string): Promise<number> {
    const res = await fetchWithTimeout(this.url(`/api/jobs/${encodeURIComponent(jobId)}/file`), {
      headers: this.headers({ "X-Job-Token": accessToken, Accept: "*/*" }),
      redirect: "follow",
      timeoutMs: this.cfg.OVD_JOB_TIMEOUT_MS,
    });
    if (!res.ok) throw new HttpError(`OVD job file: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`, res.status);
    return streamToFile(res.body, dest);
  }

  /** resolve -> mp3 job -> poll -> download. Returns the resolve payload (metadata) and the local mp3 path. */
  async extractMp3(sourceUrl: string, dest: string, idempotencyKey: string): Promise<{ resolved: OvdResolved; bytes: number }> {
    if (this.usesWorker) {
      const resolved = await this.workerResolve(sourceUrl).catch((err) => {
        this.log.warn({ err: String(err) }, "ovd worker extract failed; continuing with the download");
        return { platform: "youtube", contentType: "video", id: "", url: sourceUrl } as OvdResolved;
      });
      const bytes = await this.workerDownloadMp3(sourceUrl, dest);
      return { resolved, bytes: this.checkBytes(bytes, dest) };
    }
    const resolved = await this.resolve(sourceUrl);
    const token = OvdClient.pickAudioToken(resolved);
    const { jobId, accessToken } = await this.createMp3Job(token, sourceUrl, resolved.title, idempotencyKey);
    this.log.info({ ovdJob: jobId }, "ovd mp3 job queued");
    await this.waitForJob(jobId, accessToken);
    const bytes = await this.downloadJobFile(jobId, accessToken, dest);
    return { resolved, bytes: this.checkBytes(bytes, dest) };
  }

  private checkBytes(bytes: number, dest: string): number {
    if (bytes < 1024) {
      fs.rmSync(dest, { force: true });
      throw new HttpError(`OVD returned an empty audio file (${bytes} bytes)`, 502);
    }
    return bytes;
  }
}
