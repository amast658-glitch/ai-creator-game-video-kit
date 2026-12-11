#!/usr/bin/env node
/**
 * anime-part-splitter (split.mjs)
 *
 * 零第三方依赖的动漫角色单图拆部件引擎（面向 RTX 5060 8 GB + ComfyUI-See-through + Spine 4.2 / Live2D / Godot）：
 * - probe   : 检查本地 ComfyUI 服务、SeeThrough 节点注册与 NF4/BF16 本地模型就绪状态
 * - split   : 一键无头调用 ComfyUI-See-through 拆分动漫/Q版角色部件，自动释放显存并打包输出：
 *             (1) <name>.psd             — 本地直接合成标准分层 PSD（复用插件 ag-psd，无需浏览器点击）
 *             (2) spine/skeleton.json    — Spine 4.2 原生可直接 Import Data 的骨骼/插槽/精确坐标工程 + images/
 *             (3) parts/                 — 按 Z-Order 编号的独立 RGBA PNG 部件包
 *             (4) qa_sheet.png           — 带棋盘格透明底、图层名、Z 序与尺寸的爆炸图 QA 审查拼图
 *             (5) preview_composite.png  — 透明底重合成预览图
 *             (6) manifest.json          — 完整元数据（坐标、Z 序、锚点、参数、耗时）
 *             (7) godot/<name>.tscn      — 可选（--godot）导出 Godot 4 分层 Node2D + Sprite2D 场景包
 * - repack  : 基于已生成的 *_layers.json 快速重新打包 PSD / Spine / QA 拼图 / Godot（零 GPU 耗时）
 * - inspect : 查看输出目录的图层清单与尺寸统计
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';

const COMFY_URL = process.env.COMFY_URL || 'http://127.0.0.1:8188';
const COMFY_ROOT = 'D:\\videoout\\ComfyUI_windows_portable-G313\\ComfyUI';
const COMFY_OUTPUT = path.join(COMFY_ROOT, 'output');
const SEETHROUGH_NODE_DIR = path.join(COMFY_ROOT, 'custom_nodes', 'ComfyUI-See-through');
const AG_PSD_BUNDLE = path.join(SEETHROUGH_NODE_DIR, 'web', 'ag-psd.bundle.js');
const SEETHROUGH_MODELS_DIR = path.join(COMFY_ROOT, 'models', 'SeeThrough');

const DEFAULT_LAYERDIFF_NF4 = '24yearsold/seethroughv0.0.2_layerdiff3d_nf4';
const DEFAULT_DEPTH_NF4 = '24yearsold/seethroughv0.0.1_marigold_nf4';
const DEFAULT_LAYERDIFF_BF16 = 'layerdifforg/seethroughv0.0.2_layerdiff3d';
const DEFAULT_DEPTH_BF16 = 'layerdifforg/seethroughv0.0.1_marigold';

const FFMPEG_CANDIDATES = [
  process.env.FFMPEG,
  'D:\\videoout\\ComfyUI_windows_portable-G313\\ffmpeg-8.0.1-full_build\\bin\\ffmpeg.exe',
  'C:\\ffmpeg\\ffmpeg.exe',
  'ffmpeg',
].filter(Boolean);

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sanitizePartName(raw) {
  return String(raw || 'part')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_\-]/g, '_');
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

let cachedFfmpeg = null;
function resolveFfmpeg() {
  if (cachedFfmpeg) return cachedFfmpeg;
  for (const cand of FFMPEG_CANDIDATES) {
    try {
      const r = spawnSync(cand, ['-hide_banner', '-version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      if (r.status === 0 && /ffmpeg version/i.test((r.stdout || '') + (r.stderr || ''))) {
        cachedFfmpeg = cand;
        return cand;
      }
    } catch { /* next */ }
  }
  throw new Error(`未找到 ffmpeg 可执行文件（已检查: ${FFMPEG_CANDIDATES.join(', ')}）`);
}

function runFfmpeg(args, label = 'ffmpeg') {
  const bin = resolveFfmpeg();
  const r = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (r.status !== 0) {
    throw new Error(`${label} 失败 (code ${r.status}): ${(r.stderr || r.stdout || '').slice(-600)}`);
  }
  return r;
}

function findWindowsFontEscaped() {
  for (const f of [
    'C:/Windows/Fonts/arialbd.ttf',
    'C:/Windows/Fonts/arial.ttf',
    'C:/Windows/Fonts/consolab.ttf',
    'C:/Windows/Fonts/segoeui.ttf',
  ]) {
    if (fs.existsSync(f)) return f.replace(':', '\\:');
  }
  return '';
}

