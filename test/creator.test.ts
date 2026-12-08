import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { creatorComplete, creatorRequest } from "../src/lib/creator.js";

const creator = createRequire(import.meta.url)("../scripts/creator.cjs");
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`;
type Call = { url: string; init: RequestInit };

describe("Creator bridge", () => {
  let calls: Call[];
  let replies: Array<(c: Call) => Response>;
  beforeEach(() => {
    calls = [];
    replies = [];
    process.env.ACTIONS_ID_TOKEN_REQUEST_URL = "https://oidc.example/token?x=1";
    process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "runner";
    process.env.CREATOR_API_URL = "https://creator.example/";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const c = { url: String(url), init };
        if (c.url.startsWith("https://oidc.example")) return Response.json({ value: jwt(Date.now() / 1000 + 600) });
        calls.push(c);
        const next = replies.shift();
        return next ? next(c) : Response.json({});
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "CREATOR_API_URL", "CREATOR_REQUEST", "RUN_JOBS_FILE", "DATA_DIR"])
      delete process.env[k];
  });

  it("is only a Creator run with a request id and an OIDC endpoint", () => {
    expect(creatorRequest()).toBeUndefined();
    process.env.CREATOR_REQUEST = "not-an-id";
    expect(creatorRequest()).toBeUndefined();
    process.env.CREATOR_REQUEST = ID;
    expect(creatorRequest()).toBe(ID);
    delete process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    expect(creatorRequest()).toBeUndefined();
  });

  it("metadata AI goes through the Creator API with the OIDC token (no AI key on the runner)", async () => {
    process.env.CREATOR_REQUEST = ID;
    replies.push(() => Response.json({ content: '{"title":"t"}' }));
    expect(await creatorComplete("sys", "prompt")).toBe('{"title":"t"}');
    expect(calls[0]!.url).toBe(`https://creator.example/v1/spectrum-runner/requests/${ID}/ai`);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toMatch(/^Bearer x\./);
    replies.push(() => Response.json({ error: "no keys" }, { status: 503 }));
    await expect(creatorComplete("sys", "prompt")).rejects.toThrow();
  });

  it("fetch writes request.json and only the poster/thumbnail images", async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cr-")), "creator");
    replies.push(() => Response.json({ request: { url: "u", ratio: "9:16" }, files: ["poster.png", "../evil.png"] }));
    replies.push(() => new Response(Buffer.from("PNG")));
    await creator.fetchRequest(ID, dir);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "request.json"), "utf8"))).toEqual({ url: "u", ratio: "9:16" });
    expect(fs.readFileSync(path.join(dir, "poster.png"), "utf8")).toBe("PNG");
    expect(calls).toHaveLength(2);
  });

  it("result sends the video in offset chunks, then the metadata and thumbnail", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cr-"));
    fs.mkdirSync(path.join(root, "jobs"));
    const video = path.join(root, "v.mp4");
    const thumb = path.join(root, "t.jpg");
    fs.writeFileSync(video, Buffer.alloc(1000, 1));
    fs.writeFileSync(thumb, "JPG");
    const job = { id: "j1", ratio: "9:16", state: "rendered", metadata: { title: "T" }, assets: { videoPath: video, thumbnailPath: thumb } };
    fs.writeFileSync(path.join(root, "jobs", "j1.json"), JSON.stringify(job));
    fs.writeFileSync(path.join(root, "run.json"), JSON.stringify(["j1"]));
    Object.assign(process.env, { DATA_DIR: root, RUN_JOBS_FILE: path.join(root, "run.json") });
    replies.push(() => Response.json({ size: 1000 }));
    replies.push(() => Response.json({ status: "uploading" }));
    await creator.result(ID, "success");
    expect(calls[0]!.url).toBe(`https://creator.example/v1/spectrum-runner/requests/${ID}/video?offset=0`);
    expect(calls[0]!.init.method).toBe("PUT");
    const form = calls[1]!.init.body as FormData;
    expect(form.get("status")).toBe("done");
    expect(form.get("video_size")).toBe("1000");
    expect(JSON.parse(String(form.get("jobs")))[0].metadata.title).toBe("T");
    expect(form.get("thumbnail")).toBeInstanceOf(Blob);
  });

  it("a failed run reports failed without a video", async () => {
    replies.push(() => Response.json({ status: "failed" }));
    await creator.result(ID, "failure");
    expect(calls).toHaveLength(1);
    expect((calls[0]!.init.body as FormData).get("status")).toBe("failed");
  });

  it("does not retry 4xx (e.g. a request bound to another run)", async () => {
    replies.push(() => new Response("bound", { status: 403 }));
    await expect(creator.call("GET", "/x")).rejects.toThrow(/403/);
    expect(calls).toHaveLength(1);
  });
});
