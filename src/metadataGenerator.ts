import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { fetchWithTimeout, jsonOrThrow } from "./lib/http.js";
import { DEITIES, deityQueries, findDeity } from "./deities.js";
import { creatorComplete, creatorRequest } from "./lib/creator.js";
import { geminiGenerate } from "./lib/gemini.js";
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
    subject: { type: "string" },
    imageQueries: { type: "array", items: { type: "string" } },
  },
  required: ["title", "description", "tags", "thumbnailHeadline", "visualDirection", "subject", "imageQueries"],
} as const;

const JSON_REPLY = `Reply with one JSON object with keys: ${Object.keys(SCHEMA.properties).join(", ")}.`;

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
    "  tags[0] is the primary search keyword (Latin script, as people type it in search). Put it verbatim in the title and in the first sentence of the description,",
    "  and use tags[1] and tags[2] within the first 200 characters of the description.",
    "- thumbnailHeadline: 2-5 punchy words that COMPLEMENT the title (do not repeat it), readable at small size.",
    "- subject: the main subject in English, 1-4 words. For devotional audio (bhajan, aarti, chalisa, mantra, stotra) this is the deity, e.g. \"Shani Dev\", \"Lord Hanuman\".",
    "- imageQueries: 3-5 English Wikimedia Commons search phrases for a traditional painting/illustration of the subject, most specific first (e.g. \"Shani deity painting\", \"Shani raja ravi varma\").",
    "- visualDirection: one paragraph describing a striking background artwork for this audio (scene, mood, colours, lighting, style).",
    "  For devotional audio the artwork MUST show the deity front and centre in traditional Hindu iconography (correct attributes, colours, vahana, divine aura), reverent and majestic.",
    "  It must contain NO text, letters, logos, watermarks, UI or faces of real (living) persons.",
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

/** SEO scorers (vidIQ, TubeBuddy) want the primary keyword in the title, the top keywords in the first 200 characters, and 10+ tags. */
const SEO = { titleChars: 70, descKeywords: 3, descHead: 200, minTags: 10 } as const;

const contains = (text: string, kw: string) => text.toLowerCase().includes(kw.toLowerCase());
const titleCase = (s: string) => s.replace(/(^|\s)(\p{Ll})/gu, (_, sp: string, c: string) => sp + c.toUpperCase());

/** Search phrases for the song's subject, to reach 10+ tags when the source has few. */
export function subjectTags(subject: string | undefined): string[] {
  const name = subject?.replace(/^(Lord|Maa|Shri) /i, "").trim().toLowerCase();
  if (!name || !(DEITIES.some((d) => d.en === subject) || findDeity(subject!))) return [];
  return [subject!.toLowerCase(), `${name} bhajan`, `${name} song`, `${name} aarti`, `${name} mantra`, `${name} status`, `jai ${name}`, "bhakti song", "devotional song", "hindi bhajan", "bhajan"];
}

