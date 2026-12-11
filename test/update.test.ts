import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { logger } from "../src/logger.js";
import { PipelineOrchestrator } from "../src/pipelineOrchestrator.js";
import { loadStudioRequest } from "../src/studio.js";
import { QuotaDeferredError, YouTubePublisher } from "../src/youtubePublisher.js";

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe("existing YouTube video inspect, re-optimize & update queue", () => {
  it("inspectVideo fetches snippet, status, statistics, and highest-res thumbnail in 1 call", async () => {
    const pub = new YouTubePublisher(
      loadConfig({ YT_CLIENT_ID: "id", YT_CLIENT_SECRET: "sec", YT_REFRESH_TOKEN: "ref" } as NodeJS.ProcessEnv),
      logger,
    );
    let calls = 0;
    (pub as unknown as { yt: unknown }).yt = {
      videos: {
        list: async (params: { part: string[]; id: string[] }) => {
          calls++;
          expect(params.part).toEqual(["snippet", "status", "statistics", "contentDetails"]);
          if (params.id[0] === "missing12345") return { data: { items: [] } };
          return {
            data: {
              items: [
                {
                  id: params.id[0],
                  snippet: {
                    channelId: "UC123",
                    channelTitle: "WinPlayBox",
                    title: "Old Title",
                    description: "Old Desc",
                    tags: ["tag1", "tag2"],
                    categoryId: "10",
                    thumbnails: { high: { url: "https://i.ytimg.com/vi/x/hqdefault.jpg" }, maxres: { url: "https://i.ytimg.com/vi/x/maxresdefault.jpg" } },
                  },
                  status: { privacyStatus: "private", publishAt: "2026-12-20T14:00:00Z" },
                  statistics: { viewCount: "1234", likeCount: "99" },
                  contentDetails: { duration: "PT55S" },
                },
              ],
            },
          };
        },
      },
    };

    const found = await pub.inspectVideo("aaaaaaaaaaa");
    expect(calls).toBe(1);
    expect(found).toMatchObject({
      exists: true,
      videoId: "aaaaaaaaaaa",
      channelTitle: "WinPlayBox",
      title: "Old Title",
      privacyStatus: "private",
      publishAt: "2026-12-20T14:00:00Z",
      thumbnailUrl: "https://i.ytimg.com/vi/x/maxresdefault.jpg",
      isShort: true,
    });

    const missing = await pub.inspectVideo("missing12345");
    expect(missing.exists).toBe(false);
  });

  it("reoptimizeVideo generates announcement-tailored SEO metadata without AI keys via fallback", async () => {
    const dir = tmp("reopt-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir, LLM_PROVIDER: "template" } as NodeJS.ProcessEnv), logger);
    const { suggested } = await orch.reoptimizeVideo({
      url: "https://youtu.be/aaaaaaaaaaa",
      announcement: "Mahashivratri 2026 Special",
      ratio: "9:16",
      current: { videoId: "aaaaaaaaaaa", title: "Mahakal Chalisa Lyrics", description: "Listen daily", tags: ["mahakal chalisa"] },
    });
    expect(suggested.title).toContain("#Shorts");
    expect(suggested.description).toContain("Mahashivratri 2026 Special");
    expect(suggested.tags.length).toBeGreaterThanOrEqual(5);
  });

  it("queues into QUEUED_YT_UPDATE on quotaExceeded and recovers without ever calling videos.insert", async () => {
    const dir = tmp("upd-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const thumbBuf = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 250, g: 180, b: 20 } } }).jpeg().toBuffer();
    const job = await orch.prepareUpdate({
      url: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
      ratio: "16:9",
      title: "Mahakal Chalisa New Announcement",
      description: "New updated description",
      tags: ["mahakal chalisa", "lord shiva"],
      categoryId: "10",
      announcement: "New release date",
      thumbnailBuffer: thumbBuf,
    });
    expect(job.state).toBe("QUEUED_YT_UPDATE");
    expect(fs.existsSync(job.assets.thumbnailPath!)).toBe(true);

    let healthy = false;
    let inserts = 0;
    let updates = 0;
    let thumbs = 0;
    (orch as unknown as { publisher: unknown }).publisher = {
      checkApiHealth: async () => (healthy ? { ok: true } : { ok: false, reason: "YouTube quotaExceeded", retryAt: new Date(Date.now() + 900_000).toISOString() }),
      upload: async () => {
        inserts++;
        throw new Error("videos.insert must NEVER be called for update jobs");
      },
      updateVideo: async () => {
        if (!healthy) throw new QuotaDeferredError("YouTube quotaExceeded", new Date(Date.now() + 900_000).toISOString(), "quota");
        updates++;
        return { videoId: "aaaaaaaaaaa", url: "https://youtu.be/aaaaaaaaaaa", title: "Mahakal Chalisa New Announcement", categoryId: "10" };
      },
      setThumbnail: async () => {
        thumbs++;
      },
    };

    const q = await orch.runJob(job.id);
    expect(q.state).toBe("QUEUED_YT_UPDATE");
    expect(inserts).toBe(0);

    healthy = true;
    const r = await orch.recoverQueuedUploads(Date.now(), true);
    expect(r.healthy).toBe(true);
    expect(inserts).toBe(0);
    expect(updates).toBe(1);
    expect(thumbs).toBe(1);
    const done = orch.store.get(job.id)!;
    expect(done.state).toBe("updated");
    expect(done.thumbnailSet).toBe(true);
    expect(done.update?.metadataUpdated).toBe(true);
  });

  it("moves to QUEUED_THUMBNAIL_ONLY if videos.update succeeds but thumbnails.set hits rateLimitExceeded", async () => {
    const dir = tmp("upd-th-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const thumbBuf = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 20, g: 20, b: 200 } } }).jpeg().toBuffer();
    const job = await orch.prepareUpdate({
      url: "https://youtu.be/bbbbbbbbbbb",
      ratio: "9:16",
      title: "Updated Shorts Title #Shorts",
      description: "Updated desc",
      tags: ["shorts"],
      thumbnailBuffer: thumbBuf,
    });

    let updates = 0;
    let thumbAllow = false;
    let thumbs = 0;
    (orch as unknown as { publisher: unknown }).publisher = {
      checkApiHealth: async () => ({ ok: true }),
      updateVideo: async () => {
        updates++;
        return { videoId: "bbbbbbbbbbb", url: "https://youtu.be/bbbbbbbbbbb", title: "Updated Shorts Title #Shorts", categoryId: "10" };
      },
      setThumbnail: async () => {
        if (!thumbAllow) throw new QuotaDeferredError("YouTube rateLimitExceeded", new Date(Date.now() + 900_000).toISOString(), "rate_limit");
        thumbs++;
      },
    };

    const q = await orch.runJob(job.id);
    expect(q.state).toBe("QUEUED_THUMBNAIL_ONLY");
    expect(q.update?.metadataUpdated).toBe(true);
    expect(updates).toBe(1);

    thumbAllow = true;
    await orch.recoverQueuedUploads(Date.now(), true);
    const done = orch.store.get(job.id)!;
    expect(done.state).toBe("updated");
    expect(done.thumbnailSet).toBe(true);
    expect(updates).toBe(1); // videos.update NOT repeated!
    expect(thumbs).toBe(1);
  });

  it("loads studio update requests from request.json", () => {
    const dir = tmp("st-upd-");
    fs.writeFileSync(
      path.join(dir, "request.json"),
      JSON.stringify({ url: "https://youtu.be/ccccccccccc", mode: "update", announcement: "New Hook", categoryId: "10", generateThumbnail: true, thumbnailHeadline: "नया अपडेट" }),
    );
    const st = loadStudioRequest(dir);
    expect(st.options.mode).toBe("update");
    expect(st.options.announcement).toBe("New Hook");
    expect(st.options.generateThumbnail).toBe(true);
  });

  it("distinguishes owned channel video vs third-party source video and finds prior Studio usage", async () => {
    const dir = tmp("hist-");
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir, YT_CLIENT_ID: "id", YT_CLIENT_SECRET: "sec", YT_REFRESH_TOKEN: "ref" } as NodeJS.ProcessEnv), logger);
    (orch as unknown as { publisher: unknown }).publisher = new YouTubePublisher(
      loadConfig({ DATA_DIR: dir, WORK_DIR: dir, YT_CLIENT_ID: "id", YT_CLIENT_SECRET: "sec", YT_REFRESH_TOKEN: "ref" } as NodeJS.ProcessEnv),
      logger,
    );
    const pub = (orch as unknown as { publisher: { yt: unknown } }).publisher;
    pub.yt = {
      channels: { list: async () => ({ data: { items: [{ id: "UC_MY_CHANNEL" }] } }) },
      videos: {
        list: async ({ id }: { id: string[] }) => ({
          data: {
            items: [
              {
                id: id[0],
                snippet: {
                  channelId: id[0] === "myvideo1234" ? "UC_MY_CHANNEL" : "UC_OTHER_SOURCE",
                  channelTitle: id[0] === "myvideo1234" ? "My Channel" : "Sattva Sandesh",
                  title: "Video",
                },
                status: { privacyStatus: "public" },
                contentDetails: { duration: "PT45S" },
              },
            ],
          },
        }),
      },
    };

    const other = await orch.inspectYouTubeVideo("https://www.youtube.com/shorts/glbxPOwNhuc");
    expect(other.ownedByChannel).toBe(false);
    expect(other.channelTitle).toBe("Sattva Sandesh");

    const mine = await orch.inspectYouTubeVideo("https://youtu.be/myvideo1234");
    expect(mine.ownedByChannel).toBe(true);

    const [job] = await orch.enqueue({ urls: ["https://www.youtube.com/shorts/glbxPOwNhuc"], ratio: "9:16" });
    orch.store.setState(job!.id, "published", { youtubeVideoId: "myvideo1234", youtubeUrl: "https://youtu.be/myvideo1234" });
    const hist = orch.findStudioHistory("glbxPOwNhuc");
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ state: "published", youtubeVideoId: "myvideo1234", youtubeUrl: "https://youtu.be/myvideo1234" });
  });
});
