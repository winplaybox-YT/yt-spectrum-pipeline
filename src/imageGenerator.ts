import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { fetchWithTimeout, jsonOrThrow } from "./lib/http.js";
import { geminiGenerate } from "./lib/gemini.js";
import { HttpError, PermanentError, isRetryable } from "./lib/retry.js";
import { creditLine, fetchCommonsImage, type CommonsImage } from "./lib/commons.js";
import { renderThumbnail } from "./remotion/renderVideo.js";
import { THUMBNAIL_DIMENSIONS, VIDEO_DIMENSIONS, type AspectRatio, type GeneratedMetadata } from "./types.js";

const NO_TEXT =
  "Absolutely no text, letters, numbers, captions, typography, signatures, logos, watermarks, borders, frames or UI elements anywhere in the image.";

const run = promisify(execFile);
const CUTOUT_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "cutout.py");

const isQuota = (err: unknown) => err instanceof HttpError && err.status === 429;

/**
 * Fit a reference painting into the frame without cropping the subject: blurred, darkened cover copy behind,
 * the full image on top in the upper area (the spectrum and captions use the lower part).
 * The full image stays visible, so the deity is never cropped the way a cover-fit would crop it.
 */
export async function framedPoster(data: Buffer, ratio: AspectRatio): Promise<Buffer> {
  const { width, height } = VIDEO_DIMENSIONS[ratio];
  const bg = await sharp(data).resize(width, height, { fit: "cover" }).blur(40).modulate({ brightness: 0.55, saturation: 1.2 }).toBuffer();
  // Ends about where the spectrum starts (9:16 bars from ~52% height, 16:9 from ~59%); margins absorb the Ken Burns zoom.
  const box = ratio === "9:16" ? { w: Math.round(width * 0.96), h: Math.round(height * 0.52), top: Math.round(height * 0.035) } : { w: Math.round(width * 0.86), h: Math.round(height * 0.54), top: Math.round(height * 0.035) };
  const fg = await sharp(data).resize(box.w, box.h, { fit: "inside" }).toBuffer({ resolveWithObject: true });
  // 16:9: a narrow (portrait) painting sits right of centre so the thumbnail headline block on the left stays clear.
  const narrow = ratio === "16:9" && fg.info.width < width * 0.55;
  const left = narrow ? Math.round(width * 0.96 - fg.info.width) : Math.round((width - fg.info.width) / 2);
  // Full-frame shadow layer: a padded shadow box would be wider than the frame for a wide image in 9:16.
  const shadow = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: fg.info.width, height: fg.info.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.75 } } }, left, top: box.top + 12 }])
    .png()
    .toBuffer();
  const blurred = await sharp(shadow).blur(18).png().toBuffer();
  return sharp(bg)
    .composite([
      { input: blurred, left: 0, top: 0 },
      { input: fg.data, left, top: box.top },
    ])
    .jpeg({ quality: 93, mozjpeg: true })
    .toBuffer();
}

/** True when the painting sits on a plain backdrop (about two thirds of the border one colour), so a cut-out loses nothing. */
export async function hasPlainBackground(data: Buffer): Promise<boolean> {
  const n = 48;
  const { data: px } = await sharp(data).removeAlpha().resize(n, n, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const border: number[][] = [];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      if (x < 2 || y < 2 || x >= n - 2 || y >= n - 2) border.push([px[(y * n + x) * 3]!, px[(y * n + x) * 3 + 1]!, px[(y * n + x) * 3 + 2]!]);
  const median = [0, 1, 2].map((c) => border.map((p) => p[c]!).sort((a, b) => a - b)[border.length >> 1]!);
  const close = border.filter((p) => Math.hypot(p[0]! - median[0]!, p[1]! - median[1]!, p[2]! - median[2]!) < 40).length;
  return close / border.length >= 0.65;
}

/**
 * MindNest-style layered poster from a transparent cut-out: dark backdrop tinted with the artwork's colours,
 * a golden halo and rim glow behind the deity, the deity large in the upper area (spectrum + captions below).
 */
export async function haloPoster(cut: Buffer, ratio: AspectRatio): Promise<Buffer> {
  const { width, height } = VIDEO_DIMENSIONS[ratio];
  // The cut-out is trimmed tight, so leave room for the video's Ken Burns zoom (up to ~1.18x about 50%/45% plus drift).
  const box = ratio === "9:16" ? { w: Math.round(width * 0.82), h: Math.round(height * 0.47), top: Math.round(height * 0.085) } : { w: Math.round(width * 0.76), h: Math.round(height * 0.5), top: Math.round(height * 0.085) };
  const fg = await sharp(cut).resize(box.w, box.h, { fit: "inside" }).png().toBuffer({ resolveWithObject: true });
  const narrow = ratio === "16:9" && fg.info.width < width * 0.55;
  const left = narrow ? Math.round(width * 0.88 - fg.info.width) : Math.round((width - fg.info.width) / 2);
  const cx = left + fg.info.width / 2;
  const cy = box.top + fg.info.height * 0.45;
  const r = Math.max(fg.info.width, fg.info.height) * 0.62;

  const tint = await sharp(cut).flatten({ background: "#120a1c" }).resize(width, height, { fit: "cover" }).blur(60).modulate({ brightness: 0.45, saturation: 1.3 }).toBuffer();
  const halo = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs>` +
      `<radialGradient id="h" cx="${cx}" cy="${cy}" r="${r}" gradientUnits="userSpaceOnUse">` +
      `<stop offset="0" stop-color="#ffd27a" stop-opacity="0.85"/><stop offset="0.45" stop-color="#ff9e3d" stop-opacity="0.35"/>` +
      `<stop offset="1" stop-color="#ff7a1a" stop-opacity="0"/></radialGradient>` +
      `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0.5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.7"/></linearGradient>` +
      `</defs><rect width="100%" height="100%" fill="url(#h)"/><rect width="100%" height="100%" fill="url(#s)"/></svg>`,
  );
  const placed = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: fg.data, left, top: box.top }])
    .png()
    .toBuffer();
  const rimAlpha = await sharp(placed).extractChannel(3).blur(24).linear(1.4, 0).png().toBuffer();
  const rim = await sharp({ create: { width, height, channels: 3, background: { r: 255, g: 214, b: 120 } } }).joinChannel(rimAlpha).png().toBuffer();
  return sharp(tint)
    .composite([{ input: halo }, { input: rim }, { input: placed }])
    .jpeg({ quality: 93, mozjpeg: true })
    .toBuffer();
}

