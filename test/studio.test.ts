import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { logger } from "../src/logger.js";
import { PipelineOrchestrator, applyStudioMetadata } from "../src/pipelineOrchestrator.js";
import { fitUserPoster, fitUserThumbnail, loadStudioRequest, measureContrast, posterPalette, scrimFor } from "../src/studio.js";
import { nextSlot } from "../src/lib/time.js";
import { overlayLayout, scrimGradient } from "../src/remotion/layout.js";

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const solid = (file: string, w: number, h: number, c: { r: number; g: number; b: number }) =>
  sharp({ create: { width: w, height: h, channels: 3, background: c } }).png().toFile(file).then(() => file);
const size = async (f: string) => {
  const m = await sharp(f).metadata();
  return [m.width, m.height];
};

describe("studio request", () => {
  it("reads request.json and the optional images; blanks mean 'auto'", async () => {
    const dir = tmp("req-");
    fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ url: "https://youtu.be/aaaaaaaaaaa", title: "  ", tags: ["a", " ", "b"], spectrumStyle: "dots", privacy: "unlisted" }));
    await solid(path.join(dir, "poster.png"), 10, 10, { r: 0, g: 0, b: 0 });
    await solid(path.join(dir, "logo.png"), 10, 10, { r: 255, g: 200, b: 0 });
    const r = loadStudioRequest(dir);
    expect(r.posterFile).toMatch(/poster\.png$/);
    expect(r.logoFile).toMatch(/logo\.png$/);
    expect(r.thumbnailFile).toBeUndefined();
    expect(r.options).toMatchObject({ title: undefined, tags: ["a", "b"], spectrumStyle: "dots", privacy: "unlisted", userPoster: true, userThumbnail: false, userLogo: true });
    fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ url: "https://youtu.be/aaaaaaaaaaa", spectrumStyle: "laser" }));
    expect(() => loadStudioRequest(dir)).toThrow();
  });

  it("selects assets by supported names deterministically and discovers video.mp4", async () => {
    const dir = tmp("req-video-");
    fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ url: "https://youtu.be/aaaaaaaaaaa" }));
    await solid(path.join(dir, "poster.png"), 10, 10, { r: 0, g: 0, b: 0 });
    await solid(path.join(dir, "poster.jpg"), 10, 10, { r: 1, g: 1, b: 1 });
    fs.writeFileSync(path.join(dir, "video.mp4"), "video");
    fs.writeFileSync(path.join(dir, "video.txt"), "not a video");
    const r = loadStudioRequest(dir);
    expect(r.posterFile).toMatch(/poster\.jpg$/);
    expect(r.videoFile).toMatch(/video\.mp4$/);
    expect(r.options).toMatchObject({ userPoster: true, userVideo: true });
  });

  it("validates and keeps the spectrum + caption options", () => {
    const dir = tmp("req-");
    const write = (extra: object) => fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ url: "https://youtu.be/aaaaaaaaaaa", ...extra }));
    write({ spectrumStyle: "circle", spectrumPosition: "top", spectrumSize: "l", spectrumDensity: "high", spectrumColors: { from: "#FFAA00", to: "#ff0000" }, captionStyle: "pop", captionSize: "s", captionPlacement: "above", captionColor: "#00FF00" });
    expect(loadStudioRequest(dir).options).toMatchObject({
      spectrumStyle: "circle",
      spectrumPosition: "top",
      spectrumSize: "l",
      spectrumDensity: "high",
      spectrumColors: { from: "#ffaa00", to: "#ff0000" },
      captionStyle: "pop",
      captionSize: "s",
      captionPlacement: "above",
      captionColor: "#00ff00",
    });
    for (const bad of [{ captionColor: "red" }, { spectrumColors: { from: "#fff", to: "#000000" } }, { spectrumSize: "xl" }, { captionStyle: "neon" }, { spectrumPosition: "left" }, { ratio: "4:3" }, { url: "not a url" }]) {
      write(bad);
      expect(() => loadStudioRequest(dir), JSON.stringify(bad)).toThrow();
    }
  });

  it("spectrum colours follow the poster's dominant hue; dull art gets gold", async () => {
    const dir = tmp("pal-");
    const blue = await posterPalette(await solid(path.join(dir, "b.png"), 64, 64, { r: 20, g: 60, b: 230 }));
    const grey = await posterPalette(await solid(path.join(dir, "g.png"), 64, 64, { r: 128, g: 128, b: 128 }));
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(blue.from.slice(i, i + 2), 16));
    expect(b).toBeGreaterThan(r!);
    expect(b).toBeGreaterThan(g!);
    expect(grey).toEqual({ from: "#ffd36b", to: "#ff8a1f" });
  });

  it("title/description/tags from the page win over generated ones", () => {
    const meta = { title: "gen", description: "gen d", tags: ["x"], thumbnailHeadline: "h", visualDirection: "v" };
    expect(applyStudioMetadata(meta, undefined)).toBe(meta);
    expect(applyStudioMetadata(meta, { title: "mine", tags: ["Bhajan", "bhajan"] })).toMatchObject({ title: "mine", description: "gen d", tags: ["bhajan"] });
  });
});

