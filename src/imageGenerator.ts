import fs from "node:fs";
import crypto from "node:crypto";
import sharp from "sharp";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { fetchWithTimeout, jsonOrThrow } from "./lib/http.js";
import { geminiGenerate } from "./lib/gemini.js";
import { HttpError, PermanentError } from "./lib/retry.js";
import { renderThumbnail } from "./remotion/renderVideo.js";
import { THUMBNAIL_DIMENSIONS, VIDEO_DIMENSIONS, type AspectRatio, type GeneratedMetadata } from "./types.js";

const NO_TEXT =
  "Absolutely no text, letters, numbers, captions, typography, signatures, logos, watermarks, borders, frames or UI elements anywhere in the image.";

export function posterPrompt(meta: GeneratedMetadata, ratio: AspectRatio): string {
  const layout =
    ratio === "9:16"
      ? "Vertical 9:16 composition; main subject in the upper-middle; keep the lower third calm and darker (an audio visualiser sits there)."
      : "Wide 16:9 cinematic composition; main subject centred or on a third; keep the bottom fifth calm and darker (an audio visualiser sits there).";
  return `${meta.visualDirection}\n${layout}\nHigh-resolution digital artwork, crisp detail, rich colour, soft cinematic lighting. ${NO_TEXT}`;
}

export function thumbnailBasePrompt(meta: GeneratedMetadata, ratio: AspectRatio): string {
  const space =
    ratio === "9:16"
      ? "Vertical 9:16; bold focal subject in the lower half, clean darker negative space across the upper-middle for a headline added later."
      : "Wide 16:9; bold focal subject on the right half, clean darker negative space on the left half for a headline added later.";
  return `YouTube thumbnail background, very high contrast, saturated, dramatic rim light, simple readable shapes at small size. ${meta.visualDirection}\n${space}\n${NO_TEXT}`;
}

export class ImageGenerator {
  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {}

  /** Image 1: clean poster (no text) at the exact video size. */
  async poster(meta: GeneratedMetadata, ratio: AspectRatio, seed: string, outPath: string): Promise<string> {
    const raw = await this.generate(posterPrompt(meta, ratio), ratio, seed);
    const { width, height } = VIDEO_DIMENSIONS[ratio];
    await sharp(raw).resize(width, height, { fit: "cover", position: "attention" }).jpeg({ quality: 93, mozjpeg: true }).toFile(outPath);
    return outPath;
  }

  /** Image 2: thumbnail = separate high-contrast base + headline overlay rendered by Remotion (crisp fonts, Devanagari OK). */
  async thumbnail(meta: GeneratedMetadata, ratio: AspectRatio, seed: string, posterPath: string, basePath: string, outPath: string, jobId: string): Promise<string> {
    let raw: Buffer;
    try {
      raw = await this.generate(thumbnailBasePrompt(meta, ratio), ratio, `${seed}-thumb`);
    } catch (err) {
      this.log.warn({ err: String(err) }, "thumbnail base generation failed; falling back to the poster image");
      raw = fs.readFileSync(posterPath);
    }
    const { width, height } = THUMBNAIL_DIMENSIONS[ratio];
    await sharp(raw).resize(width, height, { fit: "cover", position: "attention" }).jpeg({ quality: 93 }).toFile(basePath);
    return renderThumbnail({ jobId, ratio, imagePath: basePath, headline: meta.thumbnailHeadline, outPath, log: this.log });
  }

  private async generate(prompt: string, ratio: AspectRatio, seed: string): Promise<Buffer> {
    switch (this.cfg.IMAGE_PROVIDER) {
      case "gemini":
        try {
          return await (this.cfg.GEMINI_IMAGE_MODEL.startsWith("imagen") ? this.imagen(prompt, ratio) : this.geminiImage(prompt, ratio));
        } catch (err) {
          if (!(this.cfg.IMAGE_QUOTA_FALLBACK && err instanceof HttpError && err.status === 429)) throw err;
          this.log.warn({ err: String(err) }, "Gemini image quota exhausted on every model; using procedural artwork");
          return proceduralArt(seed, ratio);
        }
      case "openai":
        return this.openai(prompt, ratio);
      default:
        return proceduralArt(seed, ratio);
    }
  }

