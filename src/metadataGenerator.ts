import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { fetchWithTimeout, jsonOrThrow } from "./lib/http.js";
import { PermanentError } from "./lib/retry.js";
import type { AspectRatio, GeneratedMetadata, SourceMetadata } from "./types.js";

export const LIMITS = { title: 100, description: 5000, tagsTotal: 500, tag: 60, headlineWords: 5 } as const;

const SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    description: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    thumbnailHeadline: { type: "string" },
    visualDirection: { type: "string" },
  },
  required: ["title", "description", "tags", "thumbnailHeadline", "visualDirection"],
} as const;

export function buildPrompt(src: SourceMetadata, ratio: AspectRatio, cfg: Pick<Config, "CHANNEL_NAME" | "CHANNEL_CONTEXT" | "CONTENT_LANGUAGE" | "CTA_TEXT" | "CTA_LINKS">): string {
  const format = ratio === "9:16" ? "YouTube Shorts (vertical, 9:16)" : "standard YouTube video (16:9)";
  return [
    "You are a YouTube growth strategist. Rewrite this video's metadata for maximum click-through and retention.",
    `Format: ${format}. Output language: ${src.language ?? cfg.CONTENT_LANGUAGE} (keep the source's language/script; Hinglish is fine if the source uses it).`,
    cfg.CHANNEL_NAME ? `Channel: ${cfg.CHANNEL_NAME}.` : "",
    cfg.CHANNEL_CONTEXT ? `Channel context: ${cfg.CHANNEL_CONTEXT}` : "",
    "",
    "Rules:",
    `- title: <= ${ratio === "9:16" ? 70 : LIMITS.title} characters, curiosity- or value-driven, front-load the hook, no clickbait lies, no ALL CAPS sentence, do not copy the source title verbatim.${ratio === "9:16" ? " End with #Shorts." : ""}`,
    "- description: first 2 lines are the hook (they show above the fold); then 3-5 short key takeaways as bullet lines;",
    "  add chapter timestamps ONLY if the source description has real timestamps; then a line of 3 relevant hashtags. No links unless provided below. Max 4500 characters.",
    "- tags: 12-20 high-intent search phrases, lowercase, no '#', no commas inside a tag, mix broad and long-tail.",
    "- thumbnailHeadline: 2-5 punchy words that COMPLEMENT the title (do not repeat it), readable at small size.",
    "- visualDirection: one paragraph describing a striking background artwork for this audio (scene, mood, colours, lighting, style).",
    "  It must contain NO text, letters, logos, watermarks, UI or people's faces of real persons.",
    "",
    `Source title: ${src.title}`,
    `Source tags: ${src.tags.join(", ") || "(none)"}`,
    `Source description:\n${src.description.slice(0, 3000) || "(empty)"}`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

const stripAngle = (s: string) => s.replace(/[<>]/g, "");

function clampChars(s: string, max: number): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  const cut = chars.slice(0, max).join("");
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trim();
}

/** YouTube limits descriptions to 5000 UTF-8 bytes (Devanagari is 3 bytes per character). */
export function clampBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s;
  let out = "";
  let bytes = 0;
  for (const ch of s) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > max) break;
    out += ch;
    bytes += b;
  }
  const sp = Math.max(out.lastIndexOf(" "), out.lastIndexOf("\n"));
  return (sp > out.length * 0.6 ? out.slice(0, sp) : out).trim();
}

/** Clean tags for the Data API: <= 500 chars total where a tag with spaces counts its quotes, plus separators. */
export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  let total = 0;
  for (const raw of tags) {
    const t = stripAngle(raw).replace(/^#/, "").replace(/[,"]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
    if (!t || t.length > LIMITS.tag || seen.has(t)) continue;
    const cost = t.length + (t.includes(" ") ? 2 : 0) + (out.length ? 1 : 0);
    if (total + cost > LIMITS.tagsTotal) continue;
    seen.add(t);
    out.push(t);
    total += cost;
  }
  return out;
}

