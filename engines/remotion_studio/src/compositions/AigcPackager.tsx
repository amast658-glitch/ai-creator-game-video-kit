import React from 'react';
import {
  AbsoluteFill,
  Audio,
  CalculateMetadataFunction,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { StudioVideo } from '../components/StudioVideo';
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { slide } from '@remotion/transitions/slide';
import { CaptionItem, CaptionOverlay } from '../components/CaptionOverlay';
import {
  AspectRatio,
  DEFAULT_FPS,
  FONT_SANS,
  ResolutionTier,
  aspectToDimensions,
  secToFrames,
} from '../components/theme';

export interface AigcClip {
  src: string;
  durationSec: number;
  startFromSec?: number;
  volume?: number;
  label?: string;
  transition?: 'fade' | 'slide' | 'none';
  transitionSec?: number;
}

export type AigcPackagerProps = {
  aspect?: AspectRatio;
  resolution?: ResolutionTier;
  fps?: number;
  title?: string;
  subtitle?: string;
  introDurationSec?: number;
  outroText?: string;
  outroSubtext?: string;
  outroDurationSec?: number;
  clips: AigcClip[];
  captions?: CaptionItem[];
  bgm?: {
    src: string;
    volume?: number;
    fadeOutSec?: number;
  };
  watermark?: string;
  accentColor?: string;
};

const getIntroFrames = (props: AigcPackagerProps, fps: number): number => {
  if (!props.title) return 0;
  const sec = props.introDurationSec ?? 2.5;
  return sec > 0 ? secToFrames(sec, fps) : 0;
};

const getOutroFrames = (props: AigcPackagerProps, fps: number): number => {
  if (!props.outroText) return 0;
  const sec = props.outroDurationSec ?? 2.0;
  return sec > 0 ? secToFrames(sec, fps) : 0;
};

export const calculateAigcPackagerMetadata: CalculateMetadataFunction<AigcPackagerProps> = async ({
  props,
}) => {
  const fps = props.fps ?? DEFAULT_FPS;
  const { width, height } = aspectToDimensions(props.aspect ?? '16:9', props.resolution ?? '1080p');

  const introFrames = getIntroFrames(props, fps);
  const outroFrames = getOutroFrames(props, fps);
  const clipFramesList = props.clips.map((c) => secToFrames(c.durationSec, fps));

  let totalFrames = introFrames + outroFrames + clipFramesList.reduce((acc, v) => acc + v, 0);

  if (introFrames > 0 && clipFramesList.length > 0) {
    const transFrames = Math.min(secToFrames(0.5, fps), Math.floor(introFrames / 2), Math.floor(clipFramesList[0] / 2));
    totalFrames -= transFrames;
  }

  for (let i = 1; i < props.clips.length; i++) {
    const prevClip = props.clips[i - 1];
    const mode = prevClip.transition ?? 'fade';
    if (mode !== 'none') {
      const requested = secToFrames(prevClip.transitionSec ?? 0.45, fps);
      const transFrames = Math.min(
        requested,
        Math.floor(clipFramesList[i - 1] / 2),
        Math.floor(clipFramesList[i] / 2)
      );
      totalFrames -= transFrames;
    }
  }

  if (outroFrames > 0 && clipFramesList.length > 0) {
    const lastClipFrames = clipFramesList[clipFramesList.length - 1];
    const transFrames = Math.min(secToFrames(0.5, fps), Math.floor(lastClipFrames / 2), Math.floor(outroFrames / 2));
    totalFrames -= transFrames;
  }

  return {
    width,
    height,
    fps,
    durationInFrames: Math.max(1, totalFrames),
  };
};

const TitleCard: React.FC<{
  title: string;
  subtitle?: string;
  accentColor: string;
  isOutro?: boolean;
}> = ({ title, subtitle, accentColor, isOutro = false }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  const enter = spring({
    frame,
    fps,
    config: { damping: 16, stiffness: 140 },
  });

  const barWidth = interpolate(enter, [0, 1], [0, Math.round(width * 0.14)]);
  const titleY = interpolate(enter, [0, 1], [28, 0]);
  const isPortrait = height > width;
  const titleSize = Math.round((isPortrait ? width : height) * (isOutro ? 0.064 : 0.072));
  const subSize = Math.round(titleSize * 0.44);

  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(circle at 30% 25%, ${accentColor}26 0%, #090D16 62%, #05070B 100%)`,
        justifyContent: 'center',
        alignItems: 'center',
        padding: Math.round(width * 0.08),
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          transform: `translateY(${titleY}px)`,
          opacity: Math.min(1, enter * 1.3),
        }}
      >
        <div
          style={{
            width: barWidth,
            height: 5,
            borderRadius: 999,
            backgroundColor: accentColor,
            marginBottom: 28,
            boxShadow: `0 0 24px ${accentColor}`,
          }}
        />
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: titleSize,
            fontWeight: 800,
            color: '#F8FAFC',
            letterSpacing: '0.02em',
            lineHeight: 1.2,
          }}
        >
          {title}
        </div>
        {subtitle ? (
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: subSize,
              fontWeight: 500,
              color: '#CBD5E1',
              marginTop: 22,
              lineHeight: 1.45,
              maxWidth: Math.round(width * 0.78),
            }}
          >
            {subtitle}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

