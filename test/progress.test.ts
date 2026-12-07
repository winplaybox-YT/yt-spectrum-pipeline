import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { reportProgress } from "../src/progress.js";

const { shouldPush } = createRequire(import.meta.url)("../scripts/studio-progress.cjs");

describe("progress", () => {
  afterEach(() => delete process.env.PROGRESS_FILE);

  it("writes the phase to $PROGRESS_FILE, clamped, and skips identical repeats", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prog-")), "p.json");
    reportProgress("render", 12);
    expect(fs.existsSync(file)).toBe(false);
    process.env.PROGRESS_FILE = file;
    reportProgress("render", 140.4, "10/20 frames");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({ phase: "render", pct: 100, detail: "10/20 frames" });
    reportProgress("upload", Number.NaN);
    const p = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(p.phase).toBe("upload");
    expect(p.pct).toBeUndefined();
  });

  it("pusher throttles: phase changes always, % moves after 10 s, detail-only after 30 s", () => {
    const a = { phase: "render", pct: 10 };
    expect(shouldPush(null, a, 0, 0)).toBe(true);
    expect(shouldPush(a, { phase: "upload", pct: 0 }, 1000, 1500)).toBe(true);
    expect(shouldPush(a, { phase: "render", pct: 30 }, 0, 5_000)).toBe(false);
    expect(shouldPush(a, { phase: "render", pct: 30 }, 0, 11_000)).toBe(true);
    expect(shouldPush(a, { phase: "render", pct: 14 }, 0, 11_000)).toBe(false);
    expect(shouldPush(a, { phase: "render", pct: 14, detail: "x" }, 0, 31_000)).toBe(true);
    expect(shouldPush(a, null, 0, 99_000)).toBe(false);
  });
});
