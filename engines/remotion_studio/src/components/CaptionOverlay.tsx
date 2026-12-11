import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { FONT_SANS } from './theme';

export interface CaptionItem {
  startSec: number;
  endSec: number;
  text: string;
  emphasis?: string;
}

export interface CaptionOverlayProps {
  captions?: CaptionItem[];
  accentColor?: string;
  bottomOffsetPx?: number;
  fontSize?: number;
}

const renderHighlightedText = (text: string, emphasis?: string, accentColor = '#38BDF8') => {
  if (!emphasis || !text.includes(emphasis)) {
    return <span>{text}</span>;
  }
  const parts = text.split(emphasis);
  return (
    <>
      {parts.map((part, idx) => (
        <React.Fragment key={idx}>
          <span>{part}</span>
          {idx < parts.length - 1 ? (
            <span style={{ color: accentColor, fontWeight: 800 }}>{emphasis}</span>
          ) : null}
        </React.Fragment>
      ))}
    </>
  );
};

export const CaptionOverlay: React.FC<CaptionOverlayProps> = ({
  captions = [],
  accentColor = '#38BDF8',
  bottomOffsetPx,
  fontSize,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const currentSec = frame / fps;

  const active = captions.find((c) => currentSec >= c.startSec && currentSec <= c.endSec);
  if (!active) {
    return null;
  }

  const startFrame = Math.round(active.startSec * fps);
  const endFrame = Math.round(active.endSec * fps);
  const localFrame = Math.max(0, frame - startFrame);

  const pop = spring({
    frame: localFrame,
    fps,
    config: { damping: 16, stiffness: 220, mass: 0.7 },
  });

  const fadeOut = interpolate(
    frame,
    [Math.max(startFrame, endFrame - Math.round(fps * 0.15)), endFrame],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  const isPortrait = height > width;
  const resolvedFontSize = fontSize ?? Math.round((isPortrait ? width : height) * (isPortrait ? 0.044 : 0.04));
  const resolvedBottom = bottomOffsetPx ?? Math.round(height * (isPortrait ? 0.12 : 0.075));

  const scale = interpolate(pop, [0, 1], [0.92, 1]);
  const translateY = interpolate(pop, [0, 1], [14, 0]);

  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: resolvedBottom,
        display: 'flex',
        justifyContent: 'center',
        paddingLeft: Math.round(width * 0.06),
        paddingRight: Math.round(width * 0.06),
        pointerEvents: 'none',
        zIndex: 50,
      }}
    >
      <div
        style={{
          fontFamily: FONT_SANS,
          fontSize: resolvedFontSize,
          fontWeight: 700,
          lineHeight: 1.38,
          color: '#FFFFFF',
          textAlign: 'center',
          backgroundColor: 'rgba(9, 13, 22, 0.78)',
          border: '1px solid rgba(255, 255, 255, 0.16)',
          borderRadius: 16,
          padding: `${Math.round(resolvedFontSize * 0.34)}px ${Math.round(resolvedFontSize * 0.72)}px`,
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.45)',
          textShadow: '0 2px 8px rgba(0, 0, 0, 0.65)',
          transform: `translateY(${translateY}px) scale(${scale})`,
          opacity: fadeOut * Math.min(1, pop * 1.4),
          maxWidth: '90%',
          wordBreak: 'break-word',
        }}
      >
        {renderHighlightedText(active.text, active.emphasis, accentColor)}
      </div>
    </div>
  );
};
