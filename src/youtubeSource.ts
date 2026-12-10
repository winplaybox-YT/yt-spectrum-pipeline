import { google, type youtube_v3 } from "googleapis";
import type { Config } from "./config.js";
import { isoDurationToSeconds } from "./lib/time.js";
import { fetchWithTimeout } from "./lib/http.js";
import { PermanentError } from "./lib/retry.js";
import type { InspectedYouTubeVideo, SourceMetadata } from "./types.js";
import { youtubeOAuthClient } from "./youtubeAuth.js";

export type SourceRef =
  | { kind: "video"; videoId: string; shortUrl: boolean }
  | { kind: "channel"; by: "id" | "handle" | "username" | "custom"; value: string }
  | { kind: "playlist"; playlistId: string };

const VIDEO_ID = /^[\w-]{11}$/;

/** Parse a YouTube video, Shorts, channel (@handle, /channel/UC…, /c/…, /user/…) or playlist URL. */
export function parseYouTubeUrl(input: string): SourceRef {
  const raw = input.trim();
  if (VIDEO_ID.test(raw)) return { kind: "video", videoId: raw, shortUrl: false };
  if (/^@[\w.-]+$/.test(raw)) return { kind: "channel", by: "handle", value: raw.slice(1) };
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new PermanentError(`Not a YouTube URL: ${input}`);
  }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtu.be") {
    const id = u.pathname.slice(1).split("/")[0] ?? "";
    if (VIDEO_ID.test(id)) return { kind: "video", videoId: id, shortUrl: false };
  }
  if (host !== "youtube.com" && host !== "youtube-nocookie.com") throw new PermanentError(`Not a YouTube URL: ${input}`);
  const parts = u.pathname.split("/").filter(Boolean);
  const [first = "", second = ""] = parts;
  const v = u.searchParams.get("v");
  if (first === "watch" && v && VIDEO_ID.test(v)) return { kind: "video", videoId: v, shortUrl: false };
  if (["shorts", "live", "embed", "v"].includes(first) && VIDEO_ID.test(second)) return { kind: "video", videoId: second, shortUrl: first === "shorts" };
  const list = u.searchParams.get("list");
  if (first === "playlist" && list) return { kind: "playlist", playlistId: list };
  if (first.startsWith("@")) return { kind: "channel", by: "handle", value: decodeURIComponent(first.slice(1)) };
  if (first === "channel" && /^UC[\w-]{22}$/.test(second)) return { kind: "channel", by: "id", value: second };
  if (first === "user" && second) return { kind: "channel", by: "username", value: second };
  if (first === "c" && second) return { kind: "channel", by: "custom", value: second };
  throw new PermanentError(`Unsupported YouTube URL: ${input}`);
}

export type IncludeFilter = "all" | "videos" | "shorts";

export interface ListedVideo {
  videoId: string;
  url: string;
  title: string;
  isShort: boolean;
  durationSec?: number;
  publishedAt?: string;
}

export class YouTubeSource {
  private readonly yt: youtube_v3.Youtube;

  constructor(private readonly cfg: Config) {
    if (cfg.YOUTUBE_API_KEY) this.yt = google.youtube({ version: "v3", auth: cfg.YOUTUBE_API_KEY });
    else this.yt = google.youtube({ version: "v3", auth: youtubeOAuthClient(cfg) });
  }

  static available(cfg: Config): boolean {
    return !!cfg.YOUTUBE_API_KEY || !!(cfg.YT_REFRESH_TOKEN || cfg.YT_TOKEN_JSON);
  }

  async getVideo(videoId: string, shortUrlHint = false): Promise<SourceMetadata> {
    const res = await this.yt.videos.list({ part: ["snippet", "contentDetails"], id: [videoId] });
    const item = res.data.items?.[0];
    if (!item) throw new PermanentError(`YouTube video ${videoId} not found or private`);
    const meta = toMetadata(item);
    meta.isShort = shortUrlHint || (await isShort(videoId, meta.durationSec));
    return meta;
  }

