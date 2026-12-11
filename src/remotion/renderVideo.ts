import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import type { Logger } from "../logger.js";
import { ensureDir } from "../lib/fsx.js";
import { reportProgress } from "../progress.js";
import { COMPOSITIONS } from "./Root.js";
import type { Ratio, SpectrumVideoProps, ThumbnailProps } from "./props.js";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(here, "index.ts");

let bundlePromise: Promise<string> | undefined;

/** Bundle the Remotion project once per process. Job assets are staged into the bundle's public dir. */
export function getBundle(log?: Logger): Promise<string> {
  bundlePromise ??= (async () => {
    const t = Date.now();
    const outDir = await bundle({ entryPoint: ENTRY, publicDir: path.join(here, "..", "..", "public"), onProgress: () => undefined });
    log?.info({ ms: Date.now() - t, outDir }, "remotion bundle ready");
    return outDir;
  })();
  return bundlePromise;
}

/** Copy files into <bundle>/public/jobs/<jobId>/ and return their staticFile()-relative paths. */
export async function stageAssets(jobId: string, files: Record<string, string>): Promise<Record<string, string>> {
  const serveDir = await getBundle();
  const rel = path.posix.join("jobs", jobId);
  const dir = ensureDir(path.join(serveDir, "public", rel));
  const out: Record<string, string> = {};
  for (const [key, file] of Object.entries(files)) {
    const name = `${key}${path.extname(file)}`;
    fs.copyFileSync(file, path.join(dir, name));
    out[key] = path.posix.join(rel, name);
  }
  return out;
}

export async function unstageAssets(jobId: string): Promise<void> {
  if (!bundlePromise) return;
  fs.rmSync(path.join(await bundlePromise, "public", "jobs", jobId), { recursive: true, force: true });
}

/** Mono, downsampled WAV used only by useAudioData()/visualizeAudio() so long tracks fit in browser memory. */
export async function makeAnalysisTrack(mp3: string, dest: string, sampleRate: number): Promise<string | undefined> {
  try {
    await run("ffmpeg", ["-y", "-v", "error", "-i", mp3, "-ac", "1", "-ar", String(sampleRate), "-c:a", "pcm_s16le", dest]);
    return dest;
  } catch {
    return undefined;
  }
}