export function posterPrompt(meta: GeneratedMetadata, ratio: AspectRatio): string {
  const layout =
    ratio === "9:16"
      ? "Vertical 9:16 composition; main subject in the upper-middle; keep the lower third calm and darker (an audio visualiser sits there)."
      : "Wide 16:9 cinematic composition; main subject centred or on a third; keep the bottom fifth calm and darker (an audio visualiser sits there).";
  const subject = meta.subject ? `Main subject: ${meta.subject}, clearly recognisable, front and centre.\n` : "";
  return `${subject}${meta.visualDirection}\n${layout}\nHigh-resolution digital artwork, crisp detail, rich colour, soft cinematic lighting. ${NO_TEXT}`;
}

export function thumbnailBasePrompt(meta: GeneratedMetadata, ratio: AspectRatio): string {
  const space =
    ratio === "9:16"
      ? "Vertical 9:16; Rule of 3 Elements ONLY: 1 expressive focal subject/face in the upper half with clear emotion and direct gaze, 1 clean dark high-contrast background, and clean dark negative space across the lower-middle band for 2-4 words of bold yellow/white text added later."
      : "Wide 16:9; Rule of 3 Elements ONLY: 1 expressive focal subject/face on the right half with clear emotion and direct gaze, 1 clean dark high-contrast background, and clean dark negative space on the left half for 2-4 words of bold yellow/white text added later.";
  return `High-CTR YouTube thumbnail background, very high contrast, saturated colours, dramatic golden rim light, zero clutter, readable shapes at 10% mobile zoom-out. ${meta.visualDirection}\n${space}\n${NO_TEXT}`;
}

export class ImageGenerator {
  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {}

  /**
   * Image 1: clean poster (no text) at the exact video size. AI art first; when the provider has no quota,
   * a freely licensed Commons painting of the subject (credit returned for the description); then procedural art.
   */
  async poster(meta: GeneratedMetadata, ratio: AspectRatio, seed: string, outPath: string): Promise<{ path: string; credit?: string }> {
    const { width, height } = VIDEO_DIMENSIONS[ratio];
    const ai = this.cfg.IMAGE_PROVIDER === "gemini" || this.cfg.IMAGE_PROVIDER === "openai";
    if (ai) {
      try {
        const raw = await this.generate(posterPrompt(meta, ratio), ratio, seed);
        await sharp(raw).resize(width, height, { fit: "cover", position: "attention" }).jpeg({ quality: 93, mozjpeg: true }).toFile(outPath);
        return { path: outPath };
      } catch (err) {
        if (!this.cfg.IMAGE_QUOTA_FALLBACK || !(isQuota(err) || !isRetryable(err))) throw err;
        this.log.warn({ err: String(err) }, "AI poster unavailable; trying a Commons image of the subject");
      }
    }
    const hit = this.cfg.IMAGE_PROVIDER !== "procedural" && (meta.subject || meta.imageQueries?.length)
      ? await fetchCommonsImage(meta.subject, meta.imageQueries ?? [], { portrait: ratio === "9:16", choose: (c) => this.chooseImage(c, meta) }).catch((e) => {
          this.log.warn({ err: String(e) }, "Commons search failed");
          return null;
        })
      : null;
    if (hit) {
      const cut = await this.cutout(hit.data);
      await (cut ? haloPoster(cut, ratio) : framedPoster(hit.data, ratio)).then((b) => fs.writeFileSync(outPath, b));
      this.log.info({ image: hit.image.title, license: hit.image.license, cutout: !!cut }, "poster from Wikimedia Commons");
      // CC BY(-SA) asks for changes to be indicated.
      return { path: outPath, credit: cut ? `${creditLine(hit.image)}, background removed` : creditLine(hit.image) };
    }
    this.log.warn({ subject: meta.subject }, "no free image of the subject; using procedural artwork");
    await sharp(await proceduralArt(seed, ratio)).jpeg({ quality: 93, mozjpeg: true }).toFile(outPath);
    return { path: outPath };
  }

