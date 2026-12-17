import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import { z } from "zod";
import { overlayLayout, paletteFromPixels, scrimFor, type LayoutInput } from "./remotion/layout.js";
import {
  CAPTION_PLACEMENTS,
  CAPTION_STYLES,
  DENSITIES,
  SIZES3,
  SPECTRUM_POSITIONS,
  SPECTRUM_STYLES,
  THUMBNAIL_DIMENSIONS,
  VIDEO_DIMENSIONS,
  type AspectRatio,
  type StudioOptions,
} from "./types.js";

const HEX = z.string().regex(/^#[0-9a-fA-F]{6}$/, "expected a #rrggbb colour");

/** request.json written by the Song to Short Studio page (docs/) next to the optional poster/thumbnail uploads. */
const RequestSchema = z.object({
  url: z.string().url(),
  mode: z.enum(["repurpose", "update"]).optional(),
  videoId: z.string().max(32).optional(),
  announcement: z.string().max(1000).optional(),
  categoryId: z.string().max(16).optional(),
  generateThumbnail: z.boolean().optional(),
  thumbnailHeadline: z.string().max(120).optional(),
  thumbnailSubtitle: z.string().max(140).optional(),
  thumbnailBadge: z.string().max(80).optional(),
  thumbnailBenefits: z.array(z.string().max(60)).max(6).optional(),
  channelName: z.string().max(80).optional(),
  showChannelBrand: z.boolean().optional(),
  thumbnailBaseUrl: z.string().url().optional(),
  ratio: z.enum(["auto", "16:9", "9:16"]).default("auto"),
  title: z.string().max(100).optional(),
  description: z.string().max(5000).optional(),
  tags: z.array(z.string().max(60)).max(60).optional(),
  spectrumStyle: z.enum(SPECTRUM_STYLES).optional(),
  spectrumPosition: z.enum(SPECTRUM_POSITIONS).optional(),
  spectrumSize: z.enum(SIZES3).optional(),
  spectrumDensity: z.enum(DENSITIES).optional(),
  spectrumColors: z.object({ from: HEX, to: HEX }).strict().optional(),
  captions: z.boolean().optional(),
  captionStyle: z.enum(CAPTION_STYLES).optional(),
  captionSize: z.enum(SIZES3).optional(),
  captionPlacement: z.enum(CAPTION_PLACEMENTS).optional(),
  captionColor: HEX.optional(),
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
  videoFile?: string;
  logoFile?: string;
}

const IMAGE = /^(poster|thumbnail|logo)\.(jpe?g|png|webp)$/i;
const VIDEO = /^video\.(mp4|m4v|mov|webm)$/i;
const blank = (s?: string) => (s?.trim() ? s.trim() : undefined);
const run = promisify(execFile);

function findAsset(files: string[], kind: string, pattern: RegExp): string | undefined {
  return files.filter((name) => pattern.test(name) && name.toLowerCase().startsWith(`${kind}.`)).sort((a, b) => a.localeCompare(b))[0];
}

/** Read a studio request folder: request.json + optional poster / thumbnail / logo images and video.(mp4|m4v|mov|webm). */
export function loadStudioRequest(dir: string): StudioRequest {
  const raw = RequestSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, "request.json"), "utf8")));
  const files = fs.readdirSync(dir);
  const find = (kind: string) => {
    const f = findAsset(files, kind, IMAGE);
    return f ? path.join(dir, f) : undefined;
  };
  const posterFile = find("poster");
  const thumbnailFile = find("thumbnail");
  const videoName = findAsset(files, "video", VIDEO);
  const videoFile = videoName ? path.join(dir, videoName) : undefined;
  const logoFile = find("logo");
  const tags = raw.tags?.map((t) => t.trim()).filter(Boolean);
  const benefits = raw.thumbnailBenefits?.map((b) => b.trim()).filter(Boolean);
  return {
    url: raw.url,
    ratio: raw.ratio,
    posterFile,
    thumbnailFile,
    videoFile,
    logoFile,
    options: {
      request: path.basename(path.resolve(dir)),
      mode: raw.mode,
      videoId: blank(raw.videoId),
      announcement: blank(raw.announcement),
      categoryId: blank(raw.categoryId),
      generateThumbnail: raw.generateThumbnail,
      thumbnailHeadline: blank(raw.thumbnailHeadline),
      thumbnailSubtitle: blank(raw.thumbnailSubtitle),
      thumbnailBadge: blank(raw.thumbnailBadge),
      thumbnailBenefits: benefits?.length ? benefits : undefined,
      channelName: blank(raw.channelName),
      showChannelBrand: raw.showChannelBrand,
      thumbnailBaseUrl: blank(raw.thumbnailBaseUrl),
      title: blank(raw.title),
      description: blank(raw.description),
      tags: tags?.length ? tags : undefined,
      spectrumStyle: raw.spectrumStyle,
      spectrumPosition: raw.spectrumPosition,
      spectrumSize: raw.spectrumSize,
      spectrumDensity: raw.spectrumDensity,
      spectrumColors: raw.spectrumColors && { from: raw.spectrumColors.from.toLowerCase(), to: raw.spectrumColors.to.toLowerCase() },
      captions: raw.captions,
      captionStyle: raw.captionStyle,
      captionSize: raw.captionSize,
      captionPlacement: raw.captionPlacement,
      captionColor: raw.captionColor?.toLowerCase(),
      privacy: raw.privacy,
      autoContrast: raw.autoContrast,
      aiDisclosure: raw.aiDisclosure,
      userPoster: !!posterFile,
      userThumbnail: !!thumbnailFile,
      userVideo: !!videoFile,
      ...(logoFile ? { userLogo: true } : {}),
    },
  };
}

/** Extract a representative frame for a workflow video when no poster image was supplied. */
export async function extractVideoFrame(input: string, outPath: string): Promise<string> {
  await run("ffmpeg", ["-y", "-v", "error", "-i", input, "-vf", "thumbnail,scale=1920:1920:force_original_aspect_ratio=decrease", "-frames:v", "1", outPath]);
  return outPath;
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

export { scrimFor };

/** Measure the overlay band (where this layout puts spectrum + captions): bright, light or busy artwork gets a stronger scrim. */
export async function measureContrast(posterPath: string, layout: LayoutInput): Promise<Contrast> {
  const n = 96;
  const { data, info } = await sharp(posterPath).removeAlpha().greyscale().resize(n, n, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const { band } = overlayLayout(layout);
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

/** Spectrum colours from the poster: its dominant vivid hue (bright + a neighbouring hue); grey/dull art gets gold. */
export async function posterPalette(posterPath: string): Promise<{ from: string; to: string }> {
  const { data } = await sharp(posterPath).removeAlpha().resize(48, 48, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  return paletteFromPixels(data, 3);
}
