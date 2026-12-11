#!/usr/bin/env node
/**
 * image-qa-repair (repair.mjs)
 *
 * 零第三方依赖的本地生图审查与精准局部修复引擎（面向 RTX 5060 8 GB + ComfyUI G313 v0.47+）：
 * - grid    : 叠加 0–1000 归一化坐标标尺网格，辅助多模态智能体 ±1% 精准定位崩坏区域
 * - zoom    : 局部高倍裁切放大，便于对细小手指/瞳孔/文字做像素级复查
 * - mask    : 支持三模精准遮罩：
 *             (1) --boxes "x1,y1,x2,y2;..." 纯 Node 零显存生成椭圆/矩形羽化遮罩
 *             (2) --segment "左手" 调用 WeVisOne-VL-2B 语义自动分割遮罩
 *             (3) 混合模式 --segment + --boxes (--mask-op intersect|union) 语义轮廓交集锁定单一崩坏部位
 *             始终输出半透明红膜预览图供智能体二次确认
 * - fix     : 五大本地实机验证修复引擎：
 *             - anypaint     (默认首选：Krea2 AnyPaint + GH_MaskCropV2 高分局部裁切 + GH_CropRestore 色温还原无痕回贴)
 *             - qwen_inpaint (Qwen-Image 2.1 + 8step + 无位移一致性 LoRA + InpaintCropImproved/Stitch，文字/语义精修强项)
 *             - krea_edit    (Krea2 Identity Edit V2 aligned 全局结构/透视/解剖修复；传遮罩时仅融合局部，外围100%锁定)
 *             - watermark    (Qwen-Image 2.1 专用水印/Logo/角落乱码一键消除)
 *             - outpaint     (Qwen-Image 2.1 边缘扩图，补全画幅边沿被裁切的人物头脚/肢体)
 *             自动输出修复前后全图 + 局部高倍放大对比拼图 (*_compare.png) 及外部像素保真 SSIM 指标
 * - compare : 独立生成两张图的双栏+局部放大对比图与 SSIM 指标
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';

const COMFY_URL = process.env.COMFY_URL || 'http://127.0.0.1:8188';
const COMFY_ROOT = 'D:\\videoout\\ComfyUI_windows_portable-G313\\ComfyUI';
const COMFY_OUTPUT = path.join(COMFY_ROOT, 'output');
const WORK_ROOT = 'D:\\videoout\\image_qa_repair\\work';

const FFMPEG_CANDIDATES = [
  process.env.FFMPEG,
  'C:\\ffmpeg\\ffmpeg.exe',
  'ffmpeg',
  'D:\\videoout\\ComfyUI_windows_portable-G313\\ffmpeg-8.0.1-full_build\\bin\\ffmpeg.exe',
].filter(Boolean);

const MODELS = {
  wevisone_clip: 'wevisone_vl_2b_int8_convrot.safetensors',
  krea2_sfw: 'Krea2\\Krea2-Kroma-fineTurboBf16And_v10_int8_convrot-★★★真实高清.safetensors',
  krea2_artistic: 'Krea2\\Krea2-大师pornmasterKrea2_v4_int8_convrot.safetensors',
  krea2_clip: 'qwen3vl_4b_fp8_scaled.safetensors',
  krea2_vae: 'qwen_image_vae.safetensors',
  krea2_anypaint: 'Krea2-功能\\krea2_anypaint_rank32.safetensors',
  krea2_edit_general: 'Krea2-编辑\\krea2_general_edit_v2_r128.safetensors',
  krea2_edit_identity: 'Krea2-编辑\\krea2_identity_edit_v2_r128.safetensors',
  qwen21_unet: 'Qwen\\qwen_image_2.1_int8_convrot.safetensors',
  qwen21_clip: 'qwen3vl_8b_int8_convrot.safetensors',
  qwen21_vae: 'qwen_image_2.1_vae_bf16.safetensors',
  qwen21_8step: 'Qwen-功能2.1\\p_qwen_image_2.1_8step_v0.1.safetensors',
  qwen21_consistency: 'Qwen-功能2.1\\Qwen21-无位移一致性consistency.safetensors',
  qwen21_nsw_edit: 'Qwen-功能2.1\\Qwen-Image-2.1 NSW Image Edit.safetensors',
  qwen21_watermark: 'Qwen-功能2.1\\Qwen21-水印移除watermark_remover_v2.safetensors',
  qwen21_outpaint: 'Qwen-功能2.1\\Qwen21-图像扩展qwen-image-2.1-outpaint-v2.safetensors',
};

const QWEN_DEFAULT_NEG =
  'artifacts, gpt-image, washed-out colors, low quality, low resolution, blurry, deformed hands, extra fingers, fused fingers, missing fingers, bad anatomy, crooked eyes, distorted face, watermark, logo, garbled text';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

let cachedFfmpegBin = null;
function resolveFfmpegBin() {
  if (cachedFfmpegBin) return cachedFfmpegBin;
  for (const cand of FFMPEG_CANDIDATES) {
    try {
      const r = spawnSync(cand, ['-hide_banner', '-version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      if (r.status === 0 && /ffmpeg version/i.test((r.stdout || '') + (r.stderr || ''))) {
        cachedFfmpegBin = cand;
        return cand;
      }
    } catch {
      /* try next */
    }
  }
  throw new Error(`未找到可用的 ffmpeg 可执行文件（已尝试：${FFMPEG_CANDIDATES.join(', ')}）`);
}

function runFfmpeg(args, label = 'ffmpeg') {
  const bin = resolveFfmpegBin();
  const res = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (res.status !== 0) {
    throw new Error(`${label} failed (code ${res.status}): ${(res.stderr || res.stdout || '').slice(-600)}`);
  }
  return { stdout: res.stdout || '', stderr: res.stderr || '' };
}

function probeImage(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) throw new Error(`找不到图像文件：${abs}`);
  const bin = resolveFfmpegBin();
  const res = spawnSync(bin, ['-hide_banner', '-i', abs], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  const txt = (res.stderr || '') + '\n' + (res.stdout || '');
  const m = txt.match(/Video:.*?,\s*(\d{2,5})x(\d{2,5})/);
  if (!m) throw new Error(`无法解析图像尺寸：${abs}`);
  return { width: Number(m[1]), height: Number(m[2]), path: abs };
}

