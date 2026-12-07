import React from "react";
import type { Ratio } from "./props";

/**
 * Collapse FFT magnitudes into `count` bars on a log-frequency axis and map amplitude to dB so
 * quiet highs still move. Output values are 0..1.
 */
export function toBars(freqs: number[], count: number): number[] {
  if (!freqs.length || count <= 0) return new Array(Math.max(0, count)).fill(0);
  const n = freqs.length;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const lo = Math.floor(Math.pow(n, i / count)) - 1;
    const hi = Math.max(lo + 1, Math.floor(Math.pow(n, (i + 1) / count)) - 1);
    let sum = 0;
    for (let j = lo; j < hi; j++) sum += freqs[j] ?? 0;
    const avg = sum / (hi - lo);
    const db = 20 * Math.log10(Math.max(avg, 1e-6));
    out.push(Math.min(1, Math.max(0, (db + 60) / 55)));
  }
  return out;
}

export type SpectrumStyle = "bars" | "mirror" | "dots";
export type SpectrumPosition = "bottom" | "middle";

/**
 * Safe zones: 16:9 keeps clear of the player's control bar (bottom ~12%); 9:16 sits above the Shorts
 * caption/channel overlay (bottom ~28%) and left of the like/comment rail (right ~16%).
 * "middle" centres the spectrum vertically (captions just under it), for posters whose subject is low in the frame.
 */
export function spectrumBox(ratio: Ratio, width: number, height: number, position: SpectrumPosition = "bottom") {
  if (ratio === "9:16") {
    const left = width * 0.08;
    const right = width * 0.16;
    return { left, width: width - left - right, baseline: height * (position === "middle" ? 0.5 : 0.66), maxBar: height * 0.085 };
  }
  const side = width * 0.12;
  return { left: side, width: width - side * 2, baseline: height * (position === "middle" ? 0.5 : 0.8), maxBar: height * 0.13 };
}

interface Props {
  ratio: Ratio;
  bars: number[];
  accentFrom: string;
  accentTo: string;
  width: number;
  height: number;
  style?: SpectrumStyle;
  position?: SpectrumPosition;
}

/**
 * Centre-out bar spectrum (low frequencies in the middle) with gradient and glow, in three styles:
 * mirror = bars + soft reflection, bars = bars only, dots = stacked dots. A dark outline under the glow keeps it
 * visible on bright or white artwork.
 */
export const Spectrum: React.FC<Props> = ({ ratio, bars, accentFrom, accentTo, width, height, style = "mirror", position = "bottom" }) => {
  const box = spectrumBox(ratio, width, height, position);
  const half = bars.slice().reverse().concat(bars);
  const slot = box.width / half.length;
  const barW = Math.max(2, slot * 0.62);
  const radius = barW / 2;
  const svgH = box.maxBar * 2.4;
  const top = box.baseline - box.maxBar * 1.6;
  const base = box.maxBar * 1.6;
  const height1 = (v: number) => Math.max(barW, Math.pow(v, 1.4) * box.maxBar * 1.5);
  const x = (i: number) => i * slot + (slot - barW) / 2;
  const dot = barW * 1.45;

  return (
    <svg
      width={box.width}
      height={svgH}
      viewBox={`0 0 ${box.width} ${svgH}`}
      style={{
        position: "absolute",
        left: box.left,
        top,
        overflow: "visible",
        filter: `drop-shadow(0 0 ${Math.max(2, barW * 0.35)}px rgba(0,0,0,0.85)) drop-shadow(0 0 ${barW * 1.2}px ${accentFrom}88)`,
      }}
    >
      <defs>
        <linearGradient id="spec-grad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={accentTo} />
          <stop offset="50%" stopColor={accentFrom} />
          <stop offset="100%" stopColor={accentTo} />
        </linearGradient>
        <linearGradient id="spec-fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <mask id="spec-reflect">
          <rect x="0" y={base} width={box.width} height={svgH - base} fill="url(#spec-fade)" />
        </mask>
      </defs>
      {style === "dots" ? (
        <g fill="url(#spec-grad)">
          {half.flatMap((v, i) =>
            Array.from({ length: Math.max(1, Math.round(height1(v) / dot)) }, (_, k) => (
              <circle key={`${i}-${k}`} cx={x(i) + barW / 2} cy={base - barW / 2 - k * dot} r={barW / 2} />
            )),
          )}
        </g>
      ) : (
        <g fill="url(#spec-grad)">
          {half.map((v, i) => {
            const h = height1(v);
            return <rect key={i} x={x(i)} y={base - h} width={barW} height={h} rx={radius} />;
          })}
        </g>
      )}
      {style === "mirror" ? (
        <g fill="url(#spec-grad)" mask="url(#spec-reflect)">
          {half.map((v, i) => {
            const h = Math.max(barW, Math.pow(v, 1.4) * box.maxBar * 0.6);
            return <rect key={i} x={x(i)} y={base + barW * 0.6} width={barW} height={h} rx={radius} />;
          })}
        </g>
      ) : null}
    </svg>
  );
};
