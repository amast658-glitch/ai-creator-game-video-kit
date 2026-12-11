import React from 'react';
import { Composition } from 'remotion';
import {
  AigcPackager,
  AigcPackagerProps,
  calculateAigcPackagerMetadata,
} from './compositions/AigcPackager';
import {
  GameShowcase,
  GameShowcaseProps,
  calculateGameShowcaseMetadata,
} from './compositions/GameShowcase';
import {
  MotionExplainer,
  MotionExplainerProps,
  calculateMotionExplainerMetadata,
} from './compositions/MotionExplainer';
import {
  ShortCaption,
  ShortCaptionProps,
  calculateShortCaptionMetadata,
} from './compositions/ShortCaption';
import {
  CatgirlTrailer,
  CatgirlTrailerProps,
  calculateCatgirlTrailerMetadata,
} from './compositions/CatgirlTrailer';

const defaultAigcPackagerProps: AigcPackagerProps = {
  aspect: '16:9',
  resolution: '1080p',
  fps: 30,
  title: 'AIGC 短片精装模板',
  subtitle: 'ComfyUI 底片 + Remotion 包装',
  introDurationSec: 2.5,
  outroText: '感谢观看',
  outroDurationSec: 2.0,
  clips: [],
  captions: [],
};

const defaultGameShowcaseProps: GameShowcaseProps = {
  aspect: '16:9',
  resolution: '1080p',
  fps: 30,
  gameTitle: '新游实机演示',
  tagline: 'Godot 4 + Remotion PV 包装',
  slides: [
    {
      title: '核心战斗循环',
      subtitle: '丝滑连招与即时反馈',
      badges: ['动作', '独立游戏'],
      stats: [
        { label: '打击感', value: 92, max: 100 },
        { label: '帧率稳定性', value: 60, max: 60 },
      ],
      durationSec: 4,
    },
  ],
  ctaText: '立即体验试玩版',
};

const defaultMotionExplainerProps: MotionExplainerProps = {
  aspect: '16:9',
  resolution: '1080p',
  fps: 30,
  scenes: [
    {
      type: 'title',
      heading: '程序化视频工作流',
      subheading: '用 React 代码精确控制每一帧动画',
      durationSec: 3,
      transition: 'fade',
    },
  ],
};

const defaultShortCaptionProps: ShortCaptionProps = {
  aspect: '9:16',
  resolution: '1080p',
  fps: 30,
  durationSec: 5,
  hookTitle: '3 秒抓住注意力',
  captions: [{ startSec: 0.5, endSec: 4.5, text: '这是一条高对比度竖屏动效字幕示例', emphasis: '动效字幕' }],
};

const defaultCatgirlTrailerProps: CatgirlTrailerProps = {
  fps: 30,
  width: 1920,
  height: 1080,
  durationInFrames: 1800,
  lang: 'en',
  assets: {
    prologueHome: '',
    prologueCat: '',
    prologueSwallow: '',
    prologueRescue: '',
    coverKeyArt: '',
    endingFriend: '',
    endingCultSecret: '',
    endingTrueHappy: '',
    mouthClip: '',
    navelClip: '',
    mapShowcaseClip: '',
    combatActionClip: '',
    relicGeneClip: '',
    livingOrgansClip: '',
    sisterHookwormClip: '',
    bossFishClip: '',
    bossDendriticClip: '',
    bossRoundwormClip: '',
    bossSaintClip: '',
    outdoorGiantKateClip: '',
  },
  copy: {
    gameTitle: 'CATGIRL BELLY ADVENTURE',
    genreSubtitle: '2D Pixel Action Roguelike',
    b1Line1: 'A peaceful home...',
    b1Line2a: 'Until a giant silly catgirl',
    b1Line2b: 'swallowed his little sister whole.',
    b1Line3: 'Only one way to save her...',
    diveTitle: 'DIVE INSIDE!',
    diveSub: '3 Infiltration Routes · 8 Living Organs',
    combatLine1: 'FAST-PACED PIXEL COMBAT',
    combatLine2: 'MIDAIR TAIL-WHIP DEFLECT · PARRY TO HEAL',
    relicTitle: '45+ RELICS & GENE TREE',
    relicSub: 'Build Your Unstoppable Run',
    livingTitle: 'A WORLD THAT REACTS LIVE',
    livingSub: 'Trigger Organs · Manage Bloat · Survive',
    livingTag: 'LIVE KATE REACTION',
    sisterLine: 'FIND ORCHID. BRING HER HOME.',
    bossLine1: 'COLOSSAL ORGAN BOSSES',
    bossLine2: 'UNCOVER THE CAT CULT CONSPIRACY',
    wakeWarning: 'WAIT... YOU WOKE HER UP?!',
    outdoorLine: 'GIANT OUTDOOR BOSS SHOWDOWN!',
    endingsLine: '7 ENDINGS · ANIMATED CUTSCENES · NG+ TRUE FINALE',
    ctaBadges: ['Windows PC & Android', 'English / 简体中文 Built-In'],
    ctaMain: 'Play Now on itch.io',
    ctaSub: 'Download Link in Description!',
  },
};

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="AigcPackager"
        component={AigcPackager as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={150}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={defaultAigcPackagerProps as unknown as Record<string, unknown>}
        calculateMetadata={calculateAigcPackagerMetadata as never}
      />
      <Composition
        id="GameShowcase"
        component={GameShowcase as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={180}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={defaultGameShowcaseProps as unknown as Record<string, unknown>}
        calculateMetadata={calculateGameShowcaseMetadata as never}
      />
      <Composition
        id="MotionExplainer"
        component={MotionExplainer as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={defaultMotionExplainerProps as unknown as Record<string, unknown>}
        calculateMetadata={calculateMotionExplainerMetadata as never}
      />
      <Composition
        id="ShortCaption"
        component={ShortCaption as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={150}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={defaultShortCaptionProps as unknown as Record<string, unknown>}
        calculateMetadata={calculateShortCaptionMetadata as never}
      />
      <Composition
        id="CatgirlTrailer"
        component={CatgirlTrailer as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={1800}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={defaultCatgirlTrailerProps as unknown as Record<string, unknown>}
        calculateMetadata={calculateCatgirlTrailerMetadata as never}
      />
    </>
  );
};
