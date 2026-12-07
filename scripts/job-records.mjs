// Merge job records between the public `spectrum-state` branch and DATA_DIR (see job-state.sh).
// The branch gets only what dedupe/resume needs: no generated title/description/tags, source metadata, errors or local paths
// (a scheduled video's copy stays private until YouTube publishes it). Newer `updatedAt` wins in both directions.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const KEYS = ["id", "idempotencyKey", "sourceUrl", "ratio", "publishAt", "state", "failedStage", "youtubeVideoId", "youtubeUrl", "thumbnailSet", "deferredUntil", "createdAt", "updatedAt"];

export function slim(job) {
  const out = { assets: {}, attempts: [], options: { upload: job.options?.upload !== false } };
  for (const k of KEYS) if (job[k] !== undefined) out[k] = job[k];
  return out;
}

/** Branch record `b` over the full local record `c`: newer wins; local-only fields (metadata, assets, ...) are kept. */
export function mergeIntoLocal(c, b) {
  if (!c) return b;
  if (!(b.updatedAt > c.updatedAt)) return c;
  const out = { ...c, options: { ...c.options, upload: b.options.upload } };
  for (const k of KEYS) if (b[k] === undefined) delete out[k];
  else out[k] = b[k];
  return out;
}

export function mergeQuota(a = {}, b = {}) {
  const out = { ...a };
  for (const [day, n] of Object.entries(b)) out[day] = Math.max(out[day] ?? 0, n);
  return out;
}

const read = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return undefined;
  }
};
const write = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n");
};
const ids = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^[a-f0-9]{16}\.json$/.test(f)) : []);

/** load: branch dir -> DATA_DIR; save: DATA_DIR -> branch dir. Returns the number of job records written. */
export function sync(mode, from, to) {
  let n = 0;
  for (const f of ids(path.join(from, "jobs"))) {
    const src = read(path.join(from, "jobs", f));
    if (!src) continue;
    const dest = path.join(to, "jobs", f);
    const cur = read(dest);
    const next = mode === "load" ? mergeIntoLocal(cur, src) : !cur || src.updatedAt >= cur.updatedAt ? slim(src) : cur;
    if (next !== cur) {
      write(dest, next);
      n++;
    }
  }
  const qa = read(path.join(from, "upload-quota.json"));
  if (qa) write(path.join(to, "upload-quota.json"), mergeQuota(read(path.join(to, "upload-quota.json")), qa));
  return n;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [mode, from, to] = process.argv.slice(2);
  if (!["load", "save"].includes(mode) || !from || !to) throw new Error("usage: job-records.mjs load|save FROM TO");
  console.log(`${mode}: ${sync(mode, from, to)} job records updated`);
}
