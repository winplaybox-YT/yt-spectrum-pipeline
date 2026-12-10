import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, writeJsonAtomic } from "./lib/fsx.js";
import type { AspectRatio, Job, JobState, StudioOptions } from "./types.js";

export interface JobOptions {
  upload: boolean;
  audioFile?: string;
  title?: string;
  mode?: "repurpose" | "update";
  studio?: StudioOptions;
}

export type StoredJob = Job & { options: JobOptions; deferredUntil?: string; lastError?: string };

export function idempotencyKey(videoId: string, ratio: AspectRatio, kind: "repurpose" | "update" = "repurpose"): string {
  const raw = kind === "update" ? `update|${videoId}|${ratio}` : `${videoId}|${ratio}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

/** One JSON file per job under DATA_DIR/jobs; the id is derived from the idempotency key. */
export class JobStore {
  private readonly dir: string;
  constructor(dataDir: string) {
    this.dir = ensureDir(path.join(dataDir, "jobs"));
  }

  private file(id: string): string {
    if (!/^[a-f0-9]{16}$/.test(id)) throw new Error(`Invalid job id ${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  get(id: string): StoredJob | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as StoredJob;
    } catch {
      return undefined;
    }
  }

  list(): StoredJob[] {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => this.get(f.slice(0, -5)))
      .filter((j): j is StoredJob => !!j)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Returns the existing job for the same source+ratio instead of creating a duplicate. */
  createOrGet(input: { videoId: string; sourceUrl: string; ratio: AspectRatio; publishAt?: string; options: JobOptions; kind?: "repurpose" | "update" }): { job: StoredJob; created: boolean } {
    const key = idempotencyKey(input.videoId, input.ratio, input.kind ?? input.options.mode ?? "repurpose");
    const id = key.slice(0, 16);
    const existing = this.get(id);
    if (existing) return { job: existing, created: false };
    const now = new Date().toISOString();
    const job: StoredJob = {
      id,
      idempotencyKey: key,
      sourceUrl: input.sourceUrl,
      ratio: input.ratio,
      publishAt: input.publishAt,
      state: "pending",
      assets: {},
      attempts: [],
      options: input.options,
      createdAt: now,
      updatedAt: now,
    };
    this.save(job);
    return { job, created: true };
  }

  save(job: StoredJob): StoredJob {
    job.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.file(job.id), job);
    return job;
  }

  update(id: string, patch: Partial<StoredJob>): StoredJob {
    const job = this.get(id);
    if (!job) throw new Error(`Job ${id} not found`);
    return this.save({ ...job, ...patch });
  }

  setState(id: string, state: JobState, patch: Partial<StoredJob> = {}): StoredJob {
    return this.update(id, { ...patch, state });
  }
}