const ClipSlide: React.FC<{
  clip: AigcClip;
  accentColor: string;
}> = ({ clip, accentColor }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const startFrom = Math.round((clip.startFromSec ?? 0) * fps);

  const badgeEnter = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 180 },
  });

  return (
    <AbsoluteFill style={{ backgroundColor: '#000000' }}>
      <StudioVideo
        src={clip.src}
        startFrom={startFrom}
        volume={clip.volume ?? 1}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
        }}
      />
      {clip.label ? (
        <div
          style={{
            position: 'absolute',
            top: Math.round(height * 0.05),
            left: Math.round(width * 0.045),
            fontFamily: FONT_SANS,
            fontSize: Math.round(Math.min(width, height) * 0.028),
            fontWeight: 600,
            color: '#F8FAFC',
            backgroundColor: 'rgba(9, 13, 22, 0.72)',
            borderLeft: `4px solid ${accentColor}`,
            padding: '8px 16px',
            borderRadius: 8,
            opacity: badgeEnter,
            transform: `translateX(${interpolate(badgeEnter, [0, 1], [-18, 0])}px)`,
          }}
        >
          {clip.label}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

export const AigcPackager: React.FC<AigcPackagerProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const accentColor = props.accentColor ?? '#38BDF8';

  const introFrames = getIntroFrames(props, fps);
  const outroFrames = getOutroFrames(props, fps);
  const clipFramesList = props.clips.map((c) => secToFrames(c.durationSec, fps));

  const bgmBaseVol = props.bgm?.volume ?? 0.25;
  const bgmFadeOutFrames = secToFrames(props.bgm?.fadeOutSec ?? 1.2, fps);
  const bgmVolume = interpolate(
    frame,
    [Math.max(0, durationInFrames - bgmFadeOutFrames), durationInFrames],
    [bgmBaseVol, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  const elements: React.ReactNode[] = [];

  if (introFrames > 0 && props.title) {
    elements.push(
      <TransitionSeries.Sequence key="intro" durationInFrames={introFrames}>
        <TitleCard title={props.title} subtitle={props.subtitle} accentColor={accentColor} />
      </TransitionSeries.Sequence>
    );
    if (clipFramesList.length > 0) {
      const transFrames = Math.min(secToFrames(0.5, fps), Math.floor(introFrames / 2), Math.floor(clipFramesList[0] / 2));
      if (transFrames > 0) {
        elements.push(
          <TransitionSeries.Transition
            key="intro-trans"
            presentation={fade()}
            timing={linearTiming({ durationInFrames: transFrames })}
          />
        );
      }
    }
  }

  props.clips.forEach((clip, idx) => {
    const durFrames = clipFramesList[idx];
    elements.push(
      <TransitionSeries.Sequence key={`clip-${idx}`} durationInFrames={durFrames}>
        <ClipSlide clip={clip} accentColor={accentColor} />
      </TransitionSeries.Sequence>
    );

    if (idx < props.clips.length - 1) {
      const mode = clip.transition ?? 'fade';
      if (mode !== 'none') {
        const transFrames = Math.min(
          secToFrames(clip.transitionSec ?? 0.45, fps),
          Math.floor(durFrames / 2),
          Math.floor(clipFramesList[idx + 1] / 2)
        );
        if (transFrames > 0) {
          elements.push(
            <TransitionSeries.Transition
              key={`clip-trans-${idx}`}
              presentation={mode === 'slide' ? slide({ direction: 'from-right' }) : fade()}
              timing={linearTiming({ durationInFrames: transFrames })}
            />
          );
        }
      }
    }
  });

  if (outroFrames > 0 && props.outroText) {
    if (clipFramesList.length > 0) {
      const lastClipFrames = clipFramesList[clipFramesList.length - 1];
      const transFrames = Math.min(secToFrames(0.5, fps), Math.floor(lastClipFrames / 2), Math.floor(outroFrames / 2));
      if (transFrames > 0) {
        elements.push(
          <TransitionSeries.Transition
            key="outro-trans"
            presentation={fade()}
            timing={linearTiming({ durationInFrames: transFrames })}
          />
        );
      }
    }
    elements.push(
      <TransitionSeries.Sequence key="outro" durationInFrames={outroFrames}>
        <TitleCard
          title={props.outroText}
          subtitle={props.outroSubtext}
          accentColor={accentColor}
          isOutro
        />
      </TransitionSeries.Sequence>
    );
  }

  return (
    <AbsoluteFill style={{ backgroundColor: '#05070B' }}>
      <TransitionSeries>{elements}</TransitionSeries>

      {props.bgm?.src ? <Audio src={props.bgm.src} volume={bgmVolume} /> : null}

      <CaptionOverlay captions={props.captions} accentColor={accentColor} />

      {props.watermark ? (
        <div
          style={{
            position: 'absolute',
            top: Math.round(height * 0.042),
            right: Math.round(width * 0.04),
            fontFamily: FONT_SANS,
            fontSize: Math.round(Math.min(width, height) * 0.024),
            fontWeight: 600,
            color: 'rgba(248, 250, 252, 0.55)',
            letterSpacing: '0.04em',
            pointerEvents: 'none',
          }}
        >
          {props.watermark}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
