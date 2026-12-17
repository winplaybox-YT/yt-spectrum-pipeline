import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import { logger as rootLogger, type Logger } from "./logger.js";
import { ensureDir, fileOk } from "./lib/fsx.js";
import { PermanentError, sleep, withRetry } from "./lib/retry.js";
import { fetchWithTimeout } from "./lib/http.js";
import { nextSlot, parseInterval, toUtcIso } from "./lib/time.js";
import { ImageGenerator } from "./imageGenerator.js";
import { LIMITS, MetadataGenerator, clampBytes, normalizeTags, slugifyKeyword } from "./metadataGenerator.js";
import { extractVideoFrame, fitUserPoster, fitUserThumbnail, measureContrast, posterPalette } from "./studio.js";
import { barCountFor } from "./remotion/layout.js";
import { reportProgress } from "./progress.js";

import { CaptionGenerator } from "./captions.js";
import { OvdClient } from "./ovdClient.js";
import { probeDurationSeconds, renderThumbnail, renderVideo } from "./remotion/renderVideo.js";
import { JobStore, idempotencyKey, type JobOptions, type StoredJob } from "./jobStore.js";
import { QuotaDeferredError, YouTubePublisher, nextRecoveryCheck } from "./youtubePublisher.js";
import { YouTubeSource, isShort, parseYouTubeUrl, videoUrl, type IncludeFilter } from "./youtubeSource.js";
import type { AspectRatio, CaptionSegment, GeneratedMetadata, InspectedYouTubeVideo, JobState, RatioOption, SourceMetadata, StudioOptions } from "./types.js";

/** Appends the artwork credit, shortening the description (not the credit) to fit YouTube's byte limit. */
export const withCredit = (description: string, credit: string) =>
  `${clampBytes(description, LIMITS.description - Buffer.byteLength(credit) - 2).trimEnd()}\n\n${credit}`;

/** Studio choices win over the generated title/description/tags. */
export function applyStudioMetadata(meta: GeneratedMetadata, studio?: StudioOptions): GeneratedMetadata {
  if (!studio) return meta;
  return {
    ...meta,
    ...(studio.title ? { title: studio.title.slice(0, LIMITS.title) } : {}),
    ...(studio.description ? { description: clampBytes(studio.description, LIMITS.description) } : {}),
    ...(studio.tags?.length ? { tags: normalizeTags(studio.tags) } : {}),
  };
}

const USER_IMAGE = /^user-(poster|thumbnail|logo)\.(jpe?g|png|webp)$/i;
const USER_VIDEO = /^user-video\.(mp4|m4v|mov|webm)$/i;

export interface StudioInput {
  options: StudioOptions;
  /** The user's own images; each one replaces the generated poster / thumbnail / logo. */
  posterFile?: string;
  thumbnailFile?: string;
  videoFile?: string;
  logoFile?: string;
}

export interface EnqueueRequest {
  /** One or more video / Shorts / channel / playlist URLs. */
  urls: string[];
  ratio?: RatioOption;
  /** First publish time: ISO 8601 with offset, or local "YYYY-MM-DD HH:mm" in `timezone`. Omit to publish immediately. */
  schedule?: string;
  timezone?: string;
  /** Gap between consecutive scheduled videos in a batch, e.g. "24h". Default 24h. */
  interval?: string;
  include?: IncludeFilter;
  limit?: number;
  upload?: boolean;
  audioFile?: string;
  /** Source title when using --audio-file without OVD/YouTube access. */
  title?: string;
  /** Song to Short Studio request (single video). */
  studio?: StudioInput;
}

const NEXT: Partial<Record<JobState, JobState>> = {
  pending: "audio_ready",
  audio_ready: "assets_generated",
  assets_generated: "rendered",
  rendered: "uploaded",
  QUEUED_YT_LIMIT: "uploaded",
  QUEUED_THUMBNAIL_ONLY: "scheduled",
  QUEUED_YT_UPDATE: "updated",
};
const QUEUED_YT_STATES: JobState[] = ["QUEUED_YT_LIMIT", "QUEUED_THUMBNAIL_ONLY", "QUEUED_YT_UPDATE"];
const DONE: JobState[] = ["scheduled", "published", "updated"];

export class PipelineOrchestrator {
  readonly store: JobStore;
  private readonly ovd: OvdClient;
  private readonly meta: MetadataGenerator;
  private readonly images: ImageGenerator;
  private readonly captions: CaptionGenerator;
  private publisher?: YouTubePublisher;
  private running = new Set<string>();

  constructor(
    private readonly cfg: Config,
    private readonly log: Logger = rootLogger,
  ) {
    this.store = new JobStore(cfg.DATA_DIR);
    this.ovd = new OvdClient(cfg, log);
    this.meta = new MetadataGenerator(cfg, log);
    this.images = new ImageGenerator(cfg, log);
    this.captions = new CaptionGenerator(cfg, log);
    ensureDir(cfg.WORK_DIR);
  }

  private yt(): YouTubePublisher {
    this.publisher ??= new YouTubePublisher(this.cfg, this.log);
    return this.publisher;
  }

