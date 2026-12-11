import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = 'true';
    }
  }
  return flags;
}

function mapAspect(raw) {
  if (raw && raw.includes('9:16')) return '9:16';
  if (raw && raw.includes('1:1')) return '1:1';
  return '16:9';
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (!flags.report || !flags.out) {
    console.error(
      'Usage: node scripts/pack_from_director.mjs --report <report.json> --out <props.json> [--title "..."] [--subtitle "..."] [--outro "..."] [--mode final|segments]'
    );
    process.exit(1);
  }

  const reportPath = path.resolve(flags.report);
  const outPath = path.resolve(flags.out);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8').replace(/^\uFEFF/, ''));

  const mode = flags.mode === 'segments' ? 'segments' : 'final';
  let clips = [];

  if (mode === 'segments' && Array.isArray(report.segments) && report.segments.length > 0) {
    clips = report.segments
      .filter((seg) => seg.videoPath && fs.existsSync(seg.videoPath))
      .map((seg, idx, arr) => ({
        src: seg.videoPath,
        durationSec: Number(seg.actualDuration || seg.duration_s || 5),
        volume: 1,
        transition: idx < arr.length - 1 ? 'fade' : 'none',
        transitionSec: 0.4,
      }));
  }

  if (clips.length === 0) {
    if (!report.finalVideo || !fs.existsSync(report.finalVideo)) {
      throw new Error(`finalVideo not found in report: ${report.finalVideo}`);
    }
    clips = [
      {
        src: report.finalVideo,
        durationSec: Number(report.finalMedia?.duration || 10),
        volume: 1,
        transition: 'none',
      },
    ];
  }

  const props = {
    aspect: mapAspect(report.aspectRatio),
    resolution: '1080p',
    fps: 30,
    title: flags.title || report.name || 'AI 短片成片',
    subtitle: flags.subtitle || 'ComfyUI + Remotion 精装合成',
    introDurationSec: flags.title === '' ? 0 : 2.2,
    outroText: flags.outro || '感谢观看',
    outroDurationSec: flags.outro === '' ? 0 : 1.8,
    clips,
    captions: [],
    accentColor: '#38BDF8',
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(props, null, 2), 'utf8');
  console.log(`[PACK] Wrote Remotion AigcPackager props to ${outPath} (${clips.length} clip(s), aspect=${props.aspect})`);
}

main();
