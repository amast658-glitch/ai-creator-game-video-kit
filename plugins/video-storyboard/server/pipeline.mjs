/**
 * 视频分镜管线（Antigravity 增强版）：纯 Node + ffmpeg，零模型依赖、零第三方 npm 依赖。
 *
 * 在 Coopanion 原版 cortico-world-storyboard 基础上增强了 5 项能力：
 *  1. 异步并发池（4 并发）抽帧与测音量，大幅提速
 *  2. 30 分钟本地临时缓存：远程 BV/URL 下载与切镜检测 cuts 结果复用，避免 probe→storyboard→zoom 重复下载/重扫
 *  3. 自动字幕发现：支持显式 .srt/.vtt、同目录同名 .srt/.vtt、内嵌字幕轨自动提取、yt-dlp 自动拉字幕
 *  4. 全链路 format=yuv420p，兼容 10bit / HDR 录屏防偏色
 *  5. 新增 extractFrame() 高清单帧抓拍，方便读代码字、报错弹窗与像素细节
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const FONT_CANDIDATES = [
  'C:/Windows/Fonts/msyh.ttc',
  'C:/Windows/Fonts/simhei.ttf',
  'C:/Windows/Fonts/msyhbd.ttc',
  'C:/Windows/Fonts/arial.ttf',
  '/System/Library/Fonts/PingFang.ttc',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
];

const CACHE_ROOT = join(tmpdir(), 'agy-video-storyboard-cache');
const CACHE_TTL_MS = 30 * 60_000;
const CONCURRENCY = 4;

export function runAsync(bin, args, timeoutMs = 240_000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve({ out, err, code, timedOut });
    };

    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      finish(null);
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      if (out.length < 32 * 1024 * 1024) out += d;
    });
    child.stderr.on('data', (d) => {
      if (err.length < 32 * 1024 * 1024) err += d;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      err += String(e);
      finish(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code);
    });
  });
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => worker());
  await Promise.all(workers);
  return results;
}

let cachedFfmpegBin = null;

export async function resolveFfmpeg(preferred) {
  if (!preferred && cachedFfmpegBin) return cachedFfmpegBin;
  const candidates = [preferred, process.env.FFMPEG, 'C:\\ffmpeg\\ffmpeg.exe', 'ffmpeg'].filter(
    (x) => typeof x === 'string' && x.trim() !== '',
  );
  for (const c of candidates) {
    const r = await runAsync(c, ['-hide_banner', '-version'], 15_000);
    if (r.code === 0 && /ffmpeg version/i.test(r.out + r.err)) {
      if (!preferred) cachedFfmpegBin = c;
      return c;
    }
  }
  return null;
}

function findFont() {
  for (const f of FONT_CANDIDATES) if (existsSync(f)) return f;
  return null;
}

function filterPath(abs) {
  return abs.replace(/\\/g, '/').replace(/:/g, '\\\\:');
}

export function t2s(t) {
  const s = String(t).trim().replace(',', '.');
  const m = s.match(/^(\d+):(\d\d):(\d\d(?:\.\d+)?)$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  const m2 = s.match(/^(\d+):(\d\d(?:\.\d+)?)$/);
  if (m2) return Number(m2[1]) * 60 + Number(m2[2]);
  return NaN;
}

export function parseTime(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.max(0, v) : null;
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const ms = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i);
  if (ms && (ms[1] || ms[2] || ms[3])) {
    return Number(ms[1] ?? 0) * 3600 + Number(ms[2] ?? 0) * 60 + Number(ms[3] ?? 0);
  }
  const t = t2s(s);
  return Number.isFinite(t) ? t : null;
}

export function short(s) {
  const x = Math.max(0, s);
  const h = Math.floor(x / 3600);
  const m = Math.floor((x % 3600) / 60);
  const r = x % 60;
  const sec = r.toFixed(1).padStart(4, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function labelTime(s) {
  const x = Math.max(0, s);
  const h = Math.floor(x / 3600);
  const m = Math.floor((x % 3600) / 60);
  if (h) return `${h}h${String(m).padStart(2, '0')}m`;
  return `${m}m${String(Math.floor(x % 60)).padStart(2, '0')}s`;
}

function sha1(text) {
  return createHash('sha1').update(String(text)).digest('hex').slice(0, 16);
}

function pruneCache() {
  try {
    if (!existsSync(CACHE_ROOT)) return;
    const now = Date.now();
    for (const name of readdirSync(CACHE_ROOT)) {
      const full = join(CACHE_ROOT, name);
      try {
        const st = statSync(full);
        if (now - st.mtimeMs > CACHE_TTL_MS) rmSync(full, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

function fileFingerprint(file) {
  try {
    const st = statSync(file);
    return sha1(`${file}|${st.size}|${Math.floor(st.mtimeMs)}`);
  } catch {
    return sha1(file);
  }
}

export function looksRemote(input) {
  const s = String(input ?? '').trim();
  return /^BV[0-9A-Za-z]{8,12}$/.test(s) || /^https?:\/\//i.test(s);
}

const BILI_UA = 'Mozilla/5.0';

let cachedBiliCookie = null;
let cachedBiliCookieAt = 0;

async function getBilibiliCookie() {
  if (cachedBiliCookie && Date.now() - cachedBiliCookieAt < CACHE_TTL_MS) return cachedBiliCookie;
  try {
    const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'User-Agent': BILI_UA, Referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const json = await res.json();
      const b3 = json?.data?.b_3;
      const b4 = json?.data?.b_4;
      if (b3) {
        cachedBiliCookie = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
        cachedBiliCookieAt = Date.now();
        return cachedBiliCookie;
      }
    }
  } catch {
    /* ignore */
  }
  return '';
}

