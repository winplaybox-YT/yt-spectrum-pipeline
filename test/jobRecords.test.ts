import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

type Rec = Record<string, unknown>;
const { slim, mergeIntoLocal, mergeQuota, sync } = (await import(path.resolve("scripts/job-records.mjs"))) as {
  slim(j: Rec): Rec;
  mergeIntoLocal(c: Rec | undefined, b: Rec): Rec;
  mergeQuota(a: Rec, b: Rec): Rec;
  sync(mode: string, from: string, to: string): number;
};

const full = { id: "aaaaaaaaaaaaaaaa", state: "scheduled", youtubeVideoId: "v", metadata: { title: "secret" }, source: { title: "s" }, assets: { videoPath: "/x" }, attempts: [{ error: "e" }], options: { upload: true, audioFile: "/a" }, updatedAt: "2026-01-02" };

describe("job records on the public state branch", () => {
  it("drop generated copy, source metadata, errors and paths", () => {
    expect(slim(full)).toEqual({ id: "aaaaaaaaaaaaaaaa", state: "scheduled", youtubeVideoId: "v", assets: {}, attempts: [], options: { upload: true }, updatedAt: "2026-01-02" });
  });

  it("never overwrite a newer local record; a newer branch record keeps local-only fields", () => {
    const branch = slim({ ...full, state: "rendered", deferredUntil: undefined, updatedAt: "2026-01-01" });
    expect(mergeIntoLocal(full, branch)).toBe(full);
    const local = { ...full, state: "rendered", deferredUntil: "x", updatedAt: "2026-01-01" };
    const merged = mergeIntoLocal(local, slim(full));
    expect(merged).toMatchObject({ state: "scheduled", metadata: { title: "secret" }, assets: { videoPath: "/x" } });
    expect(merged).not.toHaveProperty("deferredUntil");
  });

  it("keep the higher upload count per day", () => expect(mergeQuota({ d1: 3 }, { d1: 1, d2: 2 })).toEqual({ d1: 3, d2: 2 }));

  it("sync saves slim records and loads them back", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
    const data = path.join(tmp, "data"), branch = path.join(tmp, "branch"), fresh = path.join(tmp, "fresh");
    fs.mkdirSync(path.join(data, "jobs"), { recursive: true });
    fs.writeFileSync(path.join(data, "jobs", "aaaaaaaaaaaaaaaa.json"), JSON.stringify(full));
    fs.writeFileSync(path.join(data, "youtube-token.json"), "{}");
    expect(sync("save", data, branch)).toBe(1);
    expect(fs.readdirSync(branch)).toEqual(["jobs"]);
    expect(sync("load", branch, fresh)).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(fresh, "jobs", "aaaaaaaaaaaaaaaa.json"), "utf8"))).toEqual(slim(full));
  });
});