  /** Deity cut out of its plain backdrop with rembg (free, local); null keeps the framed painting. */
  private async cutout(data: Buffer): Promise<Buffer | null> {
    if (!this.cfg.POSTER_CUTOUT || !(await hasPlainBackground(data))) return null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutout-"));
    try {
      const src = path.join(dir, "in.png");
      const dst = path.join(dir, "out.png");
      await sharp(data).resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).png().toFile(src);
      await run(this.cfg.PYTHON, [CUTOUT_SCRIPT, src, dst], { timeout: 10 * 60_000 });
      return fs.readFileSync(dst);
    } catch (err) {
      this.log.warn({ err: String(err).slice(0, 500) }, "cut-out failed; using the framed painting");
      return null;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Image 2: thumbnail = separate high-contrast base + ornate SS2/SS3 headline/brand overlay rendered by Remotion. */
  async thumbnail(
    meta: GeneratedMetadata,
    ratio: AspectRatio,
    seed: string,
    posterPath: string,
    basePath: string,
    outPath: string,
    jobId: string,
    brand?: { channelName?: string; channelLogoPath?: string; showChannelBrand?: boolean },
  ): Promise<string> {
    let raw: Buffer;
    if (this.cfg.IMAGE_PROVIDER === "commons") raw = fs.readFileSync(posterPath);
    else try {
      raw = await this.generate(thumbnailBasePrompt(meta, ratio), ratio, `${seed}-thumb`);
    } catch (err) {
      this.log.warn({ err: String(err) }, "thumbnail base generation failed; falling back to the poster image");
      raw = fs.readFileSync(posterPath);
    }
    const { width, height } = THUMBNAIL_DIMENSIONS[ratio];
    await sharp(raw).resize(width, height, { fit: "cover", position: "attention" }).jpeg({ quality: 93 }).toFile(basePath);
    return renderThumbnail({
      jobId,
      ratio,
      imagePath: basePath,
      headline: meta.thumbnailHeadline,
      subtitle: meta.thumbnailSubtitle,
      badgeText: meta.thumbnailBadge,
      benefits: meta.thumbnailBenefits,
      channelName: brand?.channelName ?? this.cfg.CHANNEL_NAME,
      channelLogoPath: brand?.channelLogoPath,
      showChannelBrand: brand?.showChannelBrand,
      outPath,
      log: this.log,
    });
  }

  private async generate(prompt: string, ratio: AspectRatio, seed: string): Promise<Buffer> {
    switch (this.cfg.IMAGE_PROVIDER) {
      case "gemini":
        return this.cfg.GEMINI_IMAGE_MODEL.startsWith("imagen") ? this.imagen(prompt, ratio) : this.geminiImage(prompt, ratio);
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

  /** Free Gemini text-model vision call: the candidate that best shows the subject with no text/watermark. */
  private async chooseImage(cands: Array<{ image: CommonsImage; data: Buffer }>, meta: GeneratedMetadata): Promise<number> {
    if (!this.cfg.GEMINI_API_KEY) return -1;
    const parts: unknown[] = [
      {
        text: [
          `Pick the best background image for a devotional video about: ${meta.subject ?? meta.title}.`,
          "It must clearly show that deity/subject (correct iconography), be a single dignified depiction (painting, illustration or idol),",
          "and have NO visible text, captions, signatures, watermarks or logos. Prefer beautiful, colourful, well-lit artwork.",
          `There are ${cands.length} images, numbered 0..${cands.length - 1} in order. Reply JSON {"best": n} or {"best": -1} if none is acceptable.`,
        ].join(" "),
      },
    ];
    for (const c of cands) {
      const small = await sharp(c.data).resize(512, 512, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer();
      parts.push({ inlineData: { mimeType: "image/jpeg", data: small.toString("base64") } });
    }
    const body = await geminiGenerate<{ candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }>({
      key: this.cfg.GEMINI_API_KEY,
      primary: this.cfg.GEMINI_TEXT_MODEL,
      kind: "text",
      what: "Gemini image pick",
      timeoutMs: 90_000,
      body: { contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", temperature: 0 } },
    });
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const best = Number((JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? "{}") as { best?: unknown }).best);
    this.log.info({ best, options: cands.map((c) => c.image.title) }, "Gemini picked poster image");
    return Number.isInteger(best) ? best : -1;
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
