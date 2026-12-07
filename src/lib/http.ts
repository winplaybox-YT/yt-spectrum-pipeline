import { HttpError } from "./retry.js";

export async function fetchWithTimeout(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 60_000, ...rest } = init;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(new Error(`Request timed out after ${timeoutMs} ms: ${url}`)), timeoutMs);
  try {
    return await fetch(url, { ...rest, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function jsonOrThrow<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(`${what}: non-JSON response (HTTP ${res.status})`, res.status, text.slice(0, 500));
  }
  if (!res.ok) {
    const b = body as { error?: string | { message?: string; status?: string }; message?: string };
    const msg = (b?.error && typeof b.error === "object" ? (b.error.message ?? b.error.status) : b?.error || undefined) ?? b?.message ?? text.slice(0, 200);
    throw new HttpError(`${what}: HTTP ${res.status} ${msg}`, res.status, text.slice(0, 500));
  }
  return body as T;
}
