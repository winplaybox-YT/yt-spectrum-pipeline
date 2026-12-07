import React from "react";
import { AbsoluteFill, Img } from "remotion";
import { loadFont as loadAnton } from "@remotion/google-fonts/Anton";
import { loadFont as loadDevanagari } from "@remotion/google-fonts/NotoSansDevanagari";
import { resolveSrc, type ThumbnailProps } from "./props";

const anton = loadAnton("normal", { weights: ["400"], subsets: ["latin", "latin-ext"] });
const deva = loadDevanagari("normal", { weights: ["900"], subsets: ["devanagari", "latin"] });

export function headlineFontSize(text: string, ratio: ThumbnailProps["ratio"]): number {
  const longest = Math.max(...text.split(/\s+/).map((w) => [...w].length), 1);
  const base = ratio === "9:16" ? 190 : 150;
  return Math.round(Math.min(base, (ratio === "9:16" ? 1350 : 1150) / Math.max(longest, 4)));
}

/**
 * Bold, high-contrast headline. Placement stays away from the corners YouTube covers:
 * 16:9 -> left/upper block (the duration badge sits bottom-right); 9:16 -> lower-middle band
 * (the subject/deity fills the upper part; the bottom ~15% is left for the Shorts UI).
 */
export const Thumbnail: React.FC<ThumbnailProps> = ({ ratio, imageSrc, headline, accentFrom, accentTo }) => {
  const words = headline.trim().split(/\s+/);
  const last = words.pop() ?? "";
  const size = headlineFontSize(headline, ratio);
  const portrait = ratio === "9:16";
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <Img src={resolveSrc(imageSrc)} style={{ width: "100%", height: "100%", objectFit: "cover", filter: "saturate(1.25) contrast(1.12)" }} />
      <AbsoluteFill
        style={{
          background: portrait
            ? "linear-gradient(to bottom, rgba(0,0,0,0) 55%, rgba(0,0,0,0.6) 66%, rgba(0,0,0,0.6) 84%, rgba(0,0,0,0.1) 94%)"
            : "linear-gradient(100deg, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0.5) 42%, rgba(0,0,0,0) 68%)",
        }}
      />
      <div
        style={{
          position: "absolute",
          ...(portrait ? { left: "8%", right: "8%", top: "66%", textAlign: "center" as const } : { left: "6%", top: "12%", width: "58%" }),
          fontFamily: `${anton.fontFamily}, ${deva.fontFamily}, Impact, sans-serif`,
          fontSize: size,
          lineHeight: 1.02,
          letterSpacing: 1,
          textTransform: "uppercase",
          color: "#fff",
          WebkitTextStroke: `${Math.round(size / 28)}px #000`,
          paintOrder: "stroke fill",
          textShadow: `0 ${size / 16}px ${size / 6}px rgba(0,0,0,0.85)`,
          wordBreak: "break-word",
        }}
      >
        {words.length ? <span>{words.join(" ")} </span> : null}
        <span style={{ color: accentFrom, textShadow: `0 0 ${size / 5}px ${accentTo}aa, 0 ${size / 16}px ${size / 6}px rgba(0,0,0,0.85)` }}>
          {last}
        </span>
      </div>
    </AbsoluteFill>
  );
};
