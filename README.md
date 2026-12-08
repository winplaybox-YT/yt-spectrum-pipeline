# yt-spectrum-pipeline

YouTube URL / channel → OVD MP3 → AI metadata + poster + thumbnail → Remotion audio-spectrum video → YouTube upload (now or scheduled).

- **Video / Shorts URL** → only that video (Shorts render 9:16, videos 16:9).
- **Channel URL** (`@handle`, `/channel/UC…`, `/c/…`, `/user/…`) → every upload, videos **and** Shorts.
- **Playlist URL** → every item.

Standalone: does not touch the existing Remotion channel pipeline or OVD code; it only calls OVD's public API.

## Run it from GitHub (URL only)

[New issue → 🎵 Spectrum video](https://github.com/winplaybox-YT/yt-spectrum-pipeline/issues/new?template=spectrum.yml): paste the URL, pick the channel, submit. `request.yml` (no secrets) starts `repurpose.yml`, which comments the run link and the result on the issue and closes it. Only owners/members/collaborators can start a run. Or run **Actions → repurpose** by hand.

Secrets are winplaybox-YT org secrets shared with this repo (names tracked in [ecosystem-hub `config.json`](https://github.com/winplaybox-YT/ecosystem-hub/blob/main/config.json)):

| Secret | Needed for |
|---|---|
| `GEMINI_API_KEY` | every run (metadata, lyric fixes; free text quota) |
| `OVD_WORKER_KEY` | every run (MP3 via the OVD worker; URL from variable `OVD_WORKER_URL`, default `https://worker.winplaybox.in`) |
| `YT_TOKEN_<CHANNEL>` + `YT_TOKEN_<CHANNEL>_CLIENT` (or `YT_CLIENT_SECRET_JSON`) | uploads, and channel/playlist URLs |

Render-only runs (Upload = Nahi) attach the video, poster, thumbnail, captions and metadata as the `spectrum-renders` artifact for 7 days. Upload runs keep the job records per channel on the `spectrum-state` branch (in-flight renders in the Actions cache), so re-running a channel URL continues with the next videos and never uploads twice, even after the cache is evicted.

## Song to Short Studio (web page)

[Studio page](https://winplaybox-yt.github.io/yt-spectrum-pipeline/) (GitHub Pages, served from `docs/`): paste a video/Shorts URL, copy the ready-made image prompts (poster without text, thumbnail with overlay text), optionally upload your own poster and/or thumbnail, pick the spectrum style/position, edit title/description/tags, then publish now, at a time, or in the next free slot (`--schedule auto`).

- Login is a fine-grained GitHub token (this repo only: Contents + Actions read/write), kept in the browser's `localStorage`.
- The page writes `requests/<id>/request.json` (+ `poster.*` / `thumbnail.*`) to the `spectrum-uploads` branch and dispatches `repurpose.yml` with `studio=<id>`; the run writes `requests/<id>/result.json`, which the page polls. While a channel already has a run waiting, the request stays queued (its `request.json` carries the dispatch inputs) and `scripts/studio-queue.cjs` starts the oldest one when each run ends (plus a 15-min `queue.yml` cron), so you can keep adding videos; the page's **Meri queue** list shows each one's status.
- Uploaded images win; whatever is missing is generated as usual. Posters are fitted to the video size (blurred fill when the ratio differs), thumbnails to the thumbnail size under 2 MB.
- The overlay band of the poster is measured (brightness + detail) and the scrim, spectrum outline and caption plate get stronger on bright or busy images.
- CLI equivalent: `npm run pipeline -- run --studio <folder>`.
- `spectrum-uploads` is public like this repo: only upload images you are fine to publish.

## Pipeline

| State | Stage | Module |
|---|---|---|
| `pending` → `audio_ready` | Source metadata (YouTube Data API, falls back to OVD), MP3 via OVD `POST /api/resolve` → `POST /api/jobs {action:"mp3"}` → poll `GET /api/jobs/{id}` → `GET /api/jobs/{id}/file` | `youtubeSource.ts`, `ovdClient.ts` |
| → `assets_generated` | New title / description / tags / 2–5 word thumbnail headline + the song's subject (e.g. the deity); word-timed lyrics captions (faster-whisper, then Gemini fixes misheard lyrics); poster (no text) + thumbnail (headline rendered by Remotion) | `metadataGenerator.ts`, `captions.ts`, `imageGenerator.ts` |
| → `rendered` | `bundle` + `selectComposition` + `renderMedia` (H.264 + AAC 320k, 30 fps, duration = MP3 length) | `remotion/` |
| → `uploaded` | `videos.insert` (OAuth, auto refresh) | `youtubePublisher.ts` |
| → `scheduled` / `published` | `thumbnails.set`, verify `privacyStatus`/`publishAt` | `youtubePublisher.ts` |
| `failed` | `failedStage` + error stored; `retry <id>` resumes there | `pipelineOrchestrator.ts` |

Each stage retries transient errors (`STAGE_MAX_RETRIES`, exponential backoff) and reuses files already on disk. Jobs are keyed by `sha256(videoId|ratio)`, so re-submitting a URL or channel never creates duplicates; before uploading, the publisher also checks the channel's recent uploads for the same title. When `MAX_UPLOADS_PER_DAY` or the YouTube quota is hit, jobs are deferred to the next quota day (midnight Pacific) instead of failing. Temporary files (MP3, WAV, MP4) are deleted after success unless `KEEP_ARTIFACTS=true`. State lives in `DATA_DIR/jobs/<id>.json`; logs are JSON (pino) with secrets redacted.

## Setup

Requirements: Node 20+, `ffmpeg`/`ffprobe` on PATH (Remotion downloads its own headless Chrome on first render).

```bash
npm ci
cp .env.example .env
```

Fill in `.env`:

| Key | Where from |
|---|---|
| `OVD_API_KEY` | OVD backend `AUTOMATION_API_KEY`, or an `ovd_st_…` service token with `media:resolve` + `media:download` |
| `OVD_WORKER_URL`, `OVD_WORKER_KEY` | Instead of `OVD_API_KEY`: the OVD download worker (`POST /extract`, `POST /download {kind:"audio"}`, `X-Worker-Key`) |
| `YT_TOKEN_JSON` | Instead of the three `YT_*` values: a channel token JSON (google-auth `authorized_user` or `{refresh_token}` + `YT_CLIENT_SECRET_JSON`), e.g. Remotion's `YT_TOKEN_<CHANNEL>` |
| `GEMINI_API_KEY` | Google AI Studio (text + Imagen). Or `LLM_PROVIDER=openai` / `IMAGE_PROVIDER=openai` + `OPENAI_API_KEY` |
| `YT_CLIENT_ID`, `YT_CLIENT_SECRET` | Google Cloud console → OAuth client (Desktop app), YouTube Data API v3 enabled |
| `YT_REFRESH_TOKEN` | `npm run pipeline -- auth` (open the printed URL, choose the target channel) |
| `YOUTUBE_API_KEY` | Optional; used for reading source channels. Without it the OAuth client is used |
| `API_TOKEN`, `WEBHOOK_SECRET` | Any random strings, only for `serve` |

**Free poster art (`IMAGE_PROVIDER=commons`, default):** the subject's best freely licensed painting from Wikimedia Commons (CC0 / public domain / CC BY(-SA); NC/ND skipped). Off-topic hits are rejected, paintings beat temple photos, and Gemini's free text model (vision) picks the candidate without text/watermarks. When the painting has a plain backdrop (`POSTER_CUTOUT=true`, needs `rembg` from `requirements.txt`), the deity is cut out MindNest-style and placed large with a golden halo and rim glow; otherwise the full image sits in the upper part over a blurred copy. The credit line is appended to the description. `gemini`/`openai` = AI art (needs image quota), falling back to Commons on quota errors.

**Captions (`CAPTIONS=true`):** needs `pip install -r requirements.txt` (`faster-whisper`; also installs `rembg` for poster cut-outs). Runs without VAD (VAD drops sung vocals) and filters by confidence; karaoke lines render between the spectrum and the Shorts/player UI. Without Python/faster-whisper the video renders without captions. `WHISPER_MODEL` (`small` default), `WHISPER_LANGUAGE` (e.g. `hi`).

Custom thumbnails require a phone-verified channel; otherwise the video still uploads and the job notes the thumbnail error.

## Test one video end-to-end

```bash
# 1. Offline smoke test (no keys): local mp3, procedural art, no upload
LLM_PROVIDER=template IMAGE_PROVIDER=procedural KEEP_ARTIFACTS=true \
  npm run pipeline -- run "https://youtu.be/dQw4w9WgXcQ" --audio-file ./some.mp3 --title "Test" --no-upload
#    → work/<jobId>/video.mp4, poster.jpg, thumbnail.jpg

# 2. Real run, stop before upload to review the result
KEEP_ARTIFACTS=true npm run pipeline -- run "https://www.youtube.com/watch?v=VIDEO_ID" --no-upload

# 3. Upload the same job (resumes from `rendered`, no re-render)
npm run pipeline -- run "https://www.youtube.com/watch?v=VIDEO_ID" --schedule "2026-12-10 18:00" --tz Asia/Kolkata
```

Note: a job's schedule is fixed when it is first created. To change it, delete `data/jobs/<id>.json` (keep `work/<id>/` to skip re-rendering).

## CLI

```bash
npm run pipeline -- run <url...> [--ratio auto|16:9|9:16] [--schedule "YYYY-MM-DD HH:mm" | ISO] [--tz Asia/Kolkata]
                                 [--interval 24h] [--include all|videos|shorts] [--limit N] [--batch file] [--no-upload]
npm run pipeline -- list https://www.youtube.com/@channel     # preview videos/shorts, creates nothing
npm run pipeline -- status [jobId]
npm run pipeline -- retry <jobId>
npm run pipeline -- worker                                    # keep draining queued / quota-deferred jobs
npm run pipeline -- time "2026-12-10 18:00"                   # → 2026-12-10T12:30:00Z
```

- No `--schedule` → published immediately (`YT_IMMEDIATE_PRIVACY`, default public).
- With `--schedule` → uploaded `private` with `publishAt` (UTC). Batches/channels get one slot every `--interval` starting at `--schedule`.
- A schedule less than 10 minutes in the future (e.g. a quota-deferred job) publishes immediately.

Channel example — all videos + Shorts, one every 4 h from 10 Dec 18:00 IST:

```bash
npm run pipeline -- run "https://www.youtube.com/@SomeChannel" --schedule "2026-12-10 18:00" --interval 4h
```

Batch file: `--batch examples/batch.txt` (one URL per line) or a JSON array / request object (`examples/*.json`).

## HTTP API and webhook

```bash
npm run server   # port SERVER_PORT (8787), also runs the background worker
```

```bash
# Enqueue (Bearer API_TOKEN)
curl -X POST localhost:8787/jobs -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d @examples/single-video.json
# → 202 {"ok":true,"jobs":[{"id":"…","state":"pending","ratio":"16:9","publishAt":"2026-12-10T12:30:00Z"}]}

curl localhost:8787/jobs/<id> -H "Authorization: Bearer $API_TOKEN"
curl -X POST localhost:8787/jobs/<id>/retry -H "Authorization: Bearer $API_TOKEN"

# Webhook: X-Signature: sha256=<HMAC-SHA256(WEBHOOK_SECRET, raw body)>
WEBHOOK_SECRET=... ./examples/send-webhook.sh examples/channel.json
```

Request body fields: `url` or `urls[]`, `ratio` (`auto`|`16:9`|`9:16`), `schedule`, `timezone`, `interval`, `include` (`all`|`videos`|`shorts`), `limit`, `upload` (default `true`).

## Output formats

| Ratio | Video | Thumbnail | Spectrum safe zone |
|---|---|---|---|
| 16:9 | 1920×1080 | 1280×720 | lower third, above the player controls |
| 9:16 | 1080×1920 | 1080×1920 | above Shorts captions, left of the like/comment rail |

Preview the compositions: `npm run studio`.

## Checks

```bash
npm run check   # tsc --noEmit && vitest run
```
