// Overlay layout shared by the render (Spectrum/Captions/scrim), the contrast measure and the Studio preview.
// docs/layout.js is the same function for the browser; test/layout.test.ts keeps the two identical.

export type LayoutRatio = "16:9" | "9:16";
export const SPECTRUM_STYLES = ["bars", "mirror", "dots", "wave", "circle"] as const;
export type SpectrumStyle = (typeof SPECTRUM_STYLES)[number];
export const SPECTRUM_POSITIONS = ["bottom", "middle", "top"] as const;
export type SpectrumPosition = (typeof SPECTRUM_POSITIONS)[number];
export const SIZES3 = ["s", "m", "l"] as const;
export type Size3 = (typeof SIZES3)[number];
export const DENSITIES = ["low", "medium", "high"] as const;
export type Density = (typeof DENSITIES)[number];
export const CAPTION_STYLES = ["karaoke", "pop", "plain", "boxed"] as const;
export type CaptionStyle = (typeof CAPTION_STYLES)[number];
export const CAPTION_PLACEMENTS = ["below", "above"] as const;
export type CaptionPlacement = (typeof CAPTION_PLACEMENTS)[number];

export interface LayoutInput {
  ratio: LayoutRatio;
  position?: SpectrumPosition;
  style?: SpectrumStyle;
  size?: Size3;
  captions?: boolean;
  captionSize?: Size3;
  captionPlacement?: CaptionPlacement;
}

/** Vertical values are fractions of the frame height, horizontal ones fractions of the width. */
export interface OverlayLayout {
  /** Spectrum box: bars grow up from `baseline`, at most `maxBar * 1.5` tall. */
  left: number;
  width: number;
  baseline: number;
  maxBar: number;
  /** Circle style: centre (x of width, y of height) and inner radius (of height). */
  cx: number;
  cy: number;
  radius: number;
  /** Caption block: font size, top edge, reserved height, side margins, words per page. */
  capFont: number;
  capTop: number;
  capHeight: number;
  capLeft: number;
  capRight: number;
  capWords: number;
  /** Region the scrim darkens. */
  band: { top: number; bottom: number };
}

/** Bars per half (the spectrum is mirrored centre-out) for each density. */
export function barCountFor(ratio: LayoutRatio, density: Density = "medium"): number {
  return (ratio === "9:16" ? { low: 32, medium: 48, high: 64 } : { low: 40, medium: 64, high: 96 })[density];
}

const SCALE: Record<Size3, number> = { s: 0.75, m: 1, l: 1.3 };
const CAP_SCALE: Record<Size3, number> = { s: 0.8, m: 1, l: 1.2 };
/** How far each style reaches above/below the baseline (in maxBar), and how much a caption may overlap its faded tail. */
const REACH: Record<SpectrumStyle, { up: number; down: number; overlap: number }> = {
  bars: { up: 1.5, down: 0.05, overlap: 0 },
  dots: { up: 1.5, down: 0.05, overlap: 0 },
  mirror: { up: 1.5, down: 0.6, overlap: 0.35 },
  wave: { up: 1.2, down: 0.6, overlap: 0 },
  circle: { up: 2.4, down: 1, overlap: 0 },
};
/** Shorts: the title/channel overlay covers the bottom ~20%, the action rail the right ~16%. 16:9: the control bar the bottom ~8%. */
export const SAFE: Record<LayoutRatio, { top: number; bottom: number }> = { "9:16": { top: 0.1, bottom: 0.8 }, "16:9": { top: 0.06, bottom: 0.92 } };
const BASE: Record<LayoutRatio, Record<SpectrumPosition, number>> = {
  "9:16": { top: 0.3, middle: 0.5, bottom: 0.66 },
  "16:9": { top: 0.32, middle: 0.5, bottom: 0.8 },
};
const r4 = (v: number) => Math.round(v * 10000) / 10000;

