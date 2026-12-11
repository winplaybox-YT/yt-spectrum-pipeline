import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { fetchWithTimeout, jsonOrThrow } from "./lib/http.js";
import { DEITIES, deityQueries, findDeity } from "./deities.js";
import { creatorComplete, creatorRequest } from "./lib/creator.js";
import { geminiGenerate } from "./lib/gemini.js";
import { PermanentError } from "./lib/retry.js";
import type { AspectRatio, GeneratedMetadata, SourceMetadata } from "./types.js";

export const LIMITS = { title: 100, description: 5000, tagsTotal: 500, tag: 60, headlineWords: 4 } as const;

const SCHEMA = {
  type: "object",
  properties: {
    mainKeyword: { type: "string" },
    title: { type: "string" },
    description: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    thumbnailHeadline: { type: "string" },
    thumbnailSubtitle: { type: "string" },
    thumbnailBadge: { type: "string" },
    thumbnailBenefits: { type: "array", items: { type: "string" } },
    visualDirection: { type: "string" },
    subject: { type: "string" },
    imageQueries: { type: "array", items: { type: "string" } },
  },
  required: ["mainKeyword", "title", "description", "tags", "thumbnailHeadline", "visualDirection", "subject", "imageQueries"],
} as const;

const JSON_REPLY = `Reply with one JSON object with keys: ${Object.keys(SCHEMA.properties).join(", ")}.`;

