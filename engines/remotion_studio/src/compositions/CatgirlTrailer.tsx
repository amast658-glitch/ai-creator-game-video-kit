import React from 'react';
import {
  AbsoluteFill,
  Audio,
  CalculateMetadataFunction,
  Img,
  Sequence,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { StudioVideo } from '../components/StudioVideo';
import { DEFAULT_FPS, FONT_SANS } from '../components/theme';

export type CatgirlTrailerProps = {
  fps?: number;
  width?: number;
  height?: number;
  durationInFrames?: number;
  lang: 'en' | 'zh';
  bgm?: {
    src: string;
    volume?: number;
    fadeOutSec?: number;
  };
  assets: {
    prologueHome: string;
    prologueCat: string;
    prologueSwallow: string;
    prologueRescue: string;
    coverKeyArt: string;
    endingFriend: string;
    endingCultSecret: string;
    endingTrueHappy: string;
    mouthClip: string;
    navelClip: string;
    mapShowcaseClip: string;
    combatActionClip: string;
    relicGeneClip: string;
    livingOrgansClip: string;
    sisterHookwormClip: string;
    bossFishClip: string;
    bossDendriticClip: string;
    bossRoundwormClip: string;
    bossSaintClip: string;
    outdoorGiantKateClip: string;
  };
  copy: {
    gameTitle: string;
    genreSubtitle: string;
    b1Line1: string;
    b1Line2a: string;
    b1Line2b: string;
    b1Line3: string;
    diveTitle: string;
    diveSub: string;
    combatLine1: string;
    combatLine2: string;
    relicTitle: string;
    relicSub: string;
    livingTitle: string;
    livingSub: string;
    livingTag: string;
    sisterLine: string;
    bossLine1: string;
    bossLine2: string;
    wakeWarning: string;
    outdoorLine: string;
    endingsLine: string;
    ctaBadges: string[];
    ctaMain: string;
    ctaSub: string;
  };
};

export const calculateCatgirlTrailerMetadata: CalculateMetadataFunction<CatgirlTrailerProps> = async ({
  props,
}) => {
  return {
    width: props.width ?? 1920,
    height: props.height ?? 1080,
    fps: props.fps ?? DEFAULT_FPS,
    durationInFrames: props.durationInFrames ?? 1800,
  };
};

const BG_DARK = '#1A0A10';
const GOLD_BORDER = '#D89A6A';
const GOLD_BRIGHT = '#F7D794';
const CRIMSON = '#E11D48';

const KineticBanner: React.FC<{
  title: string;
  subtitle?: string;
  accent?: string;
  position?: 'bottom' | 'top';
  durationInFrames: number;
}> = ({ title, subtitle, accent = GOLD_BRIGHT, position = 'bottom', durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const enter = spring({
    frame,
    fps,
    config: { damping: 16, stiffness: 180 },
  });
  const fadeOut = interpolate(
    frame,
    [Math.max(0, durationInFrames - 8), durationInFrames],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );
  const yOffset = interpolate(enter, [0, 1], [position === 'bottom' ? 28 : -28, 0]);
  const opacity = Math.min(enter, fadeOut);

  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        ...(position === 'bottom' ? { bottom: 44 } : { top: 36 }),
        display: 'flex',
        justifyContent: 'center',
        pointerEvents: 'none',
        opacity,
        transform: `translateY(${yOffset}px)`,
        zIndex: 20,
      }}
    >
      <div
        style={{
          background: 'linear-gradient(180deg, rgba(32,11,20,0.92) 0%, rgba(20,7,13,0.96) 100%)',
          border: `3px solid ${GOLD_BORDER}`,
          boxShadow: `0 0 0 2px #2D101B, 0 12px 34px rgba(0,0,0,0.75)`,
          padding: subtitle ? '14px 38px' : '12px 34px',
          borderRadius: 10,
          textAlign: 'center',
          maxWidth: 1460,
        }}
      >
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: 40,
            fontWeight: 900,
            letterSpacing: 1.5,
            color: accent,
            textShadow: '0 3px 10px rgba(0,0,0,0.9)',
            lineHeight: 1.15,
          }}
        >
          {title}
        </div>
        {subtitle ? (
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: 24,
              fontWeight: 700,
              color: '#FDE8EF',
              marginTop: 6,
              letterSpacing: 0.6,
              textShadow: '0 2px 6px rgba(0,0,0,0.85)',
            }}
          >
            {subtitle}
          </div>
        ) : null}
      </div>
    </div>
  );
};

