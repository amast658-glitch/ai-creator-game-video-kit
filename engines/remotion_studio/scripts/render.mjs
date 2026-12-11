import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import {
  getCompositions,
  renderFrames,
  renderMedia,
  renderStill,
  selectComposition,
} from '@remotion/renderer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STUDIO_ROOT = path.resolve(__dirname, '..');
const ENTRY_POINT = path.join(STUDIO_ROOT, 'src', 'index.ts');
const CHROME_FALLBACK = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE_FALLBACK = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const MEDIA_EXT_MIME = new Map([
  ['.mp4', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
  ['.mkv', 'video/x-matroska'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
  ['.aac', 'audio/aac'],
  ['.ogg', 'audio/ogg'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
  ['.gif', 'image/gif'],
]);

function parseArgs(argv) {
  const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'help';
  const flags = {};
  const startIdx = cmd === 'help' && argv[0]?.startsWith('--') ? 0 : 1;
  for (let i = startIdx; i < argv.length; i++) {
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
  return { cmd, flags };
}

function isLocalMediaFile(value) {
  if (typeof value !== 'string') return false;
  if (/^https?:\/\//i.test(value) || value.startsWith('data:') || value.startsWith('blob:')) {
    return false;
  }
  const ext = path.extname(value).toLowerCase();
  if (!MEDIA_EXT_MIME.has(ext)) return false;
  const resolved = path.isAbsolute(value) ? value : path.resolve(STUDIO_ROOT, value);
  return fs.existsSync(resolved) && fs.statSync(resolved).isFile();
}

function resolveMediaPath(p) {
  return path.isAbsolute(p) ? p : path.resolve(STUDIO_ROOT, p);
}

async function startLocalMediaServer(rawProps) {
  const registeredFiles = [];
  const pathToUrl = new Map();

  function transform(node) {
    if (Array.isArray(node)) {
      return node.map(transform);
    }
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = transform(v);
      }
      return out;
    }
    if (isLocalMediaFile(node)) {
      const resolved = resolveMediaPath(node);
      if (!pathToUrl.has(resolved)) {
        const idx = registeredFiles.length;
        registeredFiles.push(resolved);
        const safeName = encodeURIComponent(path.basename(resolved));
        pathToUrl.set(resolved, `/asset/${idx}/${safeName}`);
      }
      return pathToUrl.get(resolved);
    }
    return node;
  }

  const intermediateProps = transform(rawProps);
  if (registeredFiles.length === 0) {
    return { props: rawProps, assetCount: 0, close: async () => {} };
  }

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '').split('?')[0];
    const match = /^\/asset\/(\d+)\//.exec(reqPath);
    if (!match) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const idx = Number(match[1]);
    const filePath = registeredFiles[idx];
    if (!filePath || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Missing asset');
      return;
    }

    const stat = fs.statSync(filePath);
    const total = stat.size;
    const ext = path.extname(filePath).toLowerCase();
    const mime = MEDIA_EXT_MIME.get(ext) || 'application/octet-stream';

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mime);

    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      const start = m && m[1] ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
      if (start >= total || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'Content-Length': total });
      fs.createReadStream(filePath).pipe(res);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  function attachBase(node) {
    if (Array.isArray(node)) return node.map(attachBase);
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) out[k] = attachBase(v);
      return out;
    }
    if (typeof node === 'string' && node.startsWith('/asset/')) {
      return `${baseUrl}${node}`;
    }
    return node;
  }

  return {
    props: attachBase(intermediateProps),
    assetCount: registeredFiles.length,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function loadProps(propsFile) {
  if (!propsFile) return {};
  const resolved = path.isAbsolute(propsFile) ? propsFile : path.resolve(STUDIO_ROOT, propsFile);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Props file not found: ${resolved}`);
  }
  const raw = fs.readFileSync(resolved, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function findInstalledHeadlessShell() {
  const base = path.join(STUDIO_ROOT, 'node_modules', '.remotion', 'chrome-headless-shell');
  if (!fs.existsSync(base)) return undefined;
  const stack = [base];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase() === 'chrome-headless-shell.exe') {
        return full;
      }
    }
  }
  return undefined;
}

function getBrowserExecutableOption(explicitFlag) {
  if (explicitFlag) return explicitFlag;
  if (process.env.REMOTION_BROWSER_EXECUTABLE) return process.env.REMOTION_BROWSER_EXECUTABLE;
  if (fs.existsSync(CHROME_FALLBACK)) return CHROME_FALLBACK;
  if (fs.existsSync(EDGE_FALLBACK)) return EDGE_FALLBACK;
  const localShell = findInstalledHeadlessShell();
  if (localShell) return localShell;
  return undefined;
}

async function runWithBrowserFallback(fn, browserFlag) {
  const explicit = getBrowserExecutableOption(browserFlag);
  try {
    return await fn(explicit);
  } catch (err) {
    const msg = String(err?.message || err);
    if (!browserFlag && fs.existsSync(CHROME_FALLBACK) && explicit !== CHROME_FALLBACK && /chrome|browser|headless|download/i.test(msg)) {
      console.warn(`[WARN] Browser launch failed (${msg}). Falling back to Chrome: ${CHROME_FALLBACK}`);
      return await fn(CHROME_FALLBACK);
    }
    throw err;
  }
}

function isRemotionCompositorRunnable() {
  const bundledFfmpeg = path.join(
    STUDIO_ROOT,
    'node_modules',
    '@remotion',
    'compositor-win32-x64-msvc',
    'ffmpeg.exe'
  );
  if (!fs.existsSync(bundledFfmpeg)) return false;
  const res = spawnSync(bundledFfmpeg, ['-version'], { stdio: 'ignore' });
  return res.status === 0;
}

function resolveStaticFfmpeg() {
  const candidates = [
    process.env.FFMPEG,
    'C:\\ffmpeg\\ffmpeg.exe',
    'ffmpeg',
  ].filter(Boolean);

  for (const cand of candidates) {
    const res = spawnSync(cand, ['-version'], { encoding: 'utf8', stdio: 'pipe' });
    if (res.status === 0 && /ffmpeg version/i.test((res.stdout || '') + (res.stderr || ''))) {
      return cand;
    }
  }
  throw new Error(`No working static FFmpeg executable found (tried: ${candidates.join(', ')})`);
}

function hasAudioStream(ffmpegBin, filePath) {
  const res = spawnSync(ffmpegBin, ['-hide_banner', '-i', filePath], {
    encoding: 'utf8',
    stdio: 'pipe',
  });
  return /Stream #\d+:\d+.*:\s*Audio:/i.test(res.stderr || '');
}

function collectAudioSpecs(compId, rawProps, composition, ffmpegBin) {
  const totalSec = composition.durationInFrames / composition.fps;
  const fps = composition.fps;
  const tracks = [];

  if (compId === 'AigcPackager' && Array.isArray(rawProps.clips)) {
    const secToF = (sec) => Math.max(1, Math.round(sec * fps));
    const introFrames = rawProps.title && (rawProps.introDurationSec ?? 2.5) > 0
      ? secToF(rawProps.introDurationSec ?? 2.5)
      : 0;
    const clipFrames = rawProps.clips.map((c) => secToF(c.durationSec));
    let cursorFrames = introFrames;

    if (introFrames > 0 && clipFrames.length > 0) {
      const introTrans = Math.min(secToF(0.5), Math.floor(introFrames / 2), Math.floor(clipFrames[0] / 2));
      cursorFrames -= introTrans;
    }

    for (let i = 0; i < rawProps.clips.length; i++) {
      const clip = rawProps.clips[i];
      const clipPath = clip?.src ? resolveMediaPath(clip.src) : '';
      const delaySec = Math.max(0, cursorFrames / fps);
      const startFromSec = Math.max(0, Number(clip.startFromSec ?? 0));
      const vol = clip.volume ?? 1;

      if (vol > 0 && clipPath && fs.existsSync(clipPath) && hasAudioStream(ffmpegBin, clipPath)) {
        tracks.push({
          filePath: clipPath,
          startFromSec,
          durationSec: Number(clip.durationSec),
          delayMs: Math.round(delaySec * 1000),
          volume: vol,
          fadeOutSec: 0,
        });
      }

      cursorFrames += clipFrames[i];
      if (i < rawProps.clips.length - 1) {
        const mode = clip.transition ?? 'fade';
        if (mode !== 'none') {
          const transF = Math.min(
            secToF(clip.transitionSec ?? 0.45),
            Math.floor(clipFrames[i] / 2),
            Math.floor(clipFrames[i + 1] / 2)
          );
          cursorFrames -= transF;
        }
      }
    }
  }

  if (compId === 'ShortCaption' && rawProps.bgMedia?.type === 'video' && rawProps.bgMedia.src) {
    const bgPath = resolveMediaPath(rawProps.bgMedia.src);
    const vol = rawProps.bgMedia.volume ?? 1;
    if (vol > 0 && fs.existsSync(bgPath) && hasAudioStream(ffmpegBin, bgPath)) {
      tracks.push({
        filePath: bgPath,
        startFromSec: 0,
        durationSec: totalSec,
        delayMs: 0,
        volume: vol,
        fadeOutSec: 0,
      });
    }
  }

  if (compId === 'GameShowcase' && Array.isArray(rawProps.slides)) {
    const secToF = (sec) => Math.max(1, Math.round(sec * fps));
    const introFrames = secToF(rawProps.introDurationSec ?? 2.2);
    const transDur = secToF(0.4);
    let cursorFrames = Math.max(0, introFrames - transDur);
    for (const s of rawProps.slides) {
      const sFrames = secToF(s.durationSec);
      if (s.mediaType === 'video' && s.mediaSrc) {
        const sPath = resolveMediaPath(s.mediaSrc);
        if (fs.existsSync(sPath) && hasAudioStream(ffmpegBin, sPath)) {
          tracks.push({
            filePath: sPath,
            startFromSec: 0,
            durationSec: Number(s.durationSec),
            delayMs: Math.round((cursorFrames / fps) * 1000),
            volume: 1,
            fadeOutSec: 0,
          });
        }
      }
      cursorFrames += Math.max(1, sFrames - transDur);
    }
  }

  if (rawProps.bgm?.src) {
    const bgmPath = resolveMediaPath(rawProps.bgm.src);
    const vol = rawProps.bgm.volume ?? 0.25;
    if (vol > 0 && fs.existsSync(bgmPath) && hasAudioStream(ffmpegBin, bgmPath)) {
      tracks.push({
        filePath: bgmPath,
        startFromSec: 0,
        durationSec: totalSec,
        delayMs: 0,
        volume: vol,
        fadeOutSec: Number(rawProps.bgm.fadeOutSec ?? 1.2),
      });
    }
  }

  return tracks;
}

function detectFramePattern(framesDir) {
  const files = fs.readdirSync(framesDir).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort();
  if (files.length === 0) {
    throw new Error(`No rendered frame images found in ${framesDir}`);
  }
  const first = files[0];
  const m = /^(.*?)(\d+)(\.[a-zA-Z0-9]+)$/.exec(first);
  if (!m) {
    throw new Error(`Unexpected frame filename format: ${first}`);
  }
  const prefix = m[1];
  const startNumber = Number(m[2]);
  const digits = m[2].length;
  const ext = m[3];
  return {
    pattern: path.join(framesDir, `${prefix}%0${digits}d${ext}`),
    startNumber,
    frameCount: files.length,
  };
}

async function renderViaFramesAndFfmpeg({
  composition,
  serveUrl,
  mediaServer,
  rawProps,
  compId,
  outFile,
  crf,
  concurrency,
  jobName,
  browserFlag,
  startTime,
}) {
  const ffmpegBin = resolveStaticFfmpeg();
  console.log(`[RENDER] Remotion bundled compositor unavailable in sandbox; using Chrome renderFrames + static FFmpeg (${ffmpegBin}).`);

  const tmpFramesDir = path.join(path.dirname(outFile), `_frames_${Date.now()}`);
  fs.mkdirSync(tmpFramesDir, { recursive: true });

  try {
    let lastLogMs = 0;
    const total = composition.durationInFrames;

    await runWithBrowserFallback(
      (browserExecutable) =>
        renderFrames({
          composition,
          serveUrl,
          outputDir: tmpFramesDir,
          inputProps: mediaServer.props,
          imageFormat: 'jpeg',
          jpegQuality: 92,
          muted: true,
          onStart: () => {},
          ...(concurrency ? { concurrency } : {}),
          ...(browserExecutable ? { browserExecutable } : {}),
          onFrameUpdate: (renderedFrames) => {
            const now = Date.now();
            if (now - lastLogMs < 1500 && renderedFrames < total) return;
            lastLogMs = now;
            const frac = total > 0 ? renderedFrames / total : 0;
            const pct = Math.min(85, Math.round(frac * 85));
            const elapsedMin = (now - startTime) / 60000;
            const etaMin = frac > 0.03 ? Math.max(0, (elapsedMin / frac) * (1 - frac)) : 0;
            console.log(
              `[PROG] ${jobName} ${pct}% (${renderedFrames}/${total}) | Chrome frames ${renderedFrames}/${total} | ETA ${etaMin.toFixed(1)}m`
            );
          },
        }),
      browserFlag
    );

    const { pattern, startNumber } = detectFramePattern(tmpFramesDir);
    const audioTracks = collectAudioSpecs(compId, rawProps, composition, ffmpegBin);
    const totalSec = (composition.durationInFrames / composition.fps).toFixed(3);

    console.log(
      `[PROG] ${jobName} 90% (${total}/${total}) | Muxing H.264 MP4 (${audioTracks.length} audio track(s)) | ETA 0.0m`
    );

    const ffArgs = [
      '-y',
      '-framerate', String(composition.fps),
      '-start_number', String(startNumber),
      '-i', pattern,
    ];

    for (const tr of audioTracks) {
      ffArgs.push('-i', tr.filePath);
    }

    if (audioTracks.length > 0) {
      const filters = [];
      const mixLabels = [];
      audioTracks.forEach((tr, idx) => {
        const inputIdx = idx + 1;
        const label = `a${idx}`;
        const chain = [
          `atrim=start=${tr.startFromSec.toFixed(3)}:duration=${tr.durationSec.toFixed(3)}`,
          'asetpts=PTS-STARTPTS',
          `volume=${tr.volume}`,
        ];
        if (tr.fadeOutSec > 0 && tr.durationSec > tr.fadeOutSec) {
          const fadeStart = (tr.durationSec - tr.fadeOutSec).toFixed(3);
          chain.push(`afade=t=out:st=${fadeStart}:d=${tr.fadeOutSec.toFixed(3)}`);
        }
        if (tr.delayMs > 0) {
          chain.push(`adelay=${tr.delayMs}|${tr.delayMs}`);
        }
        filters.push(`[${inputIdx}:a]${chain.join(',')}[${label}]`);
        mixLabels.push(`[${label}]`);
      });

      if (audioTracks.length === 1) {
        filters.push(`${mixLabels[0]}anull[aout]`);
      } else {
        filters.push(`${mixLabels.join('')}amix=inputs=${audioTracks.length}:duration=longest:dropout_transition=0:normalize=0[aout]`);
      }

      ffArgs.push(
        '-filter_complex', filters.join(';'),
        '-map', '0:v:0',
        '-map', '[aout]',
        '-c:a', 'aac',
        '-b:a', '192k'
      );
    } else {
      ffArgs.push('-an');
    }

    ffArgs.push(
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-crf', String(crf),
      '-movflags', '+faststart',
      '-t', totalSec,
      outFile
    );

    const mux = spawnSync(ffmpegBin, ffArgs, { encoding: 'utf8', stdio: 'pipe' });
    if (mux.status !== 0) {
      throw new Error(`Static FFmpeg failed (exit ${mux.status}): ${mux.stderr || mux.stdout}`);
    }

    console.log(`[PROG] ${jobName} 100% (${total}/${total}) | Done | ETA 0.0m`);
  } finally {
    fs.rmSync(tmpFramesDir, { recursive: true, force: true });
  }
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === 'help') {
    console.log(`Remotion Video Studio CLI
Usage:
  render.cmd list
  render.cmd still --comp <Id> [--props specs/x.json] [--frames 0,30,60 | --auto-frames 4] --out out/stills
  render.cmd render --comp <Id> [--props specs/x.json] --out out/video.mp4 [--crf 18] [--concurrency 4] [--job name]
  render.cmd studio`);
    return;
  }

  if (cmd === 'studio') {
    const npxCmd = 'C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\versions\\22.22.2\\npx.cmd';
    const child = spawn(npxCmd, ['remotion', 'studio'], {
      cwd: STUDIO_ROOT,
      stdio: 'inherit',
      shell: true,
    });
    await new Promise((resolve) => child.on('exit', resolve));
    return;
  }

  console.log(`[BUNDLE] Bundling Remotion project from ${ENTRY_POINT}...`);
  const serveUrl = await bundle({
    entryPoint: ENTRY_POINT,
  });

  if (cmd === 'list') {
    const comps = await runWithBrowserFallback(
      (browserExecutable) =>
        getCompositions(serveUrl, {
          ...(browserExecutable ? { browserExecutable } : {}),
        }),
      flags.browser
    );
    for (const c of comps) {
      console.log(`- ${c.id}: ${c.width}x${c.height} @ ${c.fps}fps (${c.durationInFrames} frames)`);
    }
    return;
  }

  const compId = flags.comp;
  if (!compId) {
    throw new Error('Missing required --comp <CompositionId>');
  }

  const rawProps = loadProps(flags.props);
  const mediaServer = await startLocalMediaServer(rawProps);
  if (mediaServer.assetCount) {
    console.log(`[ASSETS] Serving ${mediaServer.assetCount} local media file(s) via HTTP Range server.`);
  }

  try {
    const composition = await runWithBrowserFallback(
      (browserExecutable) =>
        selectComposition({
          serveUrl,
          id: compId,
          inputProps: mediaServer.props,
          ...(browserExecutable ? { browserExecutable } : {}),
        }),
      flags.browser
    );

    console.log(
      `[COMP] ${composition.id}: ${composition.width}x${composition.height} @ ${composition.fps}fps, ${composition.durationInFrames} frames (${(composition.durationInFrames / composition.fps).toFixed(2)}s)`
    );

    if (cmd === 'still') {
      const outDir = path.isAbsolute(flags.out || '')
        ? flags.out
        : path.resolve(STUDIO_ROOT, flags.out || path.join('out', `${compId}_stills`));
      fs.mkdirSync(outDir, { recursive: true });

      let frames = [];
      if (flags.frames) {
        frames = flags.frames
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n));
      } else {
        const count = Math.max(1, Number(flags['auto-frames'] || 4));
        const maxFrame = Math.max(0, composition.durationInFrames - 1);
        if (count === 1) {
          frames = [Math.floor(maxFrame / 2)];
        } else {
          for (let i = 0; i < count; i++) {
            const frac = (i + 0.5) / count;
            frames.push(Math.min(maxFrame, Math.max(0, Math.round(maxFrame * frac))));
          }
        }
      }

      const uniqueFrames = [...new Set(frames)].map((f) =>
        Math.min(Math.max(0, f), Math.max(0, composition.durationInFrames - 1))
      );

      for (const f of uniqueFrames) {
        const outPath = path.join(outDir, `frame_${String(f).padStart(5, '0')}.png`);
        await runWithBrowserFallback(
          (browserExecutable) =>
            renderStill({
              composition,
              serveUrl,
              frame: f,
              output: outPath,
              inputProps: mediaServer.props,
              imageFormat: 'png',
              ...(browserExecutable ? { browserExecutable } : {}),
            }),
          flags.browser
        );
        console.log(`[STILL] Saved ${outPath}`);
      }
      return;
    }

    if (cmd === 'render') {
      const outFile = path.isAbsolute(flags.out || '')
        ? flags.out
        : path.resolve(STUDIO_ROOT, flags.out || path.join('out', `${compId}.mp4`));
      fs.mkdirSync(path.dirname(outFile), { recursive: true });

      const crf = flags.crf ? Number(flags.crf) : 18;
      const concurrency = flags.concurrency ? Number(flags.concurrency) : undefined;
      const jobName = flags.job || compId;
      const startTime = Date.now();

      if (isRemotionCompositorRunnable()) {
        let lastLogMs = 0;
        await runWithBrowserFallback(
          (browserExecutable) =>
            renderMedia({
              composition,
              serveUrl,
              codec: 'h264',
              pixelFormat: 'yuv420p',
              crf,
              outputLocation: outFile,
              inputProps: mediaServer.props,
              overwrite: true,
              ...(concurrency ? { concurrency } : {}),
              ...(browserExecutable ? { browserExecutable } : {}),
              onProgress: ({ progress, renderedFrames, encodedFrames }) => {
                const now = Date.now();
                if (now - lastLogMs < 1500 && progress < 1) return;
                lastLogMs = now;
                const pct = Math.min(100, Math.round(progress * 100));
                const total = composition.durationInFrames;
                const elapsedMin = (now - startTime) / 60000;
                const etaMin = progress > 0.02 ? Math.max(0, (elapsedMin / progress) * (1 - progress)) : 0;
                console.log(
                  `[PROG] ${jobName} ${pct}% (${renderedFrames}/${total}) | encoded ${encodedFrames}/${total} | ETA ${etaMin.toFixed(1)}m`
                );
              },
            }),
          flags.browser
        );
      } else {
        await renderViaFramesAndFfmpeg({
          composition,
          serveUrl,
          mediaServer,
          rawProps,
          compId,
          outFile,
          crf,
          concurrency,
          jobName,
          browserFlag: flags.browser,
          startTime,
        });
      }

      const stat = fs.statSync(outFile);
      const sizeMB = (stat.size / (1024 * 1024)).toFixed(2);
      const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(
        `[DONE] ${outFile} (${sizeMB} MB, ${(composition.durationInFrames / composition.fps).toFixed(2)}s, ${composition.width}x${composition.height}, ${elapsedSec}s elapsed)`
      );
      return;
    }

    throw new Error(`Unknown command: ${cmd}`);
  } finally {
    await mediaServer.close();
  }
}

main().catch((err) => {
  console.error('[ERROR]', err?.stack || err?.message || err);
  process.exit(1);
});