  private geminiKey(): string {
    if (!this.cfg.GEMINI_API_KEY) throw new PermanentError("GEMINI_API_KEY is not set (or use IMAGE_PROVIDER=openai|procedural)");
    return this.cfg.GEMINI_API_KEY;
  }

  private async imagen(prompt: string, ratio: AspectRatio): Promise<Buffer> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.cfg.GEMINI_IMAGE_MODEL)}:predict`;
    const res = await fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": this.geminiKey() },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { sampleCount: 1, aspectRatio: ratio, personGeneration: "allow_adult" } }),
      timeoutMs: 180_000,
    });
    const body = await jsonOrThrow<{ predictions?: Array<{ bytesBase64Encoded?: string }> }>(res, "Imagen");
    const b64 = body.predictions?.[0]?.bytesBase64Encoded;
    if (!b64) throw new Error("Imagen returned no image (prompt may have been filtered)");
    return Buffer.from(b64, "base64");
  }

  private async geminiImage(prompt: string, ratio: AspectRatio): Promise<Buffer> {
    const body = await geminiGenerate<{ candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }> }>({
      key: this.geminiKey(),
      primary: this.cfg.GEMINI_IMAGE_MODEL,
      kind: "image",
      what: "Gemini image",
      timeoutMs: 180_000,
      body: {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: ratio } },
      },
      onFallback: (from, to, err) => this.log.warn({ from, to, err: String(err) }, "Gemini image model unavailable; trying another"),
    });
    const b64 = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
    if (!b64) throw new Error("Gemini returned no image");
    return Buffer.from(b64, "base64");
  }

  private async openai(prompt: string, ratio: AspectRatio): Promise<Buffer> {
    if (!this.cfg.OPENAI_API_KEY) throw new PermanentError("OPENAI_API_KEY is not set");
    const res = await fetchWithTimeout(`${this.cfg.OPENAI_BASE_URL.replace(/\/$/, "")}/images/generations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.cfg.OPENAI_API_KEY}` },
      body: JSON.stringify({ model: this.cfg.OPENAI_IMAGE_MODEL, prompt, n: 1, size: ratio === "9:16" ? "1024x1536" : "1536x1024", quality: "high" }),
      timeoutMs: 180_000,
    });
    const body = await jsonOrThrow<{ data?: Array<{ b64_json?: string; url?: string }> }>(res, "OpenAI image");
    const first = body.data?.[0];
    if (first?.b64_json) return Buffer.from(first.b64_json, "base64");
    if (first?.url) return Buffer.from(await (await fetchWithTimeout(first.url, { timeoutMs: 60_000 })).arrayBuffer());
    throw new Error("OpenAI returned no image");
  }
}

/** Deterministic, text-free gradient artwork for offline runs and tests. */
export async function proceduralArt(seed: string, ratio: AspectRatio): Promise<Buffer> {
  const { width, height } = VIDEO_DIMENSIONS[ratio];
  const h = crypto.createHash("sha256").update(seed).digest();
  const hue = (i: number) => Math.round(((h[i] ?? 0) / 255) * 360);
  const pct = (i: number) => 15 + Math.round(((h[i] ?? 0) / 255) * 70);
  const blobs = [0, 1, 2, 3, 4]
    .map(
      (i) =>
        `<circle cx="${pct(i * 3 + 3)}%" cy="${pct(i * 3 + 4)}%" r="${20 + ((h[i * 3 + 5] ?? 0) % 25)}%" fill="hsl(${hue(i + 10)},85%,${45 + (i % 3) * 8}%)" opacity="0.55" filter="url(#b)"/>`,
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue(0)},70%,14%)"/><stop offset="1" stop-color="hsl(${hue(1)},75%,8%)"/>
    </linearGradient>
    <filter id="b"><feGaussianBlur stdDeviation="${Math.round(width / 14)}"/></filter>
    <radialGradient id="v" cx="50%" cy="45%" r="75%"><stop offset="60%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity="0.65"/></radialGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)"/>${blobs}<rect width="100%" height="100%" fill="url(#v)"/>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
