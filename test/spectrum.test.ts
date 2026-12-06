import { describe, expect, it } from "vitest";
import { spectrumBox, toBars } from "../src/remotion/Spectrum.js";

describe("spectrum", () => {
  it("buckets frequencies into bars in 0..1", () => {
    const bars = toBars(Array.from({ length: 256 }, (_, i) => i / 256), 32);
    expect(bars).toHaveLength(32);
    expect(Math.max(...bars)).toBeLessThanOrEqual(1);
    expect(Math.min(...bars)).toBeGreaterThanOrEqual(0);
  });
  it("keeps 9:16 spectrum clear of the Shorts caption area and right rail", () => {
    const b = spectrumBox("9:16", 1080, 1920);
    expect(b.baseline + b.maxBar * 0.5).toBeLessThanOrEqual(1920 * 0.72);
    expect(b.left + b.width).toBeLessThanOrEqual(1080 * 0.84);
  });
  it("keeps 16:9 spectrum above the player controls", () => {
    const b = spectrumBox("16:9", 1920, 1080);
    expect(b.baseline + b.maxBar * 0.5).toBeLessThanOrEqual(1080 * 0.88);
  });
});
