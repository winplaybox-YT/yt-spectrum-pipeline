import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import { logger as rootLogger, type Logger } from "./logger.js";
import { ensureDir, fileOk } from "./lib/fsx.js";
import { PermanentError, sleep, withRetry } from "./lib/retry.js";
import { nextSlot, parseInterval, toUtcIso } from "./lib/time.js";
import { ImageGenerator } from "./imageGenerator.js";
import { LIMITS, MetadataGenerator, clampBytes, normalizeTags } from "./metadataGenerator.js";
import { fitUserPoster, fitUserThumbnail, measureContrast, posterPalette } from "./studio.js";
import { barCountFor } from "./remotion/layout.js";
import { reportProgress } from "./progress.js";

import { CaptionGenerator } from "./captions.js";
import { OvdClient } from "./ovdClient.js";
import { probeDurationSeconds, renderVideo } from "./remotion/renderVideo.js";
import { JobStore, idempotencyKey, type JobOptions, type StoredJob } from "./jobStore.js";
import { QuotaDeferredError, YouTubePublisher } from "./youtubePublisher.js";
import { YouTubeSource, isShort, parseYouTubeUrl, videoUrl, type IncludeFilter } from "./youtubeSource.js";
import type { AspectRatio, CaptionSegment, GeneratedMetadata, JobState, RatioOption, StudioOptions } from "./types.js";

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

const USER_IMAGE = /^user-(poster|thumbnail)\.(jpe?g|png|webp)$/i;

export interface StudioInput {
  options: StudioOptions;
  /** The user's own images; each one replaces the generated poster / thumbnail. */
  posterFile?: string;
  thumbnailFile?: string;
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

const NEXT: Partial<Record<JobState, JobState>> = { pending: "audio_ready", audio_ready: "assets_generated", assets_generated: "rendered", rendered: "uploaded" };
const DONE: JobState[] = ["scheduled", "published"];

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

