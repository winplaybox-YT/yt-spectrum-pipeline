import { describe, expect, it } from "vitest";
import { isFutureSchedule, isoDurationToSeconds, parseInterval, resolveScheduleFallback, toUtcIso } from "../src/lib/time.js";

describe("time", () => {
  it("converts IST wall time to UTC", () => {
    expect(toUtcIso("2026-12-10 18:00", "Asia/Kolkata")).toBe("2026-12-10T12:30:00Z");
    expect(toUtcIso("2026-12-10T18:00", "Asia/Kolkata")).toBe("2026-12-10T12:30:00Z");
  });
  it("keeps explicit offsets", () => {
    expect(toUtcIso("2026-12-10T18:00:00+05:30")).toBe("2026-12-10T12:30:00Z");
    expect(toUtcIso("2026-12-10T12:30:00Z")).toBe("2026-12-10T12:30:00Z");
  });
  it("parses intervals", () => {
    expect(parseInterval("24h")).toBe(86_400_000);
    expect(parseInterval("90m")).toBe(5_400_000);
  });
  it("requires a future margin", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(isFutureSchedule("2026-12-10T12:05:00Z", 10 * 60_000, now)).toBe(false);
    expect(isFutureSchedule("2026-12-10T13:00:00Z", 10 * 60_000, now)).toBe(true);
  });
  it("applies smart dynamic schedule fallback when publishAt is past or <15m away", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(resolveScheduleFallback("2026-12-10T12:30:00Z", "reschedule", now)).toEqual({
      publishAt: "2026-12-10T12:30:00Z",
      rescheduled: false,
    });
    expect(resolveScheduleFallback("2026-12-10T11:30:00Z", "reschedule", now)).toEqual({
      publishAt: "2026-12-10T12:15:00Z",
      rescheduled: true,
      reason: "past_or_too_close",
    });
    expect(resolveScheduleFallback("2026-12-10T12:10:00Z", "immediate", now)).toEqual({
      publishAt: undefined,
      rescheduled: true,
      reason: "past_or_too_close",
    });
  });
  it("parses ISO durations", () => expect(isoDurationToSeconds("PT1M5S")).toBe(65));
});
