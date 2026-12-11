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
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { slide } from '@remotion/transitions/slide';
import { fade } from '@remotion/transitions/fade';
import {
  AspectRatio,
  DEFAULT_FPS,
  FONT_SANS,
  ResolutionTier,
  aspectToDimensions,
  secToFrames,
} from '../components/theme';

export interface GameSlide {
  title: string;
  subtitle?: string;
  mediaSrc?: string;
  mediaType?: 'image' | 'video';
  badges?: string[];
  stats?: Array<{ label: string; value: number; max?: number }>;
  durationSec: number;
}

export type GameShowcaseProps = {
  aspect?: AspectRatio;
  resolution?: ResolutionTier;
  fps?: number;
  gameTitle: string;
  tagline?: string;
  accentColor?: string;
  introDurationSec?: number;
  slides: GameSlide[];
  ctaText?: string;
  outroDurationSec?: number;
  bgm?: {
    src: string;
    volume?: number;
  };
};

export const calculateGameShowcaseMetadata: CalculateMetadataFunction<GameShowcaseProps> = async ({
  props,
}) => {
  const fps = props.fps ?? DEFAULT_FPS;
  const { width, height } = aspectToDimensions(props.aspect ?? '16:9', props.resolution ?? '1080p');

  const introFrames = secToFrames(props.introDurationSec ?? 2.2, fps);
  const outroFrames = props.ctaText ? secToFrames(props.outroDurationSec ?? 2.0, fps) : 0;
  const slideFrames = props.slides.map((s) => secToFrames(s.durationSec, fps));
  const transDur = secToFrames(0.4, fps);

  let total = introFrames + outroFrames + slideFrames.reduce((a, b) => a + b, 0);
  const sequenceCount = 1 + slideFrames.length + (outroFrames > 0 ? 1 : 0);
  total -= Math.max(0, sequenceCount - 1) * transDur;

  return {
    width,
    height,
    fps,
    durationInFrames: Math.max(1, total),
  };
};

const GameBannerScene: React.FC<{
  title: string;
  subtitle?: string;
  accentColor: string;
}> = ({ title, subtitle, accentColor }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 14, stiffness: 160 } });
  const isPortrait = height > width;
  const titleSize = Math.round((isPortrait ? width : height) * 0.085);

  return (
    <AbsoluteFill
      style={{
        background: `linear-gradient(135deg, #070B14 0%, #111827 55%, ${accentColor}30 100%)`,
        justifyContent: 'center',
        alignItems: 'center',
        padding: Math.round(width * 0.08),
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage:
            'repeating-linear-gradient(-35deg, rgba(255,255,255,0.03) 0px, rgba(255,255,255,0.03) 2px, transparent 2px, transparent 42px)',
        }}
      />
      <div
        style={{
          transform: `scale(${interpolate(enter, [0, 1], [0.88, 1])})`,
          opacity: enter,
          textAlign: 'center',
          zIndex: 2,
        }}
      >
        <div
          style={{
            display: 'inline-block',
            fontFamily: FONT_SANS,
            fontSize: Math.round(titleSize * 0.28),
            fontWeight: 700,
            color: '#090D16',
            backgroundColor: accentColor,
            padding: '6px 18px',
            borderRadius: 999,
            marginBottom: 22,
            letterSpacing: '0.08em',
          }}
        >
          GAME SHOWCASE
        </div>
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: titleSize,
            fontWeight: 900,
            color: '#F8FAFC',
            lineHeight: 1.15,
            textShadow: `0 8px 32px ${accentColor}44`,
          }}
        >
          {title}
        </div>
        {subtitle ? (
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: Math.round(titleSize * 0.38),
              fontWeight: 500,
              color: '#CBD5E1',
              marginTop: 20,
            }}
          >
            {subtitle}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

