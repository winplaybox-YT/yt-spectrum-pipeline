import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { geminiGenerate } from "./lib/gemini.js";
import { parseJsonLoose } from "./metadataGenerator.js";
import type { CaptionSegment, CaptionWord, SourceMetadata } from "./types.js";

const run = promisify(execFile);
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "transcribe.py");

/** Split `text` into words and give them timings: keep Whisper's when the count matches, else spread evenly by length. */
export function retime(seg: CaptionSegment, text: string): CaptionSegment {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return seg;
  if (tokens.length === seg.words.length) {
    return { ...seg, text, words: seg.words.map((w, i) => ({ ...w, word: tokens[i]! })) };
  }
  const total = tokens.reduce((n, t) => n + [...t].length, 0);
  const span = Math.max(0.1, seg.end - seg.start);
  let t = seg.start;
  const words: CaptionWord[] = tokens.map((word) => {
    const d = (span * [...word].length) / total;
    const w = { start: +t.toFixed(2), end: +(t + d).toFixed(2), word };
    t += d;
    return w;
  });
  return { ...seg, text, words };
}

/** Break long Whisper segments into lyric lines: at commas/danda, pauses > 0.7 s, or every `max` words. */
export function splitLines(segments: CaptionSegment[], max = 8): CaptionSegment[] {
  const out: CaptionSegment[] = [];
  for (const seg of segments) {
    let cur: CaptionWord[] = [];
    const flush = () => {
      if (!cur.length) return;
      out.push({ start: cur[0]!.start, end: cur.at(-1)!.end, text: cur.map((w) => w.word).join(" "), words: cur });
      cur = [];
    };
    for (const w of seg.words) {
      const prev = cur.at(-1);
      if (prev && (w.start - prev.end > 0.7 || cur.length >= max)) flush();
      cur.push(w);
      if (/[,،।॥.!?]$/.test(w.word)) flush();
    }
    flush();
  }
  return out;
}

export class CaptionGenerator {
  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
  ) {}

  /** Transcribe + clean up; returns null (captions off for this job) when Whisper is unavailable or hears nothing. */
  async generate(audioPath: string, outPath: string, src: SourceMetadata): Promise<CaptionSegment[] | null> {
    const rawPath = outPath.replace(/\.json$/, ".raw.json");
    try {
      const args = [SCRIPT, audioPath, rawPath, "--model", this.cfg.WHISPER_MODEL];
      const lang = this.cfg.WHISPER_LANGUAGE ?? src.language?.slice(0, 2);
      if (lang) args.push("--language", lang);
      const t = Date.now();
      const { stdout } = await run(this.cfg.PYTHON, args, { timeout: 30 * 60_000, maxBuffer: 16 * 1024 * 1024 });
      this.log.info({ ms: Date.now() - t, out: stdout.trim().split("\n").pop() }, "whisper transcript ready");
    } catch (err) {
      this.log.warn({ err: String(err).slice(0, 400) }, "whisper unavailable; rendering without captions");
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(rawPath, "utf8")) as { segments?: CaptionSegment[] };
    let segments = splitLines((raw.segments ?? []).filter((s) => s.words?.length));
    if (!segments.length) {
      this.log.warn("whisper heard no vocals; rendering without captions");
      return null;
    }
    segments = await this.clean(segments, src).catch((err) => {
      this.log.warn({ err: String(err) }, "caption clean-up failed; using raw whisper text");
      return segments;
    });
    fs.writeFileSync(outPath, JSON.stringify(segments));
    return segments;
  }

  /** Fix Whisper's misheard lyrics (spelling/script) line by line with the text model, keeping the line count. */
  private async clean(segments: CaptionSegment[], src: SourceMetadata): Promise<CaptionSegment[]> {
    if (this.cfg.LLM_PROVIDER !== "gemini" || !this.cfg.GEMINI_API_KEY) return segments;
    const prompt = [
      "These are speech-recognition lines (one per array item) of a song/recitation. Correct misheard words and spelling so each line matches the real lyrics.",
      "Keep the same language and script as the song (Hindi in Devanagari). If you know the actual lyrics of this song, use them. Keep exactly the same number of lines and their order; do not merge, split, translate or add lines.",
      `Song title: ${src.title}`,
      `Reply with JSON: {"lines": [string, ...]} with exactly ${segments.length} items.`,
      JSON.stringify(segments.map((s) => s.text)),
    ].join("\n");
    const body = await geminiGenerate<{ candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }>({
      key: this.cfg.GEMINI_API_KEY,
      primary: this.cfg.GEMINI_TEXT_MODEL,
      kind: "text",
      what: "Gemini captions",
      timeoutMs: 120_000,
      body: { contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.2 } },
    });
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const lines = (parseJsonLoose(text) as unknown as { lines?: unknown }).lines;
    if (!Array.isArray(lines) || lines.length !== segments.length) throw new Error(`expected ${segments.length} lines, got ${Array.isArray(lines) ? lines.length : "none"}`);
    return segments.map((s, i) => (typeof lines[i] === "string" && lines[i].trim() ? retime(s, lines[i].trim()) : s));
  }
}
