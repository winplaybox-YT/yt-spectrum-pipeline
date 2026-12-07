import { describe, expect, it } from "vitest";
import { toBars, smoothPath } from "../src/remotion/Spectrum.js";

describe("spectrum", () => {
  it("buckets frequencies into bars in 0..1", () => {
    const bars = toBars(Array.from({ length: 256 }, (_, i) => i / 256), 32);
    expect(bars).toHaveLength(32);
    expect(Math.max(...bars)).toBeLessThanOrEqual(1);
    expect(Math.min(...bars)).toBeGreaterThanOrEqual(0);
  });
  it("draws a smooth wave path", () => {
    expect(smoothPath([[0, 0], [10, 5], [20, 0]])).toMatch(/^M 0\.0 0\.0 Q 10\.0 5\.0 15\.0 2\.5 L 20\.0 0\.0$/);
    expect(smoothPath([[0, 0]])).toBe("");
  });
});
