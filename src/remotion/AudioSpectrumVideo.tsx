import React from "react";
import { AbsoluteFill, Audio, Img, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { useAudioData, visualizeAudio } from "@remotion/media-utils";
import { Spectrum, toBars } from "./Spectrum";
import { Captions } from "./Captions";
import { overlayBand, resolveSrc, type SpectrumVideoProps } from "./props";

/** Samples per FFT window; must be a power of two. */
const SAMPLES = 256;

/** Pure: CSS gradient darkening the overlay band (bottom: down to the frame edge; middle: a band that fades out both ways). */
export function scrimGradient(ratio: SpectrumVideoProps["ratio"], position: "bottom" | "middle", scrim?: number): string {
  if (scrim === undefined) return "linear-gradient(to bottom, rgba(0,0,0,0) 45%, rgba(0,0,0,0.3) 66%, rgba(0,0,0,0.65) 100%)";
  const a = (k: number) => `rgba(0,0,0,${Math.round(scrim * k * 100) / 100})`;
  const pct = (f: number) => `${Math.round(f * 1000) / 10}%`;
  const { top, bottom } = overlayBand(ratio, position);
  if (position === "middle") return `linear-gradient(to bottom, rgba(0,0,0,0) ${pct(top - 0.12)}, ${a(1)} ${pct(top + 0.04)}, ${a(1)} ${pct(bottom - 0.04)}, rgba(0,0,0,0) ${pct(bottom + 0.12)})`;
  return `linear-gradient(to bottom, rgba(0,0,0,0) ${pct(top - 0.14)}, ${a(0.85)} ${pct(top + 0.02)}, ${a(1)} ${pct(bottom)}, ${a(1)} 100%)`;
}

export const AudioSpectrumVideo: React.FC<SpectrumVideoProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const audioData = useAudioData(resolveSrc(props.analysisSrc ?? props.audioSrc));

  const freqs = audioData ? visualizeAudio({ fps, frame, audioData, numberOfSamples: SAMPLES, smoothing: true, optimizeFor: "speed" }) : [];
  const bars = toBars(freqs, props.barCount);
  const bass = freqs.length ? toBars(freqs.slice(0, 8), 1)[0] ?? 0 : 0;

  // Ken Burns: slow zoom 1.04 -> 1.14 with a gentle diagonal drift; cycle every ~40 s so long tracks keep moving.
  const cycle = Math.max(1, Math.min(durationInFrames, fps * 40));
  const t = (frame % (cycle * 2)) / cycle;
  const phase = t <= 1 ? t : 2 - t;
  const zoom = props.kenBurns ? interpolate(phase, [0, 1], [1.04, 1.14]) : 1.02;
  const panX = props.kenBurns ? interpolate(phase, [0, 1], [-1.2, 1.2]) : 0;
  const panY = props.kenBurns ? interpolate(phase, [0, 1], [0.8, -0.8]) : 0;
  const pulse = props.beatPulse ? 1 + Math.pow(bass, 2) * 0.035 : 1;
  const fadeIn = interpolate(frame, [0, fps * 0.6], [0, 1], { extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{ backgroundColor: "#05060a" }}>
      <AbsoluteFill style={{ overflow: "hidden", opacity: fadeIn }}>
        <Img
          src={resolveSrc(props.posterSrc)}
          style={{
            width,
            height,
            objectFit: "cover",
            transform: `translate(${panX}%, ${panY}%) scale(${zoom * pulse})`,
            transformOrigin: "50% 45%",
            willChange: "transform",
          }}
        />
      </AbsoluteFill>
      {/* Scrim behind the spectrum + captions; its strength is measured from the poster so bright art stays readable. */}
      <AbsoluteFill style={{ background: scrimGradient(props.ratio, props.spectrumPosition ?? "bottom", props.scrim) }} />
      <Spectrum
        ratio={props.ratio}
        bars={bars}
        accentFrom={props.accentFrom}
        accentTo={props.accentTo}
        width={width}
        height={height}
        style={props.spectrumStyle}
        position={props.spectrumPosition}
      />
      {props.captions?.length ? (
        <Captions lines={props.captions} ratio={props.ratio} accent={props.accentFrom} position={props.spectrumPosition} backdrop={(props.scrim ?? 0) >= 0.7} />
      ) : null}
      <Audio src={resolveSrc(props.audioSrc)} />
    </AbsoluteFill>
  );
};
