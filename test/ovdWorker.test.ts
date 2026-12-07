import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { logger } from "../src/logger.js";
import { OvdClient } from "../src/ovdClient.js";

afterEach(() => vi.unstubAllGlobals());

describe("OvdClient worker mode", () => {
  it("extracts metadata and downloads the mp3 through the worker", async () => {
    const cfg = loadConfig({ OVD_WORKER_URL: "https://worker.test/", OVD_WORKER_KEY: "k" } as NodeJS.ProcessEnv);
    const calls: Array<{ url: string; body?: unknown; key?: string }> = [];
    let busy = true;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined, key: headers["X-Worker-Key"] });
      if (url.endsWith("/extract")) return Response.json({ ok: true, id: "abc", title: "T", description: "D", duration: 61 });
      if (url.endsWith("/download")) {
        if (busy) { busy = false; return Response.json({ ok: false, error: "busy" }, { status: 429 }); }
        return Response.json({ ok: true, url: "https://worker.test/download-files/x.mp3?sig=1" });
      }
      return new Response(new Uint8Array(4096));
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const ovd = new OvdClient(cfg, logger);
    expect(ovd.usesWorker).toBe(true);
    const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ovdw-")), "a.mp3");
    const p = ovd.extractMp3("https://youtu.be/dQw4w9WgXcQ", dest, "key");
    await vi.runAllTimersAsync();
    const { resolved, bytes } = await p;
    vi.useRealTimers();
    expect(bytes).toBe(4096);
    expect(resolved.title).toBe("T");
    expect(calls.filter((c) => c.url.endsWith("/download"))).toHaveLength(2);
    expect(calls.find((c) => c.url.endsWith("/download"))?.body).toMatchObject({ kind: "audio" });
    expect(calls.every((c) => c.url.includes("download-files") || c.key === "k")).toBe(true);
  });

  it("prefers the API key when both are set", () => {
    const cfg = loadConfig({ OVD_API_KEY: "a", OVD_WORKER_URL: "https://w.test", OVD_WORKER_KEY: "k" } as NodeJS.ProcessEnv);
    expect(new OvdClient(cfg, logger).usesWorker).toBe(false);
  });
});
