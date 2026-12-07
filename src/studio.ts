import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { overlayBand } from "./remotion/props.js";
import { THUMBNAIL_DIMENSIONS, VIDEO_DIMENSIONS, SPECTRUM_POSITIONS, SPECTRUM_STYLES, type AspectRatio, type SpectrumPosition, type StudioOptions } from "./types.js";

/** request.json written by the Song to Short Studio page (docs/) next to the optional poster/thumbnail uploads. */
const RequestSchema = z.object({
  url: z.string().url(),
  ratio: z.enum(["auto", "16:9", "9:16"]).default("auto"),
  title: z.string().max(100).optional(),
  description: z.string().max(5000).optional(),
  tags: z.array(z.string().max(60)).max(60).optional(),
  spectrumStyle: z.enum(SPECTRUM_STYLES).optional(),
  spectrumPosition: z.enum(SPECTRUM_POSITIONS).optional(),
  captions: z.boolean().optional(),
  privacy: z.enum(["public", "unlisted", "private"]).optional(),
  autoContrast: z.boolean().optional(),
  aiDisclosure: z.boolean().optional(),
});

export interface StudioRequest {
  url: string;
  ratio: "auto" | AspectRatio;
  options: StudioOptions;
  posterFile?: string;
  thumbnailFile?: string;
}

const IMAGE = /^(poster|thumbnail)\.(jpe?g|png|webp)$/i;
const blank = (s?: string) => (s?.trim() ? s.trim() : undefined);

/** Read a studio request folder: request.json + optional poster.(jpg|png|webp) / thumbnail.(jpg|png|webp). */
export function loadStudioRequest(dir: string): StudioRequest {
  const raw = RequestSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, "request.json"), "utf8")));
  const files = fs.readdirSync(dir).filter((f) => IMAGE.test(f));
  const find = (kind: string) => {
    const f = files.find((n) => n.toLowerCase().startsWith(`${kind}.`));
    return f ? path.join(dir, f) : undefined;
  };
  const posterFile = find("poster");
  const thumbnailFile = find("thumbnail");
  const tags = raw.tags?.map((t) => t.trim()).filter(Boolean);
  return {
    url: raw.url,
    ratio: raw.ratio,
    posterFile,
    thumbnailFile,
    options: {
      request: path.basename(path.resolve(dir)),
      title: blank(raw.title),
      description: blank(raw.description),
      tags: tags?.length ? tags : undefined,
      spectrumStyle: raw.spectrumStyle,
      spectrumPosition: raw.spectrumPosition,
      captions: raw.captions,
      privacy: raw.privacy,
      autoContrast: raw.autoContrast,
      aiDisclosure: raw.aiDisclosure,
      userPoster: !!posterFile,
      userThumbnail: !!thumbnailFile,
    },
  };
}

/**
 * The user's poster at the exact video size. A close aspect ratio is cover-cropped (nothing important is lost);
 * anything else (square, the other orientation) is shown whole over a blurred, darkened copy of itself.
 */
export async function fitUserPoster(input: string | Buffer, ratio: AspectRatio, outPath: string): Promise<string> {
  const { width, height } = VIDEO_DIMENSIONS[ratio];
  const meta = await sharp(input).metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const w = (swap ? meta.height : meta.width) ?? width;
  const h = (swap ? meta.width : meta.height) ?? height;
  const off = Math.abs(Math.log(w / h / (width / height)));
  if (off < 0.12) {
    await sharp(input).rotate().resize(width, height, { fit: "cover", position: "attention" }).jpeg({ quality: 93, mozjpeg: true }).toFile(outPath);
    return outPath;
  }
  const bg = await sharp(input).rotate().resize(width, height, { fit: "cover" }).blur(40).modulate({ brightness: 0.5 }).toBuffer();
  const fg = await sharp(input).rotate().resize(width, height, { fit: "inside" }).toBuffer({ resolveWithObject: true });
  await sharp(bg)
    .composite([{ input: fg.data, left: Math.round((width - fg.info.width) / 2), top: Math.round((height - fg.info.height) / 2) }])
    .jpeg({ quality: 93, mozjpeg: true })
    .toFile(outPath);
  return outPath;
}

/** The user's thumbnail (text already on it) at YouTube's size, as a JPEG under the 2 MB limit. */
export async function fitUserThumbnail(input: string | Buffer, ratio: AspectRatio, outPath: string): Promise<string> {
  const { width, height } = THUMBNAIL_DIMENSIONS[ratio];
  for (const quality of [92, 85, 75, 65, 55]) {
    await sharp(input).rotate().resize(width, height, { fit: "cover", position: "attention" }).jpeg({ quality, mozjpeg: true }).toFile(outPath);
    if (fs.statSync(outPath).size <= 2 * 1024 * 1024) break;
  }
  return outPath;
}

export interface Contrast {
  /** Mean luminance of the overlay band, 0..1. */
  luminance: number;
  /** Detail (mean gradient magnitude) of the band, 0..1. */
  detail: number;
  /** Darkening applied behind the spectrum + captions, 0..1. */
  scrim: number;
}

/** Pure: how dark the scrim must be for white captions/spectrum to read on this band. */
export function scrimFor(luminance: number, detail: number): number {
  const s = 0.4 + Math.max(0, luminance - 0.25) * 0.9 + Math.min(detail, 0.25) * 0.8;
  return Math.round(Math.min(0.85, Math.max(0.4, s)) * 100) / 100;
}

/** Measure the overlay band of a poster: bright, light or busy artwork gets a stronger scrim. */
export async function measureContrast(posterPath: string, ratio: AspectRatio, position: SpectrumPosition): Promise<Contrast> {
  const n = 96;
  const { data, info } = await sharp(posterPath).removeAlpha().greyscale().resize(n, n, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const band = overlayBand(ratio, position);
  const y0 = Math.floor(band.top * info.height);
  const y1 = Math.ceil(band.bottom * info.height);
  let sum = 0;
  let grad = 0;
  let count = 0;
  for (let y = y0; y < y1; y++)
    for (let x = 0; x < info.width; x++) {
      const v = data[y * info.width + x]! / 255;
      sum += v;
      if (x + 1 < info.width && y + 1 < y1) grad += Math.abs(v - data[y * info.width + x + 1]! / 255) + Math.abs(v - data[(y + 1) * info.width + x]! / 255);
      count++;
    }
  const luminance = sum / Math.max(1, count);
  const detail = grad / Math.max(1, count);
  return { luminance, detail, scrim: scrimFor(luminance, detail) };
}
