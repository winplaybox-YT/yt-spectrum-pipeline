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
export function isFutureSchedule(iso: string | undefined, marginMs = 15 * 60_000, now = Date.now()): boolean {
  return !!iso && Date.parse(iso) > now + marginMs;
}

export interface ScheduleFallbackResult {
  publishAt?: string;
  rescheduled: boolean;
  reason?: "past_or_too_close";
}

/**
 * Prevent YouTube `invalidPublishAt` errors after deferred quota/API recovery:
 * if `publishAt` is still >= 15 minutes ahead, keep it verbatim; otherwise reschedule to
 * `now + 15 minutes` (or publish immediately when `mode === "immediate"`).
 */
export function resolveScheduleFallback(
  publishAt: string | undefined,
  mode: "reschedule" | "immediate" = "reschedule",
  now = Date.now(),
  bufferMs = 15 * 60_000,
): ScheduleFallbackResult {
  if (!publishAt) return { publishAt: undefined, rescheduled: false };
  const target = Date.parse(publishAt);
  if (Number.isFinite(target) && target >= now + bufferMs) {
    return { publishAt, rescheduled: false };
  }
  if (mode === "immediate") {
    return { publishAt: undefined, rescheduled: true, reason: "past_or_too_close" };
  }
  const next = new Date(now + bufferMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { publishAt: next, rescheduled: true, reason: "past_or_too_close" };
}

/** ISO 8601 duration (PT1H2M3S) to seconds. */
export function isoDurationToSeconds(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const d = Duration.fromISO(iso);
  return d.isValid ? d.as("seconds") : undefined;
}

/** Daily publish slots (local time in the channel's zone) used by `--schedule auto`. */
export const DAILY_SLOTS = ["08:00", "13:00", "19:30"];

/**
 * Next free publish slot: the first of `slots` (HH:mm in `zone`) that is at least 30 min from now and after the
 * latest future schedule in `existing`.
 */
export function nextSlot(existing: string[], now: number, zone: string, slots: string[] = DAILY_SLOTS): string {
  if (!DateTime.now().setZone(zone).isValid) throw new Error(`invalid time zone: ${zone}`);
  const future = existing.map((s) => Date.parse(s)).filter((t) => Number.isFinite(t) && t > now);
  const after = Math.max(now + 30 * 60_000 - 1, ...future);
  const times = slots
    .map((s) => s.split(":").map(Number))
    .map(([hour = 0, minute = 0]) => ({ hour, minute }))
    .sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
  for (let day = DateTime.fromMillis(after, { zone }).startOf("day"); ; day = day.plus({ days: 1 }))
    for (const { hour, minute } of times) {
      const at = day.set({ hour, minute }).toMillis();
      if (at > after) return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
    }
}
