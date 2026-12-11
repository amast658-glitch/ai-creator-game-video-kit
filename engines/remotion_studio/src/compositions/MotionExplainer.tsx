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
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { slide } from '@remotion/transitions/slide';
import { CaptionItem, CaptionOverlay } from '../components/CaptionOverlay';
import {
  AspectRatio,
  DEFAULT_FPS,
  DEFAULT_THEME,
  FONT_MONO,
  FONT_SANS,
  ResolutionTier,
  aspectToDimensions,
  secToFrames,
} from '../components/theme';

export interface ExplainerScene {
  type: 'title' | 'bullets' | 'code' | 'metrics';
  heading: string;
  subheading?: string;
  items?: string[];
  code?: string;
  language?: string;
  highlightLines?: number[];
  metrics?: Array<{ label: string; value: number; unit?: string }>;
  durationSec: number;
  transition?: 'fade' | 'slide' | 'none';
}

export type MotionExplainerProps = {
  aspect?: AspectRatio;
  resolution?: ResolutionTier;
  fps?: number;
  theme?: {
    bg?: string;
    cardBg?: string;
    fg?: string;
    muted?: string;
    accent?: string;
  };
  scenes: ExplainerScene[];
  captions?: CaptionItem[];
  bgm?: {
    src: string;
    volume?: number;
  };
  watermark?: string;
};

export const calculateMotionExplainerMetadata: CalculateMetadataFunction<MotionExplainerProps> = async ({
  props,
}) => {
  const fps = props.fps ?? DEFAULT_FPS;
  const { width, height } = aspectToDimensions(props.aspect ?? '16:9', props.resolution ?? '1080p');
  const durations = props.scenes.map((s) => secToFrames(s.durationSec, fps));
  const transDur = secToFrames(0.35, fps);

  let total = durations.reduce((a, b) => a + b, 0);
  for (let i = 0; i < props.scenes.length - 1; i++) {
    if ((props.scenes[i].transition ?? 'fade') !== 'none') {
      const actualTrans = Math.min(transDur, Math.floor(durations[i] / 2), Math.floor(durations[i + 1] / 2));
      total -= actualTrans;
    }
  }

  return {
    width,
    height,
    fps,
    durationInFrames: Math.max(1, total),
  };
};

