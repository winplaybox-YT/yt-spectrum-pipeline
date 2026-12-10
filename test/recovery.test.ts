import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { logger } from "../src/logger.js";
import { PipelineOrchestrator } from "../src/pipelineOrchestrator.js";
import { QuotaDeferredError, classifyYouTubeLimit } from "../src/youtubePublisher.js";

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe("resilient YouTube upload queue & auto-recovery", () => {
  it("classifies quota, rate limit, uploadLimitExceeded, and 5xx errors as recoverable", () => {
    expect(classifyYouTubeLimit({ code: 403, response: { data: { error: { errors: [{ reason: "rateLimitExceeded" }] } } } })).toMatchObject({ reason: "rateLimitExceeded", kind: "rate_limit" });
    expect(classifyYouTubeLimit({ code: 400, errors: [{ reason: "uploadLimitExceeded" }] })).toMatchObject({ reason: "uploadLimitExceeded", kind: "quota" });
    expect(classifyYouTubeLimit({ status: 503, message: "Backend Error" })).toMatchObject({ reason: "http_503", kind: "transient" });
    expect(classifyYouTubeLimit({ code: 403, message: "forbidden: unverified channel" })).toBeUndefined();
  });

  it("queues rendered job into QUEUED_YT_LIMIT on quota error, waits on unhealthy API, then recovers with schedule fallback", async () => {
    const dir = tmp("recov-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const [job] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "9:16" });
    const work = path.join(dir, job!.id);
    fs.mkdirSync(work, { recursive: true });
    const videoPath = path.join(work, "mahakal-chalisa.mp4");
    const thumbnailPath = path.join(work, "thumbnail.jpg");
    fs.writeFileSync(videoPath, Buffer.alloc(12_000));
    fs.writeFileSync(thumbnailPath, Buffer.alloc(2_000));
    const pastSchedule = new Date(Date.now() - 3600_000).toISOString();
    orch.store.setState(job!.id, "rendered", {
      publishAt: pastSchedule,
      metadata: { mainKeyword: "mahakal chalisa", title: "Mahakal Chalisa #Shorts", description: "Desc", tags: ["mahakal chalisa"], thumbnailHeadline: "हर संकट दूर", visualDirection: "v" },
      assets: { videoPath, thumbnailPath },
    });

    let healthy = false;
    let uploads = 0;
    let thumbs = 0;
    const o = orch as unknown as { publisher: unknown };
    o.publisher = {
      checkApiHealth: async () => (healthy ? { ok: true } : { ok: false, reason: "YouTube quotaExceeded", retryAt: new Date(Date.now() + 900_000).toISOString() }),
      upload: async (inp: { publishAt?: string; onUploaded?: (id: string) => void; onScheduleAdjusted?: (p: string | undefined) => void }) => {
        if (!healthy) throw new QuotaDeferredError("YouTube quotaExceeded", new Date(Date.now() + 900_000).toISOString(), "quota");
        uploads++;
        const nextPub = new Date(Date.now() + 15 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
        inp.onScheduleAdjusted?.(nextPub);
        inp.onUploaded?.("yt_vid_999");
        return { videoId: "yt_vid_999", url: "https://youtu.be/yt_vid_999", privacyStatus: "private", publishAt: nextPub, reused: false };
      },
      setThumbnail: async () => {
        thumbs++;
      },
    };

    // 1. Immediate run hits quota -> QUEUED_YT_LIMIT (does not fail, keeps files intact)
    const afterQuota = await orch.runJob(job!.id);
    expect(afterQuota.state).toBe("QUEUED_YT_LIMIT");
    expect(fs.existsSync(videoPath)).toBe(true);
    expect(fs.existsSync(thumbnailPath)).toBe(true);

    // 2. Recovery check while API is still unhealthy -> stays QUEUED_YT_LIMIT, 0 upload attempts
    const r1 = await orch.recoverQueuedUploads(Date.now(), true);
    expect(r1).toMatchObject({ checked: true, healthy: false, processed: [] });
    expect(uploads).toBe(0);
    expect(orch.store.get(job!.id)?.state).toBe("QUEUED_YT_LIMIT");

    // 3. API resets -> health check passes -> uploads once, updates stale publishAt, sets thumbnail, marks scheduled
    healthy = true;
    const r2 = await orch.recoverQueuedUploads(Date.now(), true);
    expect(r2.healthy).toBe(true);
    expect(uploads).toBe(1);
    expect(thumbs).toBe(1);
    const done = orch.store.get(job!.id)!;
    expect(done.state).toBe("scheduled");
    expect(done.youtubeVideoId).toBe("yt_vid_999");
    expect(Date.parse(done.publishAt!)).toBeGreaterThan(Date.now() + 10 * 60_000);
  });

  it("transitions to QUEUED_THUMBNAIL_ONLY if upload succeeds but thumbnails.set hits rate limit, then recovers without re-uploading", async () => {
    const dir = tmp("recov-th-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const [job] = await orch.enqueue({ urls: ["https://youtu.be/bbbbbbbbbbb"], ratio: "16:9" });
    const work = path.join(dir, job!.id);
    fs.mkdirSync(work, { recursive: true });
    const videoPath = path.join(work, "shiva-bhajan.mp4");
    const thumbnailPath = path.join(work, "thumbnail.jpg");
    fs.writeFileSync(videoPath, Buffer.alloc(12_000));
    fs.writeFileSync(thumbnailPath, Buffer.alloc(2_000));
    orch.store.setState(job!.id, "rendered", {
      metadata: { title: "Shiva Bhajan", description: "Desc", tags: ["shiva bhajan"], thumbnailHeadline: "हर हर महादेव", visualDirection: "v" },
      assets: { videoPath, thumbnailPath },
    });

    let uploads = 0;
    let thumbAllow = false;
    const o = orch as unknown as { publisher: unknown };
    o.publisher = {
      checkApiHealth: async () => ({ ok: true }),
      upload: async (inp: { onUploaded?: (id: string) => void }) => {
        uploads++;
        inp.onUploaded?.("yt_vid_thumb");
        return { videoId: "yt_vid_thumb", url: "https://youtu.be/yt_vid_thumb", privacyStatus: "public", reused: false };
      },
      setThumbnail: async () => {
        if (!thumbAllow) throw new QuotaDeferredError("YouTube rateLimitExceeded", new Date(Date.now() + 900_000).toISOString(), "rate_limit");
      },
    };

    const q = await orch.runJob(job!.id);
    expect(q.state).toBe("QUEUED_THUMBNAIL_ONLY");
    expect(q.youtubeVideoId).toBe("yt_vid_thumb");
    expect(uploads).toBe(1);

    thumbAllow = true;
    await orch.recoverQueuedUploads(Date.now(), true);
    const done = orch.store.get(job!.id)!;
    expect(done.state).toBe("published");
    expect(done.thumbnailSet).toBe(true);
    expect(uploads).toBe(1); // Never re-uploaded!
  });

  it("passes extracted captions transcript into metadata generation before artwork/render", async () => {
    const dir = tmp("recov-cap-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir, CAPTIONS: "true" } as NodeJS.ProcessEnv), logger);
    const [job] = await orch.enqueue({ urls: ["https://youtu.be/ccccccccccc"], ratio: "9:16" });
    const work = path.join(dir, job!.id);
    fs.mkdirSync(work, { recursive: true });
    const audioPath = path.join(work, "audio.mp3");
    const captionsPath = path.join(work, "captions.json");
    fs.writeFileSync(audioPath, Buffer.alloc(4096));
    fs.writeFileSync(captionsPath, JSON.stringify([{ start: 0, end: 2, text: "जय महाकाल अकाल मृत्यु से रक्षा", words: [{ start: 0, end: 1, word: "जय" }] }]));
    orch.store.setState(job!.id, "audio_ready", {
      source: { videoId: "ccccccccccc", url: "https://youtu.be/ccccccccccc", title: "Mahakal Chalisa", description: "", tags: [] },
      assets: { audioPath },
    });

    let seenTranscript: string | undefined;
    const o = orch as unknown as {
      step(j: unknown, l: unknown): Promise<{ state: string }>;
      meta: { generate(s: unknown, r: unknown, t?: string): Promise<unknown> };
      images: { poster(_m: unknown, _r: unknown, _s: unknown, out: string): Promise<{ path: string }>; thumbnail(_m: unknown, _r: unknown, _s: unknown, _p: unknown, _b: unknown, out: string): Promise<string> };
    };
    o.meta = {
      generate: async (_s, _r, transcript) => {
        seenTranscript = transcript;
        return { mainKeyword: "mahakal chalisa", title: "Mahakal Chalisa #Shorts", description: "Desc", tags: ["mahakal chalisa"], thumbnailHeadline: "हर संकट दूर", visualDirection: "v" };
      },
    };
    o.images = {
      poster: async (_m, _r, _s, out) => (fs.writeFileSync(out, "JPG"), { path: out }),
      thumbnail: async (_m, _r, _s, _p, _b, out) => (fs.writeFileSync(out, "JPG"), out),
    };
    const next = await o.step(orch.store.get(job!.id), logger);
    expect(next.state).toBe("assets_generated");
    expect(seenTranscript).toContain("जय महाकाल अकाल मृत्यु से रक्षा");
  });
});