function findWindowsFontEscaped() {
  const candidates = [
    'C:/Windows/Fonts/arialbd.ttf',
    'C:/Windows/Fonts/arial.ttf',
    'C:/Windows/Fonts/consolab.ttf',
    'C:/Windows/Fonts/segoeui.ttf',
  ];
  for (const f of candidates) {
    if (fs.existsSync(f)) return f.replace(':', '\\:');
  }
  return '';
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function parseBoxes(boxStr) {
  if (!boxStr) return [];
  return String(boxStr)
    .split(/[;|]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((chunk) => {
      const parts = chunk.split(/[,\s]+/).map(Number);
      if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
        throw new Error(`无效的框坐标 "${chunk}"，格式应为 x1,y1,x2,y2 (0-1000 归一化坐标)`);
      }
      const x1 = clamp(Math.min(parts[0], parts[2]), 0, 1000);
      const y1 = clamp(Math.min(parts[1], parts[3]), 0, 1000);
      const x2 = clamp(Math.max(parts[0], parts[2]), 0, 1000);
      const y2 = clamp(Math.max(parts[1], parts[3]), 0, 1000);
      if (x2 - x1 < 4 || y2 - y1 < 4) {
        throw new Error(`框尺寸过小 "${chunk}"，请至少保留 4 个归一化单位`);
      }
      return { x1, y1, x2, y2 };
    });
}

function unionBoxes(boxes) {
  if (!boxes.length) return null;
  return {
    x1: Math.min(...boxes.map((b) => b.x1)),
    y1: Math.min(...boxes.map((b) => b.y1)),
    x2: Math.max(...boxes.map((b) => b.x2)),
    y2: Math.max(...boxes.map((b) => b.y2)),
  };
}

// ---------------- Pure-Node PNG Encoder (Zero-Dep Mask Synth) ----------------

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

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tBuf, data])), 0);
  return Buffer.concat([len, tBuf, data, crcBuf]);
}

function writeGrayscalePng(outPath, width, height, gray) {
  // Write standard 24-bit RGB PNG (colorType=2) so ComfyUI v0.47 PyAV LoadImage preserves exact 0/255 full-range values
  ensureDir(path.dirname(path.resolve(outPath)));
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB24
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const dstRow = y * stride;
    raw[dstRow] = 0; // filter None
    const srcRow = y * width;
    for (let x = 0; x < width; x++) {
      const v = gray[srcRow + x];
      const o = dstRow + 1 + x * 3;
      raw[o] = v;
      raw[o + 1] = v;
      raw[o + 2] = v;
    }
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))]);
  fs.writeFileSync(outPath, png);
}

function synthesizeMaskPng(outPath, width, height, boxes, { shape = 'ellipse', featherRatio = 0.08 } = {}) {
  const buf = new Uint8Array(width * height);
  for (const b of boxes) {
    const px1 = (b.x1 / 1000) * width;
    const py1 = (b.y1 / 1000) * height;
    const px2 = (b.x2 / 1000) * width;
    const py2 = (b.y2 / 1000) * height;
    const cx = (px1 + px2) * 0.5;
    const cy = (py1 + py2) * 0.5;
    const rx = Math.max(2, (px2 - px1) * 0.5);
    const ry = Math.max(2, (py2 - py1) * 0.5);
    const featherPx = Math.max(2, Math.min(24, Math.min(rx, ry) * featherRatio * 2));

    const yStart = Math.max(0, Math.floor(py1 - featherPx - 2));
    const yEnd = Math.min(height - 1, Math.ceil(py2 + featherPx + 2));
    const xStart = Math.max(0, Math.floor(px1 - featherPx - 2));
    const xEnd = Math.min(width - 1, Math.ceil(px2 + featherPx + 2));

    for (let y = yStart; y <= yEnd; y++) {
      const rowOff = y * width;
      for (let x = xStart; x <= xEnd; x++) {
        let alpha = 0;
        if (shape === 'rect') {
          const dx = Math.max(px1 - x, 0, x - px2);
          const dy = Math.max(py1 - y, 0, y - py2);
          const dist = Math.hypot(dx, dy);
          if (dist === 0) alpha = 1;
          else if (dist < featherPx) alpha = Math.cos((dist / featherPx) * (Math.PI * 0.5));
        } else {
          // Smooth organic ellipse
          const nx = (x - cx) / rx;
          const ny = (y - cy) / ry;
          const r = Math.hypot(nx, ny);
          const inner = Math.max(0.75, 1 - featherRatio);
          const outer = 1 + featherRatio;
          if (r <= inner) alpha = 1;
          else if (r < outer) {
            const t = (r - inner) / (outer - inner);
            alpha = 0.5 * (1 + Math.cos(t * Math.PI));
          }
        }
        if (alpha > 0) {
          const val = Math.round(clamp(alpha, 0, 1) * 255);
          if (val > buf[rowOff + x]) buf[rowOff + x] = val;
        }
      }
    }
  }
  writeGrayscalePng(outPath, width, height, buf);
  let whiteCount = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] >= 128) whiteCount++;
  return { coveragePct: Number(((whiteCount / buf.length) * 100).toFixed(2)) };
}

// ---------------- Visual Inspection & QA Helpers ----------------

function renderCoordinateGrid(imagePath, outPath) {
  const info = probeImage(imagePath);
  ensureDir(path.dirname(path.resolve(outPath)));
  const fontEsc = findWindowsFontEscaped();
  const fontPart = fontEsc ? `fontfile='${fontEsc}':` : '';
  const stepX = Math.max(16, Math.round(info.width / 10));
  const stepY = Math.max(16, Math.round(info.height / 10));
  const fontSize = Math.max(14, Math.min(28, Math.round(Math.min(info.width, info.height) / 36)));

  const filters = [
    `drawgrid=width=${stepX}:height=${stepY}:thickness=1:color=cyan@0.55`,
    `drawgrid=width=${stepX * 5}:height=${stepY * 5}:thickness=2:color=yellow@0.75`,
  ];

  for (let i = 1; i <= 9; i++) {
    const label = String(i * 100);
    const xPos = Math.round((i / 10) * info.width) - Math.round(fontSize * 0.85);
    const yPos = Math.round((i / 10) * info.height) - Math.round(fontSize * 0.55);
    // Top X labels
    filters.push(
      `drawtext=${fontPart}text='${label}':x=${Math.max(4, xPos)}:y=6:fontsize=${fontSize}:fontcolor=yellow:box=1:boxcolor=black@0.7:boxborderw=3`,
    );
    // Bottom X labels
    filters.push(
      `drawtext=${fontPart}text='${label}':x=${Math.max(4, xPos)}:y=${info.height - fontSize - 10}:fontsize=${fontSize}:fontcolor=yellow:box=1:boxcolor=black@0.7:boxborderw=3`,
    );
    // Left Y labels
    filters.push(
      `drawtext=${fontPart}text='${label}':x=6:y=${Math.max(4, yPos)}:fontsize=${fontSize}:fontcolor=cyan:box=1:boxcolor=black@0.7:boxborderw=3`,
    );
  }

  runFfmpeg(['-y', '-i', info.path, '-vf', filters.join(','), '-frames:v', '1', outPath], 'render_grid');
  return { ...info, gridPath: path.resolve(outPath) };
}

