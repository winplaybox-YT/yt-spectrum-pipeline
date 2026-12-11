import React from "react";
import { AbsoluteFill, Img } from "remotion";
import { loadFont as loadAnton } from "@remotion/google-fonts/Anton";
import { loadFont as loadDevanagari } from "@remotion/google-fonts/NotoSansDevanagari";
import { resolveSrc, type ThumbnailProps } from "./props";

const anton = loadAnton("normal", { weights: ["400"], subsets: ["latin", "latin-ext"] });
const deva = loadDevanagari("normal", { weights: ["900"], subsets: ["devanagari", "latin"] });

export function headlineFontSize(text: string, ratio: ThumbnailProps["ratio"]): number {
  const longest = Math.max(...text.split(/\s+/).map((w) => [...w].length), 1);
  const words = text.trim().split(/\s+/).length;
  const base = ratio === "9:16" ? (words > 3 ? 128 : 155) : words > 3 ? 104 : 128;
  return Math.round(Math.min(base, (ratio === "9:16" ? 1150 : 960) / Math.max(longest, 4)));
}

const BenefitIcon: React.FC<{ idx: number; size: number }> = ({ idx, size }) => {
  const icons = [
    // Lotus / Prosperity
    <path key="lotus" d="M12 3c-2 3-3 5.5-3 8 0 1.8 1.3 3.2 3 3.5 1.7-.3 3-1.7 3-3.5 0-2.5-1-5-3-8zm-6.5 4.5C4.5 10.5 5 13 7 14.5c1.2.9 2.6 1 3.5.5-1.5-1.5-2.2-4-5-7.5zm13 0c-2.8 3.5-3.5 6-5 7.5.9.5 2.3.4 3.5-.5 2-1.5 2.5-4 1.5-7zM4 17c2.5 1.5 5.2 2 8 2s5.5-.5 8-2c-2.3.3-5.2.3-8 .3s-5.7 0-8-.3z" fill="#ffd970" />,
    // Shield / Protection
    <path key="shield" d="M12 2L4 5.5v6c0 5.1 3.4 9.7 8 11 4.6-1.3 8-5.9 8-11v-6L12 2zm0 5.2l3.8 1.6v3.1c0 2.9-1.6 5.6-3.8 6.6-2.2-1-3.8-3.7-3.8-6.6V8.8L12 7.2z" fill="#ffd970" />,
    // Flame / Positive Energy
    <path key="flame" d="M12.5 2c.5 3.2-1.5 5.3-3 7-1.3 1.4-2 3-2 4.8A4.5 4.5 0 0 0 12 18.5a4.5 4.5 0 0 0 4.5-4.5c0-3.2-2-6.5-4-12zm-.5 14a2 2 0 0 1-2-2c0-1.1.7-2 2-3.2 1.3 1.2 2 2.1 2 3.2a2 2 0 0 1-2 2z" fill="#ffd970" />,
    // Radiant Sun / Peace
    <path key="sun" d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0-5v3m0 14v3M4.2 4.2l2.1 2.1m11.4 11.4l2.1 2.1M2 12h3m14 0h3M4.2 19.8l2.1-2.1m11.4-11.4l2.1-2.1" stroke="#ffd970" strokeWidth="2" strokeLinecap="round" fill="none" />,
  ];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {icons[idx % icons.length]}
    </svg>
  );
};

const TempleBrandMark: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <linearGradient id="goldMark" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff4b8" />
        <stop offset="0.5" stopColor="#f8c146" />
        <stop offset="1" stopColor="#c47a0e" />
      </linearGradient>
    </defs>
    <path d="M32 6l4 9h-8l4-9zm-11 12h22l3 8H18l3-8zm-7 11h36v5H14v-5zm4 7h6v18h-6V36zm11 0h6v18h-6V36zm11 0h6v18h-6V36zm-26 20h36v4H14v-4z" fill="url(#goldMark)" />
    <path d="M36 9h14l-4 5 4 5H36V9z" fill="#ff6a1a" stroke="#ffd873" strokeWidth="1.5" />
  </svg>
);