describe("user images", () => {
  it("fits any poster to the exact video size and the thumbnail to YouTube's", async () => {
    const dir = tmp("img-");
    const square = await solid(path.join(dir, "sq.png"), 800, 800, { r: 200, g: 50, b: 50 });
    const tall = await solid(path.join(dir, "tall.png"), 900, 1600, { r: 200, g: 50, b: 50 });
    expect(await size(await fitUserPoster(square, "9:16", path.join(dir, "p1.jpg")))).toEqual([1080, 1920]);
    expect(await size(await fitUserPoster(tall, "9:16", path.join(dir, "p2.jpg")))).toEqual([1080, 1920]);
    expect(await size(await fitUserPoster(tall, "16:9", path.join(dir, "p3.jpg")))).toEqual([1920, 1080]);
    const t = await fitUserThumbnail(square, "16:9", path.join(dir, "t.jpg"));
    expect(await size(t)).toEqual([1280, 720]);
    expect(fs.statSync(t).size).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it("bright and busy posters get a stronger scrim than dark ones", async () => {
    const dir = tmp("con-");
    const dark = await measureContrast(await solid(path.join(dir, "d.png"), 540, 960, { r: 10, g: 10, b: 20 }), { ratio: "9:16", position: "bottom" });
    const white = await measureContrast(await solid(path.join(dir, "w.png"), 540, 960, { r: 250, g: 250, b: 250 }), { ratio: "9:16", position: "bottom" });
    const noise = Buffer.alloc(540 * 960 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 7919) % 251;
    const busyFile = path.join(dir, "n.png");
    await sharp(noise, { raw: { width: 540, height: 960, channels: 3 } }).png().toFile(busyFile);
    const busy = await measureContrast(busyFile, { ratio: "9:16", position: "middle" });
    expect(dark.scrim).toBe(0.4);
    expect(white.scrim).toBeGreaterThanOrEqual(0.75);
    expect(busy.scrim).toBeGreaterThan(dark.scrim);
    expect(scrimFor(1, 1)).toBe(0.85);
    expect(scrimGradient(overlayLayout({ ratio: "9:16", position: "middle" }), "middle", 0.6)).toContain("rgba(0,0,0,0.6)");
  });
});

describe("auto schedule slot", () => {
  const now = Date.parse("2030-01-01T10:00:00Z"); // 15:30 IST
  it("next 08:00 / 13:00 / 19:30 IST slot at least 30 min away", () => {
    expect(nextSlot([], now, "Asia/Kolkata")).toBe("2030-01-01T14:00:00Z"); // 19:30 IST
    expect(nextSlot([], Date.parse("2030-01-01T13:40:00Z"), "Asia/Kolkata")).toBe("2030-01-02T02:30:00Z"); // next 08:00
    expect(nextSlot([], Date.parse("2030-01-01T05:00:00Z"), "Asia/Kolkata")).toBe("2030-01-01T07:30:00Z"); // 13:00
  });
  it("the slot after the latest future schedule", () => {
    expect(nextSlot(["2029-12-31T12:30:00Z", "2030-01-03T02:30:00Z"], now, "Asia/Kolkata")).toBe("2030-01-03T07:30:00Z");
    expect(nextSlot(["2030-01-03T14:00:00Z"], now, "Asia/Kolkata")).toBe("2030-01-04T02:30:00Z");
  });
});

describe("studio jobs", () => {
  const meta = { title: "gen", description: "gen d", tags: ["x"], thumbnailHeadline: "h", visualDirection: "v" };

  async function run(poster: boolean, thumbnail: boolean) {
    const dir = tmp("stj-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir, CAPTIONS: "false" } as NodeJS.ProcessEnv), logger);
    const calls: string[] = [];
    (orch as unknown as { images: unknown }).images = {
      poster: async (_m: unknown, _r: unknown, _s: unknown, out: string) => (calls.push("poster"), await solid(out, 1080, 1920, { r: 1, g: 2, b: 3 }), { path: out, credit: "Commons credit" }),
      thumbnail: async (_m: unknown, _r: unknown, _s: unknown, _p: unknown, _b: unknown, out: string) => (calls.push("thumbnail"), await solid(out, 1080, 1920, { r: 1, g: 2, b: 3 }), out),
    };
    const posterFile = poster ? await solid(path.join(dir, "mine-p.png"), 900, 1600, { r: 240, g: 240, b: 240 }) : undefined;
    const thumbnailFile = thumbnail ? await solid(path.join(dir, "mine-t.webp"), 900, 1600, { r: 240, g: 0, b: 0 }) : undefined;
    const [job] = await orch.enqueue({ urls: ["https://youtube.com/shorts/aaaaaaaaaaa"], studio: { options: { request: "r1abcdef", title: "Mine" }, posterFile, thumbnailFile } });
    const audioPath = path.join(dir, "a.mp3");
    fs.writeFileSync(audioPath, Buffer.alloc(5000));
    orch.store.setState(job!.id, "audio_ready", { source: { videoId: "aaaaaaaaaaa", url: "u", title: "t", description: "", tags: [] }, metadata: meta, assets: { audioPath } });
    const next = await (orch as unknown as { step(j: unknown, l: unknown): Promise<import("../src/jobStore.js").StoredJob> }).step(orch.store.get(job!.id), logger);
    return { next, calls };
  }

  it.each([
    [true, true, []],
    [true, false, ["thumbnail"]],
    [false, true, ["poster"]],
    [false, false, ["poster", "thumbnail"]],
  ])("poster uploaded=%s thumbnail uploaded=%s generates only the missing ones", async (p, t, expected) => {
    const { next, calls } = await run(p, t);
    expect(calls).toEqual(expected);
    expect(next.state).toBe("assets_generated");
    expect(next.metadata?.title).toBe("Mine");
    expect(next.metadata?.description.includes("Commons credit")).toBe(!p);
    expect(await size(next.assets.posterPath!)).toEqual([1080, 1920]);
    expect(fs.existsSync(next.assets.thumbnailPath!)).toBe(true);
  });

  it("a new studio request rebuilds an existing (not uploaded) job; an uploaded one is left alone", async () => {
    const dir = tmp("stk-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const [job] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9" });
    const work = path.join(dir, job!.id);
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, "poster.jpg"), "x");
    fs.writeFileSync(path.join(work, "video.mp4"), "x");
    orch.store.setState(job!.id, "rendered", { source: { videoId: "aaaaaaaaaaa", url: "u", title: "t", description: "", tags: [] }, metadata: meta });
    const posterFile = await solid(path.join(dir, "mine.jpg"), 10, 10, { r: 0, g: 0, b: 0 });
    const [again] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9", studio: { options: { request: "r2abcdef" }, posterFile } });
    expect(again!.state).toBe("audio_ready");
    expect(again!.metadata).toBeUndefined();
    expect(fs.existsSync(path.join(work, "poster.jpg"))).toBe(false);
    expect(fs.existsSync(path.join(work, "video.mp4"))).toBe(false);
    expect(fs.existsSync(path.join(work, "user-poster.jpg"))).toBe(true);
    expect(again!.options.studio).toMatchObject({ request: "r2abcdef", userPoster: true, userThumbnail: false });
    // Same-title uploads made before this request must not be reused for the retitled job.
    expect(Date.parse(again!.options.studio!.appliedAt!)).toBeGreaterThan(Date.parse(job!.createdAt) - 1);

    orch.store.setState(job!.id, "scheduled", { youtubeVideoId: "vid" });
    const [kept] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9", studio: { options: { request: "r3abcdef" } } });
    expect(kept!.state).toBe("scheduled");
    expect(kept!.options.studio?.request).toBe("r2abcdef");
  });
});