  /** Inspect an existing YouTube video using 1 quota unit (videos.list). */
  async inspectYouTubeVideo(urlOrId: string): Promise<InspectedYouTubeVideo> {
    const ref = parseYouTubeUrl(urlOrId);
    if (ref.kind !== "video") throw new PermanentError("Please provide a single YouTube video or Shorts URL");
    if (this.publisher || this.cfg.YT_REFRESH_TOKEN || this.cfg.YT_TOKEN_JSON) {
      return this.yt().inspectVideo(ref.videoId);
    }
    if (YouTubeSource.available(this.cfg)) {
      return new YouTubeSource(this.cfg).inspectVideo(ref.videoId);
    }
    throw new PermanentError("Set YOUTUBE_API_KEY or YouTube OAuth credentials to inspect videos");
  }

  /** Find any prior Studio/pipeline jobs that used this YouTube videoId as source or uploaded target. */
  findStudioHistory(videoId: string): Array<{
    id: string;
    ratio: AspectRatio;
    state: JobState;
    mode: "repurpose" | "update";
    sourceUrl: string;
    youtubeVideoId?: string;
    youtubeUrl?: string;
    publishAt?: string;
    title?: string;
    createdAt: string;
    updatedAt: string;
  }> {
    const id9 = idempotencyKey(videoId, "9:16").slice(0, 16);
    const id16 = idempotencyKey(videoId, "16:9").slice(0, 16);
    return this.store
      .list()
      .filter(
        (j) =>
          j.id === id9 ||
          j.id === id16 ||
          j.source?.videoId === videoId ||
          j.youtubeVideoId === videoId ||
          j.sourceUrl.includes(videoId),
      )
      .map((j) => ({
        id: j.id,
        ratio: j.ratio,
        state: j.state,
        mode: j.options.mode ?? "repurpose",
        sourceUrl: j.sourceUrl,
        youtubeVideoId: j.youtubeVideoId,
        youtubeUrl: j.youtubeUrl,
        publishAt: j.publishAt,
        title: j.metadata?.title ?? j.source?.title ?? j.options.title,
        createdAt: j.createdAt,
        updatedAt: j.updatedAt,
      }));
  }

  /** Generate 100/100 SEO Title, Description, Tags & Thumbnail headline for an existing video + new announcement. */
  async reoptimizeVideo(input: {
    url: string;
    announcement: string;
    ratio?: RatioOption;
    current?: Partial<InspectedYouTubeVideo>;
  }): Promise<{ video: InspectedYouTubeVideo; suggested: GeneratedMetadata }> {
    const ref = parseYouTubeUrl(input.url);
    if (ref.kind !== "video") throw new PermanentError("Please provide a single YouTube video or Shorts URL");
    let video: InspectedYouTubeVideo;
    if (input.current?.title) {
      video = {
        videoId: ref.videoId,
        url: videoUrl(ref.videoId, ref.shortUrl),
        exists: true,
        title: input.current.title,
        description: input.current.description ?? "",
        tags: input.current.tags ?? [],
        channelTitle: input.current.channelTitle,
        categoryId: input.current.categoryId,
        privacyStatus: input.current.privacyStatus,
        publishAt: input.current.publishAt,
        isShort: input.current.isShort ?? ref.shortUrl,
        thumbnailUrl: input.current.thumbnailUrl,
      };
    } else {
      video = await this.inspectYouTubeVideo(input.url);
      if (!video.exists) throw new PermanentError(`YouTube video ${ref.videoId} not found or inaccessible`);
    }
    const ratio: AspectRatio = input.ratio && input.ratio !== "auto" ? input.ratio : video.isShort || ref.shortUrl ? "9:16" : "16:9";
    const src: SourceMetadata = {
      videoId: video.videoId,
      url: video.url,
      title: video.title,
      description: video.description,
      tags: video.tags,
      channelTitle: video.channelTitle,
      durationSec: video.durationSec,
      isShort: video.isShort,
      thumbnailUrl: video.thumbnailUrl,
    };
    const suggested = await this.meta.reoptimize(src, input.announcement, ratio);
    return { video, suggested };
  }