  /** Expand URLs (channels -> all uploads, Shorts included) into idempotent jobs with spaced publish times. */
  async enqueue(req: EnqueueRequest): Promise<StoredJob[]> {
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
    for (const f of fs.readdirSync(dir)) if (USER_IMAGE.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    if (studio.posterFile) fs.copyFileSync(studio.posterFile, path.join(dir, `user-poster${path.extname(studio.posterFile).toLowerCase()}`));
    if (studio.thumbnailFile) fs.copyFileSync(studio.thumbnailFile, path.join(dir, `user-thumbnail${path.extname(studio.thumbnailFile).toLowerCase()}`));
    for (const f of ["poster.jpg", "poster-credit.txt", "thumbnail-base.jpg", "thumbnail.jpg", "video.mp4"]) fs.rmSync(path.join(dir, f), { force: true });
    const options = { ...job.options, studio: { ...studio.options, userPoster: !!studio.posterFile, userThumbnail: !!studio.thumbnailFile, appliedAt: new Date().toISOString() } };
    const state: JobState = job.state === "pending" || !job.source ? "pending" : "audio_ready";
    const assets = { ...job.assets, posterPath: undefined, thumbnailBasePath: undefined, thumbnailPath: undefined, videoPath: undefined, imageCredit: undefined };
    return this.store.setState(job.id, state, { options, assets, metadata: undefined, failedStage: undefined, lastError: undefined, publishAt: publishAt ?? job.publishAt });
  }

  private userImage(dir: string, kind: "poster" | "thumbnail"): string | undefined {
    const f = fs.readdirSync(dir).find((n) => USER_IMAGE.test(n) && n.toLowerCase().startsWith(`user-${kind}.`));
    return f ? path.join(dir, f) : undefined;
  }

  /** Re-run a failed job from the stage that failed. */
  retry(id: string): StoredJob {
    const job = this.store.get(id);
    if (!job) throw new Error(`Job ${id} not found`);
    if (job.state !== "failed") return job;
    const back: Record<string, JobState> = { pending: "pending", audio_ready: "pending", assets_generated: "audio_ready", rendered: "assets_generated", uploaded: "rendered", scheduled: "uploaded", published: "uploaded" };
    return this.store.setState(id, back[job.failedStage ?? "pending"] ?? "pending", { failedStage: undefined, lastError: undefined, deferredUntil: undefined });
  }

  runnable(job: StoredJob, now = Date.now()): boolean {
    if (job.state === "failed" || DONE.includes(job.state)) return false;
    if (job.deferredUntil && Date.parse(job.deferredUntil) > now) return false;
    if (job.state === "rendered" && !job.options.upload) return false;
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

  /** Long-running worker loop (server / `worker` command). */
  async loop(signal?: AbortSignal, everyMs = 60_000): Promise<void> {
    while (!signal?.aborted) {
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
            log.warn({ retryAt: err.retryAt, reason: err.message }, "upload deferred");
            return this.store.update(id, { deferredUntil: err.retryAt, lastError: err.message });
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
        let metadata = applyStudioMetadata(job.metadata ?? (await this.meta.generate(source, job.ratio)), studio);
        job = this.store.update(job.id, { metadata });
        const captionsPath = path.join(dir, "captions.json");
        if (this.cfg.CAPTIONS && studio?.captions !== false && job.assets.audioPath && !fileOk(captionsPath, 2)) {
          reportProgress("captions", undefined, "Whisper word timing");
          const segments = await this.captions.generate(job.assets.audioPath, captionsPath, source);
          if (segments) job = this.store.update(job.id, { assets: { ...job.assets, captionsPath } });
        }
        reportProgress("artwork");
        const posterPath = path.join(dir, "poster.jpg");
        const thumbnailBasePath = path.join(dir, "thumbnail-base.jpg");
        const thumbnailPath = path.join(dir, "thumbnail.jpg");
        // The credit lives next to the poster, so a job file recreated over a kept work dir still credits the artwork.
        const creditPath = path.join(dir, "poster-credit.txt");
        const userPoster = studio?.userPoster ? this.userImage(dir, "poster") : undefined;
        const userThumbnail = studio?.userThumbnail ? this.userImage(dir, "thumbnail") : undefined;
        if (!fileOk(posterPath) && userPoster) {
          await fitUserPoster(userPoster, job.ratio, posterPath);
          fs.rmSync(creditPath, { force: true });
          log.info("poster from the user's upload");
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
        } else if (!fileOk(thumbnailPath)) await this.images.thumbnail(metadata, job.ratio, job.idempotencyKey, posterPath, thumbnailBasePath, thumbnailPath, job.id);
        return this.store.setState(job.id, "assets_generated", { assets: { ...job.assets, posterPath, thumbnailBasePath, thumbnailPath } });
      }
      case "assets_generated": {
        const { audioPath, posterPath } = job.assets;
        // Work files are gone (cache evicted; the job record came from the state branch): rebuild them, keeping the metadata.
        if (!fileOk(audioPath) || !fileOk(posterPath)) return this.store.setState(job.id, "pending");
        const videoPath = path.join(dir, "video.mp4");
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
      case "rendered": {
        if (!job.metadata || !fileOk(job.assets.videoPath)) {
          // Cache evicted: keep an upload YouTube still has, else rebuild the video.
          if (job.youtubeVideoId && (await this.yt().exists(job.youtubeVideoId))) {
            return this.store.setState(job.id, "uploaded", { youtubeUrl: `https://youtu.be/${job.youtubeVideoId}` });
          }
          return this.store.setState(job.id, "pending", { youtubeVideoId: undefined });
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
          onUploaded: (youtubeVideoId) => void this.store.update(job.id, { youtubeVideoId }),
        });
        return this.store.setState(job.id, "uploaded", { youtubeVideoId: r.videoId, youtubeUrl: r.url, publishAt: r.publishAt ?? job.publishAt, deferredUntil: undefined, lastError: undefined });
      }
      case "uploaded": {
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
        const scheduled = !!job.publishAt && Date.parse(job.publishAt) > Date.now();
        return this.store.setState(job.id, scheduled ? "scheduled" : "published");
      }
      default:
        return job;
    }
  }

  private cleanup(job: StoredJob): void {
    if (this.cfg.KEEP_ARTIFACTS) return;
    for (const f of ["audio.mp3", "analysis.wav", "video.mp4", "thumbnail-base.jpg"]) fs.rmSync(path.join(this.cfg.WORK_DIR, job.id, f), { force: true });
  }
}
