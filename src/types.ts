export type AspectRatio = "16:9" | "9:16";
export type RatioOption = AspectRatio | "auto";

export const JOB_STATES = ["pending", "audio_ready", "assets_generated", "rendered", "uploaded", "scheduled", "published", "failed"] as const;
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
  title: string;
  description: string;
  tags: string[];
  thumbnailHeadline: string;
  visualDirection: string;
  /** Main subject in English (e.g. the deity a bhajan is about); drives image search and prompts. */
  subject?: string;
  /** English search phrases for a freely licensed reference image of the subject. */
  imageQueries?: string[];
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
