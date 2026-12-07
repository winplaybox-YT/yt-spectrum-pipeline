import fs from "node:fs";

/** Pipeline phases shown live on the Studio page (scripts/studio-progress.cjs pushes the file to the request folder). */
export type Phase = "audio" | "captions" | "artwork" | "render" | "upload" | "thumbnail" | "done";

export interface Progress {
  phase: Phase;
  /** 0..100 within the phase, when known. */
  pct?: number;
  detail?: string;
  at: string;
}

let last = "";

/** Write the current phase to $PROGRESS_FILE (atomic replace); no-op when unset. */
export function reportProgress(phase: Phase, pct?: number, detail?: string): void {
  const file = process.env.PROGRESS_FILE;
  if (!file) return;
  const p: Progress = { phase, ...(pct !== undefined && Number.isFinite(pct) ? { pct: Math.max(0, Math.min(100, Math.round(pct))) } : {}), ...(detail ? { detail } : {}), at: new Date().toISOString() };
  const key = `${p.phase}|${p.pct}|${p.detail}`;
  if (key === last) return;
  last = key;
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(p));
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    // progress is best-effort
  }
}