const FeatureSlide: React.FC<{ slideData: GameSlide; accentColor: string }> = ({
  slideData,
  accentColor,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  const panelEnter = spring({ frame, fps, config: { damping: 16, stiffness: 150 } });
  const baseUnit = isPortrait ? width : height;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: '#090D16',
        padding: Math.round(width * 0.055),
        display: 'flex',
        flexDirection: isPortrait ? 'column' : 'row',
        gap: Math.round(baseUnit * 0.045),
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* Left / Top Visual Frame */}
      <div
        style={{
          flex: isPortrait ? '0 0 48%' : '1 1 56%',
          width: isPortrait ? '100%' : undefined,
          height: isPortrait ? undefined : '82%',
          borderRadius: 24,
          overflow: 'hidden',
          border: `2px solid ${accentColor}55`,
          backgroundColor: '#111827',
          boxShadow: `0 20px 50px rgba(0, 0, 0, 0.55)`,
          transform: `translateY(${interpolate(panelEnter, [0, 1], [24, 0])}px)`,
          opacity: panelEnter,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {slideData.mediaSrc ? (
          slideData.mediaType === 'video' ? (
            <StudioVideo
              src={slideData.mediaSrc}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <Img
              src={slideData.mediaSrc}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          )
        ) : (
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: Math.round(baseUnit * 0.042),
              fontWeight: 700,
              color: accentColor,
              opacity: 0.75,
            }}
          >
            {slideData.title}
          </div>
        )}
      </div>

      {/* Right / Bottom Info & Stats */}
      <div
        style={{
          flex: isPortrait ? '1 1 auto' : '1 1 44%',
          width: isPortrait ? '100%' : undefined,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: Math.round(baseUnit * 0.024),
        }}
      >
        {slideData.badges && slideData.badges.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {slideData.badges.map((badge, idx) => {
              const bProg = spring({
                frame: Math.max(0, frame - idx * 4),
                fps,
                config: { damping: 16, stiffness: 200 },
              });
              return (
                <span
                  key={badge}
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: Math.round(baseUnit * 0.025),
                    fontWeight: 700,
                    color: accentColor,
                    backgroundColor: `${accentColor}1E`,
                    border: `1px solid ${accentColor}66`,
                    borderRadius: 999,
                    padding: '6px 14px',
                    transform: `scale(${bProg})`,
                  }}
                >
                  {badge}
                </span>
              );
            })}
          </div>
        ) : null}

        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: Math.round(baseUnit * 0.062),
            fontWeight: 800,
            color: '#F8FAFC',
            lineHeight: 1.2,
          }}
        >
          {slideData.title}
        </div>

        {slideData.subtitle ? (
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: Math.round(baseUnit * 0.031),
              color: '#CBD5E1',
              lineHeight: 1.48,
            }}
          >
            {slideData.subtitle}
          </div>
        ) : null}

        {slideData.stats && slideData.stats.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 8 }}>
            {slideData.stats.map((st, idx) => {
              const max = st.max ?? 100;
              const ratio = Math.max(0, Math.min(1, st.value / max));
              const fillProg = spring({
                frame: Math.max(0, frame - 8 - idx * 5),
                fps,
                config: { damping: 18, stiffness: 130 },
              });
              return (
                <div key={st.label}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontFamily: FONT_SANS,
                      fontSize: Math.round(baseUnit * 0.025),
                      color: '#E2E8F0',
                      marginBottom: 6,
                      fontWeight: 600,
                    }}
                  >
                    <span>{st.label}</span>
                    <span style={{ color: accentColor }}>{Math.round(st.value * fillProg)}</span>
                  </div>
                  <div
                    style={{
                      height: 10,
                      borderRadius: 999,
                      backgroundColor: 'rgba(255,255,255,0.1)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${ratio * fillProg * 100}%`,
                        height: '100%',
                        borderRadius: 999,
                        background: `linear-gradient(90deg, ${accentColor}, #FDE68A)`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

export const GameShowcase: React.FC<GameShowcaseProps> = (props) => {
  const { fps } = useVideoConfig();
  const accentColor = props.accentColor ?? '#F59E0B';
  const introFrames = secToFrames(props.introDurationSec ?? 2.2, fps);
  const outroFrames = props.ctaText ? secToFrames(props.outroDurationSec ?? 2.0, fps) : 0;
  const transDur = secToFrames(0.4, fps);

  const elements: React.ReactNode[] = [
    <TransitionSeries.Sequence key="intro" durationInFrames={introFrames}>
      <GameBannerScene
        title={props.gameTitle}
        subtitle={props.tagline}
        accentColor={accentColor}
      />
    </TransitionSeries.Sequence>,
  ];

  props.slides.forEach((s, idx) => {
    elements.push(
      <TransitionSeries.Transition
        key={`t-slide-${idx}`}
        presentation={slide({ direction: 'from-right' })}
        timing={linearTiming({ durationInFrames: transDur })}
      />
    );
    elements.push(
      <TransitionSeries.Sequence key={`slide-${idx}`} durationInFrames={secToFrames(s.durationSec, fps)}>
        <FeatureSlide slideData={s} accentColor={accentColor} />
      </TransitionSeries.Sequence>
    );
  });

  if (outroFrames > 0 && props.ctaText) {
    elements.push(
      <TransitionSeries.Transition
        key="t-outro"
        presentation={fade()}
        timing={linearTiming({ durationInFrames: transDur })}
      />
    );
    elements.push(
      <TransitionSeries.Sequence key="outro" durationInFrames={outroFrames}>
        <GameBannerScene
          title={props.ctaText}
          subtitle={props.gameTitle}
          accentColor={accentColor}
        />
      </TransitionSeries.Sequence>
    );
  }

  return (
    <AbsoluteFill style={{ backgroundColor: '#090D16' }}>
      <TransitionSeries>{elements}</TransitionSeries>
      {props.bgm?.src ? <Audio src={props.bgm.src} volume={props.bgm.volume ?? 0.3} /> : null}
    </AbsoluteFill>
  );
};
