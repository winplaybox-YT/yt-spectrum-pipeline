// Live progress for the Song to Short Studio page: while the pipeline runs, mirrors $PROGRESS_FILE (written by src/progress.ts)
// to requests/<id>/progress.json on the spectrum-uploads branch, throttled so a run makes a few dozen commits at most.
// Usage (background, from repurpose.yml): node scripts/studio-progress.cjs <id> <file>; SIGTERM pushes the last state and exits.
// Needs GITHUB_TOKEN (contents: write) and GITHUB_REPOSITORY. Best-effort: errors are logged, never fail the run.
const fs = require("node:fs");

const BRANCH = "spectrum-uploads";
const MIN_GAP_MS = 10_000;

/** Push when the phase changes, the percentage moved 10+ points, or the detail changed after 30 s; never more than every 10 s. */
function shouldPush(prev, next, lastAt, now) {
  if (!next) return false;
  if (!prev) return true;
  if (next.phase !== prev.phase) return true;
  if (now - lastAt < MIN_GAP_MS) return false;
  if (Math.abs((next.pct ?? 0) - (prev.pct ?? 0)) >= 10) return true;
  return next.detail !== prev.detail && now - lastAt >= 30_000;
}

function read(file) {
  try {
    const p = JSON.parse(fs.readFileSync(file, "utf8"));
    return p && typeof p.phase === "string" ? p : null;
  } catch {
    return null;
  }
}

async function put(id, body) {
  const repo = process.env.GITHUB_REPOSITORY;
  const url = `https://api.github.com/repos/${repo}/contents/requests/${id}/progress.json`;
  const headers = { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  const content = Buffer.from(JSON.stringify(body) + "\n").toString("base64");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const cur = await fetch(`${url}?ref=${BRANCH}`, { headers });
    const sha = cur.ok ? (await cur.json()).sha : undefined;
    const res = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ message: `studio ${id}: ${body.phase} ${body.pct ?? ""}`.trim(), content, branch: BRANCH, sha }) });
    if (res.ok) return true;
    if (res.status !== 409 && res.status !== 422) throw new Error(`progress push ${res.status}`);
    await new Promise((r) => setTimeout(r, attempt * 1500));
  }
  return false;
}

async function main() {
  const [id, file] = process.argv.slice(2);
  if (!/^[a-z0-9-]{6,64}$/.test(id || "") || !file) throw new Error("usage: studio-progress.cjs <id> <file>");
  const started = new Date().toISOString();
  let sent = null;
  let sentAt = 0;
  let busy = false;
  const tick = async (force) => {
    if (busy) return;
    const next = read(file);
    const now = Date.now();
    if (!next || (!force && !shouldPush(sent, next, sentAt, now)) || (sent && JSON.stringify(next) === JSON.stringify(sent))) return;
    busy = true;
    try {
      if (await put(id, { ...next, startedAt: started })) (sent = next), (sentAt = now);
    } catch (e) {
      console.log(`::warning::studio progress: ${e.message}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(false), 3000);
  process.on("SIGTERM", async () => {
    clearInterval(timer);
    while (busy) await new Promise((r) => setTimeout(r, 200));
    await tick(true);
    process.exit(0);
  });
}

if (require.main === module) main().catch((e) => (console.log(`::warning::studio progress: ${e.message}`), process.exit(0)));
module.exports = { shouldPush };
