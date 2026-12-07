import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { logger } from "../src/logger.js";
import { PipelineOrchestrator } from "../src/pipelineOrchestrator.js";

describe("enqueue", () => {
  it("limit caps new jobs, so a re-run continues with the next videos and retries failed ones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enq-"));
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const urls = ["https://youtu.be/aaaaaaaaaaa", "https://youtu.be/bbbbbbbbbbb", "https://youtu.be/ccccccccccc"];
    const first = await orch.enqueue({ urls, ratio: "16:9", limit: 2, schedule: "2030-01-01 10:00", interval: "4h" });
    expect(first).toHaveLength(2);
    expect(first.map((j) => j.publishAt)).toEqual(["2030-01-01T04:30:00Z", "2030-01-01T08:30:00Z"]);
    orch.store.setState(first[0]!.id, "failed", { failedStage: "pending", lastError: "x" });
    const second = await orch.enqueue({ urls, ratio: "16:9", limit: 2, schedule: "2030-01-02 10:00" });
    expect(second).toHaveLength(3);
    expect(second[0]!.state).toBe("pending");
    expect(second[2]!.publishAt).toBe("2030-01-02T04:30:00Z");
  });
});

describe("job record without its work files", () => {
  it("restarts from pending (cache evicted) instead of failing, keeping the metadata", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const [job] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9" });
    const metadata = { title: "t", description: "d", tags: [], thumbnailHeadline: "h", visualDirection: "v" };
    for (const state of ["audio_ready", "assets_generated", "rendered"] as const) {
      orch.store.setState(job!.id, state, { metadata, assets: { audioPath: "/gone.mp3", posterPath: "/gone.jpg", videoPath: "/gone.mp4" } });
      const next = await (orch as unknown as { step(j: unknown, l: unknown): Promise<{ state: string; metadata: unknown }> }).step(orch.store.get(job!.id), logger);
      expect(next.state).toBe("pending");
      expect(next.metadata).toEqual(metadata);
    }
  });

  it("keeps an upload YouTube already has instead of rebuilding it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const [job] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9" });
    const o = orch as unknown as { step(j: unknown, l: unknown): Promise<{ state: string; youtubeUrl?: string; youtubeVideoId?: string }>; publisher: unknown };
    o.publisher = { exists: async (id: string) => id === "vid123" };
    orch.store.setState(job!.id, "rendered", { youtubeVideoId: "vid123" });
    const next = await o.step(orch.store.get(job!.id), logger);
    expect(next.state).toBe("uploaded");
    expect(next.youtubeUrl).toBe("https://youtu.be/vid123");
    orch.store.setState(job!.id, "rendered", { youtubeVideoId: "deleted" });
    const gone = await o.step(orch.store.get(job!.id), logger);
    expect(gone.state).toBe("pending");
    expect(gone.youtubeVideoId).toBeUndefined();
  });

  it("a small local audio file still moves on from audio_ready", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const [job] = await orch.enqueue({ urls: ["https://youtu.be/aaaaaaaaaaa"], ratio: "16:9" });
    const audioPath = path.join(dir, "tiny.mp3");
    fs.writeFileSync(audioPath, Buffer.alloc(500));
    const source = { videoId: "aaaaaaaaaaa", url: "https://youtu.be/aaaaaaaaaaa", title: "t", description: "", tags: [] };
    orch.store.setState(job!.id, "audio_ready", { source, assets: { audioPath } });
    const o = orch as unknown as { step(j: unknown, l: unknown): Promise<{ state: string }>; meta: { generate(): Promise<never> } };
    o.meta.generate = () => Promise.reject(new Error("reached metadata"));
    await expect(o.step(orch.store.get(job!.id), logger)).rejects.toThrow("reached metadata");
  });
});
