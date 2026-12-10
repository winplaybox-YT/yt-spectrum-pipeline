import "dotenv/config";
import path from "node:path";
import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? undefined : ["1", "true", "yes", "on"].includes(v.toLowerCase())));
const int = (d: number) => z.coerce.number().int().default(d);
const str = z.string().trim().optional().transform((v) => (v ? v : undefined));

const schema = z.object({
  // OVD (ovd.winplaybox.in) API. X-API-Key = the backend's AUTOMATION_API_KEY or an ovd_st_ service token
  // with scopes media:resolve + media:download.
  OVD_BASE_URL: z.string().url().default("https://api.winplaybox.in"),
  OVD_API_KEY: str,
  OVD_POLL_INTERVAL_MS: int(3000),
  OVD_JOB_TIMEOUT_MS: int(20 * 60_000),
  OVD_REQUEST_TIMEOUT_MS: int(90_000),
  // Alternative: the OVD download worker (anydownloader pc-worker, e.g. https://worker.winplaybox.in).
  // Used when OVD_API_KEY is unset: POST /extract (metadata) + POST /download {kind:"audio"} with X-Worker-Key.
  OVD_WORKER_URL: str,
  OVD_WORKER_KEY: str,

  // YouTube source reading (channel listing, tags). Falls back to the OAuth credentials below when unset.
  YOUTUBE_API_KEY: str,

  // YouTube upload (OAuth 2.0). Either the three plain values, or the JSON blobs the Remotion repo already uses.
  YT_CLIENT_ID: str,
  YT_CLIENT_SECRET: str,
  YT_REFRESH_TOKEN: str,
  YT_CLIENT_SECRET_JSON: str,
  YT_TOKEN_JSON: str,
  YT_OAUTH_REDIRECT_PORT: int(53682),
  YT_CATEGORY_ID: z.string().default("22"),
  YT_IMMEDIATE_PRIVACY: z.enum(["public", "unlisted", "private"]).default("public"),
  YT_MADE_FOR_KIDS: bool.default("false"),
  YT_NOTIFY_SUBSCRIBERS: bool.default("true"),
  YT_PAST_SCHEDULE_MODE: z.enum(["reschedule", "immediate"]).default("reschedule"),
  YT_RECOVERY_INTERVAL_MS: int(15 * 60_000),
  MAX_UPLOADS_PER_DAY: int(6),

  // Text generation
  LLM_PROVIDER: z.enum(["gemini", "openai", "template"]).default("gemini"),
  GEMINI_API_KEY: str,
  GEMINI_TEXT_MODEL: z.string().default("gemini-3.8-flash"),
  OPENAI_API_KEY: str,
  OPENAI_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  OPENAI_TEXT_MODEL: z.string().default("gpt-4o-mini"),

  // Image generation
  IMAGE_PROVIDER: z.enum(["gemini", "openai", "commons", "procedural"]).default("commons"),
  GEMINI_IMAGE_MODEL: z.string().default("gemini-2.5-flash-image"),
  /** When Gemini image quota (HTTP 429) is exhausted on every model, render procedural art instead of failing. */
  IMAGE_QUOTA_FALLBACK: bool.default("true"),
  OPENAI_IMAGE_MODEL: z.string().default("gpt-image-1"),

  // Channel context used by the metadata prompt
  CHANNEL_NAME: str,
  CHANNEL_CONTEXT: str,
  CONTENT_LANGUAGE: z.string().default("en"),
  CTA_TEXT: str,
  CTA_LINKS: str,

  // Remotion
  REMOTION_CONCURRENCY: z.string().optional(),
  REMOTION_CRF: int(20),
  REMOTION_TIMEOUT_MS: int(120_000),
  SPECTRUM_SAMPLE_RATE: int(22050),

  // Lyrics captions (faster-whisper word timings; needs `pip install faster-whisper`)
  CAPTIONS: bool.default("true"),
  WHISPER_MODEL: z.string().default("small"),
  WHISPER_LANGUAGE: str,
  PYTHON: z.string().default("python3"),
  // Cut a plain-background deity painting out with rembg for a haloed poster (`pip install "rembg[cpu]"`)
  POSTER_CUTOUT: bool.default("true"),

  // Runtime
  WORK_DIR: z.string().default("./work"),
  DATA_DIR: z.string().default("./data"),
  KEEP_ARTIFACTS: bool.default("false"),
  DEFAULT_TIMEZONE: z.string().default("Asia/Kolkata"),
  PIPELINE_CONCURRENCY: int(1),
  STAGE_MAX_RETRIES: int(5),
  LOG_LEVEL: z.string().default("info"),

  // HTTP API / webhook
  SERVER_PORT: int(8787),
  API_TOKEN: str,
  WEBHOOK_SECRET: str,
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  const c = parsed.data;
  return { ...c, WORK_DIR: path.resolve(c.WORK_DIR), DATA_DIR: path.resolve(c.DATA_DIR) };
}

let cached: Config | undefined;
export function config(): Config {
  cached ??= loadConfig();
  return cached;
}
