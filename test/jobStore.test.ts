import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JobStore } from "../src/jobStore.js";

describe("JobStore", () => {
  it("is idempotent per video + ratio", () => {
    const s = new JobStore(fs.mkdtempSync(path.join(os.tmpdir(), "jobs-")));
    const a = s.createOrGet({ videoId: "dQw4w9WgXcQ", sourceUrl: "u", ratio: "16:9", options: { upload: true } });
    const b = s.createOrGet({ videoId: "dQw4w9WgXcQ", sourceUrl: "u", ratio: "16:9", options: { upload: true } });
    const c = s.createOrGet({ videoId: "dQw4w9WgXcQ", sourceUrl: "u", ratio: "9:16", options: { upload: true } });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.job.id).toBe(a.job.id);
    expect(c.job.id).not.toBe(a.job.id);
    s.setState(a.job.id, "audio_ready");
    expect(s.get(a.job.id)?.state).toBe("audio_ready");
    expect(s.list()).toHaveLength(2);
  });
});
