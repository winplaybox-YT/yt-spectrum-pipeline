import React from "react";
import { Composition, Still, type CalculateMetadataFunction } from "remotion";
import { getAudioDurationInSeconds } from "@remotion/media-utils";
import { AudioSpectrumVideo } from "./AudioSpectrumVideo";
import { Thumbnail } from "./Thumbnail";
import { FPS, SIZES, THUMB_SIZES, defaultSpectrumProps, defaultThumbnailProps, resolveSrc, type SpectrumVideoProps } from "./props";

/** The poster spans exactly the length of the MP3: duration comes from the audio itself. */
const calculateMetadata: CalculateMetadataFunction<SpectrumVideoProps> = async ({ props }) => {
  const seconds = await getAudioDurationInSeconds(resolveSrc(props.audioSrc));
  return { durationInFrames: Math.max(1, Math.ceil(seconds * FPS)), props };
};

export const COMPOSITIONS = {
  video: { "16:9": "AudioSpectrum-16x9", "9:16": "AudioSpectrum-9x16" },
  thumbnail: { "16:9": "Thumbnail-16x9", "9:16": "Thumbnail-9x16" },
} as const;

export const Root: React.FC = () => (
  <>
    {(["16:9", "9:16"] as const).map((ratio) => (
      <React.Fragment key={ratio}>
        <Composition
          id={COMPOSITIONS.video[ratio]}
          component={AudioSpectrumVideo}
          fps={FPS}
          width={SIZES[ratio].width}
          height={SIZES[ratio].height}
          durationInFrames={FPS * 10}
          defaultProps={defaultSpectrumProps(ratio)}
          calculateMetadata={calculateMetadata}
        />
        <Still id={COMPOSITIONS.thumbnail[ratio]} component={Thumbnail} width={THUMB_SIZES[ratio].width} height={THUMB_SIZES[ratio].height} defaultProps={defaultThumbnailProps(ratio)} />
      </React.Fragment>
    ))}
  </>
);
