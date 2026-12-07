// Generated from src/remotion/layout.ts by npm run build:docs; do not edit.
const SPECTRUM_STYLES = ["bars", "mirror", "dots", "wave", "circle"];
const SPECTRUM_POSITIONS = ["bottom", "middle", "top"];
const SIZES3 = ["s", "m", "l"];
const DENSITIES = ["low", "medium", "high"];
const CAPTION_STYLES = ["karaoke", "pop", "plain", "boxed"];
const CAPTION_PLACEMENTS = ["below", "above"];
function barCountFor(ratio, density = "medium") {
  return (ratio === "9:16" ? { low: 32, medium: 48, high: 64 } : { low: 40, medium: 64, high: 96 })[density];
}
const SCALE = { s: 0.75, m: 1, l: 1.3 };
const CAP_SCALE = { s: 0.8, m: 1, l: 1.2 };
const REACH = {
  bars: { up: 1.5, down: 0.05, overlap: 0 },
  dots: { up: 1.5, down: 0.05, overlap: 0 },
  mirror: { up: 1.5, down: 0.6, overlap: 0.35 },
  wave: { up: 1.2, down: 0.6, overlap: 0 },
  circle: { up: 2.4, down: 1, overlap: 0 }
};
const SAFE = { "9:16": { top: 0.1, bottom: 0.8 }, "16:9": { top: 0.06, bottom: 0.92 } };
const BASE = {
  "9:16": { top: 0.3, middle: 0.5, bottom: 0.66 },
  "16:9": { top: 0.32, middle: 0.5, bottom: 0.8 }
};
const r4 = (v) => Math.round(v * 1e4) / 1e4;
function overlayLayout(input) {
  const { ratio, position = "bottom", style = "mirror", size = "m", captions = true, captionSize = "m", captionPlacement = "below" } = input;
  const portrait = ratio === "9:16";
  const reach = REACH[style];
  const maxBar = (portrait ? 0.085 : 0.13) * SCALE[size] * (style === "circle" && !portrait ? 0.9 : 1);
  const capFont = (portrait ? 0.0344 : 0.05) * CAP_SCALE[captionSize];
  const capHeight = captions ? capFont * 1.25 * (portrait ? 2 : 1.5) : 0;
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
    band: { top: r4(Math.max(0, top - 0.03)), bottom: r4(Math.min(1, bottom + 0.03)) }
  };
}
function scrimGradient(layout, position, scrim) {
  if (scrim === void 0) return "linear-gradient(to bottom, rgba(0,0,0,0) 45%, rgba(0,0,0,0.3) 66%, rgba(0,0,0,0.65) 100%)";
  return `linear-gradient(to bottom, ${scrimStops(layout, position, scrim).map(([o, a]) => `rgba(0,0,0,${a}) ${Math.round(o * 1e3) / 10}%`).join(", ")})`;
}
function scrimStops(layout, position, scrim) {
  const { top, bottom } = layout.band;
  const cl = (v) => Math.min(1, Math.max(0, Math.round(v * 1e3) / 1e3));
  const a = (k) => Math.round(scrim * k * 100) / 100;
  const ramp = (y0, y1, k0, k1) => Array.from({ length: 6 }, (_, i) => {
    const t = i / 5;
    return [cl(y0 + (y1 - y0) * t), a(k0 + (k1 - k0) * t * t * (3 - 2 * t))];
  });
  if (position === "bottom") return [...ramp(top - 0.16, top + 0.03, 0, 0.85), [cl(bottom), a(1)], [1, a(1)]];
  return [...ramp(top - 0.14, top + 0.04, 0, 1), ...ramp(bottom - 0.04, bottom + 0.14, 1, 0)];
}
const hex2 = (v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
function hslHex(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${hex2(f(0) * 255)}${hex2(f(8) * 255)}${hex2(f(4) * 255)}`;
}
const GOLD = { from: "#ffd36b", to: "#ff8a1f" };
function paletteFromPixels(data, channels) {
  const bins = new Array(36).fill(0);
  let total = 0;
  let count = 0;
  for (let i = 0; i + 2 < data.length; i += channels) {
    count++;
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    const sat = max ? d / max : 0;
    if (sat < 0.35 || max < 0.35) continue;
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const w = sat * max;
    bins[Math.floor(h * 6) % 36] += w;
    total += w;
  }
  if (!count || total < count * 0.03) return GOLD;
  const hue = bins.indexOf(Math.max(...bins)) * 10 + 5;
  return { from: hslHex(hue, 0.95, 0.68), to: hslHex((hue + 340) % 360, 0.9, 0.55) };
}
function scrimFor(luminance, detail) {
  const s = 0.4 + Math.max(0, luminance - 0.25) * 0.9 + Math.min(detail, 0.25) * 0.8;
  return Math.round(Math.min(0.85, Math.max(0.4, s)) * 100) / 100;
}
export {
  CAPTION_PLACEMENTS,
  CAPTION_STYLES,
  DENSITIES,
  GOLD,
  SAFE,
  SIZES3,
  SPECTRUM_POSITIONS,
  SPECTRUM_STYLES,
  barCountFor,
  hslHex,
  overlayLayout,
  paletteFromPixels,
  scrimFor,
  scrimGradient,
  scrimStops
};
