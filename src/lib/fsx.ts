import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeJsonAtomic(file: string, data: unknown): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export async function streamToFile(body: ReadableStream<Uint8Array> | null, file: string): Promise<number> {
  if (!body) throw new Error("Empty response body");
  ensureDir(path.dirname(file));
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
  return fs.statSync(file).size;
}

export function fileOk(file: string | undefined, minBytes = 1): file is string {
  try {
    return !!file && fs.statSync(file).size >= minBytes;
  } catch {
    return false;
  }
}