function renderZoomCrop(imagePath, box, outPath, padRatio = 0.25) {
  const info = probeImage(imagePath);
  ensureDir(path.dirname(path.resolve(outPath)));
  const bw = Math.max(8, ((box.x2 - box.x1) / 1000) * info.width);
  const bh = Math.max(8, ((box.y2 - box.y1) / 1000) * info.height);
  const padX = bw * padRatio;
  const padY = bh * padRatio;
  const cx1 = Math.max(0, Math.floor((box.x1 / 1000) * info.width - padX));
  const cy1 = Math.max(0, Math.floor((box.y1 / 1000) * info.height - padY));
  const cx2 = Math.min(info.width, Math.ceil((box.x2 / 1000) * info.width + padX));
  const cy2 = Math.min(info.height, Math.ceil((box.y2 / 1000) * info.height + padY));
  const cw = Math.max(16, cx2 - cx1);
  const ch = Math.max(16, cy2 - cy1);

  const scaleFactor = Math.max(1, 680 / Math.max(cw, ch));
  const outW = Math.round((cw * scaleFactor) / 2) * 2;
  const outH = Math.round((ch * scaleFactor) / 2) * 2;
  const bxRel = Math.round(((box.x1 / 1000) * info.width - cx1) * scaleFactor);
  const byRel = Math.round(((box.y1 / 1000) * info.height - cy1) * scaleFactor);
  const bwRel = Math.round(bw * scaleFactor);
  const bhRel = Math.round(bh * scaleFactor);

  const vf = `crop=${cw}:${ch}:${cx1}:${cy1},scale=${outW}:${outH}:flags=lanczos,drawbox=x=${bxRel}:y=${byRel}:w=${bwRel}:h=${bhRel}:color=yellow@0.85:t=2`;
  runFfmpeg(['-y', '-i', info.path, '-vf', vf, '-frames:v', '1', outPath], 'render_zoom');
  return { ...info, zoomPath: path.resolve(outPath), cropPx: { x: cx1, y: cy1, w: cw, h: ch } };
}

function renderMaskPreview(imagePath, maskPath, outPath) {
  const info = probeImage(imagePath);
  ensureDir(path.dirname(path.resolve(outPath)));
  const fc =
    `[0:v]format=rgba[base];` +
    `color=c=red:s=${info.width}x${info.height},format=rgba[red];` +
    `[1:v]scale=${info.width}:${info.height}:flags=bilinear,format=gray,lut=y='val*0.52'[m];` +
    `[red][m]alphamerge[tint];` +
    `[base][tint]overlay=0:0:shortest=1,format=rgb24[out]`;
  runFfmpeg(['-y', '-i', info.path, '-i', path.resolve(maskPath), '-filter_complex', fc, '-map', '[out]', '-frames:v', '1', outPath], 'mask_preview');
  return path.resolve(outPath);
}

function compositeMasked(origPath, editedPath, maskPath, outPath) {
  const info = probeImage(origPath);
  ensureDir(path.dirname(path.resolve(outPath)));
  const fc =
    `[0:v]format=rgba[orig];` +
    `[1:v]scale=${info.width}:${info.height}:flags=lanczos,format=rgba[ed];` +
    `[2:v]scale=${info.width}:${info.height}:flags=bilinear,format=gray[m];` +
    `[ed][m]alphamerge[patch];` +
    `[orig][patch]overlay=0:0:shortest=1,format=rgb24[out]`;
  runFfmpeg(
    ['-y', '-i', info.path, '-i', path.resolve(editedPath), '-i', path.resolve(maskPath), '-filter_complex', fc, '-map', '[out]', '-frames:v', '1', outPath],
    'composite_masked',
  );
  return path.resolve(outPath);
}

function combineMasks(maskAPath, maskBPath, outPath, op = 'intersect') {
  const info = probeImage(maskAPath);
  ensureDir(path.dirname(path.resolve(outPath)));
  const mode = op === 'union' ? 'lighten' : 'multiply';
  const fc = `[0:v]format=gray[a];[1:v]scale=${info.width}:${info.height}:flags=bilinear,format=gray[b];[a][b]blend=all_mode=${mode}[out]`;
  runFfmpeg(['-y', '-i', info.path, '-i', path.resolve(maskBPath), '-filter_complex', fc, '-map', '[out]', '-frames:v', '1', outPath], 'combine_masks');
  return path.resolve(outPath);
}

