import { staticFile } from "remotion";
import type { CaptionPlacement, CaptionStyle, Size3, SpectrumPosition, SpectrumStyle } from "./layout";

export type Ratio = "16:9" | "9:16";

export interface CaptionLine {
  start: number;
  end: number;
  words: Array<{ start: number; end: number; word: string }>;
}

export interface SpectrumVideoProps {
  ratio: Ratio;
  /** Full-fidelity track muxed into the output. Relative paths resolve against the bundle's public dir. */
  audioSrc: string;
  /** Optional downsampled mono copy used only for visualisation (keeps browser memory low on long tracks). */
  analysisSrc?: string;
  posterSrc: string;
  accentFrom: string;
  accentTo: string;
  barCount: number;
  kenBurns: boolean;
  beatPulse: boolean;
  captions?: CaptionLine[];
  spectrumStyle?: SpectrumStyle;
  spectrumPosition?: SpectrumPosition;
  spectrumSize?: Size3;
  captionStyle?: CaptionStyle;
  captionSize?: Size3;
  captionPlacement?: CaptionPlacement;
  /** Sung-word colour (default accentFrom). */
  captionColor?: string;
  /** 0..1 darkening behind the spectrum + captions, measured from the poster (bright/busy art -> stronger). */
  scrim?: number;
  [key: string]: unknown;
}

export interface ThumbnailProps {
  ratio: Ratio;
  imageSrc: string;
  headline: string;
  subtitle?: string;
  badgeText?: string;
  benefits?: string[];
  channelName?: string;
  channelLogoSrc?: string;
  showChannelBrand?: boolean;
  accentFrom: string;
  accentTo: string;
  [key: string]: unknown;
}

export const FPS = 30;

export const SIZES: Record<Ratio, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
};

export const THUMB_SIZES: Record<Ratio, { width: number; height: number }> = {
  "16:9": { width: 1280, height: 720 },
  "9:16": { width: 1080, height: 1920 },
};

export const resolveSrc = (src: string): string => (/^(https?:|data:|blob:)/.test(src) ? src : staticFile(src.replace(/^\/+/, "")));

export const defaultSpectrumProps = (ratio: Ratio): SpectrumVideoProps => ({
  ratio,
  audioSrc: "sample/sample.mp3",
  posterSrc: ratio === "9:16" ? "sample/poster-9x16.jpg" : "sample/poster-16x9.jpg",
  accentFrom: "#7cf7ff",
  accentTo: "#ff4fd8",
  barCount: ratio === "9:16" ? 48 : 64,
  kenBurns: true,
  beatPulse: true,
});

export const defaultThumbnailProps = (ratio: Ratio): ThumbnailProps => ({
  ratio,
  imageSrc: ratio === "9:16" ? "sample/poster-9x16.jpg" : "sample/poster-16x9.jpg",
  headline: "Feel Every Beat",
  accentFrom: "#ffe14d",
  accentTo: "#ff4fd8",
});
