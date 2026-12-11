import React from 'react';
import {
  AbsoluteFill,
  Audio,
  CalculateMetadataFunction,
  Img,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { StudioVideo } from '../components/StudioVideo';
import { CaptionItem, CaptionOverlay } from '../components/CaptionOverlay';
import {
  AspectRatio,
  DEFAULT_FPS,
  FONT_SANS,
  ResolutionTier,
  aspectToDimensions,
  secToFrames,
} from '../components/theme';

export type ShortCaptionProps = {
  aspect?: AspectRatio;
  resolution?: ResolutionTier;
  fps?: number;
  durationSec: number;
  hookTitle?: string;
  bgMedia?: {
    src: string;
    type: 'image' | 'video';
    volume?: number;
    dimOpacity?: number;
  };
  captions: CaptionItem[];
  accentColor?: string;
  bgm?: {
    src: string;
    volume?: number;
  };
};

export const calculateShortCaptionMetadata: CalculateMetadataFunction<ShortCaptionProps> = async ({
  props,
}) => {
  const fps = props.fps ?? DEFAULT_FPS;
  const { width, height } = aspectToDimensions(props.aspect ?? '9:16', props.resolution ?? '1080p');
  return {
    width,
    height,
    fps,
    durationInFrames: secToFrames(props.durationSec, fps),
  };
};

export const ShortCaption: React.FC<ShortCaptionProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const accentColor = props.accentColor ?? '#38BDF8';
  const dimOpacity = props.bgMedia?.dimOpacity ?? 0.35;

  const hookEnter = spring({ frame, fps, config: { damping: 16, stiffness: 170 } });
  const isPortrait = height > width;
  const baseUnit = isPortrait ? width : height;

  return (
    <AbsoluteFill style={{ backgroundColor: '#090D16' }}>
      {props.bgMedia?.src ? (
        props.bgMedia.type === 'video' ? (
          <StudioVideo
            src={props.bgMedia.src}
            volume={props.bgMedia.volume ?? 1}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <Img
            src={props.bgMedia.src}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              transform: `scale(${interpolate(frame, [0, 300], [1, 1.06], { extrapolateRight: 'clamp' })})`,
            }}
          />
        )
      ) : (
        <AbsoluteFill
          style={{
            background: `linear-gradient(160deg, #090D16 0%, #0F172A 55%, ${accentColor}33 100%)`,
          }}
        />
      )}

      <AbsoluteFill style={{ backgroundColor: `rgba(0, 0, 0, ${dimOpacity})` }} />

      {props.hookTitle ? (
        <div
          style={{
            position: 'absolute',
            top: Math.round(height * 0.1),
            left: Math.round(width * 0.08),
            right: Math.round(width * 0.08),
            textAlign: 'center',
            transform: `translateY(${interpolate(hookEnter, [0, 1], [-24, 0])}px)`,
            opacity: hookEnter,
          }}
        >
          <span
            style={{
              display: 'inline-block',
              fontFamily: FONT_SANS,
              fontSize: Math.round(baseUnit * 0.056),
              fontWeight: 900,
              color: '#F8FAFC',
              backgroundColor: 'rgba(9, 13, 22, 0.72)',
              borderBottom: `4px solid ${accentColor}`,
              padding: '12px 24px',
              borderRadius: 14,
              lineHeight: 1.3,
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)',
            }}
          >
            {props.hookTitle}
          </span>
        </div>
      ) : null}

      <CaptionOverlay
        captions={props.captions}
        accentColor={accentColor}
        bottomOffsetPx={Math.round(height * (isPortrait ? 0.18 : 0.1))}
      />

      {props.bgm?.src ? <Audio src={props.bgm.src} volume={props.bgm.volume ?? 0.25} /> : null}
    </AbsoluteFill>
  );
};