// ---------------- Pure Node.js PNG Decoder & Encoder ----------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, crc]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgba(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error(`不是合法 PNG 文件: ${filePath}`);
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 8, colorType = 6, interlace = 0;
  const idats = [];
  let palette = null;
  let trns = null;

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8 || interlace !== 0) {
    // Fallback to ffmpeg raw RGBA decode for exotic bitDepth / Adam7 interlaced PNGs
    const bin = resolveFfmpeg();
    const res = spawnSync(bin, ['-hide_banner', '-i', filePath, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], {
      windowsHide: true,
      maxBuffer: width * height * 4 + 1024 * 1024,
    });
    if (res.status !== 0) throw new Error(`ffmpeg 解码 PNG 失败: ${filePath}`);
    return { width, height, data: new Uint8ClampedArray(res.stdout.buffer, res.stdout.byteOffset, width * height * 4) };
  }

  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) throw new Error(`不支持的 PNG colorType=${colorType}: ${filePath}`);

  const inflated = zlib.inflateSync(Buffer.concat(idats));
  const rowBytes = width * channels;
  const recon = new Uint8Array(height * rowBytes);
  let srcOff = 0;

  for (let y = 0; y < height; y++) {
    const filter = inflated[srcOff++];
    const rowStart = y * rowBytes;
    const prevStart = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = inflated[srcOff++];
      const a = x >= channels ? recon[rowStart + x - channels] : 0;
      const b = y > 0 ? recon[prevStart + x] : 0;
      const c = y > 0 && x >= channels ? recon[prevStart + x - channels] : 0;
      let val;
      if (filter === 0) val = raw;
      else if (filter === 1) val = (raw + a) & 0xff;
      else if (filter === 2) val = (raw + b) & 0xff;
      else if (filter === 3) val = (raw + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`未知 PNG filter=${filter}`);
      recon[rowStart + x] = val;
    }
  }

  const out = new Uint8ClampedArray(width * height * 4);
  if (colorType === 6) {
    out.set(recon);
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      out[j] = recon[i];
      out[j + 1] = recon[i + 1];
      out[j + 2] = recon[i + 2];
      out[j + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
      const g = recon[i];
      out[j] = g;
      out[j + 1] = g;
      out[j + 2] = g;
      out[j + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < recon.length; i += 2, j += 4) {
      const g = recon[i];
      out[j] = g;
      out[j + 1] = g;
      out[j + 2] = g;
      out[j + 3] = recon[i + 1];
    }
  } else if (colorType === 3 && palette) {
    for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
      const idx = recon[i];
      out[j] = palette[idx * 3] || 0;
      out[j + 1] = palette[idx * 3 + 1] || 0;
      out[j + 2] = palette[idx * 3 + 2] || 0;
      out[j + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, data: out };
}

function alphaCompositeOver(dstRgba, dstW, dstH, srcRgba, srcW, srcH, offsetX, offsetY) {
  for (let sy = 0; sy < srcH; sy++) {
    const dy = sy + offsetY;
    if (dy < 0 || dy >= dstH) continue;
    for (let sx = 0; sx < srcW; sx++) {
      const dx = sx + offsetX;
      if (dx < 0 || dx >= dstW) continue;
      const sOff = (sy * srcW + sx) * 4;
      const sa = srcRgba[sOff + 3] / 255;
      if (sa <= 0) continue;
      const dOff = (dy * dstW + dx) * 4;
      const da = dstRgba[dOff + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      dstRgba[dOff] = Math.round((srcRgba[sOff] * sa + dstRgba[dOff] * da * (1 - sa)) / outA);
      dstRgba[dOff + 1] = Math.round((srcRgba[sOff + 1] * sa + dstRgba[dOff + 1] * da * (1 - sa)) / outA);
      dstRgba[dOff + 2] = Math.round((srcRgba[sOff + 2] * sa + dstRgba[dOff + 2] * da * (1 - sa)) / outA);
      dstRgba[dOff + 3] = Math.round(outA * 255);
    }
  }
}

// ---------------- Headless ag-psd Loader ----------------

let cachedAgPsd = null;
function loadAgPsd() {
  if (cachedAgPsd) return cachedAgPsd;
  if (!fs.existsSync(AG_PSD_BUNDLE)) {
    throw new Error(`找不到插件自带的 ag-psd.bundle.js: ${AG_PSD_BUNDLE}`);
  }
  const src = fs.readFileSync(AG_PSD_BUNDLE, 'utf8');
  const win = {};
  const ctx = {
    window: win,
    console,
    Uint8Array,
    Uint8ClampedArray,
    Uint16Array,
    Uint32Array,
    Int8Array,
    Int16Array,
    Int32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
    Math,
    Date,
    TextDecoder,
    TextEncoder,
  };
  vm.runInNewContext(src, ctx);
  if (!win.AgPsd || typeof win.AgPsd.writePsd !== 'function') {
    throw new Error('加载 ag-psd.bundle.js 失败：未导出 window.AgPsd.writePsd');
  }
  cachedAgPsd = win.AgPsd;
  return cachedAgPsd;
}

// ---------------- ComfyUI HTTP Client ----------------

async function comfyJson(urlPath, opts = {}) {
  const res = await fetch(`${COMFY_URL}${urlPath}`, {
    ...opts,
    signal: AbortSignal.timeout(opts.timeoutMs || 30_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ComfyUI ${urlPath} HTTP ${res.status}: ${body.slice(0, 400)}`);
  }
  return res.json();
}

async function ensureComfyOnline() {
  try {
    return await comfyJson('/system_stats', { timeoutMs: 4000 });
  } catch {
    throw new Error(`本地 ComfyUI (${COMFY_URL}) 未启动！请先通过 comfyui-bridge 的 comfyui_start 启动服务。`);
  }
}

async function freeComfyVram() {
  try {
    await fetch(`${COMFY_URL}/free`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
      signal: AbortSignal.timeout(15_000),
    });
    await new Promise((r) => setTimeout(r, 900));
  } catch { /* non-fatal */ }
}

async function uploadImageToComfy(localPath, subfolder = 'seethrough_work') {
  const abs = path.resolve(localPath);
  if (!fs.existsSync(abs)) throw new Error(`找不到待拆分图片: ${abs}`);
  const data = fs.readFileSync(abs);
  const ext = path.extname(abs).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
  const form = new FormData();
  form.append('image', new Blob([data], { type: mime }), path.basename(abs));
  form.append('type', 'input');
  form.append('overwrite', 'true');
  if (subfolder) form.append('subfolder', subfolder);

  const res = await fetch(`${COMFY_URL}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`上传图片失败 HTTP ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
}

async function waitIdleQueue() {
  for (let i = 0; i < 600; i++) {
    const q = await comfyJson('/queue', { timeoutMs: 5000 });
    if ((q.queue_running || []).length === 0 && (q.queue_pending || []).length === 0) return;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('等待 ComfyUI 队列空闲超时');
}

async function runComfyPrompt(promptObj, { timeoutSec = 900 } = {}) {
  await waitIdleQueue();
  const sub = await comfyJson('/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: promptObj }),
    timeoutMs: 30_000,
  });
  const pid = sub.prompt_id;
  if (!pid) throw new Error(`提交 prompt 失败: ${JSON.stringify(sub)}`);

  const t0 = Date.now();
  while (Date.now() - t0 < timeoutSec * 1000) {
    await new Promise((r) => setTimeout(r, 2000));
    const hist = await comfyJson(`/history/${pid}`, { timeoutMs: 10_000 });
    const entry = hist[pid];
    if (!entry) continue;
    const statusStr = entry.status?.status_str;
    if (statusStr === 'error') {
      const errMsg = (entry.status?.messages || []).find((m) => m[0] === 'execution_error');
      throw new Error(`ComfyUI 执行失败: ${JSON.stringify(errMsg?.[1]?.exception_message || entry.status)}`);
    }
    if (entry.status?.completed || statusStr === 'success') {
      return { promptId: pid, elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)), entry };
    }
  }
  throw new Error(`ComfyUI 执行超时（>${timeoutSec}s），prompt_id=${pid}`);
}

function buildSeeThroughGraph({
  imageInputName,
  quantMode = 'nf4',
  layerdiffModel = null,
  depthModel = null,
  resolution = 1024,
  resolutionDepth = 720,
  steps = 30,
  seed = 42,
  groupOffload = false,
  cacheTagEmbeds = true,
  tblrSplit = true,
  useLama = false,
  prefix = 'st_cli',
}) {
  const useNf4 = quantMode === 'nf4';
  const ldModel = layerdiffModel || (useNf4 ? DEFAULT_LAYERDIFF_NF4 : DEFAULT_LAYERDIFF_BF16);
  const dpModel = depthModel || (useNf4 ? DEFAULT_DEPTH_NF4 : DEFAULT_DEPTH_BF16);

  return {
    '1': {
      class_type: 'LoadImage',
      inputs: { image: imageInputName },
    },
    '2': {
      class_type: 'SeeThrough_LoadLayerDiffModel',
      inputs: {
        model: ldModel,
        vae_ckpt: '',
        unet_ckpt: '',
        quant_mode: quantMode,
        cache_tag_embeds: cacheTagEmbeds,
        group_offload: groupOffload,
        auto_download: true,
      },
    },
    '3': {
      class_type: 'SeeThrough_LoadDepthModel',
      inputs: {
        model: dpModel,
        quant_mode: quantMode,
        cache_tag_embeds: cacheTagEmbeds,
        group_offload: groupOffload,
        auto_download: true,
      },
    },
    '4': {
      class_type: 'SeeThrough_GenerateLayers',
      inputs: {
        image: ['1', 0],
        layerdiff_model: ['2', 0],
        seed,
        resolution,
        num_inference_steps: steps,
      },
    },
    '5': {
      class_type: 'SeeThrough_GenerateDepth',
      inputs: {
        layers: ['4', 0],
        depth_model: ['3', 0],
        seed,
        resolution_depth: resolutionDepth,
      },
    },
    '6': {
      class_type: 'SeeThrough_PostProcess',
      inputs: {
        layers_depth: ['5', 0],
        tblr_split: tblrSplit,
        use_lama: useLama,
      },
    },
    '7': {
      class_type: 'SeeThrough_SavePSD',
      inputs: {
        parts: ['6', 0],
        filename_prefix: prefix,
      },
    },
    '8': {
      class_type: 'SaveImage',
      inputs: {
        images: ['6', 1],
        filename_prefix: `${prefix}_preview`,
      },
    },
  };
}

// ---------------- Exporters (PSD + Spine 4.2 + Godot 4 + QA Sheet) ----------------

function buildQaSheet(compositePath, exportedParts, outPath) {
  const tmpDir = path.join(path.dirname(outPath), '_qa_tiles');
  ensureDir(tmpDir);
  const fontEsc = findWindowsFontEscaped();
  const fontPart = fontEsc ? `fontfile='${fontEsc}':` : '';

  const tileW = 280;
  const imgH = 260;
  const labelH = 34;
  const tileH = imgH + labelH;

  const tiles = [
    { path: compositePath, label: '00 COMPOSITE (ALL)', bg: 'checker' },
    ...exportedParts.map((p) => ({
      path: p.partPngPath,
      label: `${String(p.zIndex + 1).padStart(2, '0')} ${p.cleanName} (${p.width}x${p.height})`,
      bg: 'checker',
    })),
  ];

  const cols = tiles.length <= 9 ? 3 : tiles.length <= 16 ? 4 : 5;
  const rows = Math.ceil(tiles.length / cols);

  const inputs = [];
  const fcLines = [];
  fcLines.push(`color=c=#2a2d34:s=${tileW}x${imgH},geq=r='if(mod(floor(X/16)+floor(Y/16),2),210,168)':g='if(mod(floor(X/16)+floor(Y/16),2),210,168)':b='if(mod(floor(X/16)+floor(Y/16),2),210,168)'[chk_src]`);
  fcLines.push(`[chk_src]split=${tiles.length}${tiles.map((_, i) => `[chk${i}]`).join('')}`);

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    inputs.push('-i', t.path);
    const safeText = t.label.replace(/[':\\]/g, ' ');
    fcLines.push(
      `[${i}:v]format=rgba,scale=w=${tileW - 12}:h=${imgH - 12}:force_original_aspect_ratio=decrease:flags=lanczos[sp${i}]`,
    );
    fcLines.push(
      `[chk${i}][sp${i}]overlay=(W-w)/2:(H-h)/2,pad=${tileW}:${tileH}:0:${labelH}:color=#1c2028,` +
        `drawbox=x=0:y=0:w=${tileW}:h=${tileH}:color=#3d4554:t=2,` +
        `drawtext=${fontPart}text='${safeText}':x=8:y=9:fontsize=15:fontcolor=#f0f4fa[t${i}]`,
    );
  }

  const totalCells = cols * rows;
  for (let i = tiles.length; i < totalCells; i++) {
    fcLines.push(`color=c=#14171d:s=${tileW}x${tileH}[t${i}]`);
  }

  const rowLabels = [];
  for (let r = 0; r < rows; r++) {
    const rowInputs = [];
    for (let c = 0; c < cols; c++) rowInputs.push(`[t${r * cols + c}]`);
    fcLines.push(`${rowInputs.join('')}hstack=inputs=${cols}[row${r}]`);
    rowLabels.push(`[row${r}]`);
  }

  if (rows === 1) {
    fcLines.push(`[row0]format=rgb24[out]`);
  } else {
    fcLines.push(`${rowLabels.join('')}vstack=inputs=${rows},format=rgb24[out]`);
  }

  const scriptPath = path.join(tmpDir, 'qa_filter.txt');
  fs.writeFileSync(scriptPath, fcLines.join(';\n'), 'utf8');

  try {
    runFfmpeg(
      ['-y', ...inputs, '-filter_complex_script', scriptPath, '-map', '[out]', '-frames:v', '1', outPath],
      'build_qa_sheet',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function computeCharacterOrigin(layersMeta, fallbackW, fallbackH) {
  let minX = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of layersMeta) {
    if (l.trimLeft < minX) minX = l.trimLeft;
    if (l.trimRight > maxX) maxX = l.trimRight;
    if (l.trimBottom > maxY) maxY = l.trimBottom;
  }
  if (!Number.isFinite(minX)) return { originX: fallbackW / 2, originY: fallbackH, charW: fallbackW, charH: fallbackH };
  let minY = Infinity;
  for (const l of layersMeta) if (l.trimTop < minY) minY = l.trimTop;
  return {
    originX: (minX + maxX) / 2,
    originY: maxY,
    charW: maxX - minX,
    charH: maxY - minY,
  };
}

function writeSpineProject({ spineDir, charName, trimmedW, trimmedH, layersMeta, spineVersion = '3.8' }) {
  ensureDir(spineDir);
  const imagesDir = ensureDir(path.join(spineDir, 'images'));

  // Place Spine root (0, 0) strictly at bottom-center of the character's feet (excluding canvas margin)
  const { originX, originY, charW, charH } = computeCharacterOrigin(layersMeta, trimmedW, trimmedH);

  const slots = [];
  const attachments = {};

  for (const layer of layersMeta) {
    const imgFile = `${layer.cleanName}.png`;
    fs.copyFileSync(layer.partPngPath, path.join(imagesDir, imgFile));

    const cx = (layer.trimLeft + layer.trimRight) / 2;
    const cy = (layer.trimTop + layer.trimBottom) / 2;
    const spineX = round2(cx - originX);
    const spineY = round2(originY - cy);

    slots.push({
      name: layer.cleanName,
      bone: 'root',
      attachment: layer.cleanName,
    });
    attachments[layer.cleanName] = {
      [layer.cleanName]: {
        x: spineX,
        y: spineY,
        width: layer.width,
        height: layer.height,
      },
    };
  }

  const spineHeaderVer = String(spineVersion).startsWith('4') ? '4.2.0' : '3.8.75';
  const skeletonJson = {
    skeleton: {
      hash: `seethrough_${Date.now().toString(36)}`,
      spine: spineHeaderVer,
      x: round2(-charW / 2),
      y: 0,
      width: charW,
      height: charH,
      images: './images/',
      audio: '',
    },
    bones: [{ name: 'root' }],
    slots,
    skins: [
      {
        name: 'default',
        attachments,
      },
    ],
    animations: {},
  };

  const jsonPath = path.join(spineDir, `${charName}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(skeletonJson, null, 2), 'utf8');
  return { jsonPath, imagesDir, spineVersion: spineHeaderVer };
}

function writeGodotScene({ godotDir, charName, trimmedW, trimmedH, layersMeta }) {
  ensureDir(godotDir);
  const imagesDir = ensureDir(path.join(godotDir, 'images'));

  // Godot 2D convention: root Node2D strictly at character feet (bottom-center), Y goes DOWN
  const { originX, originY } = computeCharacterOrigin(layersMeta, trimmedW, trimmedH);

  const extLines = [];
  const nodeLines = [`[node name="${charName}" type="Node2D"]`, ''];

  for (let i = 0; i < layersMeta.length; i++) {
    const layer = layersMeta[i];
    const imgFile = `${layer.cleanName}.png`;
    fs.copyFileSync(layer.partPngPath, path.join(imagesDir, imgFile));
    const resId = `${i + 1}_${layer.cleanName}`;
    extLines.push(`[ext_resource type="Texture2D" path="images/${imgFile}" id="${resId}"]`);

    const cx = (layer.trimLeft + layer.trimRight) / 2;
    const cy = (layer.trimTop + layer.trimBottom) / 2;
    const gx = round2(cx - originX);
    const gy = round2(cy - originY);

    nodeLines.push(`[node name="${layer.cleanName}" type="Sprite2D" parent="."]`);
    nodeLines.push(`z_index = ${i}`);
    nodeLines.push(`position = Vector2(${gx}, ${gy})`);
    nodeLines.push(`texture = ExtResource("${resId}")`);
    nodeLines.push('');
  }

  const loadSteps = layersMeta.length + 1;
  const tscn = [
    `[gd_scene load_steps=${loadSteps} format=3]`,
    '',
    ...extLines,
    '',
    ...nodeLines,
  ].join('\n');

  const tscnPath = path.join(godotDir, `${charName}.tscn`);
  fs.writeFileSync(tscnPath, tscn, 'utf8');
  return { tscnPath, imagesDir };
}

function splitSymmetricLayerLR(decodedItem) {
  const { width, height, data } = decodedItem.imageData;
  const total = width * height;
  const labels = new Int32Array(total);
  const comps = []; // { id, area, sumX, minX, minY, maxX, maxY }
  const queue = new Int32Array(total);
  let nextId = 1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (labels[idx] !== 0 || data[idx * 4 + 3] <= 20) continue;
      const id = nextId++;
      let head = 0, tail = 0;
      queue[tail++] = idx;
      labels[idx] = id;
      let area = 0, sumX = 0, minX = x, maxX = x, minY = y, maxY = y;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        area++;
        sumX += cx;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          const rowOff = ny * width;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const nIdx = rowOff + nx;
            if (labels[nIdx] === 0 && data[nIdx * 4 + 3] > 20) {
              labels[nIdx] = id;
              queue[tail++] = nIdx;
            }
          }
        }
      }
      comps.push({ id, area, cx: sumX / area, minX, minY, maxX, maxY });
    }
  }

  const big = comps.filter((c) => c.area >= 120).sort((a, b) => b.area - a.area);
  if (big.length < 2) return null;
  if (big[1].area < big[0].area * 0.25) return null;
  if (Math.abs(big[0].cx - big[1].cx) < width * 0.18) return null;

  // Viewer left = character right (-r), viewer right = character left (-l), matching SeeThrough convention
  const [compR, compL] = big[0].cx < big[1].cx ? [big[0], big[1]] : [big[1], big[0]];
  const sideById = new Map();
  for (const c of comps) {
    sideById.set(c.id, Math.abs(c.cx - compR.cx) <= Math.abs(c.cx - compL.cx) ? 'r' : 'l');
  }

  const results = [];
  for (const side of ['r', 'l']) {
    let bx1 = width, by1 = height, bx2 = -1, by2 = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const cid = labels[idx];
        if (cid !== 0 && sideById.get(cid) === side) {
          if (x < bx1) bx1 = x;
          if (x > bx2) bx2 = x;
          if (y < by1) by1 = y;
          if (y > by2) by2 = y;
        }
      }
    }
    if (bx2 < bx1 || by2 < by1) continue;
    // Include 1px anti-aliased fringe around mask
    bx1 = Math.max(0, bx1 - 1);
    by1 = Math.max(0, by1 - 1);
    bx2 = Math.min(width - 1, bx2 + 1);
    by2 = Math.min(height - 1, by2 + 1);
    const cw = bx2 - bx1 + 1;
    const ch = by2 - by1 + 1;
    const subRgba = new Uint8ClampedArray(cw * ch * 4);
    const midX = (compR.cx + compL.cx) / 2;

    for (let sy = 0; sy < ch; sy++) {
      const oy = by1 + sy;
      for (let sx = 0; sx < cw; sx++) {
        const ox = bx1 + sx;
        const oIdx = oy * width + ox;
        const cid = labels[oIdx];
        const belongs =
          (cid !== 0 && sideById.get(cid) === side) ||
          (cid === 0 && data[oIdx * 4 + 3] > 0 && (side === 'r' ? ox <= midX : ox > midX));
        if (!belongs) continue;
        const srcOff = oIdx * 4;
        const dstOff = (sy * cw + sx) * 4;
        subRgba[dstOff] = data[srcOff];
        subRgba[dstOff + 1] = data[srcOff + 1];
        subRgba[dstOff + 2] = data[srcOff + 2];
        subRgba[dstOff + 3] = data[srcOff + 3];
      }
    }

    results.push({
      ...decodedItem,
      rawName: `${decodedItem.rawName}-${side}`,
      cleanName: `${decodedItem.cleanName}-${side}`,
      srcPng: null, // synthesized buffer, must encode PNG directly
      origLeft: decodedItem.origLeft + bx1,
      origTop: decodedItem.origTop + by1,
      origRight: decodedItem.origLeft + bx1 + cw,
      origBottom: decodedItem.origTop + by1 + ch,
      width: cw,
      height: ch,
      imageData: { width: cw, height: ch, data: subRgba },
    });
  }
  return results.length === 2 ? results : null;
}

function packageSeeThroughOutput({
  infoJsonPath,
  outDir,
  charName = 'character',
  trimCanvas = true,
  trimMargin = 24,
  splitSymmetric = true,
  skipLayers = [],
  includeDepthPsd = false,
  includeGodot = false,
  spineVersion = '3.8',
  extraMeta = {},
}) {
  const absInfo = path.resolve(infoJsonPath);
  if (!fs.existsSync(absInfo)) throw new Error(`找不到 layers.json: ${absInfo}`);
  const info = JSON.parse(fs.readFileSync(absInfo, 'utf8'));
  const srcDir = path.dirname(absInfo);
  const rawLayers = info.layers || [];
  if (rawLayers.length === 0) throw new Error(`layers.json 中无任何图层: ${absInfo}`);

  const absOut = ensureDir(path.resolve(outDir));
  const partsDir = ensureDir(path.join(absOut, 'parts'));

  // 1. Decode all valid RGBA layers and compute union bounding box
  const decoded = [];
  const usedNames = new Map();
  let minX = info.width, minY = info.height, maxX = 0, maxY = 0;

  for (const item of rawLayers) {
    const srcPng = path.join(srcDir, item.filename);
    if (!fs.existsSync(srcPng)) continue;
    const img = decodePngToRgba(srcPng);
    if (img.width <= 0 || img.height <= 0) continue;

    // Deduplicate clean name if ever duplicated
    const baseClean = sanitizePartName(item.name);
    const count = usedNames.get(baseClean) || 0;
    usedNames.set(baseClean, count + 1);
    const cleanName = count === 0 ? baseClean : `${baseClean}_${count + 1}`;

    const left = Number(item.left);
    const top = Number(item.top);
    const right = left + img.width;
    const bottom = top + img.height;

    if (left < minX) minX = left;
    if (top < minY) minY = top;
    if (right > maxX) maxX = right;
    if (bottom > maxY) maxY = bottom;

    decoded.push({
      rawName: item.name,
      cleanName,
      srcPng,
      depthPng: item.depth_filename ? path.join(srcDir, item.depth_filename) : null,
      depthMedian: item.depth_median,
      origLeft: left,
      origTop: top,
      origRight: right,
      origBottom: bottom,
      width: img.width,
      height: img.height,
      imageData: img,
    });
  }

  if (decoded.length === 0) throw new Error('未能解码任何有效图层 PNG');

  // 1b. Optional connected-component L/R auto-split for footwear / legwear / wings (Spine rigging boost!)
  const skipSet = new Set((skipLayers || []).map((s) => sanitizePartName(s)).filter(Boolean));
  const SYMMETRIC_SPLIT_TAGS = new Set(['footwear', 'legwear', 'wings']);
  const finalDecoded = [];
  const autoSplitNotes = [];
  for (const d of decoded) {
    if (skipSet.has(d.cleanName)) continue;
    if (splitSymmetric && SYMMETRIC_SPLIT_TAGS.has(d.cleanName)) {
      const pair = splitSymmetricLayerLR(d);
      if (pair) {
        for (const sub of pair) {
          if (!skipSet.has(sub.cleanName)) finalDecoded.push(sub);
        }
        autoSplitNotes.push(`自动将 ${d.cleanName} 拆分为 ${pair[0].cleanName} + ${pair[1].cleanName}`);
        continue;
      }
    }
    finalDecoded.push(d);
  }
  if (finalDecoded.length === 0) throw new Error('过滤后无剩余有效图层');

  // 2. Determine final canvas coordinates (trimmed tight around character or full square)
  let cropX0 = 0, cropY0 = 0, canvasW = info.width, canvasH = info.height;
  if (trimCanvas && maxX > minX && maxY > minY) {
    cropX0 = Math.max(0, minX - trimMargin);
    cropY0 = Math.max(0, minY - trimMargin);
    const cropX1 = Math.min(info.width, maxX + trimMargin);
    const cropY1 = Math.min(info.height, maxY + trimMargin);
    canvasW = cropX1 - cropX0;
    canvasH = cropY1 - cropY0;
  }

  // 3. Composite preview + copy/write Z-ordered parts + assemble PSD layers
  const compositeData = new Uint8ClampedArray(canvasW * canvasH * 4);
  const psdChildren = [];
  const layersMeta = [];

  for (let z = 0; z < finalDecoded.length; z++) {
    const d = finalDecoded[z];
    const trimLeft = d.origLeft - cropX0;
    const trimTop = d.origTop - cropY0;
    const trimRight = trimLeft + d.width;
    const trimBottom = trimTop + d.height;

    const partFilename = `${String(z + 1).padStart(2, '0')}_${d.cleanName}.png`;
    const partPngPath = path.join(partsDir, partFilename);
    if (d.srcPng && fs.existsSync(d.srcPng)) {
      fs.copyFileSync(d.srcPng, partPngPath);
    } else {
      fs.writeFileSync(partPngPath, encodeRgbaPng(d.width, d.height, d.imageData.data));
    }

    alphaCompositeOver(compositeData, canvasW, canvasH, d.imageData.data, d.width, d.height, trimLeft, trimTop);

    psdChildren.push({
      name: d.cleanName,
      left: trimLeft,
      top: trimTop,
      right: trimRight,
      bottom: trimBottom,
      blendMode: 'normal',
      opacity: 1,
      imageData: d.imageData,
    });

    layersMeta.push({
      zIndex: z,
      rawName: d.rawName,
      cleanName: d.cleanName,
      partFile: `parts/${partFilename}`,
      partPngPath,
      width: d.width,
      height: d.height,
      trimLeft,
      trimTop,
      trimRight,
      trimBottom,
      depthMedian: round2(d.depthMedian ?? 1),
    });
  }

  // 4. Write composite preview PNG
  const compositePath = path.join(absOut, 'preview_composite.png');
  fs.writeFileSync(compositePath, encodeRgbaPng(canvasW, canvasH, compositeData));

  // 5. Write standard layered PSD via ag-psd
  const agPsd = loadAgPsd();
  const psdBuf = agPsd.writePsd({
    width: canvasW,
    height: canvasH,
    imageData: { width: canvasW, height: canvasH, data: compositeData },
    children: psdChildren,
  });
  const psdPath = path.join(absOut, `${charName}.psd`);
  fs.writeFileSync(psdPath, Buffer.from(psdBuf));

  // Optional Depth PSD
  let depthPsdPath = null;
  if (includeDepthPsd) {
    const depthComp = new Uint8ClampedArray(canvasW * canvasH * 4);
    const depthChildren = [];
    for (let z = 0; z < decoded.length; z++) {
      const d = decoded[z];
      if (!d.depthPng || !fs.existsSync(d.depthPng)) continue;
      const dImg = decodePngToRgba(d.depthPng);
      const trimLeft = d.origLeft - cropX0;
      const trimTop = d.origTop - cropY0;
      alphaCompositeOver(depthComp, canvasW, canvasH, dImg.data, dImg.width, dImg.height, trimLeft, trimTop);
      depthChildren.push({
        name: `${d.cleanName}_depth`,
        left: trimLeft,
        top: trimTop,
        right: trimLeft + dImg.width,
        bottom: trimTop + dImg.height,
        blendMode: 'normal',
        opacity: 1,
        imageData: dImg,
      });
    }
    if (depthChildren.length > 0) {
      const dBuf = agPsd.writePsd({
        width: canvasW,
        height: canvasH,
        imageData: { width: canvasW, height: canvasH, data: depthComp },
        children: depthChildren,
      });
      depthPsdPath = path.join(absOut, `${charName}_depth.psd`);
      fs.writeFileSync(depthPsdPath, Buffer.from(dBuf));
    }
  }

  // 6. Write Spine direct import package (3.8.75 default, or 4.2.0 via --spine-version 4.2)
  const spineOut = writeSpineProject({
    spineDir: path.join(absOut, 'spine'),
    charName,
    trimmedW: canvasW,
    trimmedH: canvasH,
    layersMeta,
    spineVersion,
  });

  // 7. Optional Godot 4 .tscn layered scene package
  let godotOut = null;
  if (includeGodot) {
    godotOut = writeGodotScene({
      godotDir: path.join(absOut, 'godot'),
      charName,
      trimmedW: canvasW,
      trimmedH: canvasH,
      layersMeta,
    });
  }

  // 8. Build exploded-view QA sheet PNG
  const qaSheetPath = path.join(absOut, 'qa_sheet.png');
  buildQaSheet(compositePath, layersMeta, qaSheetPath);

  // 8b. Automatic QA heuristics (e.g. oversized nose bleed layer)
  const qaWarnings = [];
  const faceLayer = layersMeta.find((l) => l.cleanName === 'face');
  const noseLayer = layersMeta.find((l) => l.cleanName === 'nose');
  if (faceLayer && noseLayer) {
    const ratio = (noseLayer.width * noseLayer.height) / Math.max(1, faceLayer.width * faceLayer.height);
    if (ratio >= 0.55) {
      qaWarnings.push(
        `nose 图层面积占 face 的 ${Math.round(ratio * 100)}%，疑似浅色鼻子回填泛溢；在 Spine/PS 中可直接隐藏或删除 nose 层`,
      );
    }
  }

  // 9. Write manifest.json
  const manifest = {
    tool: 'anime-part-splitter',
    charName,
    createdAt: new Date().toISOString(),
    sourceInfoJson: absInfo,
    canvas: {
      width: canvasW,
      height: canvasH,
      trimmed: trimCanvas,
      origSquareResolution: info.width,
      cropOffset: [cropX0, cropY0],
    },
    outputs: {
      psd: psdPath,
      depthPsd: depthPsdPath,
      compositePreview: compositePath,
      qaSheet: qaSheetPath,
      spineJson: spineOut.jsonPath,
      spineVersion: spineOut.spineVersion,
      spineImagesDir: spineOut.imagesDir,
      godotTscn: godotOut ? godotOut.tscnPath : null,
      partsDir,
    },
    layerCount: layersMeta.length,
    autoSplitNotes,
    qaWarnings,
    layers: layersMeta.map(({ partPngPath, ...rest }) => rest),
    ...extraMeta,
  };

  const manifestPath = path.join(absOut, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

// ---------------- CLI Parsing & Commands ----------------

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const k = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[k] = true;
      } else {
        flags[k] = next;
        i++;
      }
    }
  }
  return { cmd, flags };
}

function scanLocalSeeThroughModels() {
  const found = [];
  if (!fs.existsSync(SEETHROUGH_MODELS_DIR)) return found;
  const walk = (dir, rel = '', depth = 0) => {
    if (depth > 2) return;
    if (fs.existsSync(path.join(dir, 'model_index.json'))) {
      found.push(rel || '.');
      return;
    }
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) walk(path.join(dir, ent.name), rel ? `${rel}/${ent.name}` : ent.name, depth + 1);
    }
  };
  walk(SEETHROUGH_MODELS_DIR);
  return found;
}

async function cmdProbe() {
  const models = scanLocalSeeThroughModels();
  const agPsdOk = fs.existsSync(AG_PSD_BUNDLE);
  let comfy = { online: false };
  let nodesRegistered = [];

  try {
    const stats = await comfyJson('/system_stats', { timeoutMs: 4000 });
    comfy = {
      online: true,
      version: stats.system?.comfyui_version,
      device: stats.devices?.[0]?.name,
      vramTotalGB: stats.devices?.[0]?.vram_total ? round2(stats.devices[0].vram_total / 1073741824) : null,
      vramFreeGB: stats.devices?.[0]?.vram_free ? round2(stats.devices[0].vram_free / 1073741824) : null,
    };
    const obj = await comfyJson('/object_info/SeeThrough_LoadLayerDiffModel', { timeoutMs: 6000 }).catch(() => null);
    if (obj && obj.SeeThrough_LoadLayerDiffModel) {
      nodesRegistered = [
        'SeeThrough_LoadLayerDiffModel',
        'SeeThrough_LoadDepthModel',
        'SeeThrough_GenerateLayers',
        'SeeThrough_GenerateDepth',
        'SeeThrough_PostProcess',
        'SeeThrough_SavePSD',
      ];
    }
  } catch { /* offline */ }

  console.log(
    JSON.stringify(
      {
        ok: comfy.online && nodesRegistered.length > 0 && models.length >= 2 && agPsdOk,
        comfy,
        nodesRegistered,
        localModels: models,
        agPsdBundleReady: agPsdOk,
        modelsDir: SEETHROUGH_MODELS_DIR,
      },
      null,
      2,
    ),
  );
}

async function cmdSplit(flags) {
  const imagePath = flags.image;
  if (!imagePath) throw new Error('必须提供 --image <角色图片路径>');
  const absImg = path.resolve(imagePath);
  if (!fs.existsSync(absImg)) throw new Error(`找不到输入图片: ${absImg}`);

  const baseName = sanitizePartName(flags.name || path.basename(absImg, path.extname(absImg)));
  const outDir = path.resolve(flags.out || path.join(path.dirname(absImg), `${baseName}_parts`));

  const quantMode = flags.quant || 'nf4';
  const resolution = Number(flags.resolution || 1024);
  const resolutionDepth = flags['depth-res'] !== undefined ? Number(flags['depth-res']) : 720;
  const steps = Number(flags.steps || 30);
  const seed = flags.seed !== undefined ? Number(flags.seed) : 42;
  const groupOffload = flags['group-offload'] === true || flags['group-offload'] === 'true';
  const tblrSplit = !flags['no-lr-split'];
  const useLama = Boolean(flags['use-lama']);
  const trimCanvas = !flags['no-trim'];
  const splitSymmetric = !flags['no-split-legs'];
  const skipLayers = flags['skip-layers'] ? String(flags['skip-layers']).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const includeDepthPsd = Boolean(flags['depth-psd']);
  const includeGodot = Boolean(flags.godot);
  const spineVersion = String(flags['spine-version'] || '3.8');
  const keepVram = Boolean(flags['keep-vram']);

  await ensureComfyOnline();
  // Release any previously cached heavy models before SeeThrough runs on 8 GB VRAM
  if (!flags['no-pre-free']) {
    await freeComfyVram();
  }

  const uploaded = await uploadImageToComfy(absImg, 'seethrough_work');
  const runPrefix = `st_${baseName}_${Date.now().toString(36)}`;
  const graph = buildSeeThroughGraph({
    imageInputName: uploaded,
    quantMode,
    layerdiffModel: flags['layerdiff-model'] || null,
    depthModel: flags['depth-model'] || null,
    resolution,
    resolutionDepth,
    steps,
    seed,
    groupOffload,
    cacheTagEmbeds: true,
    tblrSplit,
    useLama,
    prefix: runPrefix,
  });

  console.error(
    `[anime-part-splitter] Running SeeThrough (${quantMode}, res=${resolution}, depthRes=${resolutionDepth}, steps=${steps}, groupOffload=${groupOffload}) on ${path.basename(absImg)}...`,
  );

  const runRes = await runComfyPrompt(graph, { timeoutSec: Number(flags.timeout || 900) });

  if (!keepVram) {
    await freeComfyVram();
  }

  // Locate the generated *_layers.json file matching runPrefix
  const infoFiles = fs
    .readdirSync(COMFY_OUTPUT)
    .filter((f) => f.startsWith(`${runPrefix}_`) && f.endsWith('_layers.json'))
    .map((f) => ({ name: f, mtime: fs.statSync(path.join(COMFY_OUTPUT, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  if (infoFiles.length === 0) {
    // Fallback to seethrough_psd_info.log
    const logPath = path.join(COMFY_OUTPUT, 'seethrough_psd_info.log');
    if (fs.existsSync(logPath)) {
      const logged = fs.readFileSync(logPath, 'utf8').trim();
      if (logged && fs.existsSync(path.join(COMFY_OUTPUT, logged))) {
        infoFiles.push({ name: logged, mtime: Date.now() });
      }
    }
  }
  if (infoFiles.length === 0) {
    throw new Error(`未在 ${COMFY_OUTPUT} 找到 SeeThrough 生成的 *_layers.json（prefix=${runPrefix}）`);
  }

  const infoJsonPath = path.join(COMFY_OUTPUT, infoFiles[0].name);
  const manifest = packageSeeThroughOutput({
    infoJsonPath,
    outDir,
    charName: baseName,
    trimCanvas,
    splitSymmetric,
    skipLayers,
    includeDepthPsd,
    includeGodot,
    spineVersion,
    extraMeta: {
      sourceImage: absImg,
      comfyPromptId: runRes.promptId,
      elapsedSec: runRes.elapsedSec,
      params: { quantMode, resolution, resolutionDepth, steps, seed, groupOffload, tblrSplit },
    },
  });

  console.log(JSON.stringify({ ok: true, ...manifest }, null, 2));
}

async function cmdRepack(flags) {
  const infoJsonPath = flags.info;
  if (!infoJsonPath) throw new Error('必须提供 --info <*_layers.json 路径>');
  const outDir = flags.out || path.join(path.dirname(path.resolve(infoJsonPath)), 'repacked_parts');
  const charName = sanitizePartName(flags.name || 'character');
  const skipLayers = flags['skip-layers'] ? String(flags['skip-layers']).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const manifest = packageSeeThroughOutput({
    infoJsonPath,
    outDir,
    charName,
    trimCanvas: !flags['no-trim'],
    splitSymmetric: !flags['no-split-legs'],
    skipLayers,
    includeDepthPsd: Boolean(flags['depth-psd']),
    includeGodot: Boolean(flags.godot),
    spineVersion: String(flags['spine-version'] || '3.8'),
  });
  console.log(JSON.stringify({ ok: true, ...manifest }, null, 2));
}

async function cmdInspect(flags) {
  const outDir = path.resolve(flags.out || '.');
  const mp = path.join(outDir, 'manifest.json');
  if (!fs.existsSync(mp)) throw new Error(`找不到 manifest.json: ${mp}`);
  const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
  console.log(JSON.stringify(m, null, 2));
}

function printUsage() {
  console.log(`anime-part-splitter (split.cmd)
用法:
  split.cmd probe
  split.cmd split --image <图路径> --out <输出目录> [--name 角色名] [--spine-version 3.8|4.2] [--resolution 1024] [--depth-res 720] [--steps 30] [--seed 42] [--quant nf4|none] [--group-offload] [--godot] [--depth-psd] [--no-lr-split] [--no-trim] [--keep-vram]
  split.cmd repack --info <ComfyUI/output/*_layers.json> --out <输出目录> [--name 角色名] [--spine-version 3.8|4.2] [--godot] [--depth-psd]
  split.cmd inspect --out <输出目录>`);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printUsage();
    return;
  }
  if (cmd === 'probe') return cmdProbe();
  if (cmd === 'split') return cmdSplit(flags);
  if (cmd === 'repack') return cmdRepack(flags);
  if (cmd === 'inspect') return cmdInspect(flags);
  throw new Error(`未知子命令: ${cmd}`);
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message}`);
  process.exit(1);
});