describe("auto slots for a batch", () => {
  it("rejects an unknown time zone", async () => {
    const { nextSlot } = await import("../src/lib/time.js");
    expect(() => nextSlot([], Date.now(), "Mars/Base")).toThrow(/time zone/);
  });
  it("gives each new video its own next free slot", async () => {
    const dir = tmp("sts-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const jobs = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa", "https://youtu.be/bbbbbbbbbbb"], ratio: "16:9", schedule: "auto" });
    const [a, b] = jobs.map((j) => Date.parse(j.publishAt!));
    expect(a).toBeGreaterThan(Date.now());
    expect(b).toBeGreaterThan(a!);
    const [again] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9", schedule: "auto" });
    expect(again!.publishAt).toBe(jobs[0]!.publishAt);
    orch.store.update(jobs[0]!.id, { publishAt: "2000-01-01T08:00:00Z" });
    const [moved] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9", schedule: "auto" });
    expect(Date.parse(moved!.publishAt!)).toBeGreaterThan(b!);
  });
  it("a video already published immediately takes no slot", async () => {
    const dir = tmp("sts-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const [old] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9" });
    orch.store.setState(old!.id, "published", { youtubeVideoId: "vid" });
    const [first] = await orch.enqueue({ urls: ["https://youtu.be/bbbbbbbbbbb"], ratio: "16:9", schedule: "auto" });
    const dir2 = tmp("sts-");
    const fresh = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir2, WORK_DIR: dir2 } as NodeJS.ProcessEnv), logger);
    const [ref] = await fresh.enqueue({ urls: ["https://youtu.be/bbbbbbbbbbb"], ratio: "16:9", schedule: "auto" });
    const [pub, next] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa", "https://youtu.be/ccccccccccc"], ratio: "16:9", schedule: "auto" });
    expect(first!.publishAt).toBe(ref!.publishAt);
    expect(pub!.publishAt).toBeUndefined();
    const { nextSlot } = await import("../src/lib/time.js");
    expect(next!.publishAt).toBe(nextSlot([first!.publishAt!], Date.now(), "Asia/Kolkata"));
  });
});

describe("studio result on the public branch", () => {
  it("hides links and titles of uploads that are not public", async () => {
    const { rows } = createRequire(import.meta.url)("../scripts/studio-result.cjs") as { rows: (j: unknown[]) => Array<Record<string, unknown>> };
    const base = { state: "published", ratio: "9:16", metadata: { title: "T" }, youtubeUrl: "https://youtu.be/x" };
    const [pub, unl, sched, past] = rows([
      { ...base, options: { studio: { privacy: "public" } } },
      { ...base, options: { studio: { privacy: "unlisted" } } },
      { ...base, state: "scheduled", publishAt: "2999-01-01T00:00:00Z" },
      { ...base, publishAt: "2000-01-01T00:00:00Z", options: { studio: { privacy: "private" } } },
    ]);
    expect(pub).toMatchObject({ youtubeUrl: "https://youtu.be/x", title: "T" });
    expect(unl!.youtubeUrl).toBeUndefined();
    expect(unl!.title).toBeUndefined();
    expect(unl!.onYoutube).toBe(true);
    expect(sched!.youtubeUrl).toBeUndefined();
    expect(past!.youtubeUrl).toBe("https://youtu.be/x");
  });
});