const StoryCgScene: React.FC<{
  src: string;
  caption: string;
  durationInFrames: number;
  zoomFrom?: number;
  zoomTo?: number;
  panX?: number;
  shake?: boolean;
  flashStart?: boolean;
}> = ({
  src,
  caption,
  durationInFrames,
  zoomFrom = 1.0,
  zoomTo = 1.09,
  panX = 0,
  shake = false,
  flashStart = false,
}) => {
  const frame = useCurrentFrame();
  const scale = interpolate(frame, [0, durationInFrames], [zoomFrom, zoomTo], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const tx = interpolate(frame, [0, durationInFrames], [0, panX], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const shakeX = shake && frame < 18 ? Math.sin(frame * 2.7) * (18 - frame) * 0.9 : 0;
  const shakeY = shake && frame < 18 ? Math.cos(frame * 3.4) * (18 - frame) * 0.7 : 0;
  const flashAlpha = flashStart
    ? interpolate(frame, [0, 10], [0.78, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
    : 0;
  const fadeIn = interpolate(frame, [0, 8], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill style={{ backgroundColor: BG_DARK, opacity: fadeIn }}>
      <Img
        src={src}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          imageRendering: 'pixelated',
          transform: `translate(${tx + shakeX}px, ${shakeY}px) scale(${scale})`,
        }}
      />
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(ellipse at center, transparent 58%, rgba(18,5,10,0.72) 100%)',
        }}
      />
      {flashAlpha > 0 ? (
        <AbsoluteFill style={{ backgroundColor: `rgba(255, 225, 235, ${flashAlpha})` }} />
      ) : null}
      <KineticBanner title={caption} durationInFrames={durationInFrames} accent="#FFF1F5" />
    </AbsoluteFill>
  );
};

