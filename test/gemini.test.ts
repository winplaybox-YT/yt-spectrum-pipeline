import { afterEach, describe, expect, it, vi } from "vitest";
import { geminiGenerate, pickModels } from "../src/lib/gemini.js";

const m = (name: string, methods = ["generateContent"]) => ({ name: `models/${name}`, supportedGenerationMethods: methods });

describe("pickModels", () => {
  const list = [
    m("gemini-2.5-flash"),
    m("gemini-3.8-flash"),
    m("gemini-3.8-flash-preview-tts"),
    m("gemini-2.5-flash-image"),
    m("gemini-3.8-pro"),
    m("gemini-3.8-flash-lite"),
    m("text-embedding-004", ["embedContent"]),
  ];
  it("lists newest text flash models first, without tts/image/pro", () => {
    expect(pickModels(list, "text")).toEqual(["gemini-3.8-flash", "gemini-3.8-flash-lite", "gemini-2.5-flash"]);
  });
  it("lists image models for kind=image", () => {
    expect(pickModels(list, "image")).toEqual(["gemini-2.5-flash-image"]);
  });
});

describe("geminiGenerate", () => {
  afterEach(() => vi.unstubAllGlobals());
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("falls back to another model when the primary is overloaded", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url.includes("/models?")) return json(200, { models: [m("gemini-3.8-flash"), m("gemini-3.8-flash-lite")] });
      if (url.includes("gemini-3.8-flash:")) return json(503, { error: { message: "high demand", status: "UNAVAILABLE" } });
      return json(200, { ok: true });
    });
    const out = await geminiGenerate<{ ok: boolean }>({ key: "k1", primary: "gemini-3.8-flash", kind: "text", body: {}, what: "t", timeoutMs: 1000 });
    expect(out.ok).toBe(true);
    expect(calls.at(-1)).toContain("gemini-3.8-flash-lite:generateContent");
  });

  it("does not fall back on a bad request", async () => {
    vi.stubGlobal("fetch", async () => json(400, { error: { message: "bad", status: "INVALID_ARGUMENT" } }));
    await expect(
      geminiGenerate({ key: "k2", primary: "gemini-3.8-flash", kind: "text", body: {}, what: "t", timeoutMs: 1000 }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("geminiGenerate discovery", () => {
  afterEach(() => vi.unstubAllGlobals());
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("retries model discovery after a failed ListModels", async () => {
    let listCalls = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/models?")) {
        listCalls++;
        return listCalls === 1 ? json(500, { error: { message: "boom" } }) : json(200, { models: [m("gemini-3.8-flash-lite")] });
      }
      if (url.includes("gemini-3.8-flash:")) return json(503, { error: { message: "high demand" } });
      return json(200, { ok: true });
    });
    const opts = { key: "k3", primary: "gemini-3.8-flash", kind: "text" as const, body: {}, what: "t", timeoutMs: 1000 };
    await expect(geminiGenerate(opts)).rejects.toMatchObject({ status: 503 });
    await expect(geminiGenerate<{ ok: boolean }>(opts)).resolves.toEqual({ ok: true });
  });
});

describe("geminiGenerate errors", () => {
  afterEach(() => vi.unstubAllGlobals());
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("keeps the transient primary error when fallbacks are missing", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/models?")) return json(200, { models: [m("gemini-3.8-flash-lite")] });
      if (url.includes("gemini-3.8-flash:")) return json(503, { error: { message: "high demand" } });
      return json(404, { error: { message: "not found" } });
    });
    await expect(
      geminiGenerate({ key: "k4", primary: "gemini-3.8-flash", kind: "text", body: {}, what: "t", timeoutMs: 1000 }),
    ).rejects.toMatchObject({ status: 503 });
  });
});