  /**
   * Queue an existing YouTube video for metadata/thumbnail update (videos.update + thumbnails.set).
   * Never renders or re-uploads the video file.
   */
  async prepareUpdate(input: {
    url: string;
    ratio?: AspectRatio;
    title: string;
    description: string;
    tags: string[];
    categoryId?: string;
    announcement?: string;
    thumbnailFile?: string;
    thumbnailBuffer?: Buffer;
    posterFile?: string;
    posterBuffer?: Buffer;
    generateThumbnail?: boolean;
    thumbnailHeadline?: string;
    visualDirection?: string;
    thumbnailBaseUrl?: string;
    studio?: StudioOptions;
  }): Promise<StoredJob> {
    const ref = parseYouTubeUrl(input.url);
    if (ref.kind !== "video") throw new PermanentError("Update mode requires a single YouTube video or Shorts URL");
    const ratio: AspectRatio = input.ratio ?? (ref.shortUrl ? "9:16" : "16:9");
    const options: JobOptions = { upload: true, mode: "update", ...(input.studio ? { studio: input.studio } : {}) };
    let { job } = this.store.createOrGet({ videoId: ref.videoId, sourceUrl: videoUrl(ref.videoId, ref.shortUrl), ratio, options, kind: "update" });
    const dir = this.workDir(job);
    const thumbnailPath = path.join(dir, "thumbnail.jpg");
    let hasThumb = false;
    if (input.thumbnailFile || input.thumbnailBuffer) {
      await fitUserThumbnail(input.thumbnailBuffer ?? input.thumbnailFile!, ratio, thumbnailPath);
      hasThumb = true;
    } else if (input.posterFile || input.posterBuffer) {
      const posterPath = path.join(dir, "poster.jpg");
      await fitUserPoster(input.posterBuffer ?? input.posterFile!, ratio, posterPath);
      if (input.thumbnailHeadline?.trim()) {
        await renderThumbnail({ jobId: job.id, ratio, imagePath: posterPath, headline: input.thumbnailHeadline.trim(), outPath: thumbnailPath, log: this.log });
      } else {
        await fitUserThumbnail(posterPath, ratio, thumbnailPath);
      }
      hasThumb = true;
    } else if (input.generateThumbnail) {
      await this.buildUpdateThumbnail(job.id, dir, ratio, {
        title: input.title,
        description: input.description,
        tags: input.tags,
        thumbnailHeadline: input.thumbnailHeadline || "नया अपडेट",
        visualDirection: input.visualDirection || `High-contrast YouTube thumbnail background for "${input.title}", expressive focal subject, dark negative space, no text.`,
      }, input.thumbnailBaseUrl, thumbnailPath);
      hasThumb = true;
    }
    const cleanTags = normalizeTags(input.tags);
    const cleanTitle = input.title.trim().slice(0, LIMITS.title);
    const cleanDesc = clampBytes(input.description, LIMITS.description);
    job = this.store.setState(job.id, "QUEUED_YT_UPDATE", {
      options,
      youtubeVideoId: ref.videoId,
      youtubeUrl: `https://youtu.be/${ref.videoId}`,
      thumbnailSet: false,
      deferredUntil: undefined,
      lastError: undefined,
      failedStage: undefined,
      metadata: {
        title: cleanTitle,
        description: cleanDesc,
        tags: cleanTags,
        thumbnailHeadline: input.thumbnailHeadline ?? "",
        visualDirection: input.visualDirection ?? "",
      },
      update: {
        videoId: ref.videoId,
        title: cleanTitle,
        description: cleanDesc,
        tags: cleanTags,
        categoryId: input.categoryId,
        announcement: input.announcement,
        metadataUpdated: false,
        generateThumbnail: input.generateThumbnail,
        thumbnailHeadline: input.thumbnailHeadline,
        visualDirection: input.visualDirection,
        thumbnailBaseUrl: input.thumbnailBaseUrl,
      },
      assets: { ...(hasThumb ? { thumbnailPath } : {}) },
    });
    return job;
  }