const GameplayScene: React.FC<{
  src: string;
  startFromSec?: number;
  title: string;
  subtitle?: string;
  durationInFrames: number;
  bannerPos?: 'bottom' | 'top';
  highlightKatePanel?: boolean;
  kateTag?: string;
  flashEntry?: boolean;
}> = ({
  src,
  startFromSec = 0,
  title,
  subtitle,
  durationInFrames,
  bannerPos = 'bottom',
  highlightKatePanel = false,
  kateTag = '',
  flashEntry = false,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const startFrom = Math.round(startFromSec * fps);
  const pulse = 0.65 + 0.35 * Math.sin(frame * 0.35);
  const flashAlpha = flashEntry
    ? interpolate(frame, [0, 8], [0.55, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
    : 0;

  return (
    <AbsoluteFill style={{ backgroundColor: '#12060B' }}>
      <StudioVideo
        src={src}
        startFrom={startFrom}
        volume={0}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
        }}
      />

      {highlightKatePanel ? (
        <div
          style={{
            position: 'absolute',
            left: '76.4%',
            top: '0.8%',
            width: '23.1%',
            height: '98.4%',
            border: `4px solid rgba(247, 215, 148, ${pulse})`,
            boxShadow: `0 0 28px rgba(225, 29, 72, ${pulse * 0.7}), inset 0 0 20px rgba(247, 215, 148, ${pulse * 0.35})`,
            borderRadius: 10,
            pointerEvents: 'none',
            zIndex: 15,
          }}
        >
          {kateTag ? (
            <div
              style={{
                position: 'absolute',
                top: 96,
                left: -26,
                transform: 'translateX(-100%)',
                backgroundColor: CRIMSON,
                border: `2px solid ${GOLD_BRIGHT}`,
                color: '#FFFFFF',
                fontFamily: FONT_SANS,
                fontSize: 22,
                fontWeight: 900,
                padding: '8px 18px',
                borderRadius: 8,
                whiteSpace: 'nowrap',
                boxShadow: '0 6px 18px rgba(0,0,0,0.65)',
              }}
            >
              {kateTag} ➔
            </div>
          ) : null}
        </div>
      ) : null}

      {flashAlpha > 0 ? (
        <AbsoluteFill style={{ backgroundColor: `rgba(255, 228, 210, ${flashAlpha})` }} />
      ) : null}

      <KineticBanner
        title={title}
        subtitle={subtitle}
        position={bannerPos}
        durationInFrames={durationInFrames}
      />
    </AbsoluteFill>
  );
};

const TitleImpactScene: React.FC<{
  bgSrc: string;
  title: string;
  subtitle: string;
  durationInFrames: number;
}> = ({ bgSrc, title, subtitle, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const pop = spring({ frame, fps, config: { damping: 12, stiffness: 190 } });
  const subEnter = spring({
    frame: Math.max(0, frame - 8),
    fps,
    config: { damping: 16, stiffness: 160 },
  });
  const bgScale = interpolate(frame, [0, durationInFrames], [1.06, 1.14], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const fadeOut = interpolate(
    frame,
    [durationInFrames - 8, durationInFrames],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  const particles = Array.from({ length: 18 }, (_, i) => {
    const px = ((i * 137 + frame * (1.2 + (i % 3) * 0.6)) % 1920);
    const py = (1080 - ((i * 97 + frame * (2.2 + (i % 4) * 0.7)) % 1160));
    const sz = 6 + (i % 3) * 4;
    return { px, py, sz, alpha: 0.25 + (i % 4) * 0.12 };
  });

  return (
    <AbsoluteFill style={{ backgroundColor: BG_DARK, opacity: fadeOut }}>
      <Img
        src={bgSrc}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: 0.34,
          transform: `scale(${bgScale})`,
        }}
      />
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(circle at center, rgba(58,14,32,0.52) 0%, rgba(20,7,13,0.94) 78%)',
        }}
      />
      {particles.map((pt, idx) => (
        <div
          key={idx}
          style={{
            position: 'absolute',
            left: pt.px,
            top: pt.py,
            width: pt.sz,
            height: pt.sz,
            backgroundColor: idx % 2 === 0 ? GOLD_BRIGHT : '#FF8FB1',
            opacity: pt.alpha,
          }}
        />
      ))}
      <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div
          style={{
            transform: `scale(${interpolate(pop, [0, 1], [0.76, 1])})`,
            opacity: pop,
            textAlign: 'center',
            padding: '44px 72px',
            background: 'rgba(24, 8, 15, 0.88)',
            border: `4px solid ${GOLD_BORDER}`,
            boxShadow: `0 0 0 4px #2D101B, 0 0 0 6px ${GOLD_BRIGHT}44, 0 24px 60px rgba(0,0,0,0.85)`,
            borderRadius: 14,
          }}
        >
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: 82,
              fontWeight: 900,
              color: GOLD_BRIGHT,
              letterSpacing: 3,
              textShadow: '0 6px 24px rgba(225, 29, 72, 0.55), 0 4px 10px rgba(0,0,0,0.95)',
              lineHeight: 1.08,
            }}
          >
            {title}
          </div>
          <div
            style={{
              marginTop: 22,
              display: 'inline-block',
              opacity: subEnter,
              transform: `translateY(${interpolate(subEnter, [0, 1], [16, 0])}px)`,
              fontFamily: FONT_SANS,
              fontSize: 32,
              fontWeight: 800,
              color: '#FFF1F5',
              backgroundColor: CRIMSON,
              border: `2px solid ${GOLD_BRIGHT}`,
              padding: '10px 30px',
              borderRadius: 999,
              letterSpacing: 1.4,
            }}
          >
            {subtitle}
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const WarningSlamScene: React.FC<{
  text: string;
  durationInFrames: number;
}> = ({ text, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const slam = spring({ frame, fps, config: { damping: 10, stiffness: 260 } });
  const shakeX = frame < 20 ? Math.sin(frame * 3.4) * (20 - frame) * 1.1 : 0;
  const shakeY = frame < 20 ? Math.cos(frame * 4.1) * (20 - frame) * 0.9 : 0;
  const stripeShift = (frame * 6) % 80;
  const flash = interpolate(frame, [0, 6], [0.85, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill style={{ backgroundColor: '#19040A' }}>
      <AbsoluteFill
        style={{
          backgroundImage: `repeating-linear-gradient(-45deg, rgba(225,29,72,0.28) 0px, rgba(225,29,72,0.28) 20px, transparent 20px, transparent 40px)`,
          backgroundPosition: `${stripeShift}px 0px`,
        }}
      />
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          transform: `translate(${shakeX}px, ${shakeY}px) scale(${interpolate(slam, [0, 1], [1.35, 1])})`,
          opacity: slam,
        }}
      >
        <div
          style={{
            background: 'rgba(26, 6, 12, 0.95)',
            border: `5px solid ${CRIMSON}`,
            boxShadow: `0 0 0 4px ${GOLD_BRIGHT}, 0 24px 60px rgba(0,0,0,0.9)`,
            padding: '40px 68px',
            borderRadius: 12,
            textAlign: 'center',
          }}
        >
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: 72,
              fontWeight: 900,
              color: GOLD_BRIGHT,
              letterSpacing: 2,
              textShadow: `0 0 28px ${CRIMSON}, 0 4px 12px rgba(0,0,0,0.95)`,
            }}
          >
            {text}
          </div>
        </div>
      </AbsoluteFill>
      {flash > 0 ? <AbsoluteFill style={{ backgroundColor: `rgba(255,255,255,${flash})` }} /> : null}
    </AbsoluteFill>
  );
};