export async function probeDurationSeconds(file: string): Promise<number | undefined> {
  try {
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
    const n = Number(stdout.trim());
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

export interface RenderVideoInput {
  jobId: string;
  ratio: Ratio;
  audioPath: string;
  posterPath: string;
  captions?: SpectrumVideoProps["captions"];
  outPath: string;
  concurrency?: number | string | null;
  crf?: number;
  timeoutMs?: number;
  analysisSampleRate?: number;
  style?: Partial<Pick<SpectrumVideoProps, "accentFrom" | "accentTo" | "barCount" | "kenBurns" | "beatPulse" | "spectrumStyle" | "spectrumPosition" | "spectrumSize" | "captionStyle" | "captionSize" | "captionPlacement" | "captionColor" | "scrim">>;
  log?: Logger;
}

export async function renderVideo(input: RenderVideoInput): Promise<{ outPath: string; durationInFrames: number; seconds: number }> {
  const { jobId, ratio, log } = input;
  const serveUrl = await getBundle(log);
  const workDir = path.dirname(input.outPath);
  const analysis = await makeAnalysisTrack(input.audioPath, path.join(workDir, "analysis.wav"), input.analysisSampleRate ?? 22050);
  const staged = await stageAssets(jobId, { audio: input.audioPath, poster: input.posterPath, ...(analysis ? { analysis } : {}) });
  try {
    const inputProps: SpectrumVideoProps = {
      ratio,
      audioSrc: staged.audio as string,
      analysisSrc: staged.analysis,
      posterSrc: staged.poster as string,
      accentFrom: "#7cf7ff",
      accentTo: "#ff4fd8",
      barCount: ratio === "9:16" ? 48 : 64,
      kenBurns: true,
      beatPulse: true,
      ...(input.captions?.length ? { captions: input.captions.map(({ start, end, words }) => ({ start, end, words })) } : {}),
      ...Object.fromEntries(Object.entries(input.style ?? {}).filter(([, v]) => v !== undefined)),
    };
    const composition = await selectComposition({ serveUrl, id: COMPOSITIONS.video[ratio], inputProps, timeoutInMilliseconds: input.timeoutMs });
    let lastPct = -10;
    const tmpOut = `${input.outPath}.part.mp4`;
    await renderMedia({
      serveUrl,
      composition,
      inputProps,
      codec: "h264",
      audioCodec: "aac",
      audioBitrate: "320k",
      pixelFormat: "yuv420p",
      crf: input.crf ?? 20,
      concurrency: parseConcurrency(input.concurrency),
      timeoutInMilliseconds: input.timeoutMs,
      outputLocation: tmpOut,
      overwrite: true,
      onProgress: ({ progress, renderedFrames }) => {
        const pct = Math.floor(progress * 100);
        reportProgress("render", pct, `${renderedFrames}/${composition.durationInFrames} frames`);
        if (pct >= lastPct + 10) {
          lastPct = pct;
          log?.info({ pct, renderedFrames, totalFrames: composition.durationInFrames }, "render progress");
        }
      },
    });
    fs.renameSync(tmpOut, input.outPath);
    return { outPath: input.outPath, durationInFrames: composition.durationInFrames, seconds: composition.durationInFrames / composition.fps };
  } finally {
    await unstageAssets(jobId);
  }
}

export interface RenderThumbnailInput {
  jobId: string;
  ratio: Ratio;
  imagePath: string;
  headline: string;
  subtitle?: string;
  badgeText?: string;
  benefits?: string[];
  channelName?: string;
  channelLogoPath?: string;
  showChannelBrand?: boolean;
  outPath: string;
  accentFrom?: string;
  accentTo?: string;
  log?: Logger;
}

/** YouTube custom thumbnails must be <= 2 MB; step JPEG quality down until it fits. */
export async function renderThumbnail(input: RenderThumbnailInput): Promise<string> {
  const serveUrl = await getBundle(input.log);
  const staged = await stageAssets(`${input.jobId}-thumb`, {
    image: input.imagePath,
    ...(input.channelLogoPath ? { logo: input.channelLogoPath } : {}),
  });
  try {
    const inputProps: ThumbnailProps = {
      ratio: input.ratio,
      imageSrc: staged.image as string,
      headline: input.headline,
      ...(input.subtitle ? { subtitle: input.subtitle } : {}),
      ...(input.badgeText ? { badgeText: input.badgeText } : {}),
      ...(input.benefits?.length ? { benefits: input.benefits } : {}),
      ...(input.channelName ? { channelName: input.channelName } : {}),
      ...(staged.logo ? { channelLogoSrc: staged.logo } : {}),
      ...(input.showChannelBrand !== undefined ? { showChannelBrand: input.showChannelBrand } : {}),
      accentFrom: input.accentFrom ?? "#ffe14d",
      accentTo: input.accentTo ?? "#ff9d1c",
    };
    const composition = await selectComposition({ serveUrl, id: COMPOSITIONS.thumbnail[input.ratio], inputProps });
    for (const q of [92, 85, 75, 65]) {
      await renderStill({ serveUrl, composition, inputProps, output: input.outPath, imageFormat: "jpeg", jpegQuality: q, overwrite: true });
      if (fs.statSync(input.outPath).size <= 2 * 1024 * 1024) break;
    }
    return input.outPath;
  } finally {
    await unstageAssets(`${input.jobId}-thumb`);
  }
}

function parseConcurrency(c: RenderVideoInput["concurrency"]): number | string | null {
  if (c === undefined || c === null || c === "") return Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2)));
  if (typeof c === "number") return c;
  return /%$/.test(c) ? c : Number(c);
}