/**
 * High-CTR devotional thumbnail inspired by ornate temple-gold plaques:
 * - Optional top-left channel emblem/logo + name
 * - Optional top-right golden badge
 * - Royal maroon & gold embossed plaque for the main headline + golden subtitle ribbon
 * - Optional 3-4 golden benefit medallions above the bottom safe margin
 */
export const Thumbnail: React.FC<ThumbnailProps> = ({
  ratio,
  imageSrc,
  headline,
  subtitle,
  badgeText,
  benefits,
  channelName,
  channelLogoSrc,
  showChannelBrand = true,
  accentFrom,
  accentTo,
}) => {
  const portrait = ratio === "9:16";
  const fontStack = `${deva.fontFamily}, ${anton.fontFamily}, Impact, sans-serif`;
  const size = headlineFontSize(headline, ratio);
  const words = headline.trim().split(/\s+/).filter(Boolean);
  const last = words.pop() ?? "";
  const brandWords = (channelName || "").trim().split(/\s+/).filter(Boolean);
  const benefitList = (benefits ?? []).filter(Boolean).slice(0, 4);
  const showBrand = showChannelBrand && (!!brandWords.length || !!channelLogoSrc);

  return (
    <AbsoluteFill style={{ backgroundColor: "#140404" }}>
      <Img src={resolveSrc(imageSrc)} style={{ width: "100%", height: "100%", objectFit: "cover", filter: "saturate(1.28) contrast(1.1)" }} />
      {/* Warm golden aura + dark lower-plaque scrim for crisp readability */}
      <AbsoluteFill
        style={{
          background: portrait
            ? "linear-gradient(to bottom, rgba(16,4,4,0.35) 0%, rgba(0,0,0,0) 20%, rgba(16,4,4,0.18) 46%, rgba(28,4,6,0.78) 62%, rgba(22,3,5,0.88) 84%, rgba(12,2,4,0.55) 100%)"
            : "linear-gradient(102deg, rgba(28,4,6,0.88) 0%, rgba(28,4,6,0.68) 44%, rgba(0,0,0,0.08) 74%)",
        }}
      />

      {/* Top-left channel logo + brand name */}
      {showBrand ? (
        <div
          style={{
            position: "absolute",
            top: portrait ? "2.8%" : "4.5%",
            left: portrait ? "4%" : "3.5%",
            display: "flex",
            alignItems: "center",
            gap: portrait ? 14 : 12,
            padding: portrait ? "10px 18px" : "8px 14px",
            borderRadius: 16,
            background: "rgba(22, 5, 7, 0.72)",
            border: "2px solid rgba(255, 214, 102, 0.7)",
            boxShadow: "0 8px 24px rgba(0,0,0,0.65)",
          }}
        >
          {channelLogoSrc ? (
            <Img
              src={resolveSrc(channelLogoSrc)}
              style={{
                width: portrait ? 68 : 54,
                height: portrait ? 68 : 54,
                borderRadius: 12,
                objectFit: "cover",
                border: "2px solid #ffd86b",
              }}
            />
          ) : (
            <TempleBrandMark size={portrait ? 64 : 48} />
          )}
          {brandWords.length ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                fontFamily: fontStack,
                fontWeight: 900,
                fontSize: portrait ? 30 : 22,
                lineHeight: 1.05,
                letterSpacing: 1.5,
                textTransform: "uppercase",
                color: "#ffe48f",
                textShadow: "0 2px 8px rgba(0,0,0,0.95)",
              }}
            >
              <span>{brandWords[0]}</span>
              {brandWords.length > 1 ? <span style={{ color: "#ffffff" }}>{brandWords.slice(1).join(" ")}</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Top-right ornate seal badge */}
      {badgeText ? (
        <div
          style={{
            position: "absolute",
            top: portrait ? "2.8%" : "4.5%",
            right: portrait ? "4%" : "3.5%",
            padding: portrait ? "12px 22px" : "8px 18px",
            borderRadius: 999,
            background: "linear-gradient(180deg, #6d0b14 0%, #3d0409 100%)",
            border: "3px solid #f7c852",
            boxShadow: "0 8px 24px rgba(0,0,0,0.7), inset 0 0 0 2px rgba(255,240,180,0.28)",
            fontFamily: fontStack,
            fontWeight: 900,
            fontSize: portrait ? 28 : 20,
            color: "#ffe99d",
            textShadow: "0 2px 6px rgba(0,0,0,0.9)",
          }}
        >
          ✦ {badgeText} ✦
        </div>
      ) : null}

      {/* Main royal maroon & gold plaque + subtitle + benefit medallions */}
      <div
        style={{
          position: "absolute",
          ...(portrait
            ? { left: "4.5%", right: "4.5%", top: benefitList.length ? "50%" : "57%", display: "flex", flexDirection: "column", alignItems: "center", gap: 18 }
            : { left: "4%", top: "20%", width: "57%", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 14 }),
        }}
      >
        <div
          style={{
            width: "100%",
            padding: portrait ? "22px 28px" : "18px 24px",
            borderRadius: 28,
            background: "linear-gradient(180deg, rgba(110, 10, 18, 0.94) 0%, rgba(56, 4, 8, 0.96) 100%)",
            border: "4px solid #f5c249",
            boxShadow: `0 18px 44px rgba(0,0,0,0.85), 0 0 36px rgba(255, 195, 65, 0.32), inset 0 0 0 2px rgba(255, 240, 180, 0.3)`,
            textAlign: portrait ? "center" : "left",
          }}
        >
          <div
            style={{
              fontFamily: fontStack,
              fontSize: size,
              fontWeight: 900,
              lineHeight: 1.06,
              letterSpacing: 1,
              color: "#ffffff",
              WebkitTextStroke: `${Math.max(4, Math.round(size / 22))}px #1f0204`,
              paintOrder: "stroke fill",
              textShadow: `0 ${Math.round(size / 14)}px ${Math.round(size / 5)}px rgba(0,0,0,0.92)`,
              wordBreak: "break-word",
            }}
          >
            {words.length ? <span>{words.join(" ")} </span> : null}
            <span style={{ color: accentFrom || "#ffe14d", textShadow: `0 0 ${Math.round(size / 4)}px ${accentTo || "#ff9d1c"}aa, 0 ${Math.round(size / 14)}px ${Math.round(size / 5)}px rgba(0,0,0,0.92)` }}>
              {last}
            </span>
          </div>
        </div>

        {subtitle ? (
          <div
            style={{
              padding: portrait ? "10px 28px" : "8px 20px",
              borderRadius: 999,
              background: "linear-gradient(90deg, #4b070c, #7a0f18, #4b070c)",
              border: "2.5px solid #f5c249",
              boxShadow: "0 8px 22px rgba(0,0,0,0.75)",
              fontFamily: fontStack,
              fontWeight: 900,
              fontSize: portrait ? 38 : 26,
              color: "#ffe79b",
              textAlign: "center",
              textShadow: "0 2px 8px rgba(0,0,0,0.9)",
            }}
          >
            ✦ {subtitle} ✦
          </div>
        ) : null}

        {benefitList.length ? (
          <div
            style={{
              width: "100%",
              display: "flex",
              justifyContent: portrait ? "space-between" : "flex-start",
              gap: portrait ? 12 : 14,
              marginTop: portrait ? 8 : 4,
            }}
          >
            {benefitList.map((b, i) => (
              <div
                key={`${b}-${i}`}
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 8,
                  padding: portrait ? "14px 8px" : "10px 8px",
                  borderRadius: 18,
                  background: "linear-gradient(180deg, rgba(95, 10, 16, 0.92) 0%, rgba(44, 4, 7, 0.94) 100%)",
                  border: "2.5px solid #f5c249",
                  boxShadow: "0 8px 20px rgba(0,0,0,0.75)",
                }}
              >
                <div
                  style={{
                    width: portrait ? 64 : 46,
                    height: portrait ? 64 : 46,
                    borderRadius: "50%",
                    background: "radial-gradient(circle, #7a1219 0%, #3b0408 100%)",
                    border: "2px solid #ffe084",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <BenefitIcon idx={i} size={portrait ? 34 : 24} />
                </div>
                <div
                  style={{
                    fontFamily: fontStack,
                    fontWeight: 900,
                    fontSize: portrait ? 26 : 18,
                    lineHeight: 1.15,
                    color: "#fff5d1",
                    textAlign: "center",
                    textShadow: "0 2px 6px rgba(0,0,0,0.95)",
                  }}
                >
                  {b}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