function measureMaskCoverage(maskPath) {
  const info = probeImage(maskPath);
  const bin = resolveFfmpegBin();
  const res = spawnSync(bin, ['-hide_banner', '-i', info.path, '-vf', 'signalstats', '-f', 'null', '-'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  // Fallback quick histogram via rawvideo yuv gray bytes
  const raw = spawnSync(bin, ['-hide_banner', '-i', info.path, '-vf', 'scale=256:256:flags=area,format=gray', '-f', 'rawvideo', 'pipe:1'], {
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (raw.status === 0 && raw.stdout && raw.stdout.length > 0) {
    let white = 0;
    for (let i = 0; i < raw.stdout.length; i++) if (raw.stdout[i] >= 128) white++;
    return Number(((white / raw.stdout.length) * 100).toFixed(2));
  }
  return null;
}

function computeSsim(imgA, imgB, maskOutPath = null) {
  const infoA = probeImage(imgA);
  const bin = resolveFfmpegBin();
  let lavfi;
  let args;
  if (maskOutPath) {
    // Black out the repaired mask region on BOTH images so SSIM measures ONLY untouched outside pixels!
    lavfi =
      `[0:v]scale=${infoA.width}:${infoA.height},format=rgb24[a];` +
      `[1:v]scale=${infoA.width}:${infoA.height}:flags=lanczos,format=rgb24[b];` +
      `[2:v]scale=${infoA.width}:${infoA.height}:flags=bilinear,format=gray,lut=y='if(gt(val,15),0,255)'[inv];` +
      `[inv]split=2[m1][m2];` +
      `[a][m1]alphamerge,format=yuv420p[ao];` +
      `[b][m2]alphamerge,format=yuv420p[bo];` +
      `[ao][bo]ssim`;
    args = ['-hide_banner', '-i', infoA.path, '-i', path.resolve(imgB), '-i', path.resolve(maskOutPath), '-lavfi', lavfi, '-f', 'null', '-'];
  } else {
    lavfi = `[0:v]scale=${infoA.width}:${infoA.height},format=yuv420p[a];[1:v]scale=${infoA.width}:${infoA.height}:flags=lanczos,format=yuv420p[b];[a][b]ssim`;
    args = ['-hide_banner', '-i', infoA.path, '-i', path.resolve(imgB), '-lavfi', lavfi, '-f', 'null', '-'];
  }
  const res = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true });
  const txt = (res.stderr || '') + '\n' + (res.stdout || '');
  const m = txt.match(/All:([0-9.]+)/);
  return m ? Number(Number(m[1]).toFixed(4)) : null;
}

function renderCompareCollage(beforePath, afterPath, outPath, focusBox = null) {
  const info = probeImage(beforePath);
  ensureDir(path.dirname(path.resolve(outPath)));
  const fontEsc = findWindowsFontEscaped();
  const fontPart = fontEsc ? `fontfile='${fontEsc}':` : '';

  // Normalize each half panel to width=640
  const panelW = 640;
  const panelH = Math.max(128, Math.round(((info.height / info.width) * panelW) / 2) * 2);

  if (!focusBox) {
    const fc =
      `[0:v]scale=${panelW}:${panelH}:flags=lanczos,drawtext=${fontPart}text='BEFORE':x=14:y=12:fontsize=24:fontcolor=white:box=1:boxcolor=red@0.75:boxborderw=6[a];` +
      `[1:v]scale=${panelW}:${panelH}:flags=lanczos,drawtext=${fontPart}text='AFTER':x=14:y=12:fontsize=24:fontcolor=white:box=1:boxcolor=green@0.75:boxborderw=6[b];` +
      `[a][b]hstack=inputs=2[out]`;
    runFfmpeg(['-y', '-i', info.path, '-i', path.resolve(afterPath), '-filter_complex', fc, '-map', '[out]', '-frames:v', '1', outPath], 'compare_full');
    return path.resolve(outPath);
  }

  // Top row: full BEFORE | AFTER with yellow box highlight
  // Bottom row: zoomed BEFORE | AFTER crop of the repaired defect area!
  const bw = Math.max(8, ((focusBox.x2 - focusBox.x1) / 1000) * info.width);
  const bh = Math.max(8, ((focusBox.y2 - focusBox.y1) / 1000) * info.height);
  const padX = bw * 0.35;
  const padY = bh * 0.35;
  const cx1 = Math.max(0, Math.floor((focusBox.x1 / 1000) * info.width - padX));
  const cy1 = Math.max(0, Math.floor((focusBox.y1 / 1000) * info.height - padY));
  const cx2 = Math.min(info.width, Math.ceil((focusBox.x2 / 1000) * info.width + padX));
  const cy2 = Math.min(info.height, Math.ceil((focusBox.y2 / 1000) * info.height + padY));
  const cw = Math.max(16, cx2 - cx1);
  const ch = Math.max(16, cy2 - cy1);
  const zoomH = Math.max(160, Math.min(640, Math.round(((ch / cw) * panelW) / 2) * 2));

  const rx = Math.round((focusBox.x1 / 1000) * panelW);
  const ry = Math.round((focusBox.y1 / 1000) * panelH);
  const rw = Math.max(8, Math.round(((focusBox.x2 - focusBox.x1) / 1000) * panelW));
  const rh = Math.max(8, Math.round(((focusBox.y2 - focusBox.y1) / 1000) * panelH));

  const fc =
    `[0:v]split=2[a1][a2];` +
    `[1:v]scale=${info.width}:${info.height}:flags=lanczos,split=2[b1][b2];` +
    `[a1]scale=${panelW}:${panelH}:flags=lanczos,drawbox=x=${rx}:y=${ry}:w=${rw}:h=${rh}:color=yellow@0.85:t=2,drawtext=${fontPart}text='BEFORE (Full)':x=14:y=12:fontsize=22:fontcolor=white:box=1:boxcolor=red@0.75:boxborderw=5[ta];` +
    `[b1]scale=${panelW}:${panelH}:flags=lanczos,drawbox=x=${rx}:y=${ry}:w=${rw}:h=${rh}:color=lime@0.85:t=2,drawtext=${fontPart}text='AFTER (Full)':x=14:y=12:fontsize=22:fontcolor=white:box=1:boxcolor=green@0.75:boxborderw=5[tb];` +
    `[ta][tb]hstack=inputs=2[top];` +
    `[a2]crop=${cw}:${ch}:${cx1}:${cy1},scale=${panelW}:${zoomH}:flags=lanczos,drawtext=${fontPart}text='BEFORE (Zoom)':x=14:y=12:fontsize=22:fontcolor=white:box=1:boxcolor=red@0.75:boxborderw=5[ba];` +
    `[b2]crop=${cw}:${ch}:${cx1}:${cy1},scale=${panelW}:${zoomH}:flags=lanczos,drawtext=${fontPart}text='AFTER (Zoom)':x=14:y=12:fontsize=22:fontcolor=white:box=1:boxcolor=green@0.75:boxborderw=5[bb];` +
    `[ba][bb]hstack=inputs=2[bot];` +
    `[top][bot]vstack=inputs=2[out]`;

  runFfmpeg(['-y', '-i', info.path, '-i', path.resolve(afterPath), '-filter_complex', fc, '-map', '[out]', '-frames:v', '1', outPath], 'compare_collage');
  return path.resolve(outPath);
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
  } catch {
    /* non-fatal */
  }
}

async function uploadImageToComfy(localPath, subfolder = 'iqr_work') {
  const abs = path.resolve(localPath);
  if (!fs.existsSync(abs)) throw new Error(`找不到待上传图片：${abs}`);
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
  if (!res.ok) throw new Error(`Upload failed HTTP ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
}

async function waitIdleQueue() {
  for (let i = 0; i < 300; i++) {
    const q = await comfyJson('/queue', { timeoutMs: 5000 });
    if ((q.queue_running || []).length === 0 && (q.queue_pending || []).length === 0) return;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('等待 ComfyUI 队列空闲超时');
}

async function runComfyPrompt(promptObj, { timeoutSec = 300 } = {}) {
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
    await new Promise((r) => setTimeout(r, 1200));
    const hist = await comfyJson(`/history/${pid}`, { timeoutMs: 10_000 });
    const entry = hist[pid];
    if (!entry) continue;
    const statusStr = entry.status?.status_str;
    if (statusStr === 'error') {
      const errMsg = (entry.status?.messages || []).find((m) => m[0] === 'execution_error');
      throw new Error(`ComfyUI 执行失败: ${JSON.stringify(errMsg?.[1]?.exception_message || entry.status)}`);
    }
    if (entry.status?.completed || statusStr === 'success') {
      const files = [];
      for (const [nid, out] of Object.entries(entry.outputs || {})) {
        for (const key of ['images', 'gifs']) {
          if (!Array.isArray(out[key])) continue;
          for (const item of out[key]) {
            if (!item.filename) continue;
            files.push({
              nodeId: nid,
              filename: item.filename,
              subfolder: item.subfolder || '',
              path: path.join(COMFY_OUTPUT, item.subfolder || '', item.filename),
            });
          }
        }
      }
      return { promptId: pid, elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)), files };
    }
  }
  throw new Error(`ComfyUI 执行超时（>${timeoutSec}s），prompt_id=${pid}`);
}

// ---------------- ComfyUI Graph Builders ----------------

function buildWeVisOneMaskGraph({ imageInputName, query, growPct = 4, blurPct = 2, prefix = 'iqr/seg_mask' }) {
  return {
    '1': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.wevisone_clip, type: 'stable_diffusion', device: 'default' } },
    '2': { class_type: 'LoadImage', inputs: { image: imageInputName } },
    '3': {
      class_type: 'WeVisOneDetect',
      inputs: { clip: ['1', 0], image: ['2', 0], task: 'segmentation', query, individual_masks: false, max_length: 4096 },
    },
    '4': {
      class_type: 'GH_MaskGrowthBlur',
      inputs: { '遮罩': ['3', 0], '生长百分比': growPct, '模糊百分比': blurPct, '填充孔洞': true, '圆角模式': true },
    },
    '5': { class_type: 'MaskToImage', inputs: { mask: ['4', 0] } },
    '6': { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: prefix } },
  };
}

function buildAnyPaintRepairGraph({
  imageInputName,
  maskInputName,
  prompt,
  style = 'sfw',
  steps = 8,
  expand = 1.4,
  seed,
  prefix = 'iqr/anypaint',
}) {
  const fullPrompt = prompt
    ? `a complete coherent image, consistent lighting, perspective, and detail. ${prompt}`
    : 'a complete coherent image, consistent lighting, perspective, and detail, clean anatomy, natural texture';

  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: style === 'artistic' ? MODELS.krea2_artistic : MODELS.krea2_sfw, weight_dtype: 'default' } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: MODELS.krea2_anypaint, strength_model: 1.0 } },
    '3': { class_type: 'Krea2AnyPaintModelPatch', inputs: { model: ['2', 0], kv_cache: true } },
    '4': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.krea2_clip, type: 'krea2', device: 'default' } },
    '5': { class_type: 'VAELoader', inputs: { vae_name: MODELS.krea2_vae } },
    '6': { class_type: 'LoadImage', inputs: { image: imageInputName } },
    '7': { class_type: 'LoadImage', inputs: { image: maskInputName } },
    '8': { class_type: 'ImageToMask', inputs: { image: ['7', 0], channel: 'red' } },
    '8b': { class_type: 'ThresholdMask', inputs: { mask: ['8', 0], value: 0.45 } },
    '9': {
      class_type: 'GH_MaskCropV2',
      inputs: {
        '图像': ['6', 0],
        '遮罩': ['8b', 0],
        '遮罩填充': true,
        '扩展系数上': expand,
        '扩展系数下': expand,
        '扩展系数左': expand,
        '扩展系数右': expand,
        '输出尺寸': '原像素',
        '自定义宽': 1024,
        '自定义高': 1024,
        '倍数取整': 0,
      },
    },
    '10': {
      class_type: '图像缩放范围孤海',
      inputs: { '图像': ['9', 1], '限制模式': '长边', '最小尺寸': 768, '最大尺寸': 1280, '整除数': 32 },
    },
    '11': { class_type: 'GetImageSize', inputs: { image: ['10', 0] } },
    '12': {
      class_type: '图像缩放V2_孤海',
      inputs: {
        '宽度': ['11', 0],
        '高度': ['11', 1],
        '缩放方法': '自定义宽高',
        '将边缩放到': 1024,
        '缩放插值': 'Lanczos',
        '缩放模式': '拉伸',
        '固定方向': '居中',
        '执行条件': '总是',
        '填充颜色': '#364254',
        '整除数': 0,
        '图像': ['9', 1],
        '遮罩': ['9', 2],
      },
    },
    '13': {
      class_type: 'Krea2AnyPaintPrepare',
      inputs: {
        source: ['12', 0],
        generated_mask: ['12', 3],
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        reference_max_edge: 384,
        boundary_redraw_px: 32,
      },
    },
    '14': {
      class_type: 'Krea2AnyPaintEncode',
      inputs: {
        clip: ['4', 0],
        prompt: fullPrompt,
        vae: ['5', 0],
        semantic_reference: ['13', 0],
        known_image: ['13', 1],
        keep_mask: ['13', 3],
        vlm_reference: true,
      },
    },
    '15': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 0], text: '' } },
    '16': {
      class_type: 'KSampler',
      inputs: {
        model: ['3', 0],
        seed,
        steps,
        cfg: 1.0,
        sampler_name: 'euler',
        scheduler: 'simple',
        positive: ['14', 0],
        negative: ['15', 0],
        latent_image: ['14', 1],
        denoise: 1.0,
      },
    },
    '17': { class_type: 'VAEDecode', inputs: { samples: ['16', 0], vae: ['5', 0] } },
    '18': {
      class_type: 'GH_CropRestore',
      inputs: { '接缝': ['9', 0], '裁剪图像': ['17', 0], '遮罩扩展百分比': 4, '遮罩羽化百分比': 5, '颜色还原强度': 1.0 },
    },
    '19': { class_type: 'SaveImage', inputs: { images: ['18', 0], filename_prefix: prefix } },
  };
}

function buildQwenInpaintGraph({
  imageInputName,
  maskInputName,
  prompt,
  negative = QWEN_DEFAULT_NEG,
  style = 'sfw',
  steps = 8,
  expand = 1.4,
  targetSize = 1024,
  seed,
  prefix = 'iqr/qwen_inpaint',
}) {
  const g = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: MODELS.qwen21_unet, weight_dtype: 'default' } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: MODELS.qwen21_8step, strength_model: 1.0 } },
    '3': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['2', 0], lora_name: MODELS.qwen21_consistency, strength_model: 1.0 } },
    '5': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.qwen21_clip, type: 'qwen_image', device: 'default' } },
    '6': { class_type: 'VAELoader', inputs: { vae_name: MODELS.qwen21_vae } },
    '7': { class_type: 'LoadImage', inputs: { image: imageInputName } },
    '8': { class_type: 'LoadImage', inputs: { image: maskInputName } },
    '9': { class_type: 'ImageToMask', inputs: { image: ['8', 0], channel: 'red' } },
    '9b': { class_type: 'ThresholdMask', inputs: { mask: ['9', 0], value: 0.45 } },
    '10': {
      class_type: 'InpaintCropImproved',
      inputs: {
        image: ['7', 0],
        mask: ['9b', 0],
        downscale_algorithm: 'bilinear',
        upscale_algorithm: 'bicubic',
        preresize: false,
        preresize_mode: 'ensure minimum resolution',
        preresize_min_width: 1024,
        preresize_min_height: 1024,
        preresize_max_width: 16384,
        preresize_max_height: 16384,
        mask_fill_holes: true,
        mask_expand_pixels: 12,
        mask_invert: false,
        mask_blend_pixels: 24,
        mask_hipass_filter: 0.1,
        extend_for_outpainting: false,
        extend_up_factor: 1.0,
        extend_down_factor: 1.0,
        extend_left_factor: 1.0,
        extend_right_factor: 1.0,
        context_from_mask_extend_factor: expand,
        output_resize_to_target_size: true,
        output_target_width: targetSize,
        output_target_height: targetSize,
        output_padding: '32',
        device_mode: 'cpu (compatible)',
      },
    },
    '11': { class_type: 'VAEEncode', inputs: { pixels: ['10', 1], vae: ['6', 0] } },
    '12': { class_type: 'SetLatentNoiseMask', inputs: { samples: ['11', 0], mask: ['10', 2] } },
    '13': {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['5', 0],
        vae: ['6', 0],
        prompt,
        negative_prompt: negative,
        resolution: 0,
        'images.image_1': ['10', 1],
      },
    },
  };

  let modelRef = ['3', 0];
  if (style === 'artistic') {
    g['3b'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: modelRef, lora_name: MODELS.qwen21_nsw_edit, strength_model: 0.85 } };
    modelRef = ['3b', 0];
  }
  g['4'] = { class_type: 'QwenImage21Cache', inputs: { model: modelRef, device: 'auto', dtype: 'default' } };
  g['14'] = {
    class_type: 'KSampler',
    inputs: {
      model: ['4', 0],
      seed,
      steps,
      cfg: 1.0,
      sampler_name: 'euler',
      scheduler: 'simple',
      positive: ['13', 0],
      negative: ['13', 1],
      latent_image: ['12', 0],
      denoise: 1.0,
    },
  };
  g['15'] = { class_type: 'VAEDecode', inputs: { samples: ['14', 0], vae: ['6', 0] } };
  g['15b'] = { class_type: 'SplitImageWithAlpha', inputs: { image: ['15', 0] } };
  g['16'] = { class_type: 'InpaintStitchImproved', inputs: { stitcher: ['10', 0], inpainted_image: ['15b', 0] } };
  g['17'] = { class_type: 'SaveImage', inputs: { images: ['16', 0], filename_prefix: prefix } };
  return g;
}

function buildKreaAlignedEditGraph({ imageInputName, prompt, width, height, style = 'sfw', steps = 8, seed, prefix = 'iqr/krea_edit' }) {
  // Round to nearest multiple of 16, capped around ~1.0 MP for 8 GB VRAM
  const scale = Math.min(1, Math.sqrt(1_048_576 / Math.max(1, width * height)));
  const w16 = Math.max(256, Math.round((width * scale) / 16) * 16);
  const h16 = Math.max(256, Math.round((height * scale) / 16) * 16);

  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: style === 'artistic' ? MODELS.krea2_artistic : MODELS.krea2_sfw, weight_dtype: 'default' } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: MODELS.krea2_edit_general, strength_model: 0.6 } },
    '3': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['2', 0], lora_name: MODELS.krea2_edit_identity, strength_model: 0.6 } },
    '4': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.krea2_clip, type: 'krea2', device: 'default' } },
    '5': { class_type: 'VAELoader', inputs: { vae_name: MODELS.krea2_vae } },
    '6': { class_type: 'LoadImage', inputs: { image: imageInputName } },
    '7': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['6', 0], upscale_method: 'lanczos', megapixels: 1.0, resolution_steps: 16 } },
    '8': { class_type: 'VAEEncode', inputs: { pixels: ['7', 0], vae: ['5', 0] } },
    '9': { class_type: 'EmptySD3LatentImage', inputs: { width: w16, height: h16, batch_size: 1 } },
    '10': {
      class_type: 'Krea2EditModelPatch',
      inputs: {
        model: ['3', 0],
        source_latent: ['8', 0],
        vae: ['5', 0],
        source_image: ['7', 0],
        target_latent: ['9', 0],
        ref_boost: 2.0,
        ref_boost_a: 1.0,
        fit_mode: 'fit',
        ref_position: 'aligned (trained)',
        ref_position_a: 'aligned (trained)',
      },
    },
    '11': { class_type: 'Krea2EditGroundedEncode', inputs: { clip: ['4', 0], prompt, image: ['7', 0], grounding_px: 768, system_prompt: '' } },
    '12': { class_type: 'Krea2EditGroundedEncode', inputs: { clip: ['4', 0], prompt: '', image: ['7', 0], grounding_px: 768, system_prompt: '' } },
    '13': {
      class_type: 'KSampler',
      inputs: {
        model: ['10', 0],
        seed,
        steps,
        cfg: 1.0,
        sampler_name: 'er_sde',
        scheduler: 'simple',
        positive: ['11', 0],
        negative: ['12', 0],
        latent_image: ['9', 0],
        denoise: 1.0,
      },
    },
    '14': { class_type: 'VAEDecode', inputs: { samples: ['13', 0], vae: ['5', 0] } },
    '15': { class_type: 'SaveImage', inputs: { images: ['14', 0], filename_prefix: prefix } },
  };
}

function buildWatermarkRemoveGraph({
  imageInputName,
  prompt = 'Remove all watermarks, logos, signatures, and stray text cleanly, seamlessly reconstructing the underlying background and details while keeping everything else completely unchanged.',
  steps = 8,
  seed,
  prefix = 'iqr/watermark',
}) {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: MODELS.qwen21_unet, weight_dtype: 'default' } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: MODELS.qwen21_8step, strength_model: 1.0 } },
    '3': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['2', 0], lora_name: MODELS.qwen21_watermark, strength_model: 1.0 } },
    '4': { class_type: 'QwenImage21Cache', inputs: { model: ['3', 0], device: 'auto', dtype: 'default' } },
    '5': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.qwen21_clip, type: 'qwen_image', device: 'default' } },
    '6': { class_type: 'VAELoader', inputs: { vae_name: MODELS.qwen21_vae } },
    '7': { class_type: 'LoadImage', inputs: { image: imageInputName } },
    '8': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['7', 0], upscale_method: 'lanczos', megapixels: 1.0, resolution_steps: 32 } },
    '9': {
      class_type: 'TextEncodeQwenImage21',
      inputs: { clip: ['5', 0], vae: ['6', 0], prompt, negative_prompt: QWEN_DEFAULT_NEG, resolution: 0, 'images.image_1': ['8', 0] },
    },
    '10': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        seed,
        steps,
        cfg: 1.0,
        sampler_name: 'euler',
        scheduler: 'simple',
        positive: ['9', 0],
        negative: ['9', 1],
        latent_image: ['9', 2],
        denoise: 1.0,
      },
    },
    '11': { class_type: 'VAEDecode', inputs: { samples: ['10', 0], vae: ['6', 0] } },
    '11b': { class_type: 'SplitImageWithAlpha', inputs: { image: ['11', 0] } },
    '12': { class_type: 'SaveImage', inputs: { images: ['11b', 0], filename_prefix: prefix } },
  };
}

function buildOutpaintGraph({
  imageInputName,
  prompt = 'Outpaint the image: seamlessly extend the scene, lighting, character anatomy and background into the solid gray borders with consistent style and natural continuation.',
  left = 0,
  top = 0,
  right = 0,
  bottom = 0,
  steps = 8,
  seed,
  prefix = 'iqr/outpaint',
}) {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: MODELS.qwen21_unet, weight_dtype: 'default' } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: MODELS.qwen21_8step, strength_model: 1.0 } },
    '3': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['2', 0], lora_name: MODELS.qwen21_outpaint, strength_model: 1.0 } },
    '4': { class_type: 'QwenImage21Cache', inputs: { model: ['3', 0], device: 'auto', dtype: 'default' } },
    '5': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.qwen21_clip, type: 'qwen_image', device: 'default' } },
    '6': { class_type: 'VAELoader', inputs: { vae_name: MODELS.qwen21_vae } },
    '7': { class_type: 'LoadImage', inputs: { image: imageInputName } },
    '8': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['7', 0], upscale_method: 'lanczos', megapixels: 0.9, resolution_steps: 32 } },
    '9': { class_type: 'ImagePadForOutpaint', inputs: { image: ['8', 0], left, top, right, bottom, feathering: 40 } },
    '10': { class_type: 'DrawMaskOnImage', inputs: { image: ['9', 0], mask: ['9', 1], color: '128, 128, 128', device: 'cpu' } },
    '11': {
      class_type: 'TextEncodeQwenImage21',
      inputs: { clip: ['5', 0], vae: ['6', 0], prompt, negative_prompt: QWEN_DEFAULT_NEG, resolution: 0, 'images.image_1': ['10', 0] },
    },
    '12': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        seed,
        steps,
        cfg: 1.0,
        sampler_name: 'euler',
        scheduler: 'simple',
        positive: ['11', 0],
        negative: ['11', 1],
        latent_image: ['11', 2],
        denoise: 1.0,
      },
    },
    '13': { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['6', 0] } },
    '13b': { class_type: 'SplitImageWithAlpha', inputs: { image: ['13', 0] } },
    '14': { class_type: 'SaveImage', inputs: { images: ['13b', 0], filename_prefix: prefix } },
  };
}

// ---------------- Mask Pipeline Helper ----------------

async function resolveOrBuildMask({ imagePath, maskPath, boxesStr, shape = 'ellipse', segmentQuery, maskOp = 'intersect', grow = 4, blur = 2, workDir }) {
  const info = probeImage(imagePath);
  const boxes = parseBoxes(boxesStr);
  let boxMaskFile = null;
  let segMaskFile = null;

  if (boxes.length) {
    boxMaskFile = path.join(workDir, 'mask_boxes.png');
    synthesizeMaskPng(boxMaskFile, info.width, info.height, boxes, { shape });
  }

  if (segmentQuery) {
    await ensureComfyOnline();
    const up = await uploadImageToComfy(info.path, 'iqr_work');
    const g = buildWeVisOneMaskGraph({ imageInputName: up, query: segmentQuery, growPct: grow, blurPct: blur });
    const res = await runComfyPrompt(g, { timeoutSec: 180 });
    await freeComfyVram();
    if (!res.files.length) throw new Error('WeVisOneDetect 未产出遮罩图');
    segMaskFile = path.join(workDir, 'mask_segment.png');
    fs.copyFileSync(res.files[0].path, segMaskFile);
  }

  let finalMask = null;
  if (maskPath) {
    finalMask = path.resolve(maskPath);
  } else if (segMaskFile && boxMaskFile) {
    finalMask = path.join(workDir, 'mask_combined.png');
    combineMasks(segMaskFile, boxMaskFile, finalMask, maskOp);
  } else if (segMaskFile) {
    finalMask = segMaskFile;
  } else if (boxMaskFile) {
    finalMask = boxMaskFile;
  }

  let previewPath = null;
  let coveragePct = null;
  if (finalMask) {
    previewPath = path.join(workDir, 'mask_preview.png');
    renderMaskPreview(info.path, finalMask, previewPath);
    coveragePct = measureMaskCoverage(finalMask);
  }
  return { finalMask, previewPath, coveragePct, boxes, focusBox: unionBoxes(boxes) };
}

// ---------------- CLI Parser & Entrypoint ----------------

function parseCli(argv) {
  const cmd = argv[0] || 'help';
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--image' || a === '-i') opts.image = argv[++i];
    else if (a === '--before') opts.before = argv[++i];
    else if (a === '--after') opts.after = argv[++i];
    else if (a === '--out' || a === '-o') opts.out = argv[++i];
    else if (a === '--preview') opts.preview = argv[++i];
    else if (a === '--compare') opts.compare = argv[++i];
    else if (a === '--mask') opts.mask = argv[++i];
    else if (a === '--box' || a === '--boxes') opts.boxes = argv[++i];
    else if (a === '--shape') opts.shape = argv[++i];
    else if (a === '--segment') opts.segment = argv[++i];
    else if (a === '--mask-op') opts.maskOp = argv[++i];
    else if (a === '--grow') opts.grow = Number(argv[++i]);
    else if (a === '--blur') opts.blur = Number(argv[++i]);
    else if (a === '--pad') opts.pad = Number(argv[++i]);
    else if (a === '--engine' || a === '-e') opts.engine = argv[++i];
    else if (a === '--prompt' || a === '-p') opts.prompt = argv[++i];
    else if (a === '--negative') opts.negative = argv[++i];
    else if (a === '--style') opts.style = argv[++i];
    else if (a === '--steps') opts.steps = Number(argv[++i]);
    else if (a === '--expand') opts.expand = Number(argv[++i]);
    else if (a === '--seed') opts.seed = Number(argv[++i]);
    else if (a === '--pad-left') opts.padLeft = Number(argv[++i]);
    else if (a === '--pad-top') opts.padTop = Number(argv[++i]);
    else if (a === '--pad-right') opts.padRight = Number(argv[++i]);
    else if (a === '--pad-bottom') opts.padBottom = Number(argv[++i]);
    else if (a === '--keep-vram') opts.keepVram = true;
    else if (a === '--no-mask-blend') opts.noMaskBlend = true;
  }
  return { cmd, opts };
}

const { cmd, opts } = parseCli(process.argv.slice(2));
const tsTag = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

if (cmd === 'grid' && opts.image) {
  const workDir = ensureDir(path.join(WORK_ROOT, `${tsTag}_grid`));
  const out = opts.out ? path.resolve(opts.out) : path.join(workDir, 'grid.png');
  const res = renderCoordinateGrid(opts.image, out);
  console.log(JSON.stringify({ ok: true, ...res }, null, 2));
} else if (cmd === 'zoom' && opts.image && opts.boxes) {
  const workDir = ensureDir(path.join(WORK_ROOT, `${tsTag}_zoom`));
  const out = opts.out ? path.resolve(opts.out) : path.join(workDir, 'zoom.png');
  const boxes = parseBoxes(opts.boxes);
  const res = renderZoomCrop(opts.image, unionBoxes(boxes), out, opts.pad ?? 0.25);
  console.log(JSON.stringify({ ok: true, ...res }, null, 2));
} else if (cmd === 'mask' && opts.image && (opts.boxes || opts.segment)) {
  const workDir = ensureDir(path.join(WORK_ROOT, `${tsTag}_mask`));
  const m = await resolveOrBuildMask({
    imagePath: opts.image,
    boxesStr: opts.boxes,
    shape: opts.shape || 'ellipse',
    segmentQuery: opts.segment,
    maskOp: opts.maskOp || 'intersect',
    grow: opts.grow ?? 4,
    blur: opts.blur ?? 2,
    workDir,
  });
  let outMask = m.finalMask;
  if (opts.out && m.finalMask) {
    outMask = path.resolve(opts.out);
    ensureDir(path.dirname(outMask));
    fs.copyFileSync(m.finalMask, outMask);
  }
  let outPreview = m.previewPath;
  if (opts.preview && m.previewPath) {
    outPreview = path.resolve(opts.preview);
    ensureDir(path.dirname(outPreview));
    fs.copyFileSync(m.previewPath, outPreview);
  }
  console.log(
    JSON.stringify({ ok: true, maskPath: outMask, previewPath: outPreview, coveragePct: m.coveragePct, boxes: m.boxes }, null, 2),
  );
} else if (cmd === 'fix' && opts.image) {
  await ensureComfyOnline();
  const info = probeImage(opts.image);
  const engine = (opts.engine || 'anypaint').toLowerCase();
  const workDir = ensureDir(path.join(WORK_ROOT, `${tsTag}_${engine}`));
  const seed = Number.isFinite(opts.seed) ? opts.seed : Math.floor(Date.now() % 1_000_000_000);
  const steps = Number.isFinite(opts.steps) ? opts.steps : 8;
  const style = opts.style === 'artistic' ? 'artistic' : 'sfw';
  const expand = Number.isFinite(opts.expand) ? opts.expand : 1.4;

  const needMask = engine === 'anypaint' || engine === 'qwen_inpaint';
  const maskInfo = await resolveOrBuildMask({
    imagePath: info.path,
    maskPath: opts.mask,
    boxesStr: opts.boxes,
    shape: opts.shape || 'ellipse',
    segmentQuery: opts.segment,
    maskOp: opts.maskOp || 'intersect',
    grow: opts.grow ?? 4,
    blur: opts.blur ?? 2,
    workDir,
  });
  if (needMask && !maskInfo.finalMask) {
    throw new Error(`引擎 "${engine}" 需要遮罩：请传入 --boxes "x1,y1,x2,y2"、--segment "部位" 或 --mask <mask.png>`);
  }

  const upImg = await uploadImageToComfy(info.path, 'iqr_work');
  const upMask = maskInfo.finalMask ? await uploadImageToComfy(maskInfo.finalMask, 'iqr_work') : null;

  let graph;
  if (engine === 'anypaint') {
    graph = buildAnyPaintRepairGraph({
      imageInputName: upImg,
      maskInputName: upMask,
      prompt: opts.prompt || '',
      style,
      steps,
      expand,
      seed,
    });
  } else if (engine === 'qwen_inpaint') {
    graph = buildQwenInpaintGraph({
      imageInputName: upImg,
      maskInputName: upMask,
      prompt: opts.prompt || 'Cleanly repair the masked region with natural anatomy, coherent texture, and matching lighting.',
      negative: opts.negative || QWEN_DEFAULT_NEG,
      style,
      steps,
      expand,
      seed,
    });
  } else if (engine === 'krea_edit') {
    if (!opts.prompt) throw new Error('引擎 "krea_edit" 必须提供 --prompt 描述修复要求');
    graph = buildKreaAlignedEditGraph({
      imageInputName: upImg,
      prompt: opts.prompt,
      width: info.width,
      height: info.height,
      style,
      steps,
      seed,
    });
  } else if (engine === 'watermark') {
    graph = buildWatermarkRemoveGraph({
      imageInputName: upImg,
      prompt: opts.prompt || undefined,
      steps,
      seed,
    });
  } else if (engine === 'outpaint') {
    const padL = opts.padLeft ?? 0;
    const padT = opts.padTop ?? 0;
    const padR = opts.padRight ?? 0;
    const padB = opts.padBottom ?? 0;
    if (padL + padT + padR + padB === 0) throw new Error('引擎 "outpaint" 至少需要指定一个扩展边 (--pad-left/top/right/bottom)');
    graph = buildOutpaintGraph({
      imageInputName: upImg,
      prompt: opts.prompt || undefined,
      left: padL,
      top: padT,
      right: padR,
      bottom: padB,
      steps,
      seed,
    });
  } else {
    throw new Error(`未知修复引擎 "${engine}"，可选：anypaint | qwen_inpaint | krea_edit | watermark | outpaint`);
  }

  const res = await runComfyPrompt(graph, { timeoutSec: 300 });
  if (!res.files.length || !fs.existsSync(res.files[0].path)) throw new Error('ComfyUI 修复未产出结果图片');

  const rawEditedPath = path.join(workDir, 'raw_repaired.png');
  fs.copyFileSync(res.files[0].path, rawEditedPath);

  const outPath = opts.out ? path.resolve(opts.out) : path.join(workDir, 'repaired.png');
  ensureDir(path.dirname(outPath));

  // For global engines (krea_edit / watermark), if a mask was supplied and --no-mask-blend is not set,
  // composite ONLY inside the feathered mask so untouched pixels stay 100% pixel-identical!
  let maskedBlendApplied = false;
  if ((engine === 'krea_edit' || engine === 'watermark') && maskInfo.finalMask && !opts.noMaskBlend) {
    compositeMasked(info.path, rawEditedPath, maskInfo.finalMask, outPath);
    maskedBlendApplied = true;
  } else {
    fs.copyFileSync(rawEditedPath, outPath);
  }

  if (!opts.keepVram) await freeComfyVram();

  const comparePath = opts.compare ? path.resolve(opts.compare) : path.join(workDir, 'compare.png');
  const fullSsim = engine === 'outpaint' ? null : computeSsim(info.path, outPath);
  const outsideSsim = engine !== 'outpaint' && maskInfo.finalMask ? computeSsim(info.path, outPath, maskInfo.finalMask) : null;
  if (engine !== 'outpaint') {
    renderCompareCollage(info.path, outPath, comparePath, maskInfo.focusBox);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        engine,
        style,
        seed,
        steps,
        elapsedSec: res.elapsedSec,
        sourcePath: info.path,
        outPath,
        maskPath: maskInfo.finalMask,
        maskPreviewPath: maskInfo.previewPath,
        maskCoveragePct: maskInfo.coveragePct,
        maskedBlendApplied,
        comparePath: engine === 'outpaint' ? null : comparePath,
        metrics: { fullSsim, outsideMaskSsim: outsideSsim },
      },
      null,
      2,
    ),
  );
} else if (cmd === 'compare' && opts.before && opts.after) {
  const workDir = ensureDir(path.join(WORK_ROOT, `${tsTag}_compare`));
  const out = opts.out ? path.resolve(opts.out) : path.join(workDir, 'compare.png');
  const boxes = parseBoxes(opts.boxes);
  const focus = unionBoxes(boxes);
  const comparePath = renderCompareCollage(opts.before, opts.after, out, focus);
  const fullSsim = computeSsim(opts.before, opts.after);
  console.log(JSON.stringify({ ok: true, comparePath, fullSsim }, null, 2));
} else {
  console.log(`image-qa-repair CLI (本地多模态审查与精准修图引擎)
用法：
  repair grid    --image <in.png> [--out <grid.png>]
  repair zoom    --image <in.png> --box x1,y1,x2,y2 [--pad 0.25] [--out <zoom.png>]
  repair mask    --image <in.png> [--boxes "x1,y1,x2,y2;..."] [--shape ellipse|rect] [--segment "左手"] [--mask-op intersect|union] [--out <mask.png>] [--preview <preview.png>]
  repair fix     --image <in.png> --engine anypaint|qwen_inpaint|krea_edit|watermark|outpaint --prompt "<修复目标>" [--boxes "..." | --segment "..." | --mask <mask.png>] [--style sfw|artistic] [--steps 8] [--expand 1.4] [--seed N] [--out <fixed.png>] [--compare <compare.png>] [--keep-vram]
  repair compare --before <a.png> --after <b.png> [--box x1,y1,x2,y2] [--out <compare.png>]`);
  process.exit(cmd === 'help' ? 0 : 2);
}