export function normalizeHeadline(h: string, fallback: string): string {
  const words = stripAngle(h).replace(/[#"“”]/g, "").trim().split(/\s+/).filter(Boolean);
  const use = words.length >= 2 ? words : fallback.split(/\s+/).filter(Boolean);
  return use.slice(0, LIMITS.headlineWords).join(" ");
}

export function normalizeMetadata(raw: Partial<GeneratedMetadata>, src: SourceMetadata, ratio: AspectRatio, cfg: Pick<Config, "CTA_TEXT" | "CTA_LINKS">): GeneratedMetadata {
  let title = stripAngle(raw.title ?? "").replace(/\s+/g, " ").trim() || stripAngle(src.title);
  if (ratio === "9:16" && !/#shorts/i.test(title)) title = `${clampChars(title, LIMITS.title - 8)} #Shorts`;
  title = clampChars(title, LIMITS.title);

  let description = stripAngle(raw.description ?? "").trim() || stripAngle(src.description);
  const cta = [cfg.CTA_TEXT, ...(cfg.CTA_LINKS?.split(/[\n,]\s*/).filter(Boolean) ?? [])].filter(Boolean).join("\n");
  if (cta && !description.includes(cta)) description = `${description}\n\n${cta}`;
  if (ratio === "9:16" && !/#shorts/i.test(description)) description = `${description}\n\n#Shorts`;
  description = clampBytes(description, LIMITS.description);

  const tags = normalizeTags([...(raw.tags ?? []), ...(ratio === "9:16" ? ["shorts"] : []), ...src.tags]);
  const thumbnailHeadline = normalizeHeadline(raw.thumbnailHeadline ?? "", title.replace(/#\w+/g, "").split(/\s+/).slice(0, 4).join(" "));
  const visualDirection =
    (raw.visualDirection ?? "").trim() ||
    `Cinematic abstract artwork evoking the mood of "${src.title}", deep gradient colours, soft volumetric light, rich detail, no text.`;
  return { title, description, tags, thumbnailHeadline, visualDirection };
}

export class MetadataGenerator {
  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {}

  async generate(src: SourceMetadata, ratio: AspectRatio): Promise<GeneratedMetadata> {
    const prompt = buildPrompt(src, ratio, this.cfg);
    let raw: Partial<GeneratedMetadata> = {};
    if (this.cfg.LLM_PROVIDER === "gemini") raw = await this.gemini(prompt);
    else if (this.cfg.LLM_PROVIDER === "openai") raw = await this.openai(prompt);
    else this.log.warn("LLM_PROVIDER=template: reusing source metadata without AI rewrite");
    return normalizeMetadata(raw, src, ratio, this.cfg);
  }

  private async gemini(prompt: string): Promise<Partial<GeneratedMetadata>> {
    if (!this.cfg.GEMINI_API_KEY) throw new PermanentError("GEMINI_API_KEY is not set (or use LLM_PROVIDER=openai|template)");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.cfg.GEMINI_TEXT_MODEL)}:generateContent`;
    const res = await fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": this.cfg.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0.8 },
      }),
      timeoutMs: 120_000,
    });
    const body = await jsonOrThrow<{ candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }>(res, "Gemini metadata");
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    return parseJsonLoose(text);
  }

  private async openai(prompt: string): Promise<Partial<GeneratedMetadata>> {
    if (!this.cfg.OPENAI_API_KEY) throw new PermanentError("OPENAI_API_KEY is not set");
    const res = await fetchWithTimeout(`${this.cfg.OPENAI_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.cfg.OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: this.cfg.OPENAI_TEXT_MODEL,
        temperature: 0.8,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `Reply with one JSON object with keys: ${Object.keys(SCHEMA.properties).join(", ")}.` },
          { role: "user", content: prompt },
        ],
      }),
      timeoutMs: 120_000,
    });
    const body = await jsonOrThrow<{ choices?: Array<{ message?: { content?: string } }> }>(res, "OpenAI metadata");
    return parseJsonLoose(body.choices?.[0]?.message?.content ?? "");
  }
}

export function parseJsonLoose(text: string): Partial<GeneratedMetadata> {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) throw new Error(`LLM returned no JSON: ${text.slice(0, 200)}`);
  return JSON.parse(m[0]) as Partial<GeneratedMetadata>;
}