const SceneCanvas: React.FC<{
  scene: ExplainerScene;
  theme: Required<NonNullable<MotionExplainerProps['theme']>>;
}> = ({ scene, theme }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const baseUnit = isPortrait ? width : height;

  const headEnter = spring({ frame, fps, config: { damping: 16, stiffness: 160 } });
  const headY = interpolate(headEnter, [0, 1], [20, 0]);

  return (
    <AbsoluteFill
      style={{
        padding: `${Math.round(height * 0.08)}px ${Math.round(width * 0.075)}px`,
        justifyContent: scene.type === 'title' ? 'center' : 'flex-start',
        alignItems: scene.type === 'title' ? 'center' : 'stretch',
      }}
    >
      {/* Header block */}
      <div
        style={{
          textAlign: scene.type === 'title' ? 'center' : 'left',
          transform: `translateY(${headY}px)`,
          opacity: headEnter,
          marginBottom: scene.type === 'title' ? 0 : Math.round(baseUnit * 0.042),
        }}
      >
        <div
          style={{
            display: 'inline-block',
            width: scene.type === 'title' ? Math.round(width * 0.1) : 44,
            height: 5,
            borderRadius: 999,
            backgroundColor: theme.accent,
            marginBottom: 16,
          }}
        />
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: Math.round(baseUnit * (scene.type === 'title' ? 0.08 : 0.056)),
            fontWeight: 800,
            color: theme.fg,
            lineHeight: 1.22,
          }}
        >
          {scene.heading}
        </div>
        {scene.subheading ? (
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: Math.round(baseUnit * (scene.type === 'title' ? 0.036 : 0.029)),
              fontWeight: 500,
              color: theme.muted,
              marginTop: 14,
              lineHeight: 1.45,
            }}
          >
            {scene.subheading}
          </div>
        ) : null}
      </div>

      {/* Bullets */}
      {scene.type === 'bullets' && scene.items ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: Math.round(baseUnit * 0.024) }}>
          {scene.items.map((item, idx) => {
            const p = spring({
              frame: Math.max(0, frame - 6 - idx * 6),
              fps,
              config: { damping: 17, stiffness: 170 },
            });
            return (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 18,
                  backgroundColor: theme.cardBg,
                  border: '1px solid rgba(148, 163, 184, 0.18)',
                  borderRadius: 16,
                  padding: `${Math.round(baseUnit * 0.024)}px ${Math.round(baseUnit * 0.03)}px`,
                  transform: `translateX(${interpolate(p, [0, 1], [32, 0])}px)`,
                  opacity: p,
                }}
              >
                <div
                  style={{
                    width: Math.round(baseUnit * 0.042),
                    height: Math.round(baseUnit * 0.042),
                    borderRadius: 12,
                    backgroundColor: `${theme.accent}24`,
                    border: `1px solid ${theme.accent}`,
                    color: theme.accent,
                    fontFamily: FONT_SANS,
                    fontSize: Math.round(baseUnit * 0.024),
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  0{idx + 1}
                </div>
                <div
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: Math.round(baseUnit * 0.033),
                    fontWeight: 600,
                    color: theme.fg,
                    lineHeight: 1.4,
                  }}
                >
                  {item}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Code Window */}
      {scene.type === 'code' && scene.code ? (
        <div
          style={{
            backgroundColor: '#0B1120',
            border: '1px solid rgba(148, 163, 184, 0.24)',
            borderRadius: 18,
            overflow: 'hidden',
            boxShadow: '0 24px 60px rgba(0, 0, 0, 0.45)',
            transform: `scale(${interpolate(headEnter, [0, 1], [0.96, 1])})`,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 20px',
              backgroundColor: 'rgba(30, 41, 59, 0.75)',
              borderBottom: '1px solid rgba(148, 163, 184, 0.16)',
            }}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              <span style={{ width: 12, height: 12, borderRadius: 99, backgroundColor: '#EF4444' }} />
              <span style={{ width: 12, height: 12, borderRadius: 99, backgroundColor: '#F59E0B' }} />
              <span style={{ width: 12, height: 12, borderRadius: 99, backgroundColor: '#10B981' }} />
            </div>
            <span style={{ fontFamily: FONT_MONO, fontSize: Math.round(baseUnit * 0.021), color: theme.muted }}>
              {scene.language ?? 'tsx'}
            </span>
          </div>
          <div style={{ padding: `${Math.round(baseUnit * 0.026)}px 24px` }}>
            {scene.code.split('\n').map((line, i) => {
              const lineNum = i + 1;
              const isHighlighted = scene.highlightLines?.includes(lineNum) ?? false;
              const lineReveal = spring({
                frame: Math.max(0, frame - i * 2),
                fps,
                config: { damping: 20, stiffness: 220 },
              });
              return (
                <div
                  key={lineNum}
                  style={{
                    display: 'flex',
                    gap: 18,
                    fontFamily: FONT_MONO,
                    fontSize: Math.round(baseUnit * 0.026),
                    lineHeight: 1.65,
                    backgroundColor: isHighlighted ? `${theme.accent}22` : 'transparent',
                    borderLeft: isHighlighted ? `3px solid ${theme.accent}` : '3px solid transparent',
                    paddingLeft: 10,
                    borderRadius: 6,
                    opacity: lineReveal,
                  }}
                >
                  <span style={{ color: '#475569', minWidth: 28, textAlign: 'right', userSelect: 'none' }}>
                    {lineNum}
                  </span>
                  <span style={{ color: isHighlighted ? '#F8FAFC' : '#CBD5E1', whiteSpace: 'pre-wrap' }}>
                    {line || ' '}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Metrics */}
      {scene.type === 'metrics' && scene.metrics ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isPortrait
              ? '1fr'
              : `repeat(${Math.min(3, Math.max(1, scene.metrics.length))}, 1fr)`,
            gap: Math.round(baseUnit * 0.028),
          }}
        >
          {scene.metrics.map((m, idx) => {
            const p = spring({
              frame: Math.max(0, frame - 6 - idx * 5),
              fps,
              config: { damping: 16, stiffness: 130 },
            });
            const animatedValue = Math.round(m.value * p);
            return (
              <div
                key={idx}
                style={{
                  backgroundColor: theme.cardBg,
                  border: `1px solid ${theme.accent}44`,
                  borderRadius: 20,
                  padding: `${Math.round(baseUnit * 0.04)}px ${Math.round(baseUnit * 0.032)}px`,
                  transform: `translateY(${interpolate(p, [0, 1], [24, 0])}px)`,
                  opacity: p,
                }}
              >
                <div
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: Math.round(baseUnit * 0.075),
                    fontWeight: 900,
                    color: theme.accent,
                    lineHeight: 1.1,
                  }}
                >
                  {animatedValue}
                  {m.unit ? (
                    <span style={{ fontSize: Math.round(baseUnit * 0.034), marginLeft: 6, color: theme.fg }}>
                      {m.unit}
                    </span>
                  ) : null}
                </div>
                <div
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: Math.round(baseUnit * 0.028),
                    fontWeight: 600,
                    color: theme.muted,
                    marginTop: 14,
                  }}
                >
                  {m.label}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

export const MotionExplainer: React.FC<MotionExplainerProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  const resolvedTheme = {
    bg: props.theme?.bg ?? DEFAULT_THEME.bg,
    cardBg: props.theme?.cardBg ?? DEFAULT_THEME.cardBg,
    fg: props.theme?.fg ?? DEFAULT_THEME.fg,
    muted: props.theme?.muted ?? DEFAULT_THEME.muted,
    accent: props.theme?.accent ?? DEFAULT_THEME.accent,
  };

  const glowX = interpolate(Math.sin(frame / 45), [-1, 1], [20, 80]);
  const durations = props.scenes.map((s) => secToFrames(s.durationSec, fps));
  const transDur = secToFrames(0.35, fps);

  const elements: React.ReactNode[] = [];
  props.scenes.forEach((sc, idx) => {
    elements.push(
      <TransitionSeries.Sequence key={`scene-${idx}`} durationInFrames={durations[idx]}>
        <SceneCanvas scene={sc} theme={resolvedTheme} />
      </TransitionSeries.Sequence>
    );
    if (idx < props.scenes.length - 1) {
      const mode = sc.transition ?? 'fade';
      if (mode !== 'none') {
        const actualTrans = Math.min(transDur, Math.floor(durations[idx] / 2), Math.floor(durations[idx + 1] / 2));
        if (actualTrans > 0) {
          elements.push(
            <TransitionSeries.Transition
              key={`trans-${idx}`}
              presentation={mode === 'slide' ? slide({ direction: 'from-right' }) : fade()}
              timing={linearTiming({ durationInFrames: actualTrans })}
            />
          );
        }
      }
    }
  });

  return (
    <AbsoluteFill style={{ backgroundColor: resolvedTheme.bg }}>
      {/* Ambient frame-driven background glow + subtle grid */}
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at ${glowX}% 20%, ${resolvedTheme.accent}22 0%, transparent 55%)`,
          pointerEvents: 'none',
        }}
      />
      <AbsoluteFill
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,0.025) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.025) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
          pointerEvents: 'none',
        }}
      />

      <TransitionSeries>{elements}</TransitionSeries>

      {props.bgm?.src ? <Audio src={props.bgm.src} volume={props.bgm.volume ?? 0.2} /> : null}

      <CaptionOverlay captions={props.captions} accentColor={resolvedTheme.accent} />

      {props.watermark ? (
        <div
          style={{
            position: 'absolute',
            top: Math.round(height * 0.036),
            right: Math.round(width * 0.045),
            fontFamily: FONT_SANS,
            fontSize: Math.round(Math.min(width, height) * 0.022),
            color: 'rgba(248, 250, 252, 0.48)',
            fontWeight: 600,
          }}
        >
          {props.watermark}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
