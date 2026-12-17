export type AspectRatio = "16:9" | "9:16";
export type RatioOption = AspectRatio | "auto";

export const JOB_STATES = [
  "pending",
  "audio_ready",
  "assets_generated",
  "rendered",
  "QUEUED_YT_LIMIT",
  "QUEUED_THUMBNAIL_ONLY",
  "QUEUED_YT_UPDATE",
  "uploaded",
  "scheduled",
  "published",
  "updated",
  "failed",
] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface SourceMetadata {
  videoId: string;
  url: string;
  title: string;
  description: string;
  tags: string[];
  channelTitle?: string;
  durationSec?: number;
  isShort?: boolean;
  language?: string;
  thumbnailUrl?: string;
}

export interface GeneratedMetadata {
  mainKeyword?: string;
  title: string;
  description: string;
  tags: string[];
  thumbnailHeadline: string;
  thumbnailSubtitle?: string;
  thumbnailBadge?: string;
  thumbnailBenefits?: string[];
  visualDirection: string;
  /** Main subject in English (e.g. the deity a bhajan is about); drives image search and prompts. */
  subject?: string;
  /** English search phrases for a freely licensed reference image of the subject. */
  imageQueries?: string[];
  /** AI suggestions for the description's SEO sections (filled from the song and deity when missing). */
  topics?: string[];
  keywords?: string[];
  hashtags?: string[];
  queries?: string[];
}

export interface CaptionWord {
  start: number;
  end: number;
  word: string;
}

export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
  words: CaptionWord[];
}

export interface JobAssets {
  audioPath?: string;
  posterPath?: string;
  thumbnailBasePath?: string;
  thumbnailPath?: string;
  captionsPath?: string;
  imageCredit?: string;
  videoPath?: string;
}

export interface JobAttempt {
  stage: JobState;
  at: string;
  error: string;
}

export interface InspectedYouTubeVideo {
  videoId: string;
  url: string;
  exists: boolean;
  ownedByChannel?: boolean;
  channelId?: string;
  channelTitle?: string;
  title: string;
  description: string;
  tags: string[];
  categoryId?: string;
  privacyStatus?: string;
  publishAt?: string;
  publishedAt?: string;
  durationSec?: number;
  isShort?: boolean;
  thumbnailUrl?: string;
  thumbnails?: Record<string, { url?: string; width?: number; height?: number }>;
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
}

export interface VideoUpdatePayload {
  videoId: string;
  title: string;
  description: string;
  tags: string[];
  categoryId?: string;
  announcement?: string;
  metadataUpdated?: boolean;
  generateThumbnail?: boolean;
  thumbnailHeadline?: string;
  visualDirection?: string;
  thumbnailBaseUrl?: string;
}

export interface Job {
  id: string;
  idempotencyKey: string;
  sourceUrl: string;
  ratio: AspectRatio;
  publishAt?: string;
  state: JobState;
  failedStage?: JobState;
  source?: SourceMetadata;
  metadata?: GeneratedMetadata;
  update?: VideoUpdatePayload;
  assets: JobAssets;
  audioDurationSec?: number;
  youtubeVideoId?: string;
  youtubeUrl?: string;
  thumbnailSet?: boolean;
  attempts: JobAttempt[];
  createdAt: string;
  updatedAt: string;
}

export interface Dimensions {
  width: number;
  height: number;
}

export const VIDEO_DIMENSIONS: Record<AspectRatio, Dimensions> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
};

export const THUMBNAIL_DIMENSIONS: Record<AspectRatio, Dimensions> = {
  "16:9": { width: 1280, height: 720 },
  "9:16": { width: 1080, height: 1920 },
};

export const FPS = 30;

export {
  SPECTRUM_STYLES,
  SPECTRUM_POSITIONS,
  SIZES3,
  DENSITIES,
  CAPTION_STYLES,
  CAPTION_PLACEMENTS,
  type SpectrumStyle,
  type SpectrumPosition,
  type Size3,
  type Density,
  type CaptionStyle,
  type CaptionPlacement,
} from "./remotion/layout.js";
import type { CaptionPlacement, CaptionStyle, Density, Size3, SpectrumPosition, SpectrumStyle } from "./remotion/layout.js";
export type Privacy = "public" | "unlisted" | "private";

/** Choices made on the Song to Short Studio page; every field is optional (missing = pipeline default). */
export interface StudioOptions {
  /** Studio request id (folder on the spectrum-uploads branch). */
  request?: string;
  mode?: "repurpose" | "update";
  videoId?: string;
  announcement?: string;
  categoryId?: string;
  generateThumbnail?: boolean;
  thumbnailHeadline?: string;
  thumbnailSubtitle?: string;
  thumbnailBadge?: string;
  thumbnailBenefits?: string[];
  channelName?: string;
  showChannelBrand?: boolean;
  thumbnailBaseUrl?: string;
  title?: string;
  description?: string;
  tags?: string[];
  spectrumStyle?: SpectrumStyle;
  spectrumPosition?: SpectrumPosition;
  spectrumSize?: Size3;
  /** Number of bars: low / medium / high. */
  spectrumDensity?: Density;
  /** Spectrum gradient; missing = picked from the poster's dominant colour. */
  spectrumColors?: { from: string; to: string };
  captionStyle?: CaptionStyle;
  captionSize?: Size3;
  /** Lyrics under or above the spectrum. */
  captionPlacement?: CaptionPlacement;
  /** Colour of the sung word; missing = the spectrum's main colour. */
  captionColor?: string;
  /** false = spectrum only, no lyrics captions. */
  captions?: boolean;
  /** Visibility of an immediate upload (a scheduled one is private until publishAt). */
  privacy?: Privacy;
  /** false = no image-based scrim (a light fixed one). */
  autoContrast?: boolean;
  /** Declare altered/synthetic visuals to YouTube (status.containsSyntheticMedia). */
  aiDisclosure?: boolean;
  /** When this request was attached to the job (same-title uploads before it are not reused). */
  appliedAt?: string;
  /** The user uploaded these images; they replace the generated ones. */
  userPoster?: boolean;
  userThumbnail?: boolean;
  /** The user supplied video.(mp4|m4v|mov|webm); its representative frame can replace the generated poster. */
  userVideo?: boolean;
  userLogo?: boolean;
}
