export type AspectRatio = '16:9' | '9:16' | '1:1';
export type ResolutionTier = '720p' | '1080p';

export const FONT_SANS = "'Noto Sans SC', 'Microsoft YaHei', 'PingFang SC', sans-serif";
export const FONT_SERIF = "'Noto Serif SC', 'Microsoft YaHei', serif";
export const FONT_MONO = "'Cascadia Code', 'Consolas', 'Noto Sans SC', monospace";

export const DEFAULT_FPS = 30;

export const DEFAULT_THEME = {
  bg: '#090D16',
  cardBg: 'rgba(17, 24, 39, 0.86)',
  fg: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#38BDF8',
};

export function aspectToDimensions(
  aspect: AspectRatio = '16:9',
  resolution: ResolutionTier = '1080p'
): { width: number; height: number } {
  const is720 = resolution === '720p';
  switch (aspect) {
    case '9:16':
      return is720 ? { width: 720, height: 1280 } : { width: 1080, height: 1920 };
    case '1:1':
      return is720 ? { width: 720, height: 720 } : { width: 1080, height: 1080 };
    case '16:9':
    default:
      return is720 ? { width: 1280, height: 720 } : { width: 1920, height: 1080 };
  }
}

export function secToFrames(sec: number, fps: number = DEFAULT_FPS): number {
  return Math.max(1, Math.round(sec * fps));
}
