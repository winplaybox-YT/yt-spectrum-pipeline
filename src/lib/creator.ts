import { fetchWithTimeout, jsonOrThrow } from "./http.js";

/**
 * Runs started from creator.winplaybox.in (Song to Short Studio) call the Creator API with this run's GitHub OIDC token.
 * AI text goes through Creator so the workspace's saved AI keys are tried in order there (keys never reach the runner).
 */
const AUDIENCE = "creator-api";
let cached: { token: string; exp: number } | undefined;

export function creatorRequest(): string | undefined {
  const id = process.env.CREATOR_REQUEST;
  return id && /^[0-9a-f-]{36}$/.test(id) && process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ? id : undefined;
}

export function creatorApi(): string {
  return (process.env.CREATOR_API_URL || "https://creator-api.winplaybox.in").replace(/\/$/, "");
}

export async function oidcToken(): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const auth = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !auth) throw new Error("GitHub OIDC is not available (workflow needs permissions: id-token: write)");
  const res = await fetchWithTimeout(`${url}&audience=${AUDIENCE}`, { headers: { Authorization: `Bearer ${auth}` }, timeoutMs: 15_000 });
  const { value } = await jsonOrThrow<{ value: string }>(res, "GitHub OIDC token");
  const exp = Number(JSON.parse(Buffer.from(value.split(".")[1] ?? "", "base64url").toString("utf8")).exp) * 1000;
  cached = { token: value, exp: Number.isFinite(exp) ? exp : Date.now() + 300_000 };
  return value;
}

/** One completion with the Creator workspace's AI keys (in their saved order). Throws when none works. */
export async function creatorComplete(system: string, prompt: string): Promise<string> {
  const id = creatorRequest();
  if (!id) throw new Error("Not a Creator run");
  const res = await fetchWithTimeout(`${creatorApi()}/v1/spectrum-runner/requests/${id}/ai`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await oidcToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ system, prompt: prompt.slice(0, 30_000) }),
    timeoutMs: 120_000,
  });
  const body = await jsonOrThrow<{ content?: string }>(res, "Creator AI keys");
  if (!body.content?.trim()) throw new Error("Creator AI keys returned no text");
  return body.content;
}