  /** Single 1-unit videos.list lookup returning snippet, status, statistics, and contentDetails. */
  async inspectVideo(videoId: string): Promise<InspectedYouTubeVideo> {
    const res = await this.yt.videos.list({ part: ["snippet", "status", "statistics", "contentDetails"], id: [videoId] });
    const item = res.data.items?.[0];
    if (!item) {
      return { videoId, url: `https://youtu.be/${videoId}`, exists: false, title: "", description: "", tags: [] };
    }
    return toInspectedVideo(item);
  }

  async resolveChannelId(ref: Extract<SourceRef, { kind: "channel" }>): Promise<string> {
    if (ref.by === "id") return ref.value;
    if (ref.by === "handle" || ref.by === "username") {
      const res = await this.yt.channels.list({ part: ["id"], ...(ref.by === "handle" ? { forHandle: ref.value } : { forUsername: ref.value }) });
      const id = res.data.items?.[0]?.id;
      if (id) return id;
    }
    // /c/<custom> has no direct lookup: try it as a handle, then search (100 quota units) and accept only an exact match.
    const want = ref.value.replace(/^@/, "").toLowerCase();
    if (ref.by !== "handle") {
      const h = await this.yt.channels.list({ part: ["id"], forHandle: want });
      if (h.data.items?.[0]?.id) return h.data.items[0].id;
    }
    const s = await this.yt.search.list({ part: ["snippet"], q: ref.value, type: ["channel"], maxResults: 5 });
    const ids = (s.data.items ?? []).map((i) => i.snippet?.channelId).filter((x): x is string => !!x);
    if (ids.length) {
      const ch = await this.yt.channels.list({ part: ["snippet"], id: ids });
      const norm = (x?: string | null) => (x ?? "").replace(/^@/, "").replace(/\s+/g, "").toLowerCase();
      const hit = ch.data.items?.find((c) => norm(c.snippet?.customUrl) === norm(want) || norm(c.snippet?.title) === norm(want));
      if (hit?.id) return hit.id;
    }
    throw new PermanentError(`YouTube channel "${ref.value}" not found; use its /channel/UC… or /@handle URL`);
  }

  /** All uploads of a channel (oldest first), split into Shorts and long-form via the channel's UUSH Shorts playlist. */
  async listChannel(ref: Extract<SourceRef, { kind: "channel" }>, include: IncludeFilter = "all", limit?: number): Promise<ListedVideo[]> {
    const channelId = await this.resolveChannelId(ref);
    const uploads = `UU${channelId.slice(2)}`;
    const shortsList = await this.playlistIds(`UUSH${channelId.slice(2)}`).catch(() => undefined);
    const shortIds = new Set(shortsList ?? []);
    const ids = await this.playlistIds(uploads);
    const details = await this.videoDetails(ids);
    const out: ListedVideo[] = [];
    for (const d of details) {
      if (d.liveBroadcastContent && d.liveBroadcastContent !== "none") continue;
      const isShortVideo = shortsList ? shortIds.has(d.videoId) : await isShort(d.videoId, d.durationSec);
      if (include === "shorts" && !isShortVideo) continue;
      if (include === "videos" && isShortVideo) continue;
      out.push({ videoId: d.videoId, url: videoUrl(d.videoId, isShortVideo), title: d.title, isShort: isShortVideo, durationSec: d.durationSec, publishedAt: d.publishedAt });
    }
    out.sort((a, b) => (a.publishedAt ?? "").localeCompare(b.publishedAt ?? ""));
    return limit ? out.slice(0, limit) : out;
  }

  async listPlaylist(playlistId: string, limit?: number): Promise<ListedVideo[]> {
    const details = await this.videoDetails(await this.playlistIds(playlistId));
    const out: ListedVideo[] = [];
    for (const d of details) {
      const short = await isShort(d.videoId, d.durationSec);
      out.push({ videoId: d.videoId, url: videoUrl(d.videoId, short), title: d.title, isShort: short, durationSec: d.durationSec, publishedAt: d.publishedAt });
    }
    return limit ? out.slice(0, limit) : out;
  }

  private async playlistIds(playlistId: string): Promise<string[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const res = await this.yt.playlistItems.list({ part: ["contentDetails"], playlistId, maxResults: 50, pageToken });
      for (const it of res.data.items ?? []) if (it.contentDetails?.videoId) ids.push(it.contentDetails.videoId);
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
    return ids;
  }

