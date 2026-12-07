import { fetchWithTimeout, jsonOrThrow } from "./http.js";
import { HttpError, isRetryable } from "./retry.js";

const API = "https://generativelanguage.googleapis.com/v1beta";

export type ModelKind = "text" | "image";

interface ListedModel {
  name?: string;
  supportedGenerationMethods?: string[];
}

/** Picks generateContent models of the given kind from a ListModels response, newest first. */
export function pickModels(models: ListedModel[], kind: ModelKind): string[] {
  const skip = /tts|audio|live|embed|vision|thinking|robotics|computer|gemma|aqa|learnlm|nano/i;
  const ver = (n: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
  return models
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => (m.name ?? "").replace(/^models\//, ""))
    .filter((n) => n.startsWith("gemini-") && /flash/.test(n) && !skip.test(n))
    .filter((n) => (kind === "image" ? /image/.test(n) : !/image/.test(n)))
    .sort((a, b) => ver(b) - ver(a) || Number(/preview|exp/.test(a)) - Number(/preview|exp/.test(b)) || a.length - b.length);
}

/** Errors that mean "this model can't serve us right now" — another model may. */
const switchable = (err: unknown) =>
  err instanceof HttpError && (err.status === 404 || err.status === 429 || err.status >= 500);

const discovered = new Map<string, Promise<string[]>>();

async function listModels(key: string, kind: ModelKind): Promise<string[]> {
  const cacheKey = `${kind}:${key.slice(-6)}`;
  let p = discovered.get(cacheKey);
  if (!p) {
    p = fetchWithTimeout(`${API}/models?pageSize=1000`, { headers: { "x-goog-api-key": key }, timeoutMs: 30_000 })
      .then((r) => jsonOrThrow<{ models?: ListedModel[] }>(r, "Gemini ListModels"))
      .then((b) => pickModels(b.models ?? [], kind))
      .catch(() => {
        discovered.delete(cacheKey);
        return [];
      });
    discovered.set(cacheKey, p);
  }
  return p;
}

/**
 * POST :generateContent to `primary`; when that model is missing, rate-limited or
 * overloaded, try the other models of the same kind this key can use.
 */
export async function geminiGenerate<T>(opts: {
  key: string;
  primary: string;
  kind: ModelKind;
  body: unknown;
  what: string;
  timeoutMs: number;
  maxFallbacks?: number;
  onFallback?: (from: string, to: string, err: unknown) => void;
}): Promise<T> {
  const call = async (model: string) => {
    const res = await fetchWithTimeout(`${API}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": opts.key },
      body: JSON.stringify(opts.body),
      timeoutMs: opts.timeoutMs,
    });
    return jsonOrThrow<T>(res, `${opts.what} (${model})`);
  };
  try {
    return await call(opts.primary);
  } catch (err) {
    if (!switchable(err)) throw err;
    const others = (await listModels(opts.key, opts.kind)).filter((m) => m !== opts.primary).slice(0, opts.maxFallbacks ?? 3);
    const errors = [err];
    let from = opts.primary;
    for (const model of others) {
      opts.onFallback?.(from, model, errors.at(-1));
      try {
        return await call(model);
      } catch (e) {
        if (!switchable(e)) throw e;
        errors.push(e);
        from = model;
      }
    }
    // Surface a transient error if any model had one, so the stage retry still runs.
    throw errors.find(isRetryable) ?? err;
  }
}