/** Put the primary keyword in the title when it fits under the length scorers treat as "not too long". */
export function seoTitle(title: string, keyword: string | undefined, shorts: boolean): string {
  const base = title.replace(/\s*#shorts\b/i, "").trim();
  if (!keyword || contains(base, keyword)) return title;
  const withKw = `${base} | ${titleCase(keyword)}`;
  return [...withKw].length + (shorts ? 8 : 0) <= SEO.titleChars ? (shorts ? `${withKw} #Shorts` : withKw) : title;
}

/** Make the top keywords appear in the first 200 characters (keeping the first hook line on top when it fits). */
export function seoDescription(description: string, keywords: string[]): string {
  const missing = keywords.filter((k) => !contains([...description].slice(0, SEO.descHead).join(""), k));
  if (!missing.length) return description;
  const line = keywords.map(titleCase).join(" | ");
  const nl = description.indexOf("\n");
  const first = nl < 0 ? description : description.slice(0, nl);
  if (first && [...first].length + [...line].length + 1 <= SEO.descHead) return nl < 0 ? `${first}\n${line}` : `${first}\n${line}${description.slice(nl)}`;
  return description ? `${line}\n${description}` : line;
}

export function normalizeMetadata(raw: Partial<GeneratedMetadata>, src: SourceMetadata, ratio: AspectRatio, cfg: Pick<Config, "CTA_TEXT" | "CTA_LINKS">): GeneratedMetadata {
  let title = stripAngle(raw.title ?? "").replace(/\s+/g, " ").trim() || stripAngle(src.title);
  if (ratio === "9:16" && !/#shorts/i.test(title)) title = `${clampChars(title, LIMITS.title - 8)} #Shorts`;
  title = clampChars(title, LIMITS.title);

  const subject = stripAngle(raw.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || undefined;
  let tags = normalizeTags([...(raw.tags ?? []), ...(ratio === "9:16" ? ["shorts"] : []), ...src.tags]);
  if (tags.length < SEO.minTags) tags = normalizeTags([...tags, ...subjectTags(subject)]);
  const keywords = tags.filter((t) => t !== "shorts").slice(0, SEO.descKeywords);
  title = seoTitle(title, keywords[0], ratio === "9:16");

  let description = seoDescription(stripAngle(raw.description ?? "").trim() || stripAngle(src.description), keywords);
  const cta = [cfg.CTA_TEXT, ...(cfg.CTA_LINKS?.split(/[\n,]\s*/).filter(Boolean) ?? [])].filter(Boolean).join("\n");
  if (cta && !description.includes(cta)) description = `${description}\n\n${cta}`;
  if (ratio === "9:16" && !/#shorts/i.test(description)) description = `${description}\n\n#Shorts`;
  description = clampBytes(description, LIMITS.description);

  const thumbnailHeadline = normalizeHeadline(raw.thumbnailHeadline ?? "", title.replace(/#\w+/g, "").split(/\s+/).slice(0, 4).join(" "));
  const visualDirection =
    (raw.visualDirection ?? "").trim() ||
    `Cinematic abstract artwork evoking the mood of "${src.title}", deep gradient colours, soft volumetric light, rich detail, no text.`;
  const imageQueries = (raw.imageQueries ?? []).map((q) => stripAngle(String(q)).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 5);
  if (subject && !imageQueries.length) imageQueries.push(`${subject} painting`, subject);
  return { title, description, tags, thumbnailHeadline, visualDirection, subject, imageQueries };
}

/** Without an AI subject, detect the deity from the source title/tags so the free Commons poster still shows the right god. */
export function withDeity(raw: Partial<GeneratedMetadata>, src: SourceMetadata): Partial<GeneratedMetadata> {
  if (raw.subject?.trim()) return raw;
  // Title first: a description often lists related songs about other deities.
  const deity = findDeity(src.title) ?? findDeity(src.tags.join(" ")) ?? findDeity(src.description.slice(0, 500));
  if (!deity) return raw;
  return {
    ...raw,
    subject: deity.en,
    imageQueries: raw.imageQueries?.length ? raw.imageQueries : deityQueries(deity),
    visualDirection: raw.visualDirection?.trim() || `${deity.look}. Traditional Hindu devotional painting, divine golden aura, reverent and majestic, no text.`,
  };
}

export class MetadataGenerator {
  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {}

  async generate(src: SourceMetadata, ratio: AspectRatio): Promise<GeneratedMetadata> {
    const prompt = buildPrompt(src, ratio, this.cfg);
    let raw: Partial<GeneratedMetadata> = {};
    // Creator runs: the workspace's AI keys first (tried in their saved order), then this repo's Gemini key, then the source metadata.
    if (creatorRequest() && this.cfg.LLM_PROVIDER !== "template") {
      try {
        raw = parseMetadata(await creatorComplete(JSON_REPLY, prompt));
        this.log.info("metadata written with the Creator workspace's AI keys");
      } catch (err) {
        this.log.warn({ err: String(err) }, "Creator AI keys unavailable; trying the next option");
      }
    }
    if (!Object.keys(raw).length) {
      try {
        if (this.cfg.LLM_PROVIDER === "gemini") raw = await this.gemini(prompt);
        else if (this.cfg.LLM_PROVIDER === "openai") raw = await this.openai(prompt);
        else this.log.warn("LLM_PROVIDER=template: reusing source metadata without AI rewrite");
      } catch (err) {
        // The AI rewrite is optional: a free-tier quota (429) or outage must not stop the video.
        this.log.warn({ err: String(err) }, "AI metadata unavailable; using the source metadata");
      }
    }
    return normalizeMetadata(withDeity(raw, src), src, ratio, this.cfg);
  }

  private async gemini(prompt: string): Promise<Partial<GeneratedMetadata>> {
    if (!this.cfg.GEMINI_API_KEY) throw new PermanentError("GEMINI_API_KEY is not set (or use LLM_PROVIDER=openai|template)");
    const body = await geminiGenerate<{ candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }>({
      key: this.cfg.GEMINI_API_KEY,
      primary: this.cfg.GEMINI_TEXT_MODEL,
      kind: "text",
      what: "Gemini metadata",
      timeoutMs: 120_000,
      body: {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0.8 },
      },
      onFallback: (from, to, err) => this.log.warn({ from, to, err: String(err) }, "Gemini text model unavailable; trying another"),
    });
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    return parseMetadata(text);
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
          { role: "system", content: JSON_REPLY },
          { role: "user", content: prompt },
        ],
      }),
      timeoutMs: 120_000,
    });
    const body = await jsonOrThrow<{ choices?: Array<{ message?: { content?: string } }> }>(res, "OpenAI metadata");
    return parseMetadata(body.choices?.[0]?.message?.content ?? "");
  }
}

export function parseJsonLoose(text: string): Partial<GeneratedMetadata> {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) throw new Error(`LLM returned no JSON: ${text.slice(0, 200)}`);
  return JSON.parse(m[0]) as Partial<GeneratedMetadata>;
}

export const parseMetadata = (text: string) => pickTyped(parseJsonLoose(text));

/** Keep only well-typed fields of an AI reply, so a wrong type falls back instead of failing the render. */
function pickTyped(v: unknown): Partial<GeneratedMetadata> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("LLM returned JSON that is not an object");
  const o = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["title", "description", "thumbnailHeadline", "visualDirection", "subject"]) if (typeof o[k] === "string") out[k] = o[k];
  for (const k of ["tags", "imageQueries"]) if (Array.isArray(o[k])) out[k] = (o[k] as unknown[]).filter((x): x is string => typeof x === "string");
  return out as Partial<GeneratedMetadata>;
}
