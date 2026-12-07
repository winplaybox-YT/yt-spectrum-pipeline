import React from "react";
import type { OverlayLayout, SpectrumStyle } from "./layout";

export type { SpectrumPosition, SpectrumStyle } from "./layout";
export { barCountFor } from "./layout";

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

/** Pure: a smooth closed SVG path through points (quadratic curves via midpoints). */
export function smoothPath(points: Array<[number, number]>): string {
  if (points.length < 2) return "";
  const mid = (a: [number, number], b: [number, number]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as const;
  let d = `M ${points[0]![0].toFixed(1)} ${points[0]![1].toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [mx, my] = mid(points[i]!, points[i + 1]!);
    d += ` Q ${points[i]![0].toFixed(1)} ${points[i]![1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = points[points.length - 1]!;
  return `${d} L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
}

interface Props {
  layout: OverlayLayout;
  bars: number[];
  accentFrom: string;
  accentTo: string;
  width: number;
  height: number;
  style?: SpectrumStyle;
}

/**
 * Centre-out spectrum (low frequencies in the middle) with gradient and glow: mirror = bars + soft reflection,
 * bars, dots = stacked dots, wave = a smooth filled waveform, circle = bars radiating from a ring.
 * A dark outline under the glow keeps it visible on bright or white artwork.
 */
export const Spectrum: React.FC<Props> = ({ layout, bars, accentFrom, accentTo, width, height, style = "mirror" }) => {
  const half = bars.slice().reverse().concat(bars);
  const maxBar = layout.maxBar * height;
  const filter = (w: number) => `drop-shadow(0 0 ${Math.max(2, w * 0.35)}px rgba(0,0,0,0.85)) drop-shadow(0 0 ${Math.max(4, w * 1.2)}px ${accentFrom}88)`;
  const amp = (v: number) => Math.pow(v, 1.4);

  if (style === "circle") {
    const cx = layout.cx * width;
    const cy = layout.cy * height;
    const r = layout.radius * height;
    const len = maxBar * 0.9;
    const box = (r + len) * 2 + 8;
    const w = Math.max(2, Math.min(((2 * Math.PI * r) / half.length) * 0.55, maxBar * 0.12));
    return (
      <svg width={box} height={box} viewBox={`${-box / 2} ${-box / 2} ${box} ${box}`} style={{ position: "absolute", left: cx - box / 2, top: cy - box / 2, overflow: "visible", filter: filter(w) }}>
        <defs>
          <linearGradient id="spec-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={accentFrom} />
            <stop offset="100%" stopColor={accentTo} />
          </linearGradient>
        </defs>
        <circle r={r - w} fill="none" stroke="url(#spec-grad)" strokeWidth={Math.max(2, w * 0.5)} opacity={0.7} />
        <g stroke="url(#spec-grad)" strokeWidth={w} strokeLinecap="round">
          {half.map((v, i) => {
            const a = (i / half.length) * Math.PI * 2 - Math.PI / 2;
            const l = Math.max(w * 0.6, amp(v) * len);
            const [c, s] = [Math.cos(a), Math.sin(a)];
            return <line key={i} x1={c * r} y1={s * r} x2={c * (r + l)} y2={s * (r + l)} />;
          })}
        </g>
      </svg>
    );
  }

  const boxW = layout.width * width;
  const slot = boxW / half.length;
  const barW = Math.max(2, slot * 0.62);
  const svgH = maxBar * 2.4;
  const base = maxBar * 1.6;
  const height1 = (v: number) => Math.max(barW, amp(v) * maxBar * 1.5);
  const x = (i: number) => i * slot + (slot - barW) / 2;
  const dot = barW * 1.45;

  return (
    <svg
      width={boxW}
      height={svgH}
      viewBox={`0 0 ${boxW} ${svgH}`}
      style={{ position: "absolute", left: layout.left * width, top: layout.baseline * height - base, overflow: "visible", filter: filter(barW) }}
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
          <rect x="0" y={base} width={boxW} height={svgH - base} fill="url(#spec-fade)" />
        </mask>
      </defs>
      {style === "wave" ? (
        <g>
          <path
            d={`${smoothPath(half.map((v, i) => [i * slot + slot / 2, base - Math.max(2, amp(v) * maxBar * 1.2)]))} ${smoothPath(
              half.map((v, i) => [i * slot + slot / 2, base + Math.max(2, amp(v) * maxBar * 0.6)] as [number, number]).reverse(),
            ).replace(/^M/, "L")} Z`}
            fill="url(#spec-grad)"
            fillOpacity={0.85}
            stroke="#fff"
            strokeOpacity={0.55}
            strokeWidth={Math.max(1.5, maxBar * 0.012)}
          />
        </g>
      ) : style === "dots" ? (
        <g fill="url(#spec-grad)">
          {half.flatMap((v, i) =>
            Array.from({ length: Math.max(1, Math.round(height1(v) / dot)) }, (_, k) => <circle key={`${i}-${k}`} cx={x(i) + barW / 2} cy={base - barW / 2 - k * dot} r={barW / 2} />),
          )}
        </g>
      ) : (
        <g fill="url(#spec-grad)">
          {half.map((v, i) => {
            const h = height1(v);
            return <rect key={i} x={x(i)} y={base - h} width={barW} height={h} rx={barW / 2} />;
          })}
        </g>
      )}
      {style === "mirror" ? (
        <g fill="url(#spec-grad)" mask="url(#spec-reflect)">
          {half.map((v, i) => (
            <rect key={i} x={x(i)} y={base + barW * 0.6} width={barW} height={Math.max(barW, amp(v) * maxBar * 0.6)} rx={barW / 2} />
          ))}
        </g>
      ) : null}
    </svg>
  );
};