export function buildPrompt(
  src: SourceMetadata,
  ratio: AspectRatio,
  cfg: Pick<Config, "CHANNEL_NAME" | "CHANNEL_CONTEXT" | "CONTENT_LANGUAGE" | "CTA_TEXT" | "CTA_LINKS">,
  transcript?: string,
  channelOverride?: string,
): string {
  const format = ratio === "9:16" ? "YouTube Shorts (vertical, 9:16)" : "standard YouTube video (16:9)";
  const channelName = (channelOverride || cfg.CHANNEL_NAME || "").trim();
  const shortRule =
    ratio === "9:16"
      ? "Total title length MUST be 50-60 characters including trailing ' #Shorts' (never exceed 65 chars; never cut off mid-word)."
      : "Total title length MUST be 50-60 characters (never cut off on mobile or mid-word).";
  return [
    "Act as a Senior YouTube SEO Expert and viral CTR packaging strategist who builds 100/100 vidIQ & TubeBuddy SEO-scored videos with millions of views.",
    `Format: ${format}. Output language: ${src.language ?? cfg.CONTENT_LANGUAGE} (match the content's natural language/script; Hindi + Latin keyword mix / Hinglish is great when viewers search that way).`,
    channelName ? `Target YouTube Channel: "${channelName}".` : "",
    cfg.CHANNEL_CONTEXT ? `Channel context: ${cfg.CHANNEL_CONTEXT}` : "",
    "",
    "Strict 100/100 SEO & CTR Alignment Rules (Keyword Synchronization):",
    "- mainKeyword: ONE exact high-intent primary search keyword (2-5 words, Latin script as people type in YouTube search, e.g. 'mahakal chalisa lyrics').",
    `- title: START the title verbatim with mainKeyword (front-loaded), then add curiosity, benefit, or emotional hook. ${shortRule} No ALL CAPS sentences, no clickbait lies, do not copy the source title verbatim.`,
    "- description:",
    "  * First 2 lines (within the first 150 characters total): MUST naturally include the EXACT title AND mainKeyword verbatim (visible above the fold).",
    "  * Body: write a 150-250 word natural, engaging paragraph explaining the video's actual content, meaning, or lyrics (weave tags[1..6] naturally into sentences; NO robotic keyword stuffing).",
    "  * Add chapter timestamps ONLY if the source description has real timestamps.",
    `  * Include a brief channel invite${channelName ? ` for "${channelName}"` : ""} and end with 3-5 relevant #hashtags. Max 4500 characters.`,
    "- tags: 12-18 high-intent search phrases, lowercase, no '#', no commas inside a tag.",
    "  * tags[0] MUST be the exact mainKeyword.",
    "  * tags[1..5] MUST be shorter title chunks and realistic long-tail YouTube search phrases viewers type.",
    "  * Target 350-450 characters total across all tags (max 500). Avoid repeating identical words unnecessarily; write full natural search phrases.",
    "- thumbnailHeadline: 2-4 punchy words ONLY for the main ornate thumbnail banner (e.g. 'श्री महालक्ष्मी अष्टकम्' or 'हर संकट दूर'). Must be crystal clear at 10% mobile zoom-out.",
    "- thumbnailSubtitle: 3-6 word secondary ribbon line (e.g. 'माँ लक्ष्मी का दिव्य स्तोत्र').",
    "- thumbnailBadge: 2-4 word top-right seal text (e.g. 'संपूर्ण पाठ एवं शुभ फल').",
    "- thumbnailBenefits: 4 short 2-3 word benefit labels extracted from the song/content for bottom icon medallions (e.g. ['धन प्राप्ति', 'सुख समृद्धि', 'सकारात्मक ऊर्जा', 'मानसिक शांति']).",
    "- subject: main subject in English, 1-4 words. For devotional audio (bhajan, aarti, chalisa, mantra, stotra) use the deity, e.g. \"Lord Shiva (Mahakal)\", \"Lord Hanuman\".",
    "- imageQueries: 3-5 English Wikimedia Commons search phrases for a traditional painting/illustration of the subject, most specific first (e.g. \"Shiva deity painting\", \"Shiva raja ravi varma\").",
    "- visualDirection: Rich ornate devotional/cinematic scene (radiant golden temple with bells, glowing diyas, divine golden halo, lotus flowers, expressive deity/subject eyes looking toward the viewer, rich saturated colours). NO text, letters, logos, watermarks, UI or living real-person faces.",
    "",
    `Source title: ${src.title}`,
    `Source tags: ${src.tags.join(", ") || "(none)"}`,
    `Source description:\n${src.description.slice(0, 2000) || "(empty)"}`,
    transcript?.trim() ? `Actual video audio transcript / lyrics:\n${transcript.trim().slice(0, 2500)}` : "",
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

export function buildReoptimizePrompt(
  src: SourceMetadata,
  announcement: string,
  ratio: AspectRatio,
  cfg: Pick<Config, "CHANNEL_NAME" | "CHANNEL_CONTEXT" | "CONTENT_LANGUAGE" | "CTA_TEXT" | "CTA_LINKS">,
  channelOverride?: string,
): string {
  const format = ratio === "9:16" ? "YouTube Shorts (vertical, 9:16)" : "standard YouTube video (16:9)";
  const channelName = (channelOverride || cfg.CHANNEL_NAME || "").trim();
  const shortRule =
    ratio === "9:16"
      ? "Total title length MUST be 50-60 characters including trailing ' #Shorts' (never exceed 65 chars)."
      : "Total title length MUST be 50-60 characters (never cut off on mobile).";
  return [
    "Act as a Senior YouTube SEO Expert (100/100 vidIQ/TubeBuddy score + high CTR) who builds viral packaging.",
    "Task: Re-optimize an ALREADY-UPLOADED YouTube video for a NEW ANNOUNCEMENT / UPDATE hook without changing its core topic.",
    `Format: ${format}. Output language: ${src.language ?? cfg.CONTENT_LANGUAGE}.`,
    channelName ? `Target YouTube Channel: "${channelName}".` : "",
    cfg.CHANNEL_CONTEXT ? `Channel context: ${cfg.CHANNEL_CONTEXT}` : "",
    "",
    `New Announcement / Update Hook: ${announcement.trim()}`,
    "",
    "Strict 100/100 SEO & CTR Rules:",
    "- mainKeyword: ONE exact primary search keyword (2-5 words, Latin script).",
    `- title: START verbatim with mainKeyword, then blend the new announcement hook/curiosity. ${shortRule}`,
    "- description: First 2 lines (<= 150 chars total) MUST include exact title, mainKeyword, and the new announcement naturally. Then a 150-250 word paragraph weaving tags[1..6] naturally. End with 3-5 relevant #hashtags.",
    "- tags: 12-18 high-intent search phrases (350-450 chars total), tags[0] = mainKeyword, tags[1..5] = title chunks + announcement/long-tail terms.",
    "- thumbnailHeadline: 2-4 punchy words for the ornate thumbnail banner reflecting the NEW announcement.",
    "- thumbnailSubtitle: 3-6 word secondary ribbon line.",
    "- thumbnailBadge: 2-4 word top-right seal text.",
    "- thumbnailBenefits: 4 short 2-3 word benefit labels for the bottom golden icon medallions.",
    "- subject: main subject in English (1-4 words).",
    "- imageQueries: 3-5 English Wikimedia Commons search phrases if artwork is needed.",
    "- visualDirection: Rich ornate devotional/cinematic scene (radiant golden temple, glowing halo, diyas, dramatic lighting, zero text or watermarks).",
    "",
    `Current video title: ${src.title}`,
    `Current tags: ${src.tags.join(", ") || "(none)"}`,
    `Current description:\n${src.description.slice(0, 2000) || "(empty)"}`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/** Deterministic announcement fallback when LLM keys are unavailable or template mode is used. */
export function fallbackReoptimize(src: SourceMetadata, announcement: string, ratio: AspectRatio, cfg: Pick<Config, "CTA_TEXT" | "CTA_LINKS">): GeneratedMetadata {
  const ann = announcement.replace(/\s+/g, " ").trim();
  const baseTitle = src.title.replace(/#shorts\b/gi, "").split(/[|｜-]/)[0]?.trim() || src.title;
  const annShort = clampChars(ann, 24);
  const combined = annShort ? `${clampChars(baseTitle, 32)} | ${annShort}` : clampChars(baseTitle, 52);
  const headline = normalizeHeadline(ann.split(/\s+/).slice(0, 3).join(" "), "नया अपडेट देखें");
  const descHead = ann ? `${combined}\n${ann}\n\n${src.description}` : src.description;
  const annTags = ann
    .toLowerCase()
    .split(/[,|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  return normalizeMetadata(withDeity({ title: combined, description: descHead, tags: [...src.tags, ...annTags], thumbnailHeadline: headline }, src), src, ratio, cfg);
}
export function slugifyKeyword(input: string, fallback = "video"): string {
  const slug = input
    .toLowerCase()
    .replace(/#shorts\b/gi, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || fallback;
}

export function normalizeMetadata(raw: Partial<GeneratedMetadata>, src: SourceMetadata, ratio: AspectRatio, cfg: Pick<Config, "CTA_TEXT" | "CTA_LINKS">): GeneratedMetadata {
  let title = stripAngle(raw.title ?? "").replace(/\s+/g, " ").trim() || stripAngle(src.title);
  if (ratio === "9:16" && !/#shorts/i.test(title)) title = `${clampChars(title, LIMITS.title - 8)} #Shorts`;
  title = clampChars(title, LIMITS.title);

  const mainKeyword = stripAngle(raw.mainKeyword ?? "").replace(/^#/, "").replace(/\s+/g, " ").trim().toLowerCase() || undefined;
  const subject = stripAngle(raw.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || undefined;
  let tags = normalizeTags([...(mainKeyword ? [mainKeyword] : []), ...(raw.tags ?? []), ...(ratio === "9:16" ? ["shorts"] : []), ...src.tags]);
  if (tags.length < SEO.minTags) tags = normalizeTags([...tags, ...subjectTags(subject)]);
  const keywords = tags.filter((t) => t !== "shorts").slice(0, SEO.descKeywords);
  title = seoTitle(title, mainKeyword ?? keywords[0], ratio === "9:16");

  let description = seoDescription(stripAngle(raw.description ?? "").trim() || stripAngle(src.description), keywords);
  const cta = [cfg.CTA_TEXT, ...(cfg.CTA_LINKS?.split(/[\n,]\s*/).filter(Boolean) ?? [])].filter(Boolean).join("\n");
  if (cta && !description.includes(cta)) description = `${description}\n\n${cta}`;
  if (ratio === "9:16" && !/#shorts/i.test(description)) description = `${description}\n\n#Shorts`;
  description = clampBytes(description, LIMITS.description);

  const thumbnailHeadline = normalizeHeadline(raw.thumbnailHeadline ?? "", title.replace(/#\w+/g, "").split(/\s+/).slice(0, 4).join(" "));
  const thumbnailSubtitle = stripAngle(raw.thumbnailSubtitle ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || undefined;
  const thumbnailBadge = stripAngle(raw.thumbnailBadge ?? "").replace(/\s+/g, " ").trim().slice(0, 48) || undefined;
  const thumbnailBenefits = (raw.thumbnailBenefits ?? [])
    .map((b) => stripAngle(String(b)).replace(/\s+/g, " ").trim().slice(0, 32))
    .filter(Boolean)
    .slice(0, 4);
  const visualDirection =
    (raw.visualDirection ?? "").trim() ||
    `Cinematic abstract artwork evoking the mood of "${src.title}", deep gradient colours, soft volumetric light, rich detail, no text.`;
  const imageQueries = (raw.imageQueries ?? []).map((q) => stripAngle(String(q)).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 5);
  if (subject && !imageQueries.length) imageQueries.push(`${subject} painting`, subject);
  return {
    ...(mainKeyword ? { mainKeyword } : {}),
    title,
    description,
    tags,
    thumbnailHeadline,
    ...(thumbnailSubtitle ? { thumbnailSubtitle } : {}),
    ...(thumbnailBadge ? { thumbnailBadge } : {}),
    ...(thumbnailBenefits.length ? { thumbnailBenefits } : {}),
    visualDirection,
    subject,
    imageQueries,
  };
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

  async generate(src: SourceMetadata, ratio: AspectRatio, transcript?: string, channelName?: string): Promise<GeneratedMetadata> {
    const prompt = buildPrompt(src, ratio, this.cfg, transcript, channelName);
    return this.completeMetadata(prompt, src, ratio);
  }

  /** Re-optimize an already-uploaded video's Title, Description, Tags, and Thumbnail Headline for a new announcement. */
  async reoptimize(src: SourceMetadata, announcement: string, ratio: AspectRatio, channelName?: string): Promise<GeneratedMetadata> {
    const prompt = buildReoptimizePrompt(src, announcement, ratio, this.cfg, channelName);
    const meta = await this.completeMetadata(prompt, src, ratio, () => fallbackReoptimize(src, announcement, ratio, this.cfg));
    return meta;
  }

  private async completeMetadata(prompt: string, src: SourceMetadata, ratio: AspectRatio, fallback?: () => GeneratedMetadata): Promise<GeneratedMetadata> {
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
    if (!Object.keys(raw).length && fallback) return fallback();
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
  for (const k of ["mainKeyword", "title", "description", "thumbnailHeadline", "thumbnailSubtitle", "thumbnailBadge", "visualDirection", "subject"]) if (typeof o[k] === "string") out[k] = o[k];
  for (const k of ["tags", "imageQueries", "thumbnailBenefits"]) if (Array.isArray(o[k])) out[k] = (o[k] as unknown[]).filter((x): x is string => typeof x === "string");
  return out as Partial<GeneratedMetadata>;
}