  private async buildUpdateThumbnail(
    jobId: string,
    dir: string,
    ratio: AspectRatio,
    meta: GeneratedMetadata,
    baseUrl: string | undefined,
    outPath: string,
  ): Promise<void> {
    const posterPath = path.join(dir, "poster.jpg");
    const thumbBasePath = path.join(dir, "thumbnail-base.jpg");
    if (baseUrl) {
      try {
        const res = await fetchWithTimeout(baseUrl, { timeoutMs: 30_000 });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          await fitUserPoster(buf, ratio, posterPath);
          await fitUserThumbnail(buf, ratio, thumbBasePath);
          await renderThumbnail({ jobId, ratio, imagePath: thumbBasePath, headline: meta.thumbnailHeadline, outPath, log: this.log });
          return;
        }
      } catch (err) {
        this.log.warn({ err: String(err), baseUrl }, "could not download existing thumbnail base; generating new artwork");
      }
    }
    if (!fileOk(posterPath)) {
      await this.images.poster(meta, ratio, `${jobId}-upd`, posterPath);
    }
    await this.images.thumbnail(meta, ratio, `${jobId}-upd`, posterPath, thumbBasePath, outPath, jobId);
  }

  /** Expand URLs (channels -> all uploads, Shorts included) into idempotent jobs with spaced publish times. */
  async enqueue(req: EnqueueRequest): Promise<StoredJob[]> {
    if (req.studio?.options.mode === "update" && req.urls[0]) {
      const st = req.studio.options;
      const ratio: AspectRatio = req.ratio && req.ratio !== "auto" ? req.ratio : "9:16";
      const job = await this.prepareUpdate({
        url: req.urls[0],
        ratio,
        title: st.title ?? req.title ?? "",
        description: st.description ?? "",
        tags: st.tags ?? [],
        categoryId: st.categoryId,
        announcement: st.announcement,
        thumbnailFile: req.studio.thumbnailFile,
        posterFile: req.studio.posterFile,
        generateThumbnail: st.generateThumbnail,
        thumbnailHeadline: st.thumbnailHeadline,
        thumbnailBaseUrl: st.thumbnailBaseUrl,
        studio: { ...st, appliedAt: new Date().toISOString() },
      });
      return [job];
    }
    const tz = req.timezone ?? this.cfg.DEFAULT_TIMEZONE;
    const items: Array<{ videoId: string; url: string; isShort?: boolean }> = [];
    for (const u of req.urls) {
      const ref = parseYouTubeUrl(u);
      if (ref.kind === "video") {
        const short = ref.shortUrl || ((req.ratio ?? "auto") === "auto" && (await isShort(ref.videoId)));
        items.push({ videoId: ref.videoId, url: videoUrl(ref.videoId, short), isShort: short || undefined });
      }
      else {
        if (!YouTubeSource.available(this.cfg)) throw new PermanentError("Channel/playlist URLs need YOUTUBE_API_KEY or YouTube OAuth credentials to list videos");
        const src = new YouTubeSource(this.cfg);
        const listed = ref.kind === "channel" ? await src.listChannel(ref, req.include ?? "all") : await src.listPlaylist(ref.playlistId);
        this.log.info({ url: u, videos: listed.filter((v) => !v.isShort).length, shorts: listed.filter((v) => v.isShort).length }, "expanded source");
        items.push(...listed.map((v) => ({ videoId: v.videoId, url: v.url, isShort: v.isShort })));
      }
    }
    const gap = parseInterval(req.interval ?? "24h");
    // "auto" = each new video takes the next free daily slot after this store's latest future schedule.
    const auto = req.schedule === "auto";
    const taken = auto ? this.store.list().map((j) => j.publishAt).filter((p): p is string => !!p) : [];
    const firstAt = !auto && req.schedule ? Date.parse(toUtcIso(req.schedule, tz)) : undefined;
    const options: JobOptions = { upload: req.upload !== false, audioFile: req.audioFile, title: req.title };
    const jobs: StoredJob[] = [];
    // `limit` caps NEW jobs, so re-running the same channel URL continues with the next videos (and resumes/retries known ones).
    let slot = 0;
    for (const it of items) {
      const ratio: AspectRatio = req.ratio && req.ratio !== "auto" ? req.ratio : it.isShort ? "9:16" : "16:9";
      const known = this.store.get(idempotencyKey(it.videoId, ratio).slice(0, 16));
      if (!known && req.limit !== undefined && slot >= req.limit) continue;
      // An auto slot that has (nearly) passed is useless for a job not uploaded yet: pick the next free one.
      // Already on YouTube: its publish time is fixed (or it went out immediately), so it takes no new slot.
      const settled = !!known?.youtubeVideoId;
      const keep = known?.publishAt && (settled || Date.parse(known.publishAt) > Date.now() + 30 * 60_000) ? known.publishAt : undefined;
      const publishAt = auto
        ? settled ? keep : keep ?? nextSlot(taken, Date.now(), tz)
        : firstAt !== undefined ? new Date(firstAt + gap * slot).toISOString().replace(/\.\d{3}Z$/, "Z") : undefined;
      if (auto && !settled && !keep) taken.push(publishAt!);
      let { job, created } = this.store.createOrGet({ videoId: it.videoId, sourceUrl: it.url, ratio, publishAt, options });
      if (created) slot++;
      else if (job.options.upload !== options.upload && !job.youtubeVideoId) job = this.store.update(job.id, { options: { ...job.options, upload: options.upload } });
      if (auto && !created && !job.youtubeVideoId && job.publishAt !== publishAt) job = this.store.update(job.id, { publishAt });
      if (req.studio) job = this.applyStudio(job, req.studio, publishAt);
      jobs.push(job.state === "failed" ? this.retry(job.id) : job);
    }
    return jobs;
  }

  /**
   * Attach a studio request to a job: copy the user's images into its work dir and, unless it is already on YouTube,
   * drop the generated poster/thumbnail/video so they are rebuilt with the new choices.
   */
  applyStudio(job: StoredJob, studio: StudioInput, publishAt?: string): StoredJob {
    if (job.youtubeVideoId) {
      this.log.warn({ jobId: job.id, youtube: job.youtubeUrl }, "already uploaded; studio choices not applied");
      return job;
    }
    // Re-run of the same request (e.g. after a quota pause): keep what was already built.
    if (studio.options.request && job.options.studio?.request === studio.options.request) return job;
    const dir = this.workDir(job);
    for (const f of fs.readdirSync(dir)) if (USER_IMAGE.test(f) || USER_VIDEO.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    if (studio.posterFile) fs.copyFileSync(studio.posterFile, path.join(dir, `user-poster${path.extname(studio.posterFile).toLowerCase()}`));
    if (studio.thumbnailFile) fs.copyFileSync(studio.thumbnailFile, path.join(dir, `user-thumbnail${path.extname(studio.thumbnailFile).toLowerCase()}`));
    if (studio.videoFile) fs.copyFileSync(studio.videoFile, path.join(dir, `user-video${path.extname(studio.videoFile).toLowerCase()}`));
    if (studio.logoFile) fs.copyFileSync(studio.logoFile, path.join(dir, `user-logo${path.extname(studio.logoFile).toLowerCase()}`));
    for (const f of ["poster.jpg", "poster-credit.txt", "thumbnail-base.jpg", "thumbnail.jpg", "video.mp4"]) fs.rmSync(path.join(dir, f), { force: true });
    const options = { ...job.options, studio: { ...studio.options, userPoster: !!studio.posterFile, userThumbnail: !!studio.thumbnailFile, userVideo: !!studio.videoFile, ...(studio.logoFile ? { userLogo: true } : {}), appliedAt: new Date().toISOString() } };
    const state: JobState = job.state === "pending" || !job.source ? "pending" : "audio_ready";
    const assets = { ...job.assets, posterPath: undefined, thumbnailBasePath: undefined, thumbnailPath: undefined, videoPath: undefined, imageCredit: undefined };
    return this.store.setState(job.id, state, { options, assets, metadata: undefined, failedStage: undefined, lastError: undefined, publishAt: publishAt ?? job.publishAt });
  }

  private userImage(dir: string, kind: "poster" | "thumbnail" | "logo"): string | undefined {
    const f = fs.readdirSync(dir).find((n) => USER_IMAGE.test(n) && n.toLowerCase().startsWith(`user-${kind}.`));
    return f ? path.join(dir, f) : undefined;
  }

  private userVideo(dir: string): string | undefined {
    const f = fs.readdirSync(dir).find((n) => USER_VIDEO.test(n));
    return f ? path.join(dir, f) : undefined;
  }

  /** Re-run a failed job from the stage that failed. */
  retry(id: string): StoredJob {
    const job = this.store.get(id);
    if (!job) throw new Error(`Job ${id} not found`);
    if (QUEUED_YT_STATES.includes(job.state)) {
      return this.store.update(id, { deferredUntil: undefined, lastError: undefined });
    }
    if (job.state !== "failed") return job;
    const back: Record<string, JobState> = {
      pending: "pending",
      audio_ready: "pending",
      assets_generated: "audio_ready",
      rendered: "assets_generated",
      QUEUED_YT_LIMIT: "rendered",
      QUEUED_THUMBNAIL_ONLY: "uploaded",
      QUEUED_YT_UPDATE: "QUEUED_YT_UPDATE",
      uploaded: "rendered",
      scheduled: "uploaded",
      published: "uploaded",
    };
    return this.store.setState(id, back[job.failedStage ?? "pending"] ?? "pending", { failedStage: undefined, lastError: undefined, deferredUntil: undefined });
  }

  runnable(job: StoredJob, now = Date.now()): boolean {
    if (job.state === "failed" || DONE.includes(job.state)) return false;
    if (job.deferredUntil && Date.parse(job.deferredUntil) > now) return false;
    if ((job.state === "rendered" || job.state === "QUEUED_YT_LIMIT") && !job.options.upload) return false;
    return !this.running.has(job.id);
  }

  /** Process all runnable jobs with PIPELINE_CONCURRENCY workers. */
  async drain(ids?: string[]): Promise<StoredJob[]> {
    const queue = this.store.list().filter((j) => (!ids || ids.includes(j.id)) && this.runnable(j));
    const results: StoredJob[] = [];
    const worker = async () => {
      for (let j = queue.shift(); j; j = queue.shift()) results.push(await this.runJob(j.id));
    };
    await Promise.all(Array.from({ length: Math.max(1, this.cfg.PIPELINE_CONCURRENCY) }, worker));
    return results;
  }

  /**
   * Background recovery for QUEUED_YT_LIMIT / QUEUED_THUMBNAIL_ONLY jobs:
   * runs a cheap 1-unit channels.list health check before attempting uploads/thumbnails.
   */
  async recoverQueuedUploads(now = Date.now(), force = false): Promise<{ checked: boolean; healthy: boolean; processed: StoredJob[]; nextCheckAt?: string }> {
    const queued = this.store
      .list()
      .filter((j) => QUEUED_YT_STATES.includes(j.state) && j.options.upload !== false && !this.running.has(j.id))
      .filter((j) => force || !j.deferredUntil || Date.parse(j.deferredUntil) <= now || !j.lastError?.includes("MAX_UPLOADS_PER_DAY"));
    if (!queued.length) return { checked: false, healthy: true, processed: [] };

    const health = await this.yt().checkApiHealth();
    if (!health.ok) {
      const nextCheckAt = health.retryAt ?? nextRecoveryCheck(now, this.cfg.YT_RECOVERY_INTERVAL_MS);
      this.log.warn({ queued: queued.length, reason: health.reason, nextCheckAt }, "YouTube API still limited; keeping rendered jobs queued");
      for (const j of queued) this.store.update(j.id, { deferredUntil: nextCheckAt, lastError: health.reason });
      return { checked: true, healthy: false, processed: [], nextCheckAt };
    }

    this.log.info({ queued: queued.length }, "YouTube API health check passed; resuming queued jobs");
    const processed: StoredJob[] = [];
    for (const j of queued) {
      this.store.update(j.id, { deferredUntil: undefined });
      const res = await this.runJob(j.id);
      processed.push(res);
      if (QUEUED_YT_STATES.includes(res.state)) {
        this.log.warn({ jobId: res.id, state: res.state, nextCheckAt: res.deferredUntil }, "YouTube API limited mid-recovery; pausing remaining queued jobs");
        break;
      }
    }
    return { checked: true, healthy: true, processed };
  }

  /** Long-running worker loop (server / `worker` command). */
  async loop(signal?: AbortSignal, everyMs = 60_000): Promise<void> {
    let lastRecoveryAt = 0;
    while (!signal?.aborted) {
      const now = Date.now();
      if (now - lastRecoveryAt >= this.cfg.YT_RECOVERY_INTERVAL_MS) {
        lastRecoveryAt = now;
        await this.recoverQueuedUploads(now).catch((err) => this.log.error({ err: String(err) }, "queued upload recovery failed"));
      }
      await this.drain().catch((err) => this.log.error({ err: String(err) }, "drain failed"));
      await sleep(everyMs);
    }
  }

  async runJob(id: string): Promise<StoredJob> {
    if (this.running.has(id)) return this.store.get(id) as StoredJob;
    this.running.add(id);
    const log = this.log.child({ jobId: id });
    try {
      let job = this.store.get(id) as StoredJob;
      while (job.state !== "failed" && !DONE.includes(job.state) && !(job.state === "rendered" && !job.options.upload)) {
        if (job.deferredUntil && Date.parse(job.deferredUntil) > Date.now()) break;
        const stage = job.state;
        try {
          job = await withRetry(() => this.step(job, log), {
            retries: this.cfg.STAGE_MAX_RETRIES,
            baseMs: 5000,
            maxMs: 120_000,
            onRetry: (err, attempt, delayMs) => log.warn({ stage, attempt, delayMs, err: String(err) }, "stage failed; retrying"),
          });
          log.info({ from: stage, to: job.state }, "stage complete");
        } catch (err) {
          if (err instanceof QuotaDeferredError) {
            const cur = this.store.get(id) ?? job;
            const queuedState: JobState =
              stage === "QUEUED_YT_UPDATE" && !cur.update?.metadataUpdated
                ? "QUEUED_YT_UPDATE"
                : stage === "uploaded" || stage === "QUEUED_THUMBNAIL_ONLY" || (stage === "QUEUED_YT_UPDATE" && cur.update?.metadataUpdated)
                  ? "QUEUED_THUMBNAIL_ONLY"
                  : "QUEUED_YT_LIMIT";
            log.warn({ stage, queuedState, retryAt: err.retryAt, reason: err.message }, "YouTube API limited; job queued safely for auto-recovery");
            return this.store.setState(id, queuedState, { deferredUntil: err.retryAt, lastError: err.message });
          }
          const message = err instanceof Error ? err.message : String(err);
          log.error({ stage, err: message }, "job failed");
          const cur = this.store.get(id) as StoredJob;
          return this.store.setState(id, "failed", {
            failedStage: NEXT[stage] ?? stage,
            lastError: message,
            attempts: [...cur.attempts, { stage, at: new Date().toISOString(), error: message }],
          });
        }
      }
      if (DONE.includes(job.state) || (job.state === "rendered" && !job.options.upload)) reportProgress("done");
      if (DONE.includes(job.state)) this.cleanup(job);
      return job;
    } finally {
      this.running.delete(id);
    }
  }

  private workDir(job: StoredJob): string {
    return ensureDir(path.join(this.cfg.WORK_DIR, job.id));
  }

  /** Execute one state transition. Each stage is idempotent: it reuses outputs already on disk. */
  private async step(job: StoredJob, log: Logger): Promise<StoredJob> {
    const dir = this.workDir(job);
    switch (job.state) {
      case "pending": {
        reportProgress("audio", 0, "MP3 from OVD");
        const ref = parseYouTubeUrl(job.sourceUrl);
        const videoId = ref.kind === "video" ? ref.videoId : job.id;
        const audioPath = path.join(dir, "audio.mp3");
        let source = job.source;
        if (!source && YouTubeSource.available(this.cfg)) {
          source = await new YouTubeSource(this.cfg).getVideo(videoId, ref.kind === "video" && ref.shortUrl).catch((err) => {
            log.warn({ err: String(err) }, "YouTube Data API metadata failed; using OVD metadata");
            return undefined;
          });
        }
        if (!fileOk(audioPath, 1024)) {
          if (job.options.audioFile) fs.copyFileSync(job.options.audioFile, audioPath);
          else {
            const { resolved, bytes } = await this.ovd.extractMp3(job.sourceUrl, audioPath, job.idempotencyKey);
            log.info({ bytes }, "mp3 downloaded from OVD");
            source ??= OvdClient.toSourceMetadata(resolved, videoId, job.sourceUrl);
          }
        }
        if (!source && job.options.audioFile && !OvdClient.configured(this.cfg)) {
          source = { videoId, url: job.sourceUrl, title: job.options.title ?? path.basename(job.options.audioFile, path.extname(job.options.audioFile)), description: "", tags: [] };
        }
        source ??= OvdClient.toSourceMetadata(await this.ovd.resolve(job.sourceUrl), videoId, job.sourceUrl);
        const audioDurationSec = await probeDurationSeconds(audioPath);
        return this.store.setState(job.id, "audio_ready", { source, assets: { ...job.assets, audioPath }, audioDurationSec });
      }
      case "audio_ready": {
        // A slim record from the state branch (cache evicted) has neither: fetch them again.
        if (!job.source || !fileOk(job.assets.audioPath)) return this.store.setState(job.id, "pending");
        const source = job.source;
        const studio = job.options.studio;
        const captionsPath = path.join(dir, "captions.json");
        let segments: CaptionSegment[] | undefined;
        if (this.cfg.CAPTIONS && studio?.captions !== false && job.assets.audioPath) {
          if (fileOk(captionsPath, 2)) {
            segments = JSON.parse(fs.readFileSync(captionsPath, "utf8")) as CaptionSegment[];
          } else {
            reportProgress("captions", undefined, "Whisper word timing");
            segments = (await this.captions.generate(job.assets.audioPath, captionsPath, source)) ?? undefined;
            if (segments) job = this.store.update(job.id, { assets: { ...job.assets, captionsPath } });
          }
        }
        const transcript = segments?.map((s) => s.text).join(" ").trim() || undefined;
        let metadata = applyStudioMetadata(job.metadata ?? (await this.meta.generate(source, job.ratio, transcript, studio?.channelName)), studio);
        if (studio?.thumbnailHeadline || studio?.thumbnailSubtitle || studio?.thumbnailBadge || studio?.thumbnailBenefits?.length) {
          metadata = {
            ...metadata,
            ...(studio.thumbnailHeadline ? { thumbnailHeadline: studio.thumbnailHeadline } : {}),
            ...(studio.thumbnailSubtitle ? { thumbnailSubtitle: studio.thumbnailSubtitle } : {}),
            ...(studio.thumbnailBadge ? { thumbnailBadge: studio.thumbnailBadge } : {}),
            ...(studio.thumbnailBenefits?.length ? { thumbnailBenefits: studio.thumbnailBenefits } : {}),
          };
        }
        job = this.store.update(job.id, { metadata });
        reportProgress("artwork");
        const posterPath = path.join(dir, "poster.jpg");
        const thumbnailBasePath = path.join(dir, "thumbnail-base.jpg");
        const thumbnailPath = path.join(dir, "thumbnail.jpg");
        // The credit lives next to the poster, so a job file recreated over a kept work dir still credits the artwork.
        const creditPath = path.join(dir, "poster-credit.txt");
        const userPoster = studio?.userPoster ? this.userImage(dir, "poster") : undefined;
        const userThumbnail = studio?.userThumbnail ? this.userImage(dir, "thumbnail") : undefined;
        const userVideo = studio?.userVideo ? this.userVideo(dir) : undefined;
        const userLogo = studio?.userLogo ? this.userImage(dir, "logo") : undefined;
        if (!fileOk(posterPath) && userPoster) {
          await fitUserPoster(userPoster, job.ratio, posterPath);
          fs.rmSync(creditPath, { force: true });
          log.info("poster from the user's upload");
        } else if (!fileOk(posterPath) && userVideo) {
          const framePath = path.join(dir, "video-frame.jpg");
          await extractVideoFrame(userVideo, framePath);
          await fitUserPoster(framePath, job.ratio, posterPath);
          fs.rmSync(creditPath, { force: true });
          log.info("poster from the uploaded video's representative frame");
        } else if (!fileOk(posterPath)) {
          const { credit } = await this.images.poster(metadata, job.ratio, job.idempotencyKey, posterPath);
          if (credit) fs.writeFileSync(creditPath, credit);
          else fs.rmSync(creditPath, { force: true });
        }
        const credit = fs.existsSync(creditPath) ? fs.readFileSync(creditPath, "utf8").trim() : "";
        if (credit && !metadata.description.includes(credit)) {
          metadata = { ...metadata, description: withCredit(metadata.description, credit) };
          job = this.store.update(job.id, { metadata, assets: { ...job.assets, imageCredit: credit } });
        }
        if (!fileOk(thumbnailPath) && userThumbnail) {
          await fitUserThumbnail(userThumbnail, job.ratio, thumbnailPath);
          log.info("thumbnail from the user's upload");
        } else if (!fileOk(thumbnailPath)) {
          // No thumbnail upload: the final poster (uploaded, video frame, or generated)
          // is the background that receives the metadata title overlay.
          await this.images.thumbnail(metadata, job.ratio, job.idempotencyKey, posterPath, thumbnailBasePath, thumbnailPath, job.id, {
            channelName: studio?.channelName ?? this.cfg.CHANNEL_NAME,
            channelLogoPath: userLogo,
            showChannelBrand: studio?.showChannelBrand,
          });
        }
        return this.store.setState(job.id, "assets_generated", { assets: { ...job.assets, posterPath, thumbnailBasePath, thumbnailPath } });
      }
      case "assets_generated": {
        const { audioPath, posterPath } = job.assets;
        // Work files are gone (cache evicted; the job record came from the state branch): rebuild them, keeping the metadata.
        if (!fileOk(audioPath) || !fileOk(posterPath)) return this.store.setState(job.id, "pending");
        const videoSlug = slugifyKeyword(job.metadata?.mainKeyword || job.metadata?.title || "video");
        const videoPath =
          job.assets.videoPath && fileOk(job.assets.videoPath, 10_000)
            ? job.assets.videoPath
            : path.join(dir, `${videoSlug}.mp4`);
        if (!fileOk(videoPath, 10_000)) {
          const studio = job.options.studio;
          const captions = studio?.captions !== false && fileOk(job.assets.captionsPath, 2) ? (JSON.parse(fs.readFileSync(job.assets.captionsPath!, "utf8")) as CaptionSegment[]) : undefined;
          const look = {
            spectrumStyle: studio?.spectrumStyle ?? "mirror",
            spectrumPosition: studio?.spectrumPosition ?? "bottom",
            spectrumSize: studio?.spectrumSize,
            captionStyle: studio?.captionStyle,
            captionSize: studio?.captionSize,
            captionPlacement: studio?.captionPlacement,
          } as const;
          const contrast = await measureContrast(posterPath!, {
            ratio: job.ratio,
            position: look.spectrumPosition,
            style: look.spectrumStyle,
            size: look.spectrumSize,
            captions: !!captions?.length,
            captionSize: look.captionSize,
            captionPlacement: look.captionPlacement,
          });
          log.info(contrast, "overlay contrast");
          // Studio runs: colours from the user's pick, else from the poster; other runs keep the classic cyan/pink.
          const colors = studio ? studio.spectrumColors ?? (await posterPalette(posterPath!)) : undefined;
          reportProgress("render", 0);
          await renderVideo({
            style: {
              ...look,
              ...(colors ? { accentFrom: colors.from, accentTo: colors.to } : {}),
              ...(studio?.captionColor ? { captionColor: studio.captionColor } : {}),
              ...(studio?.spectrumDensity ? { barCount: barCountFor(job.ratio, studio.spectrumDensity) } : {}),
              scrim: studio?.autoContrast === false ? 0.15 : contrast.scrim,
            },
            jobId: job.id,
            ratio: job.ratio,
            audioPath,
            posterPath,
            captions,
            outPath: videoPath,
            concurrency: this.cfg.REMOTION_CONCURRENCY,
            crf: this.cfg.REMOTION_CRF,
            timeoutMs: this.cfg.REMOTION_TIMEOUT_MS,
            analysisSampleRate: this.cfg.SPECTRUM_SAMPLE_RATE,
            log,
          });
        }
        return this.store.setState(job.id, "rendered", { assets: { ...job.assets, videoPath } });
      }
      case "rendered":
      case "QUEUED_YT_LIMIT": {
        if (!job.metadata || !fileOk(job.assets.videoPath)) {
          // Cache evicted: keep an upload YouTube still has, else rebuild the video.
          if (job.youtubeVideoId && (await this.yt().exists(job.youtubeVideoId))) {
            return this.store.setState(job.id, "uploaded", { youtubeUrl: `https://youtu.be/${job.youtubeVideoId}`, deferredUntil: undefined, lastError: undefined });
          }
          return this.store.setState(job.id, "pending", { youtubeVideoId: undefined, deferredUntil: undefined });
        }
        reportProgress("upload", 0);
        const r = await this.yt().upload({
          videoPath: job.assets.videoPath,
          metadata: job.metadata,
          publishAt: job.publishAt,
          privacy: job.options.studio?.privacy,
          existingVideoId: job.youtubeVideoId,
          language: job.source?.language,
          // A studio request can retitle an old job: only reuse a same-title upload made for this request.
          notBefore: job.options.studio?.appliedAt ?? job.createdAt,
          aiDisclosure: job.options.studio?.aiDisclosure,
          // Saved before the status check, so a quota error there can't lose the id (and cause a re-upload).
          onUploaded: (youtubeVideoId) => void this.store.update(job.id, { youtubeVideoId, youtubeUrl: `https://youtu.be/${youtubeVideoId}` }),
          onScheduleAdjusted: (publishAt) => {
            job = this.store.update(job.id, { publishAt });
          },
        });
        return this.store.setState(job.id, "uploaded", { youtubeVideoId: r.videoId, youtubeUrl: r.url, publishAt: r.publishAt ?? job.publishAt, deferredUntil: undefined, lastError: undefined });
      }
      case "QUEUED_YT_UPDATE": {
        const u = job.update;
        if (!u) throw new PermanentError("missing video update payload");
        if (!u.metadataUpdated) {
          reportProgress("upload", 30, "YouTube videos.update");
          const upd = await this.yt().updateVideo({
            videoId: u.videoId,
            title: u.title,
            description: u.description,
            tags: u.tags,
            categoryId: u.categoryId,
          });
          job = this.store.update(job.id, {
            youtubeVideoId: upd.videoId,
            youtubeUrl: upd.url,
            update: { ...u, metadataUpdated: true },
          });
        }
        if (u.generateThumbnail && !fileOk(job.assets.thumbnailPath)) {
          const dir = this.workDir(job);
          const thumbnailPath = path.join(dir, "thumbnail.jpg");
          await this.buildUpdateThumbnail(
            job.id,
            dir,
            job.ratio,
            {
              title: u.title,
              description: u.description,
              tags: u.tags,
              thumbnailHeadline: u.thumbnailHeadline || "नया अपडेट",
              visualDirection: u.visualDirection || `High-contrast thumbnail background for "${u.title}", expressive focal subject, dark space for text, no text.`,
            },
            u.thumbnailBaseUrl,
            thumbnailPath,
          );
          job = this.store.update(job.id, { assets: { ...job.assets, thumbnailPath } });
        }
        reportProgress("thumbnail");
        if (!job.thumbnailSet && fileOk(job.assets.thumbnailPath)) {
          try {
            await this.yt().setThumbnail(u.videoId, job.assets.thumbnailPath);
            job = this.store.update(job.id, { thumbnailSet: true });
          } catch (err) {
            if (!(err instanceof PermanentError)) throw err;
            log.warn({ err: err.message }, "custom thumbnail not set");
            job = this.store.update(job.id, { lastError: err.message });
          }
        }
        return this.store.setState(job.id, "updated", {
          deferredUntil: undefined,
          ...(job.thumbnailSet || !fileOk(job.assets.thumbnailPath) ? { lastError: undefined } : {}),
        });
      }
      case "uploaded":
      case "QUEUED_THUMBNAIL_ONLY": {
        if (!job.youtubeVideoId) throw new PermanentError("missing youtubeVideoId");
        reportProgress("thumbnail");
        if (!job.thumbnailSet && fileOk(job.assets.thumbnailPath)) {
          try {
            await this.yt().setThumbnail(job.youtubeVideoId, job.assets.thumbnailPath);
            job = this.store.update(job.id, { thumbnailSet: true });
          } catch (err) {
            if (!(err instanceof PermanentError)) throw err;
            log.warn({ err: err.message }, "custom thumbnail not set");
            job = this.store.update(job.id, { lastError: err.message });
          }
        }
        if (job.options.mode === "update") {
          return this.store.setState(job.id, "updated", { deferredUntil: undefined, ...(job.thumbnailSet ? { lastError: undefined } : {}) });
        }
        const scheduled = !!job.publishAt && Date.parse(job.publishAt) > Date.now();
        return this.store.setState(job.id, scheduled ? "scheduled" : "published", { deferredUntil: undefined, ...(job.thumbnailSet ? { lastError: undefined } : {}) });
      }
      default:
        return job;
    }
  }

  private cleanup(job: StoredJob): void {
    if (this.cfg.KEEP_ARTIFACTS) return;
    for (const f of ["audio.mp3", "analysis.wav", "video.mp4", "thumbnail-base.jpg"]) fs.rmSync(path.join(this.cfg.WORK_DIR, job.id, f), { force: true });
    if (job.assets.videoPath) fs.rmSync(job.assets.videoPath, { force: true });
  }
}
