import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { loadFont as loadDevanagari } from "@remotion/google-fonts/NotoSansDevanagari";
import type { CaptionLine } from "./props";
import type { CaptionPlacement, CaptionStyle, OverlayLayout } from "./layout";

const deva = loadDevanagari("normal", { weights: ["800"], subsets: ["devanagari", "latin"] });

/** Pure: break timed words into short on-screen pages (max `size` words, new page on a >0.8 s gap). */
export function captionPages(lines: CaptionLine[], size: number): CaptionLine[] {
  const pages: CaptionLine[] = [];
  for (const line of lines) {
    let cur: CaptionLine | null = null;
    for (const w of line.words) {
      if (!cur || cur.words.length >= size || w.start - cur.end > 0.8) {
        cur = { start: w.start, end: w.end, words: [w] };
        pages.push(cur);
      } else {
        cur.words.push(w);
        cur.end = w.end;
      }
    }
  }
  return pages;
}

/** The page being sung (the later one at a shared boundary) wins, then the next page's fade-in, then the latest page's fade-out tail. */
export function activePage<P extends { start: number; end: number }>(pages: P[], t: number): P | undefined {
  return (
    [...pages].reverse().find((p) => t >= p.start && t <= p.end) ??
    pages.find((p) => t >= p.start - 0.1 && t < p.start) ??
    [...pages].reverse().find((p) => t > p.end && t <= p.end + 0.5)
  );
}

/**
 * Lyrics: the current page of words, placed by the overlay layout (under or above the spectrum, inside the ratio's
 * safe zone). karaoke = sung word highlighted, pop = sung word highlighted and bounced, plain = no highlight,
 * boxed = karaoke on a dark plate. A plate is also added on bright/busy posters (strong scrim).
 */
export const Captions: React.FC<{ lines: CaptionLine[]; layout: OverlayLayout; accent: string; style?: CaptionStyle; placement?: CaptionPlacement; backdrop?: boolean }> = ({
  lines,
  layout,
  accent,
  style = "karaoke",
  placement = "below",
  backdrop = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const pages = React.useMemo(() => captionPages(lines, layout.capWords), [lines, layout.capWords]);
  const t = frame / fps;
  const page = activePage(pages, t);
  if (!page) return null;
  const opacity = interpolate(t, [page.start - 0.1, page.start + 0.1, page.end + 0.35, page.end + 0.5], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const size = Math.round(layout.capFont * height);
  const plate = backdrop || style === "boxed";
  const pct = (f: number) => `${Math.round(f * 10000) / 100}%`;
  return (
    <div
      style={{
        position: "absolute",
        left: pct(layout.capLeft),
        right: pct(layout.capRight),
        // Above the spectrum the text hugs the spectrum from below, so a one-line page doesn't float away from it.
        ...(placement === "above" ? { bottom: pct(1 - layout.capTop - layout.capHeight) } : { top: pct(layout.capTop) }),
        display: "flex",
        justifyContent: "center",
        opacity,
      }}
    >
      <div
        style={{
          ...(plate ? { background: "rgba(0,0,0,0.42)", borderRadius: size * 0.4, padding: `${size * 0.12}px ${size * 0.25}px`, boxShadow: `0 0 ${size}px rgba(0,0,0,0.45)` } : {}),
          textAlign: "center",
          fontFamily: `${deva.fontFamily}, sans-serif`,
          fontWeight: 800,
          fontSize: size,
          lineHeight: 1.25,
          color: "#fff",
          WebkitTextStroke: `${Math.round(size / 14)}px rgba(0,0,0,0.9)`,
          paintOrder: "stroke fill",
          textShadow: `0 4px ${size / 4}px rgba(0,0,0,0.9)`,
          maxWidth: width,
        }}
      >
        {page.words.map((w, i) => {
          const active = t >= w.start && t < w.end + 0.05;
          const sung = t >= w.end;
          const scale = !active ? 1 : style === "pop" ? interpolate(t, [w.start, w.start + 0.08, w.start + 0.22], [1, 1.28, 1.16], { extrapolateRight: "clamp" }) : style === "plain" ? 1 : 1.08;
          return (
            <span
              key={i}
              style={{
                display: "inline-block",
                margin: `0 ${size * 0.14}px`,
                color: style === "plain" ? "#fff" : active ? accent : sung ? "#fff" : "rgba(255,255,255,0.78)",
                transform: `scale(${scale})`,
              }}
            >
              {w.word}
            </span>
          );
        })}
      </div>
    </div>
  );
};
