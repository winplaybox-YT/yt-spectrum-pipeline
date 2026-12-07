import { DateTime, Duration } from "luxon";

/**
 * Parse a schedule into ISO 8601 UTC. Accepts ISO with offset/Z ("2026-12-10T12:30:00Z"),
 * or local wall time ("2026-12-10 18:00", "2026-12-10T18:00") interpreted in `zone` (default Asia/Kolkata).
 */
export function toUtcIso(input: string, zone = "Asia/Kolkata"): string {
  const s = input.trim();
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(s);
  let dt = DateTime.fromISO(s.replace(" ", "T"), hasOffset ? { setZone: true } : { zone });
  if (!dt.isValid) dt = DateTime.fromFormat(s, "yyyy-MM-dd HH:mm", { zone });
  if (!dt.isValid) throw new Error(`Invalid schedule time "${input}" (use ISO 8601 or "YYYY-MM-DD HH:mm" in ${zone})`);
  return dt.toUTC().toISO({ suppressMilliseconds: true }) as string;
}

/** Parse "24h", "90m", "2d", "3600" (seconds) into milliseconds. */
export function parseInterval(input: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(input.trim());
  if (!m) throw new Error(`Invalid interval "${input}" (examples: 24h, 90m, 2d)`);
  const n = Number(m[1]);
  const unit = (m[2] ?? "s").toLowerCase();
  const mult = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit] as number;
  return Math.round(n * mult);
}

/** YouTube rejects publishAt values that are not in the future; scheduling must leave a margin. */
export function isFutureSchedule(iso: string | undefined, marginMs = 10 * 60_000, now = Date.now()): boolean {
  return !!iso && Date.parse(iso) > now + marginMs;
}

/** ISO 8601 duration (PT1H2M3S) to seconds. */
export function isoDurationToSeconds(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const d = Duration.fromISO(iso);
  return d.isValid ? d.as("seconds") : undefined;
}

/**
 * Next free publish slot: `gapMs` after the latest future schedule in `existing`, else the next `hour`:00 in `zone`
 * that is at least 30 min away.
 */
export function nextSlot(existing: string[], now: number, zone: string, gapMs: number, hour = 18): string {
  const future = existing.map((s) => Date.parse(s)).filter((t) => Number.isFinite(t) && t > now);
  let at: number;
  if (future.length) at = Math.max(...future) + gapMs;
  else {
    let dt = DateTime.fromMillis(now, { zone }).set({ hour, minute: 0, second: 0, millisecond: 0 });
    if (dt.toMillis() < now + 30 * 60_000) dt = dt.plus({ days: 1 });
    at = dt.toMillis();
  }
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}