  private async videoDetails(ids: string[]) {
    const out: Array<{ videoId: string; title: string; durationSec?: number; publishedAt?: string; liveBroadcastContent?: string }> = [];
    for (let i = 0; i < ids.length; i += 50) {
      const res = await this.yt.videos.list({ part: ["snippet", "contentDetails"], id: ids.slice(i, i + 50) });
      for (const it of res.data.items ?? []) {
        out.push({
          videoId: it.id as string,
          title: it.snippet?.title ?? "",
          durationSec: isoDurationToSeconds(it.contentDetails?.duration),
          publishedAt: it.snippet?.publishedAt ?? undefined,
          liveBroadcastContent: it.snippet?.liveBroadcastContent ?? undefined,
        });
      }
    }
    return out;
  }
}

export function videoUrl(id: string, short: boolean): string {
  return short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`;
}

function bestThumbnail(thumbs: youtube_v3.Schema$ThumbnailDetails | undefined): string | undefined {
  return thumbs?.maxres?.url ?? thumbs?.standard?.url ?? thumbs?.high?.url ?? thumbs?.medium?.url ?? thumbs?.default?.url ?? undefined;
}

export function toInspectedVideo(item: youtube_v3.Schema$Video, ownedChannelId?: string): InspectedYouTubeVideo {
  const id = item.id as string;
  const thumbs = item.snippet?.thumbnails;
  const durationSec = isoDurationToSeconds(item.contentDetails?.duration);
  const channelId = item.snippet?.channelId ?? undefined;
  return {
    videoId: id,
    url: `https://youtu.be/${id}`,
    exists: true,
    ...(ownedChannelId && channelId ? { ownedByChannel: ownedChannelId === channelId } : {}),
    channelId,
    channelTitle: item.snippet?.channelTitle ?? undefined,
    title: item.snippet?.title ?? "",
    description: item.snippet?.description ?? "",
    tags: item.snippet?.tags ?? [],
    categoryId: item.snippet?.categoryId ?? undefined,
    privacyStatus: item.status?.privacyStatus ?? undefined,
    publishAt: item.status?.publishAt ?? undefined,
    publishedAt: item.snippet?.publishedAt ?? undefined,
    durationSec,
    isShort: durationSec !== undefined && durationSec <= 60,
    thumbnailUrl: bestThumbnail(thumbs),
    thumbnails: thumbs as InspectedYouTubeVideo["thumbnails"],
    statistics: item.statistics
      ? {
          viewCount: item.statistics.viewCount ?? undefined,
          likeCount: item.statistics.likeCount ?? undefined,
          commentCount: item.statistics.commentCount ?? undefined,
        }
      : undefined,
  };
}

function toMetadata(item: youtube_v3.Schema$Video): SourceMetadata {
  const id = item.id as string;
  const thumbs = item.snippet?.thumbnails;
  return {
    videoId: id,
    url: videoUrl(id, false),
    title: item.snippet?.title ?? "",
    description: item.snippet?.description ?? "",
    tags: item.snippet?.tags ?? [],
    channelTitle: item.snippet?.channelTitle ?? undefined,
    durationSec: isoDurationToSeconds(item.contentDetails?.duration),
    language: item.snippet?.defaultAudioLanguage ?? item.snippet?.defaultLanguage ?? undefined,
    thumbnailUrl: bestThumbnail(thumbs),
  };
}

/** youtube.com/shorts/<id> answers 200 for a Short and redirects to /watch for a normal video. */
export async function isShort(videoId: string, durationSec?: number): Promise<boolean> {
  if (durationSec !== undefined && durationSec > 180) return false;
  try {
    const res = await fetchWithTimeout(`https://www.youtube.com/shorts/${videoId}`, { method: "HEAD", redirect: "manual", timeoutMs: 10_000 });
    if (res.status === 200) return true;
    if (res.status >= 300 && res.status < 400) return false;
  } catch {
    /* fall through to the duration heuristic */
  }
  return durationSec !== undefined && durationSec <= 60;
}
