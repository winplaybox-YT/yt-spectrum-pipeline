import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { PipelineOrchestrator, type EnqueueRequest } from "./pipelineOrchestrator.js";
import { startServer } from "./server.js";
import { authorizeInteractive } from "./youtubePublisher.js";
import { YouTubeSource, parseYouTubeUrl } from "./youtubeSource.js";
import { toUtcIso } from "./lib/time.js";
import { loadStudioRequest } from "./studio.js";

const HELP = `yt-spectrum-pipeline

  run <url...>       Process video / Shorts / channel / playlist URLs end-to-end
      --ratio auto|16:9|9:16     auto = Shorts -> 9:16, videos -> 16:9 (default auto)
      --schedule "2026-12-10 18:00"  first publish time (local time in --tz, or ISO with offset); omit = publish now
      --tz Asia/Kolkata          timezone for --schedule (default DEFAULT_TIMEZONE)
      --interval 24h             gap between scheduled videos of a batch (default 24h)
      --include all|videos|shorts  channel filter (default all)
      --limit N                  max videos from a channel
      --batch file               newline list or JSON array of URLs (or JSON EnqueueRequest)
      --no-upload                stop after rendering (review the mp4/thumbnail first)
      --audio-file x.mp3         use a local mp3 instead of OVD (testing)
      --title "..."              source title for --audio-file runs without OVD/YouTube keys
      --studio dir               Song to Short Studio request folder (request.json + optional poster/thumbnail image/video.*)
      --schedule auto            next free daily slot (08:00 / 13:00 / 19:30 in --tz, after the latest scheduled video)
  list <channel-url>  Preview what a channel expands to (no jobs created)
  inspect <video-url> Inspect an existing YouTube video (1 quota unit)
  update <video-url>  Update an existing YouTube video's metadata/thumbnail (no video re-upload)
  status [jobId]      Show jobs
  retry <jobId>       Re-run a failed job from its failed stage
  recover             Check YouTube API health (channels.list) and resume QUEUED_YT_LIMIT / QUEUED_THUMBNAIL_ONLY / QUEUED_YT_UPDATE jobs
  worker              Keep processing queued/deferred jobs (15-min API health recovery + drain)
  serve               HTTP API + webhook (API_TOKEN / WEBHOOK_SECRET) with a background worker
  auth                One-time YouTube OAuth consent; prints YT_REFRESH_TOKEN
  time "<local>"      Show the UTC ISO value a schedule converts to`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      ratio: { type: "string" },
      schedule: { type: "string" },
      tz: { type: "string" },
      interval: { type: "string" },
      include: { type: "string" },
      limit: { type: "string" },
      batch: { type: "string" },
      "no-upload": { type: "boolean" },
      "audio-file": { type: "string" },
      title: { type: "string" },
      description: { type: "string" },
      tags: { type: "string" },
      announcement: { type: "string" },
      thumbnail: { type: "string" },
      studio: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, ...args] = positionals;
  if (!cmd || values.help) return console.log(HELP);
  const cfg = config();

  switch (cmd) {
    case "run": {
      let req: EnqueueRequest = { urls: args };
      if (values.batch) {
        const raw = fs.readFileSync(values.batch, "utf8").trim();
        const parsed = raw.startsWith("[") || raw.startsWith("{") ? JSON.parse(raw) : raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
        req = Array.isArray(parsed) ? { urls: [...args, ...parsed] } : { ...parsed, urls: [...args, ...(parsed.urls ?? []), ...(parsed.url ? [parsed.url] : [])] };
      }
      req = {
        ...req,
        ratio: (values.ratio as EnqueueRequest["ratio"]) ?? req.ratio ?? "auto",
        schedule: values.schedule ?? req.schedule,
        timezone: values.tz ?? req.timezone,
        interval: values.interval ?? req.interval,
        include: (values.include as EnqueueRequest["include"]) ?? req.include,
        limit: values.limit ? Number(values.limit) : req.limit,
        upload: values["no-upload"] ? false : req.upload,
        audioFile: values["audio-file"] ? path.resolve(values["audio-file"]) : undefined,
        title: values.title,
      };
      if (values.studio) {
        const st = loadStudioRequest(path.resolve(values.studio));
        req = { ...req, urls: [st.url], ratio: (values.ratio as EnqueueRequest["ratio"]) ?? st.ratio, studio: { options: st.options, posterFile: st.posterFile, thumbnailFile: st.thumbnailFile, videoFile: st.videoFile, logoFile: st.logoFile } };
        logger.info({ request: st.options.request, poster: st.posterFile ? "user" : st.videoFile ? "video-frame" : "generated", thumbnail: st.thumbnailFile ? "user" : "poster-plus-title", video: st.videoFile ? "user" : "none", logo: st.logoFile ? "user" : "default" }, "studio request");
      }
      if (!req.urls.length) throw new Error("run: give at least one URL (or --batch)");
      const orch = new PipelineOrchestrator(cfg, logger);
      const jobs = await orch.enqueue(req);
      logger.info({ jobs: jobs.length }, "jobs queued");
      // Lets the workflow report only this request's jobs (the store also holds the channel's earlier ones).
      if (process.env.RUN_JOBS_FILE) fs.writeFileSync(process.env.RUN_JOBS_FILE, JSON.stringify(jobs.map((j) => j.id)));
      const done = await orch.drain(jobs.map((j) => j.id));
      const all = jobs.map((j) => done.find((d) => d.id === j.id) ?? orch.store.get(j.id) ?? j);
      console.table(all.map((j) => ({ id: j.id, state: j.state, ratio: j.ratio, publishAt: j.publishAt ?? "now", youtube: j.youtubeUrl ?? "", video: j.assets.videoPath ?? "", note: j.lastError ?? "" })));
      if (all.some((j) => j.state === "failed")) process.exitCode = 1;
      return;
    }
    case "list": {
      const ref = parseYouTubeUrl(args[0] ?? "");
      if (ref.kind !== "channel") throw new Error("list: give a channel URL");
      const items = await new YouTubeSource(cfg).listChannel(ref, (values.include as "all") ?? "all", values.limit ? Number(values.limit) : undefined);
      console.table(items.map((i) => ({ id: i.videoId, short: i.isShort, sec: i.durationSec, title: i.title.slice(0, 60) })));
      console.log(`${items.filter((i) => !i.isShort).length} videos, ${items.filter((i) => i.isShort).length} shorts`);
      return;
    }
    case "inspect": {
      const orch = new PipelineOrchestrator(cfg, logger);
      const info = await orch.inspectYouTubeVideo(args[0] ?? "");
      console.log(JSON.stringify(info, null, 2));
      if (!info.exists) process.exitCode = 1;
      return;
    }
    case "update": {
      const orch = new PipelineOrchestrator(cfg, logger);
      const target = args[0] ?? "";
      let title = values.title;
      let description = values.description ?? "";
      let tags = values.tags ? values.tags.split(",").map((s) => s.trim()).filter(Boolean) : [];
      if (values.announcement && !title) {
        const reopt = await orch.reoptimizeVideo({ url: target, announcement: values.announcement, ratio: (values.ratio as EnqueueRequest["ratio"]) ?? "auto" });
        title = reopt.suggested.title;
        description = description || reopt.suggested.description;
        if (!tags.length) tags = reopt.suggested.tags;
      }
      if (!title) throw new Error("update: pass --title or --announcement");
      const prepared = await orch.prepareUpdate({
        url: target,
        ratio: values.ratio === "16:9" || values.ratio === "9:16" ? values.ratio : undefined,
        title,
        description,
        tags,
        announcement: values.announcement,
        thumbnailFile: values.thumbnail ? path.resolve(values.thumbnail) : undefined,
      });
      const job = await orch.runJob(prepared.id);
      console.log(JSON.stringify({ id: job.id, state: job.state, youtube: job.youtubeUrl, thumbnailSet: job.thumbnailSet, deferredUntil: job.deferredUntil, error: job.lastError }, null, 2));
      return;
    }
    case "status": {
      const orch = new PipelineOrchestrator(cfg, logger);
      if (args[0]) return console.log(JSON.stringify(orch.store.get(args[0]) ?? null, null, 2));
      console.table(orch.store.list().map((j) => ({ id: j.id, state: j.state, ratio: j.ratio, publishAt: j.publishAt ?? "", youtube: j.youtubeUrl ?? "", deferredUntil: j.deferredUntil ?? "", error: j.lastError ?? "" })));
      return;
    }
    case "retry": {
      const orch = new PipelineOrchestrator(cfg, logger);
      orch.retry(args[0] ?? "");
      const job = await orch.runJob(args[0] ?? "");
      console.log(JSON.stringify({ id: job.id, state: job.state, youtube: job.youtubeUrl, error: job.lastError }, null, 2));
      return;
    }
    case "recover": {
      const orch = new PipelineOrchestrator(cfg, logger);
      const res = await orch.recoverQueuedUploads(Date.now(), true);
      console.log(JSON.stringify({ checked: res.checked, healthy: res.healthy, nextCheckAt: res.nextCheckAt, processed: res.processed.map((j) => ({ id: j.id, state: j.state, youtube: j.youtubeUrl, deferredUntil: j.deferredUntil, error: j.lastError })) }, null, 2));
      return;
    }
    case "worker":
      return new PipelineOrchestrator(cfg, logger).loop();
    case "serve": {
      const orch = new PipelineOrchestrator(cfg, logger);
      startServer(cfg, orch, logger);
      return orch.loop();
    }
    case "auth": {
      const token = await authorizeInteractive(cfg, logger);
      console.log(`\nAdd to .env:\nYT_REFRESH_TOKEN=${token}\n`);
      return;
    }
    case "time":
      return console.log(toUtcIso(args.join(" "), values.tz ?? cfg.DEFAULT_TIMEZONE));
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().catch((err) => {
  logger.error({ err: err instanceof Error ? err.message : String(err) }, "fatal");
  process.exit(1);
});