export function overlayLayout(input: LayoutInput): OverlayLayout {
  const { ratio, position = "bottom", style = "mirror", size = "m", captions = true, captionSize = "m", captionPlacement = "below" } = input;
  const portrait = ratio === "9:16";
  const reach = REACH[style];
  const maxBar = (portrait ? 0.085 : 0.13) * SCALE[size] * (style === "circle" && !portrait ? 0.9 : 1);
  const capFont = (portrait ? 0.0344 : 0.05) * CAP_SCALE[captionSize];
  // Room for two lines: a page whose words wrap must not spill past the safe zone.
  const capHeight = captions ? capFont * 1.25 * 2 : 0;
  const gap = 0.012;
  let baseline = BASE[ratio][position];
  let capTop = captionPlacement === "above" ? baseline - reach.up * maxBar - gap - capHeight : baseline + (reach.down - reach.overlap) * maxBar + gap;
  let top = Math.min(baseline - reach.up * maxBar, captions ? capTop : 1);
  let bottom = Math.max(baseline + reach.down * maxBar, captions ? capTop + capHeight : 0);
  const safe = SAFE[ratio];
  const shift = bottom > safe.bottom ? safe.bottom - bottom : top < safe.top ? safe.top - top : 0;
  baseline += shift;
  capTop += shift;
  top += shift;
  bottom += shift;
  const left = portrait ? 0.08 : 0.12;
  const width = portrait ? 0.76 : 0.76;
  const words = portrait ? { s: 5, m: 4, l: 3 } : { s: 9, m: 7, l: 6 };
  return {
    left,
    width,
    baseline: r4(baseline),
    maxBar: r4(maxBar),
    cx: r4(left + width / 2),
    cy: r4(baseline - 0.7 * maxBar),
    radius: r4(0.8 * maxBar),
    capFont: r4(capFont),
    capTop: r4(capTop),
    capHeight: r4(capHeight),
    capLeft: portrait ? 0.07 : 0.1,
    capRight: portrait ? 0.17 : 0.1,
    capWords: words[captionSize],
    band: { top: r4(Math.max(0, top - 0.03)), bottom: r4(Math.min(1, bottom + 0.03)) },
  };
}

/** Pure: CSS gradient darkening the overlay band (bottom: down to the frame edge; middle/top: a band fading out both ways). */
export function scrimGradient(layout: OverlayLayout, position: SpectrumPosition, scrim?: number): string {
  if (scrim === undefined) return "linear-gradient(to bottom, rgba(0,0,0,0) 45%, rgba(0,0,0,0.3) 66%, rgba(0,0,0,0.65) 100%)";
  return `linear-gradient(to bottom, ${scrimStops(layout, position, scrim).map(([o, a]) => `rgba(0,0,0,${a}) ${Math.round(o * 1000) / 10}%`).join(", ")})`;
}

/** [offset 0..1, alpha] stops of the scrim (the Studio preview draws the same stops on a canvas). */
export function scrimStops(layout: OverlayLayout, position: SpectrumPosition, scrim: number): Array<[number, number]> {
  const { top, bottom } = layout.band;
  const cl = (v: number) => Math.min(1, Math.max(0, Math.round(v * 1000) / 1000));
  const a = (k: number) => Math.round(scrim * k * 100) / 100;
  // Eased (smoothstep) ramps: a linear ramp shows a visible edge on bright art.
  const ramp = (y0: number, y1: number, k0: number, k1: number): Array<[number, number]> =>
    Array.from({ length: 6 }, (_, i) => {
      const t = i / 5;
      return [cl(y0 + (y1 - y0) * t), a(k0 + (k1 - k0) * t * t * (3 - 2 * t))];
    });
  if (position === "bottom") return [...ramp(top - 0.16, top + 0.03, 0, 0.85), [cl(bottom), a(1)], [1, a(1)]];
  return [...ramp(top - 0.14, top + 0.04, 0, 1), ...ramp(bottom - 0.04, bottom + 0.14, 1, 0)];
}

const hex2 = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
/** HSL (h 0..360, s/l 0..1) to #rrggbb. */
export function hslHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${hex2(f(0) * 255)}${hex2(f(8) * 255)}${hex2(f(4) * 255)}`;
}

export const GOLD = { from: "#ffd36b", to: "#ff8a1f" };

/** Spectrum colours from raw pixels (RGB or RGBA): the dominant vivid hue, bright, plus a neighbouring hue; dull art gets gold. */
export function paletteFromPixels(data: ArrayLike<number>, channels: number): { from: string; to: string } {
  const bins = new Array<number>(36).fill(0);
  let total = 0;
  let count = 0;
  for (let i = 0; i + 2 < data.length; i += channels) {
    count++;
    const r = data[i]! / 255;
    const g = data[i + 1]! / 255;
    const b = data[i + 2]! / 255;
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    const sat = max ? d / max : 0;
    if (sat < 0.35 || max < 0.35) continue;
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const w = sat * max;
    bins[Math.floor(h * 6) % 36]! += w;
    total += w;
  }
  if (!count || total < count * 0.03) return GOLD;
  const hue = bins.indexOf(Math.max(...bins)) * 10 + 5;
  return { from: hslHex(hue, 0.95, 0.68), to: hslHex((hue + 340) % 360, 0.9, 0.55) };
}

/** Pure: how dark the scrim must be for white captions/spectrum to read on a band of this brightness and detail (0..1). */
export function scrimFor(luminance: number, detail: number): number {
  const s = 0.4 + Math.max(0, luminance - 0.25) * 0.9 + Math.min(detail, 0.25) * 0.8;
  return Math.round(Math.min(0.85, Math.max(0.4, s)) * 100) / 100;
}
