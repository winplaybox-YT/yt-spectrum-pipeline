import React from "react";
import { AbsoluteFill, Audio, Img, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { useAudioData, visualizeAudio } from "@remotion/media-utils";
import { Spectrum, toBars } from "./Spectrum";
import { Captions } from "./Captions";
import { resolveSrc, type SpectrumVideoProps } from "./props";
import { overlayLayout, scrimGradient } from "./layout";

/** Samples per FFT window; must be a power of two. */
const SAMPLES = 256;

export { scrimGradient } from "./layout";

export const AudioSpectrumVideo: React.FC<SpectrumVideoProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const audioData = useAudioData(resolveSrc(props.analysisSrc ?? props.audioSrc));

  const position = props.spectrumPosition ?? "bottom";
  const hasCaptions = !!props.captions?.length;
  const layout = React.useMemo(
    () =>
      overlayLayout({
        ratio: props.ratio,
        position,
        style: props.spectrumStyle,
        size: props.spectrumSize,
        captions: hasCaptions,
        captionSize: props.captionSize,
        captionPlacement: props.captionPlacement,
      }),
    [props.ratio, position, props.spectrumStyle, props.spectrumSize, hasCaptions, props.captionSize, props.captionPlacement],
  );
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
      <AbsoluteFill style={{ background: scrimGradient(layout, position, props.scrim) }} />
      <Spectrum layout={layout} bars={bars} accentFrom={props.accentFrom} accentTo={props.accentTo} width={width} height={height} style={props.spectrumStyle} />
      {hasCaptions ? (
        <Captions
          lines={props.captions!}
          layout={layout}
          accent={props.captionColor ?? props.accentFrom}
          style={props.captionStyle}
          placement={props.captionPlacement}
          backdrop={(props.scrim ?? 0) >= 0.7}
        />
      ) : null}
      <Audio src={resolveSrc(props.audioSrc)} />
    </AbsoluteFill>
  );
};
