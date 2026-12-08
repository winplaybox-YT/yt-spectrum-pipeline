// Bridge for runs started from creator.winplaybox.in (Song to Short Studio in Creator Intelligence).
// Auth: this run's GitHub OIDC token (audience creator-api). Creator only accepts this repo's main-branch
// workflow_dispatch/schedule runs and binds each request to the first run that fetches it. No shared secret.
// Requests, images and the rendered video stay private on the Creator server (nothing goes to the spectrum-uploads branch).
//   node scripts/creator.cjs fetch <id> <dir>        request.json + poster/thumbnail into <dir> (for --studio)
//   node scripts/creator.cjs progress <id> <file>    background: mirror $PROGRESS_FILE to Creator (SIGTERM = last push)
//   node scripts/creator.cjs result <id> <outcome>   send the rendered video, thumbnail and metadata (or the failure)
//   node scripts/creator.cjs dispatch                start queued Creator requests (needs GITHUB_TOKEN with actions: write)
const fs = require("node:fs");
const path = require("node:path");

const api = () => (process.env.CREATOR_API_URL || "https://creator-api.winplaybox.in").replace(/\/$/, "");
const CHUNK = 16 * 1024 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cached = null;

async function oidc() {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const auth = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !auth) throw new Error("GitHub OIDC is not available (workflow needs permissions: id-token: write)");
  const res = await fetch(`${url}&audience=creator-api`, { headers: { Authorization: `Bearer ${auth}` } });
  if (!res.ok) throw new Error(`GitHub OIDC token ${res.status}`);
  const { value } = await res.json();
  const exp = Number(JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8")).exp) * 1000;
  cached = { token: value, exp: Number.isFinite(exp) ? exp : Date.now() + 300_000 };
  return value;
}

/** Creator API call with retries on network errors, 429 and 5xx. Returns the Response (2xx). */
async function call(method, p, { body, headers = {} } = {}) {
  let last;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(`${api()}${p}`, { method, body, headers: { Authorization: `Bearer ${await oidc()}`, ...headers } });
      if (res.ok) return res;
      const text = (await res.text()).slice(0, 300);
      last = new Error(`${method} ${p} -> ${res.status} ${text}`);
      if (res.status < 500 && res.status !== 429) throw Object.assign(last, { permanent: true });
    } catch (e) {
      if (e.permanent) throw e;
      last = e;
    }
    await sleep(attempt * 3000);
  }
  throw last;
}

const json = (obj) => ({ body: JSON.stringify(obj), headers: { "Content-Type": "application/json" } });

async function fetchRequest(id, dir) {
  const req = await (await call("GET", `/v1/spectrum-runner/requests/${id}`)).json();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify(req.request, null, 2));
  for (const name of req.files || []) {
    if (!/^(poster|thumbnail)\.(jpg|png|webp)$/.test(name)) continue;
    const res = await call("GET", `/v1/spectrum-runner/requests/${id}/files/${name}`);
    fs.writeFileSync(path.join(dir, name), Buffer.from(await res.arrayBuffer()));
  }
  console.log(`Creator request ${id}: ${(req.files || []).join(", ") || "no images"}`);
}

function readProgress(file) {
  try {
    const p = JSON.parse(fs.readFileSync(file, "utf8"));
    return p && typeof p.phase === "string" ? p : null;
  } catch {
    return null;
  }
}

/** The VPS takes small, frequent updates: push on any change, at most every 3 s. */
async function progress(id, file) {
  let sent = "";
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const next = readProgress(file);
    const key = next && JSON.stringify({ phase: next.phase, pct: next.pct, detail: next.detail });
    if (!next || key === sent) return;
    busy = true;
    try {
      await call("POST", `/v1/spectrum-runner/requests/${id}/progress`, json(next));
      sent = key;
    } catch (e) {
      console.warn(`progress push failed: ${e.message}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, 3000);
  process.on("SIGTERM", async () => {
    clearInterval(timer);
    while (busy) await sleep(200);
    await tick();
    process.exit(0);
  });
}

function runJobs() {
  const ids = fs.existsSync(process.env.RUN_JOBS_FILE || "") ? JSON.parse(fs.readFileSync(process.env.RUN_JOBS_FILE, "utf8")) : [];
  const dir = path.join(process.env.DATA_DIR || "", "jobs");
  return ids
    .map((j) => path.join(dir, `${j}.json`))
    .filter((f) => fs.existsSync(f))
    .map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
}

async function sendVideo(id, file) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, "r");
  try {
    for (let offset = 0; offset < size; offset += CHUNK) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - offset));
      fs.readSync(fd, buf, 0, buf.length, offset);
      await call("PUT", `/v1/spectrum-runner/requests/${id}/video?offset=${offset}`, {
        body: buf,
        headers: { "Content-Type": "application/octet-stream" },
      });
    }
  } finally {
    fs.closeSync(fd);
  }
  return size;
}

async function result(id, outcome) {
  const job = runJobs()[0];
  const video = job?.assets?.videoPath;
  const form = new FormData();
  if (outcome === "success" && video && fs.existsSync(video)) {
    form.set("status", "done");
    form.set("video_size", String(await sendVideo(id, video)));
    form.set("jobs", JSON.stringify([{ ratio: job.ratio, state: job.state, metadata: job.metadata }]));
    const thumb = job.assets.thumbnailPath;
    if (thumb && fs.existsSync(thumb)) form.set("thumbnail", new Blob([fs.readFileSync(thumb)]), path.basename(thumb));
  } else {
    form.set("status", "failed");
    const err = job?.attempts?.at(-1)?.error || (outcome === "cancelled" ? "The render run was cancelled" : "The render failed (see the run log)");
    form.set("error", String(err).slice(0, 300));
  }
  const res = await (await call("POST", `/v1/spectrum-runner/requests/${id}/result`, { body: form })).json();
  console.log(`Creator request ${id}: ${res.status}`);
}

/** Claim queued requests (one per channel at a time, oldest first) and start a render run for each. */
async function dispatch() {
  const repo = process.env.GITHUB_REPOSITORY;
  for (let i = 0; i < 5; i++) {
    const res = await call("POST", "/v1/spectrum-runner/claim");
    if (res.status === 204) return;
    const { id, inputs } = await res.json();
    const gh = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/repurpose.yml/dispatches`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs }),
    });
    if (gh.status !== 204) {
      await call("POST", `/v1/spectrum-runner/requests/${id}/release`).catch(() => {});
      throw new Error(`workflow dispatch ${gh.status}: ${(await gh.text()).slice(0, 200)}`);
    }
    console.log(`started Creator request ${id}`);
  }
}

async function main() {
  const [cmd, id, arg] = process.argv.slice(2);
  if (cmd === "dispatch") return dispatch();
  if (!ID.test(id || "")) throw new Error("bad Creator request id");
  if (cmd === "fetch" && arg) return fetchRequest(id, arg);
  if (cmd === "progress" && arg) return progress(id, arg);
  if (cmd === "result" && arg) return result(id, arg);
  throw new Error("usage: creator.cjs fetch|progress|result <id> <arg> | dispatch");
}

if (require.main === module)
  main().catch((e) => {
    console.error(`::error::Creator: ${e.message}`);
    process.exit(1);
  });

module.exports = { call, dispatch, fetchRequest, result, runJobs };
