import fs from "node:fs";
import { buildSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { CAPTION_PLACEMENTS, SIZES3, SPECTRUM_POSITIONS, SPECTRUM_STYLES, overlayLayout, scrimStops, type LayoutRatio } from "../src/remotion/layout.js";

const SAFE = { "9:16": { top: 0.1, bottom: 0.8, right: 0.84 }, "16:9": { top: 0.06, bottom: 0.92, right: 0.9 } };
const REACH = { bars: [1.5, 0.05], dots: [1.5, 0.05], mirror: [1.5, 0.6], wave: [1.2, 0.6], circle: [2.4, 1] } as const;
const eps = 1e-3;

describe("overlay layout", () => {
  for (const [entry, built] of [["src/remotion/layout.ts", "docs/layout.js"], ["src/deities.ts", "docs/deities.js"]] as const)
    it(`${built} is the current build of ${entry} (npm run build:docs)`, () => {
      const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
      const banner = /--banner:js="([^"]+)"/.exec(pkg.scripts["build:docs"])![1]!;
      const out = buildSync({ entryPoints: [entry], format: "esm", target: "es2020", write: false, banner: { js: banner }, logLevel: "silent" });
      expect(fs.readFileSync(built, "utf8")).toBe(out.outputFiles![0]!.text);
    });

  for (const ratio of ["9:16", "16:9"] as LayoutRatio[])
    it(`keeps every ${ratio} combination inside the safe zone, captions clear of the spectrum`, () => {
      for (const position of SPECTRUM_POSITIONS)
        for (const style of SPECTRUM_STYLES)
          for (const size of SIZES3)
            for (const captionSize of SIZES3)
              for (const captionPlacement of CAPTION_PLACEMENTS)
                for (const captions of [true, false]) {
                  const L = overlayLayout({ ratio, position, style, size, captions, captionSize, captionPlacement });
                  const [up, down] = REACH[style];
                  const specTop = L.baseline - up * L.maxBar;
                  const specBottom = L.baseline + down * L.maxBar;
                  const tag = JSON.stringify({ position, style, size, captionSize, captionPlacement, captions });
                  expect(specTop, tag).toBeGreaterThanOrEqual(SAFE[ratio].top - eps);
                  expect(specBottom, tag).toBeLessThanOrEqual(SAFE[ratio].bottom + eps);
                  expect(L.left + L.width, tag).toBeLessThanOrEqual(SAFE[ratio].right + eps);
                  if (!captions) continue;
                  expect(L.capTop, tag).toBeGreaterThanOrEqual(SAFE[ratio].top - eps);
                  expect(L.capTop + L.capHeight, tag).toBeLessThanOrEqual(SAFE[ratio].bottom + eps);
                  if (captionPlacement === "above") expect(L.capTop + L.capHeight, tag).toBeLessThanOrEqual(specTop + eps);
                  else expect(L.capTop, tag).toBeGreaterThanOrEqual(specBottom - 0.35 * L.maxBar - eps);
                  expect(L.band.top, tag).toBeLessThanOrEqual(Math.min(specTop, L.capTop));
                  expect(L.band.bottom, tag).toBeGreaterThanOrEqual(Math.max(specBottom, L.capTop + L.capHeight) - eps);
                }
    });

  it("scales with the size options and keeps the classic bottom layout", () => {
    const m = overlayLayout({ ratio: "9:16" });
    expect(m.baseline).toBe(0.66);
    expect(overlayLayout({ ratio: "9:16", size: "l" }).maxBar).toBeGreaterThan(m.maxBar);
    expect(overlayLayout({ ratio: "9:16", captionSize: "l" }).capFont).toBeGreaterThan(m.capFont);
    expect(overlayLayout({ ratio: "16:9", captionSize: "l" }).capWords).toBeLessThan(overlayLayout({ ratio: "16:9", captionSize: "s" }).capWords);
  });

  it("scrim stops are ordered and reach the bottom edge for the bottom position", () => {
    const L = overlayLayout({ ratio: "16:9", position: "bottom" });
    const stops = scrimStops(L, "bottom", 0.7);
    expect(stops.map(([o]) => o)).toEqual([...stops.map(([o]) => o)].sort((a, b) => a - b));
    expect(stops.at(-1)).toEqual([1, 0.7]);
    const mid = scrimStops(overlayLayout({ ratio: "9:16", position: "top" }), "top", 0.5);
    expect(mid[0]![1]).toBe(0);
    expect(mid.at(-1)![1]).toBe(0);
  });
});