const EndCardScene: React.FC<{
  coverSrc: string;
  title: string;
  badges: string[];
  ctaMain: string;
  ctaSub: string;
  durationInFrames: number;
}> = ({ coverSrc, title, badges, ctaMain, ctaSub, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 16, stiffness: 150 } });
  const ctaPulse = 1 + Math.sin(frame * 0.22) * 0.025;
  const fadeOut = interpolate(
    frame,
    [durationInFrames - 12, durationInFrames],
    [1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  return (
    <AbsoluteFill
      style={{
        background: 'linear-gradient(135deg, #16070D 0%, #260C18 55%, #16070D 100%)',
        opacity: fadeOut,
      }}
    >
      <Img
        src={coverSrc}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: 0.14,
          transform: 'scale(1.08)',
        }}
      />
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          padding: '48px 80px',
          opacity: enter,
          transform: `translateY(${interpolate(enter, [0, 1], [24, 0])}px)`,
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 56,
            maxWidth: 1680,
            width: '100%',
            background: 'rgba(20, 7, 13, 0.90)',
            border: `4px solid ${GOLD_BORDER}`,
            boxShadow: `0 0 0 3px #2C0E19, 0 28px 70px rgba(0,0,0,0.88)`,
            borderRadius: 16,
            padding: 44,
          }}
        >
          <div
            style={{
              flex: '0 0 800px',
              border: `4px solid ${GOLD_BRIGHT}`,
              borderRadius: 10,
              overflow: 'hidden',
              boxShadow: '0 14px 40px rgba(0,0,0,0.75)',
            }}
          >
            <Img
              src={coverSrc}
              style={{
                width: 800,
                height: 450,
                objectFit: 'cover',
                imageRendering: 'pixelated',
                display: 'block',
              }}
            />
          </div>

          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 22,
            }}
          >
            <div
              style={{
                fontFamily: FONT_SANS,
                fontSize: 56,
                fontWeight: 900,
                color: GOLD_BRIGHT,
                lineHeight: 1.12,
                textShadow: '0 4px 16px rgba(0,0,0,0.9)',
              }}
            >
              {title}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {badges.map((b, i) => (
                <div
                  key={i}
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: 22,
                    fontWeight: 700,
                    color: '#FDE8EF',
                    backgroundColor: 'rgba(66, 20, 38, 0.92)',
                    border: `2px solid ${GOLD_BORDER}`,
                    borderRadius: 8,
                    padding: '8px 18px',
                  }}
                >
                  {b}
                </div>
              ))}
            </div>

            <div
              style={{
                marginTop: 10,
                transform: `scale(${ctaPulse})`,
                transformOrigin: 'left center',
                background: `linear-gradient(90deg, ${CRIMSON} 0%, #BE123C 100%)`,
                border: `3px solid ${GOLD_BRIGHT}`,
                borderRadius: 12,
                padding: '18px 36px',
                boxShadow: '0 10px 30px rgba(225, 29, 72, 0.5)',
              }}
            >
              <div
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: 36,
                  fontWeight: 900,
                  color: '#FFFFFF',
                  letterSpacing: 0.8,
                }}
              >
                {ctaMain}
              </div>
            </div>

            <div
              style={{
                fontFamily: FONT_SANS,
                fontSize: 24,
                fontWeight: 700,
                color: GOLD_BORDER,
              }}
            >
              {ctaSub}
            </div>
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const CatgirlTrailer: React.FC<CatgirlTrailerProps> = ({ bgm, assets, copy }) => {
  return (
    <AbsoluteFill style={{ backgroundColor: BG_DARK }}>
      {bgm?.src ? <Audio src={bgm.src} volume={bgm.volume ?? 1} /> : null}

      {/* Beat 1: 0 - 270 (9s) */}
      <Sequence from={0} durationInFrames={90}>
        <StoryCgScene
          src={assets.prologueHome}
          caption={copy.b1Line1}
          durationInFrames={90}
          zoomFrom={1.0}
          zoomTo={1.08}
        />
      </Sequence>
      <Sequence from={90} durationInFrames={60}>
        <StoryCgScene
          src={assets.prologueCat}
          caption={copy.b1Line2a}
          durationInFrames={60}
          zoomFrom={1.02}
          zoomTo={1.12}
          panX={-18}
        />
      </Sequence>
      <Sequence from={150} durationInFrames={45}>
        <StoryCgScene
          src={assets.prologueSwallow}
          caption={copy.b1Line2b}
          durationInFrames={45}
          zoomFrom={1.08}
          zoomTo={1.02}
          shake
          flashStart
        />
      </Sequence>
      <Sequence from={195} durationInFrames={75}>
        <StoryCgScene
          src={assets.prologueRescue}
          caption={copy.b1Line3}
          durationInFrames={75}
          zoomFrom={1.0}
          zoomTo={1.10}
        />
      </Sequence>

      {/* Beat 2: 270 - 480 (7s) */}
      <Sequence from={270} durationInFrames={34}>
        <GameplayScene
          src={assets.mouthClip}
          startFromSec={1.2}
          title={copy.diveTitle}
          subtitle={copy.diveSub}
          durationInFrames={34}
          flashEntry
        />
      </Sequence>
      <Sequence from={304} durationInFrames={34}>
        <GameplayScene
          src={assets.navelClip}
          startFromSec={1.0}
          title={copy.diveTitle}
          subtitle={copy.diveSub}
          durationInFrames={34}
          flashEntry
        />
      </Sequence>
      <Sequence from={338} durationInFrames={67}>
        <GameplayScene
          src={assets.mapShowcaseClip}
          startFromSec={0.2}
          title={copy.diveTitle}
          subtitle={copy.diveSub}
          durationInFrames={67}
          bannerPos="bottom"
        />
      </Sequence>
      <Sequence from={405} durationInFrames={75}>
        <TitleImpactScene
          bgSrc={assets.coverKeyArt}
          title={copy.gameTitle}
          subtitle={copy.genreSubtitle}
          durationInFrames={75}
        />
      </Sequence>

      {/* Beat 3: 480 - 840 (12s) */}
      <Sequence from={480} durationInFrames={210}>
        <CombatSplitCaptionScene
          src={assets.combatActionClip}
          line1={copy.combatLine1}
          line2={copy.combatLine2}
          durationInFrames={210}
        />
      </Sequence>
      <Sequence from={690} durationInFrames={150}>
        <GameplayScene
          src={assets.relicGeneClip}
          startFromSec={0.2}
          title={copy.relicTitle}
          subtitle={copy.relicSub}
          durationInFrames={150}
          bannerPos="bottom"
        />
      </Sequence>

      {/* Beat 4: 840 - 1140 (10s) */}
      <Sequence from={840} durationInFrames={210}>
        <GameplayScene
          src={assets.livingOrgansClip}
          startFromSec={0.2}
          title={copy.livingTitle}
          subtitle={copy.livingSub}
          durationInFrames={210}
          bannerPos="bottom"
          highlightKatePanel
          kateTag={copy.livingTag}
        />
      </Sequence>
      <Sequence from={1050} durationInFrames={90}>
        <GameplayScene
          src={assets.sisterHookwormClip}
          startFromSec={0.8}
          title={copy.sisterLine}
          durationInFrames={90}
          bannerPos="bottom"
        />
      </Sequence>

      {/* Beat 5: 1140 - 1590 (15s) */}
      <Sequence from={1140} durationInFrames={55}>
        <GameplayScene
          src={assets.bossFishClip}
          startFromSec={0.5}
          title={copy.bossLine1}
          durationInFrames={55}
          flashEntry
        />
      </Sequence>
      <Sequence from={1195} durationInFrames={55}>
        <GameplayScene
          src={assets.bossDendriticClip}
          startFromSec={0.5}
          title={copy.bossLine1}
          durationInFrames={55}
          flashEntry
        />
      </Sequence>
      <Sequence from={1250} durationInFrames={55}>
        <GameplayScene
          src={assets.bossRoundwormClip}
          startFromSec={0.5}
          title={copy.bossLine2}
          durationInFrames={55}
          flashEntry
        />
      </Sequence>
      <Sequence from={1305} durationInFrames={60}>
        <GameplayScene
          src={assets.bossSaintClip}
          startFromSec={0.5}
          title={copy.bossLine2}
          durationInFrames={60}
          flashEntry
        />
      </Sequence>
      <Sequence from={1365} durationInFrames={35}>
        <WarningSlamScene text={copy.wakeWarning} durationInFrames={35} />
      </Sequence>
      <Sequence from={1400} durationInFrames={125}>
        <GameplayScene
          src={assets.outdoorGiantKateClip}
          startFromSec={0.25}
          title={copy.outdoorLine}
          durationInFrames={125}
          flashEntry
        />
      </Sequence>
      <Sequence from={1525} durationInFrames={22}>
        <StoryCgScene
          src={assets.endingFriend}
          caption={copy.endingsLine}
          durationInFrames={22}
          zoomFrom={1.0}
          zoomTo={1.06}
          flashStart
        />
      </Sequence>
      <Sequence from={1547} durationInFrames={22}>
        <StoryCgScene
          src={assets.endingCultSecret}
          caption={copy.endingsLine}
          durationInFrames={22}
          zoomFrom={1.06}
          zoomTo={1.0}
          flashStart
        />
      </Sequence>
      <Sequence from={1569} durationInFrames={21}>
        <StoryCgScene
          src={assets.endingTrueHappy}
          caption={copy.endingsLine}
          durationInFrames={21}
          zoomFrom={1.0}
          zoomTo={1.07}
          flashStart
        />
      </Sequence>

      {/* Beat 6: 1590 - 1800 (7s) */}
      <Sequence from={1590} durationInFrames={210}>
        <EndCardScene
          coverSrc={assets.coverKeyArt}
          title={copy.gameTitle}
          badges={copy.ctaBadges}
          ctaMain={copy.ctaMain}
          ctaSub={copy.ctaSub}
          durationInFrames={210}
        />
      </Sequence>
    </AbsoluteFill>
  );
};

const CombatSplitCaptionScene: React.FC<{
  src: string;
  line1: string;
  line2: string;
  durationInFrames: number;
}> = ({ src, line1, line2, durationInFrames }) => {
  const frame = useCurrentFrame();
  const showSecond = frame >= 105;

  return (
    <AbsoluteFill style={{ backgroundColor: '#12060B' }}>
      <StudioVideo
        src={src}
        startFrom={0}
        volume={0}
        style={{ width: '100%', height: '100%', objectFit: 'contain' }}
      />
      <Sequence from={0} durationInFrames={105}>
        <KineticBanner title={line1} durationInFrames={105} />
      </Sequence>
      {showSecond ? (
        <Sequence from={105} durationInFrames={durationInFrames - 105}>
          <KineticBanner title={line2} durationInFrames={durationInFrames - 105} />
        </Sequence>
      ) : null}
    </AbsoluteFill>
  );
};