function formatSrtTs(sec) {
  const ms = Math.max(0, Math.round(Number(sec || 0) * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
}

function parseBilibiliRef(raw) {
  const s = String(raw ?? '').trim();
  const bare = s.match(/^(BV[0-9A-Za-z]{8,12})$/);
  if (bare) return { bvid: bare[1], page: 1 };
  const full = s.match(/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(BV[0-9A-Za-z]{8,12})/i);
  if (full) {
    let page = 1;
    try {
      const u = new URL(s);
      const p = Number(u.searchParams.get('p'));
      if (Number.isInteger(p) && p >= 1) page = p;
    } catch {
      /* ignore */
    }
    return { bvid: full[1], page };
  }
  return null;
}

async function resolveBilibiliRef(raw) {
  const direct = parseBilibiliRef(raw);
  if (direct) return direct;
  if (/^https?:\/\/b23\.tv\//i.test(raw)) {
    try {
      const res = await fetch(raw, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': BILI_UA },
        signal: AbortSignal.timeout(15_000),
      });
      res.body?.cancel?.().catch(() => {});
      return parseBilibiliRef(res.url);
    } catch {
      return null;
    }
  }
  return null;
}

async function tryFetchBilibiliPublicSub(viewData, cacheDir) {
  try {
    const list = viewData?.subtitle?.list;
    if (!Array.isArray(list) || list.length === 0) return;
    const picked = list.find((x) => /zh/i.test(String(x?.lan ?? ''))) || list[0];
    let subUrl = String(picked?.subtitle_url ?? '').trim();
    if (!subUrl) return;
    if (subUrl.startsWith('//')) subUrl = `https:${subUrl}`;
    const res = await fetch(subUrl, {
      headers: { 'User-Agent': BILI_UA, Referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return;
    const json = await res.json();
    const body = Array.isArray(json?.body) ? json.body : [];
    if (body.length === 0) return;
    const srt = body
      .map((item, idx) => {
        const text = String(item?.content ?? '').trim();
        if (!text) return null;
        return `${idx + 1}\n${formatSrtTs(item.from)} --> ${formatSrtTs(item.to)}\n${text}`;
      })
      .filter(Boolean)
      .join('\n\n');
    if (srt) {
      const lan = String(picked?.lan || 'zh').replace(/[^a-zA-Z0-9_-]/g, '');
      writeFileSync(join(cacheDir, `bili.${lan}.srt`), `${srt}\n`, 'utf8');
    }
  } catch {
    /* subtitle is best-effort */
  }
}

/**
 * B 站直连下载（HTML5 单文件 MP4，优先 720P）：
 * 绕过 yt-dlp 默认无 Cookie DASH 流在代理/海外节点上频繁触发的 UPOS HTTP 567 风控，且免混流、零外部依赖。
 */
async function downloadBilibiliDirect(ref, cacheDir, outMp4) {
  const { bvid, page } = ref;
  const referer = `https://www.bilibili.com/video/${bvid}/`;
  const cookie = await getBilibiliCookie();
  const apiHeaders = { 'User-Agent': BILI_UA, Referer: referer, ...(cookie ? { Cookie: cookie } : {}) };

  const viewRes = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
    headers: apiHeaders,
    signal: AbortSignal.timeout(20_000),
  });
  if (!viewRes.ok) return { ok: false, why: `B站 view API HTTP ${viewRes.status}` };
  const viewJson = await viewRes.json();
  if (viewJson?.code !== 0 || !viewJson?.data) {
    return { ok: false, why: `B站 view API 返回错误：${viewJson?.message || viewJson?.code}` };
  }

  const pages = Array.isArray(viewJson.data.pages) ? viewJson.data.pages : [];
  const pageInfo = pages[page - 1] || pages[0];
  const cid = pageInfo?.cid || viewJson.data.cid;
  if (!cid) return { ok: false, why: 'B站视频缺少 cid' };

  const subPromise = tryFetchBilibiliPublicSub(viewJson.data, cacheDir);

  const playQueries = [
    `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=64&fnval=1&platform=html5&high_quality=1`,
    `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=32&fnval=1&platform=html5`,
  ];

  const streamUrls = [];
  const errors = [];
  for (const q of playQueries) {
    try {
      const pr = await fetch(q, { headers: apiHeaders, signal: AbortSignal.timeout(20_000) });
      if (!pr.ok) {
        errors.push(`playurl HTTP ${pr.status}`);
        continue;
      }
      const pj = await pr.json();
      const durl = pj?.data?.durl?.[0];
      if (pj?.code === 0 && durl?.url) {
        streamUrls.push(durl.url);
        if (Array.isArray(durl.backup_url)) streamUrls.push(...durl.backup_url.filter(Boolean));
        break;
      }
      errors.push(`playurl code=${pj?.code} ${pj?.message || ''}`.trim());
    } catch (e) {
      errors.push(String(e));
    }
  }

  const uniqueUrls = [...new Set(streamUrls)];
  if (uniqueUrls.length === 0) {
    await subPromise;
    return { ok: false, why: `未能获取 B 站直链：${errors.join('; ') || '空 durl'}` };
  }

  const cdnHeaders = { 'User-Agent': BILI_UA, Referer: referer };
  const partPath = `${outMp4}.part`;
  for (const streamUrl of uniqueUrls) {
    // 优先用系统 curl（支持 HTTP/2，B 站海外 CDN 速度通常比 Node fetch 快 3-5 倍），失败则回退到 Node fetch
    try {
      rmSync(partPath, { force: true });
      const cr = await runAsync(
        process.platform === 'win32' ? 'curl.exe' : 'curl',
        [
          '-f',
          '-sS',
          '-L',
          '--connect-timeout',
          '20',
          '--max-time',
          '600',
          '-H',
          `Referer: ${referer}`,
          '-H',
          `User-Agent: ${BILI_UA}`,
          '-o',
          partPath,
          streamUrl,
        ],
        610_000,
      );
      if (cr.code === 0 && existsSync(partPath) && statSync(partPath).size > 0) {
        renameSync(partPath, outMp4);
        await subPromise;
        return { ok: true, file: outMp4 };
      }
      rmSync(partPath, { force: true });
    } catch {
      rmSync(partPath, { force: true });
    }

    try {
      const dl = await fetch(streamUrl, {
        headers: cdnHeaders,
        redirect: 'follow',
        signal: AbortSignal.timeout(600_000),
      });
      if (!dl.ok || !dl.body) {
        dl.body?.cancel?.().catch(() => {});
        errors.push(`流下载 HTTP ${dl.status}`);
        continue;
      }
      await pipeline(Readable.fromWeb(dl.body), createWriteStream(partPath));
      if (existsSync(partPath) && statSync(partPath).size > 0) {
        renameSync(partPath, outMp4);
        await subPromise;
        return { ok: true, file: outMp4 };
      }
      rmSync(partPath, { force: true });
      errors.push('下载文件为空');
    } catch (e) {
      rmSync(partPath, { force: true });
      errors.push(String(e));
    }
  }

  await subPromise;
  return { ok: false, why: `B站直链下载失败：${errors.join('; ')}` };
}

/**
 * 解析输入：本地路径直接返回；B 站优先走 HTML5 单文件直连（规避代理/UPOS 567 风控），失败或其他站点经 yt-dlp 下载并做 30 分钟本地缓存。
 */
export async function resolveInput(ff, rawInput) {
  const s = String(rawInput ?? '').trim();
  if (!s) return { ok: false, why: '缺少 input 参数：请提供本地视频路径、BV 号或 http(s) 链接。' };
  if (!looksRemote(s)) {
    if (!existsSync(s)) return { ok: false, why: `文件不存在：${s}` };
    return { ok: true, file: s, label: basename(s), autoSrt: findAdjacentSub(s), fromCache: false };
  }

  pruneCache();
  mkdirSync(CACHE_ROOT, { recursive: true });
  const biliRef = await resolveBilibiliRef(s);
  const url = biliRef
    ? `https://www.bilibili.com/video/${biliRef.bvid}${biliRef.page > 1 ? `?p=${biliRef.page}` : ''}`
    : s;
  const cacheDir = join(CACHE_ROOT, `dl-${sha1(url)}`);
  const outMp4 = join(cacheDir, 'in.mp4');

  if (existsSync(outMp4) && statSync(outMp4).size > 0) {
    return {
      ok: true,
      file: outMp4,
      label: s,
      autoSrt: findSubtitleInDir(cacheDir),
      fromCache: true,
    };
  }

  mkdirSync(cacheDir, { recursive: true });

  // 1) B 站优先走原生 HTML5 单文件直连，避开 yt-dlp 无 Cookie DASH 的 HTTP 567 风控
  let biliDirectErr = '';
  if (biliRef) {
    try {
      const directRes = await downloadBilibiliDirect(biliRef, cacheDir, outMp4);
      if (directRes.ok) {
        return {
          ok: true,
          file: directRes.file,
          label: s,
          autoSrt: findSubtitleInDir(cacheDir),
          fromCache: false,
        };
      }
      biliDirectErr = directRes.why || '';
    } catch (e) {
      biliDirectErr = String(e);
    }
  }

  // 2) 回退到 yt-dlp（通用站点或 B 站番剧/特殊流）
  const probePy = await runAsync('python', ['-m', 'yt_dlp', '--version'], 20_000);
  if (probePy.code !== 0) {
    const extra = biliDirectErr ? `（B站直连也失败：${biliDirectErr}）` : '';
    return {
      ok: false,
      why: `当前环境未安装 yt-dlp（python -m yt_dlp 不可用）${extra}。请先运行：python -m pip install -U yt-dlp -i https://mirrors.aliyun.com/pypi/simple/ ，或先将视频下载到本地后传本地路径。`,
    };
  }

  const dlArgs = [
    '-m',
    'yt_dlp',
    '--no-warnings',
    '--retries',
    '3',
    '--fragment-retries',
    '3',
    '-f',
    'bv*[height<=720]+ba/b[height<=720]/b',
    '--merge-output-format',
    'mp4',
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs',
    'zh.*,zh-Hans,zh-CN,ai-zh,en.*',
    '--convert-subs',
    'srt',
    '-o',
    outMp4,
    url,
  ];
  if (biliRef) dlArgs.splice(3, 0, '--add-header', 'Referer:https://www.bilibili.com/');
  if (isAbsolute(ff)) dlArgs.splice(3, 0, '--ffmpeg-location', dirname(ff));

  const r = await runAsync('python', dlArgs, 300_000);
  const found = existsSync(outMp4) ? outMp4 : existsSync(`${outMp4}.mp4`) ? `${outMp4}.mp4` : null;
  if (!found) {
    const tail = (r.err || r.out).trim().split('\n').slice(-5).join('\n');
    return {
      ok: false,
      why: `远程视频下载失败：${biliDirectErr ? `\n[B站直连] ${biliDirectErr}` : ''}\n[yt-dlp]\n${tail}`,
    };
  }
  return {
    ok: true,
    file: found,
    label: s,
    autoSrt: findSubtitleInDir(cacheDir),
    fromCache: false,
  };
}

function findAdjacentSub(videoPath) {
  const dir = dirname(videoPath);
  const stem = basename(videoPath, extname(videoPath));
  for (const ext of ['.srt', '.vtt', '.zh.srt', '.zh-Hans.srt', '.zh-CN.srt']) {
    const candidate = join(dir, `${stem}${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findSubtitleInDir(dir) {
  try {
    const files = readdirSync(dir).filter((f) => /\.(srt|vtt)$/i.test(f));
    const zh = files.find((f) => /zh/i.test(f));
    return zh ? join(dir, zh) : files[0] ? join(dir, files[0]) : null;
  } catch {
    return null;
  }
}

export async function probe(ff, input) {
  if (!existsSync(input)) return { ok: false, why: `文件不存在：${input}` };
  const r = await runAsync(ff, ['-hide_banner', '-i', input], 60_000);
  const dur = r.err.match(/Duration:\s*(\d+:\d\d:\d\d\.\d+)/);
  if (!dur) {
    return {
      ok: false,
      why: `ffmpeg 读不出该视频（非视频文件或无权限）：\n${r.err.trim().split('\n').slice(-4).join('\n')}`,
    };
  }
  const total = t2s(dur[1]);
  const vs = r.err.match(/Video:.*?(\d{2,5})x(\d{2,5})/);
  const fps = r.err.match(/([\d.]+)\s*fps/);
  const hasEmbeddedTextSub = /Stream #\S+.*Subtitle:\s*(?:subrip|srt|ass|ssa|mov_text|webvtt|text)/i.test(r.err);
  return {
    ok: true,
    info: {
      total,
      width: vs ? Number(vs[1]) : 1280,
      height: vs ? Number(vs[2]) : 720,
      fps: fps ? Number(fps[1]) : null,
      hasAudio: /Stream #\S+.*Audio:/.test(r.err),
      hasEmbeddedTextSub,
    },
  };
}

/** 切镜检测（带 30 分钟结果缓存，probe 后紧跟 storyboard/zoom 时秒命中）。 */
export async function detectCuts(ff, input, from, to, threshold) {
  const span = Math.max(1, to - from);
  mkdirSync(CACHE_ROOT, { recursive: true });
  const cacheKey = sha1(`${fileFingerprint(input)}|${from.toFixed(2)}|${to.toFixed(2)}|${threshold.toFixed(3)}`);
  const cacheFile = join(CACHE_ROOT, `cuts-${cacheKey}.json`);
  if (existsSync(cacheFile)) {
    try {
      const st = statSync(cacheFile);
      if (Date.now() - st.mtimeMs <= CACHE_TTL_MS) {
        const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      /* ignore corrupt cache */
    }
  }

  const timeout = Math.min(180_000, 30_000 + span * 1000);
  const r = await runAsync(
    ff,
    [
      '-hide_banner',
      '-nostats',
      '-ss',
      String(from),
      '-t',
      String(span),
      '-i',
      input,
      '-an',
      '-vf',
      `select='gt(scene,${threshold})',showinfo`,
      '-f',
      'null',
      '-',
    ],
    timeout,
  );
  if (r.timedOut) return [];
  const raw = [...r.err.matchAll(/pts_time:\s*([\d.]+)/g)]
    .map((m) => Number(m[1]) + from)
    .filter((t) => t > from + 0.2 && t < to - 0.2);
  const cuts = raw.filter((t, i) => i === 0 || t - raw[i - 1] >= 1.0);
  try {
    writeFileSync(cacheFile, JSON.stringify(cuts), 'utf8');
  } catch {
    /* ignore cache write failure */
  }
  return cuts;
}

export function pickSegs(from, to, cuts, cells, mode = 'even') {
  const bounds = [from, ...cuts.filter((t) => t > from && t < to), to];
  while (bounds.length - 1 > cells * 3) {
    let bi = 0;
    let bd = Infinity;
    for (let i = 0; i < bounds.length - 1; i++) {
      const d = bounds[i + 1] - bounds[i];
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    bounds.splice(bi + 1, 1);
  }

  let segs = [];
  for (let i = 0; i < bounds.length - 1; i++) segs.push({ a: bounds[i], b: bounds[i + 1] });

  if (segs.length > cells) {
    if (mode === 'longest') {
      segs = [...segs].sort((x, y) => y.b - y.a - (x.b - x.a)).slice(0, cells).sort((x, y) => x.a - y.a);
    } else {
      const all = segs;
      const midOf = (s) => (s.a + s.b) / 2;
      const chosen = new Set([0, all.length - 1]);
      const need = cells - chosen.size;
      for (let k = 1; k <= need; k++) {
        const t = from + (to - from) * (k / (need + 1));
        let bi = -1;
        let bd = Infinity;
        all.forEach((s, i) => {
          if (chosen.has(i)) return;
          const d = Math.abs(midOf(s) - t);
          if (d < bd) {
            bd = d;
            bi = i;
          }
        });
        if (bi >= 0) chosen.add(bi);
      }
      if (chosen.size < cells) {
        [...all.keys()]
          .sort((x, y) => all[y].b - all[y].a - (all[x].b - all[x].a))
          .forEach((i) => {
            if (chosen.size < cells) chosen.add(i);
          });
      }
      segs = [...chosen].sort((x, y) => x - y).map((i) => all[i]);
    }
  } else {
    while (segs.length < cells) {
      segs.sort((x, y) => y.b - y.a - (x.b - x.a));
      const s = segs.shift();
      if (!s || s.b - s.a < 0.4) {
        if (s) segs.push(s);
        break;
      }
      const mid = (s.a + s.b) / 2;
      segs.push({ a: s.a, b: mid }, { a: mid, b: s.b });
    }
    segs.sort((x, y) => x.a - y.a);
  }
  return segs;
}

const BARS = '▁▂▃▄▅▆▇';

function bar(db) {
  if (db === null) return '';
  const v = Math.max(0, Math.min(1, (db + 60) / 60));
  return BARS[Math.min(6, Math.floor(v * 7))];
}

async function volumeOf(ff, input, s, hasAudio) {
  if (!hasAudio) return null;
  const r = await runAsync(
    ff,
    [
      '-hide_banner',
      '-nostats',
      '-ss',
      String(s.a),
      '-t',
      String(Math.max(0.2, s.b - s.a)),
      '-i',
      input,
      '-vn',
      '-af',
      'volumedetect',
      '-f',
      'null',
      '-',
    ],
    60_000,
  );
  const m = r.err.match(/mean_volume:\s*(-?[\d.]+|-inf)\s*dB/);
  if (!m) return null;
  return m[1] === '-inf' ? -91 : Number(m[1]);
}

export function parseSubText(rawText) {
  const txt = String(rawText ?? '').replace(/^\uFEFF/, '').replace(/\r/g, '');
  return txt
    .split(/\n\n+/)
    .map((block) => {
      const lines = block.split('\n').filter(Boolean);
      const ti = lines.findIndex((l) => l.includes('-->'));
      if (ti < 0) return null;
      const [a, b] = lines[ti].split('-->').map((x) => t2s(x.trim().split(/\s+/)[0]));
      const text = lines
        .slice(ti + 1)
        .join(' ')
        .replace(/<[^>]+>/g, '')
        .replace(/\{\\[^}]+\}/g, '')
        .trim();
      return Number.isFinite(a) && Number.isFinite(b) && text ? { a, b, text } : null;
    })
    .filter(Boolean);
}

async function loadSubtitles(ff, videoPath, info, explicitSrt, autoSrt) {
  const file = explicitSrt && existsSync(explicitSrt) ? explicitSrt : autoSrt && existsSync(autoSrt) ? autoSrt : null;
  if (file) {
    try {
      return { subs: parseSubText(readFileSync(file, 'utf8')), source: basename(file) };
    } catch {
      /* fall through */
    }
  }
  if (info.hasEmbeddedTextSub) {
    const r = await runAsync(ff, ['-hide_banner', '-nostats', '-i', videoPath, '-map', '0:s:0', '-f', 'srt', 'pipe:1'], 30_000);
    if (r.code === 0 && r.out.trim()) {
      return { subs: parseSubText(r.out), source: '内嵌字幕轨' };
    }
  }
  return { subs: [], source: null };
}

export async function generateStoryboard(ff, input, opt) {
  const p = await probe(ff, input);
  if (!p.ok) return { ok: false, text: p.why, cuts: 0, segs: [] };
  const info = p.info;

  const askedFrom = opt.from ?? 0;
  const askedTo = opt.to ?? info.total;
  if (!(askedTo > askedFrom)) {
    return { ok: false, text: `时间窗口无效：${short(askedFrom)}–${short(askedTo)}`, cuts: 0, segs: [] };
  }
  const from = Math.max(0, Math.min(askedFrom, info.total));
  let to = Math.max(0, Math.min(askedTo, info.total));
  const notes = [];
  if (to - from > opt.maxSeconds) {
    to = from + opt.maxSeconds;
    notes.push(`窗口超过 ${Math.round(opt.maxSeconds / 60)} 分钟，已截断到 ${short(from)}–${short(to)}；后续请用 from/to 分段查看。`);
  }

  const [cuts, subBundle] = await Promise.all([
    detectCuts(ff, input, from, to, opt.threshold),
    loadSubtitles(ff, input, info, opt.srt, opt.autoSrt),
  ]);
  const segs = pickSegs(from, to, cuts, opt.cells, 'even');
  if (cuts.length === 0) notes.push('未检测到镜头切换（幻灯片、一镜到底或缓转场），已按时间均分。');

  const font = findFont();
  if (!font) notes.push('未找到可用字体，图上无编号，请按清单顺序对应格子。');

  const tmp = mkdtempSync(join(tmpdir(), 'agy-sb-'));
  const raw = join(tmp, 'raw');
  mkdirSync(raw);
  const cellH = Math.max(90, Math.round((opt.width * info.height) / info.width) || 180);

  // 并发抽帧 + 并发测音量
  const frameResults = await mapConcurrent(segs, CONCURRENCY, async (s, i) => {
    const t =
      opt.sample === 'mid'
        ? (s.a + s.b) / 2
        : Math.max(s.a, s.b - Math.min(1.0, (s.b - s.a) * 0.25));
    const f = join(raw, `f${String(i).padStart(2, '0')}.png`);
    const label = `${i + 1}  ${labelTime(s.a)}`;
    const chain = [
      'format=yuv420p',
      `scale=${opt.width}:${cellH}:force_original_aspect_ratio=decrease`,
      `pad=${opt.width}:${cellH}:(ow-iw)/2:(oh-ih)/2:black`,
    ];
    if (font) {
      chain.push(
        `drawtext=fontfile=${filterPath(font)}:text=${label}:x=6:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=4`,
      );
    }
    const [fr, db] = await Promise.all([
      runAsync(
        ff,
        [
          '-hide_banner',
          '-nostats',
          '-ss',
          String(t),
          '-i',
          input,
          '-frames:v',
          '1',
          '-update',
          '1',
          '-vf',
          chain.join(','),
          '-y',
          f,
        ],
        120_000,
      ),
      volumeOf(ff, input, s, info.hasAudio),
    ]);
    return { ok: fr.code === 0 && existsSync(f), db };
  });

  const frameFails = frameResults.filter((x) => !x.ok).length;
  const rows = Math.ceil(segs.length / opt.cols);
  const sheetPath = join(tmp, 'sheet.png');
  const tile = await runAsync(
    ff,
    [
      '-hide_banner',
      '-nostats',
      '-framerate',
      '1',
      '-i',
      join(raw, 'f%02d.png'),
      '-vf',
      `tile=${opt.cols}x${rows}:margin=6:padding=4:color=0x222222`,
      '-frames:v',
      '1',
      '-update',
      '1',
      '-y',
      sheetPath,
    ],
    120_000,
  );

  const labelName = opt.displayLabel || basename(input);
  const lines = [];
  lines.push(
    `# ${labelName}  ${short(info.total)}  ${info.width}x${info.height}  ${info.fps ? info.fps + 'fps' : ''}  音轨:${info.hasAudio ? '有' : '无'}${subBundle.source ? `  字幕:${subBundle.source}` : ''}  ${segs.length} 格 / ${opt.cols} 列  ${short(from)}–${short(to)}`,
  );
  lines.push(
    `# 镜头切换 ${cuts.length} 个（阈值 ${opt.threshold}），取帧在每格${opt.sample === 'mid' ? '中点' : '末尾前'}；左上角烧录「格号 + 时间码」`,
  );
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const db = frameResults[i]?.db ?? null;
    const sub = subBundle.subs
      .filter((x) => x.b > s.a && x.a < s.b)
      .map((x) => x.text)
      .join(' ')
      .slice(0, 140);
    lines.push(
      `${String(i + 1).padStart(2)}  ${short(s.a)}–${short(s.b)}  ${bar(db)}${db === null ? '' : ` ${db.toFixed(0)}dB`}${sub ? `  字幕:${sub}` : ''}`,
    );
  }
  if (frameFails) notes.push(`${frameFails} 格取帧失败（对应格子可能为空）。`);
  if (tile.code !== 0) notes.push(`拼图失败：${tile.err.trim().split('\n').slice(-2).join(' | ')}`);
  if (notes.length) lines.push('', ...notes.map((n) => `注：${n}`));

  let sheetBase64 = null;
  let savedPath = null;
  try {
    if (existsSync(sheetPath) && statSync(sheetPath).size > 0) {
      if (opt.saveTo) {
        mkdirSync(dirname(opt.saveTo), { recursive: true });
        copyFileSync(sheetPath, opt.saveTo);
        savedPath = opt.saveTo;
        lines.push(`已保存分镜图：${savedPath}`);
      }
      sheetBase64 = readFileSync(sheetPath).toString('base64');
    }
  } catch {
    /* keep text index even if read fails */
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  return {
    ok: tile.code === 0 && Boolean(sheetBase64),
    text: lines.join('\n'),
    sheetBase64,
    savedPath,
    info,
    cuts: cuts.length,
    segs,
  };
}

/** 高清单帧抓拍：用于看清代码、终端报错文字或像素细节。 */
export async function extractFrame(ff, input, opt) {
  const p = await probe(ff, input);
  if (!p.ok) return { ok: false, text: p.why };
  const info = p.info;
  const at = Math.max(0, Math.min(opt.at, Math.max(0, info.total - 0.05)));
  const maxWidth = Math.max(320, Math.min(1920, Math.round(opt.maxWidth ?? 1280)));
  const font = opt.burnTime !== false ? findFont() : null;

  const tmp = mkdtempSync(join(tmpdir(), 'agy-frame-'));
  const framePath = join(tmp, 'frame.png');
  const chain = ['format=yuv420p', `scale='min(${maxWidth},iw)':-2`];
  if (font) {
    chain.push(
      `drawtext=fontfile=${filterPath(font)}:text=${labelTime(at)}:x=10:y=10:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=5`,
    );
  }

  const r = await runAsync(
    ff,
    [
      '-hide_banner',
      '-nostats',
      '-ss',
      String(at),
      '-i',
      input,
      '-frames:v',
      '1',
      '-update',
      '1',
      '-vf',
      chain.join(','),
      '-y',
      framePath,
    ],
    60_000,
  );

  let base64 = null;
  let savedPath = null;
  try {
    if (r.code === 0 && existsSync(framePath) && statSync(framePath).size > 0) {
      if (opt.saveTo) {
        mkdirSync(dirname(opt.saveTo), { recursive: true });
        copyFileSync(framePath, opt.saveTo);
        savedPath = opt.saveTo;
      }
      base64 = readFileSync(framePath).toString('base64');
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  if (!base64) {
    return {
      ok: false,
      text: `单帧抓取失败（时刻 ${short(at)}）：\n${r.err.trim().split('\n').slice(-4).join('\n')}`,
    };
  }
  const labelName = opt.displayLabel || basename(input);
  const lines = [
    `# 单帧抓拍：${labelName} @ ${short(at)} / ${short(info.total)}（原分辨率 ${info.width}x${info.height}，上限宽 ${maxWidth}px）`,
  ];
  if (savedPath) lines.push(`已保存帧图：${savedPath}`);
  return { ok: true, text: lines.join('\n'), base64, savedPath };
}
