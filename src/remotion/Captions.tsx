import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { loadFont as loadDevanagari } from "@remotion/google-fonts/NotoSansDevanagari";
import type { CaptionLine, Ratio } from "./props";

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
 * Karaoke lyrics: the current page of words with the sung word highlighted. 9:16 sits just under the spectrum,
 * above the Shorts title/channel overlay; 16:9 sits under the spectrum, above the player control bar.
 */
export const Captions: React.FC<{ lines: CaptionLine[]; ratio: Ratio; accent: string; position?: "bottom" | "middle"; backdrop?: boolean }> = ({
  lines,
  ratio,
  accent,
  position = "bottom",
  backdrop = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const portrait = ratio === "9:16";
  const pages = React.useMemo(() => captionPages(lines, portrait ? 4 : 7), [lines, portrait]);
  const t = frame / fps;
  const page = activePage(pages, t);
  if (!page) return null;
  const opacity = interpolate(t, [page.start - 0.1, page.start + 0.1, page.end + 0.35, page.end + 0.5], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const size = portrait ? 66 : 54;
  return (
    <div
      style={{
        position: "absolute",
        left: portrait ? "7%" : "10%",
        right: portrait ? "17%" : "10%",
        top: position === "middle" ? (portrait ? "55.5%" : "59%") : portrait ? "69%" : "84.5%",
        // Bright/busy posters: a soft dark plate behind the words on top of the stroke + shadow.
        ...(backdrop ? { background: "rgba(0,0,0,0.42)", borderRadius: size * 0.4, padding: `${size * 0.12}px ${size * 0.25}px`, boxShadow: `0 0 ${size}px rgba(0,0,0,0.45)` } : {}),
        textAlign: "center",
        fontFamily: `${deva.fontFamily}, sans-serif`,
        fontWeight: 800,
        fontSize: size,
        lineHeight: 1.25,
        color: "#fff",
        opacity,
        WebkitTextStroke: `${Math.round(size / 14)}px rgba(0,0,0,0.9)`,
        paintOrder: "stroke fill",
        textShadow: `0 4px ${size / 4}px rgba(0,0,0,0.9)`,
        maxWidth: width,
      }}
    >
      {page.words.map((w, i) => {
        const active = t >= w.start && t < w.end + 0.05;
        const sung = t >= w.end;
        return (
          <span
            key={i}
            style={{
              display: "inline-block",
              margin: `0 ${size * 0.14}px`,
              color: active ? accent : sung ? "#fff" : "rgba(255,255,255,0.78)",
              transform: `scale(${active ? 1.08 : 1})`,
            }}
          >
            {w.word}
          </span>
        );
      })}
    </div>
  );
};
