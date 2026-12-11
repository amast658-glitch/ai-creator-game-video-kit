#!/usr/bin/env node
/**
 * long-video-director (director.mjs)
 *
 * 零第三方依赖的本地长视频一致性导演引擎（面向 RTX 5060 8 GB + ComfyUI G313 v0.47+）：
 * - Phase 1 (Keyframe Studio): 支持 Krea2 (Kroma / 大师 V4) 写实/艺术锚点 与 MOSS-Image
 *   (OneObsession / Hassaku / dirtyMossV2 + Spectrum 1.56x 加速 + 可选 de-SFT LoRA) 动漫锚点，
 *   配合 Krea2 Identity Edit V2 (`beside` 跨景别/跨姿势锁脸, `aligned` 同机位微调) 批量合成目标关键帧；
 *   并内置 MOSS 漫转真 (`anime2real`) 快捷命令
 * - Phase 2 (Prompt Compiler): 本地无审查 Qwen3.5-4B-Uncensored-Q6_K 逐段编译 H3 结构化提示词
 * - Phase 3 (Hybrid Video Render): MiniMax H3 (Heretic NVFP4 32B + INT8 DiT + 4-step Turbo LoRA)
 *   支持 fl2v（首尾帧双锁）/ i2v（尾帧无缝接力）/ ref2v（多参考硬切镜）/ t2v（空镜）自由混排，
 *   按模型家族连续执行省重载，跨家族自动 /free 防 32 GB 内存爆表；支持断点续跑与自动换种重试
 * - Phase 4 (Cinema Stitch & QA): ffmpeg 去重衔接帧 + 60ms 音频交叉淡化 + 首尾 SSIM 量化巡检 + 质检分镜图
 *
 * 实时输出 `[PROG]` 行，自动对接 Antigravity「工作进度看板」(work-progress) 显示进度条与 ETA！
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const COMFY_URL = process.env.COMFY_URL || 'http://127.0.0.1:8188';
const COMFY_ROOT = 'D:\\videoout\\ComfyUI_windows_portable-G313\\ComfyUI';
const COMFY_OUTPUT = path.join(COMFY_ROOT, 'output');
const FFMPEG_CANDIDATES = [
  process.env.FFMPEG,
  'C:\\ffmpeg\\ffmpeg.exe',
  'ffmpeg',
  'D:\\videoout\\ComfyUI_windows_portable-G313\\ffmpeg-8.0.1-full_build\\bin\\ffmpeg.exe',
].filter(Boolean);
const RUNS_ROOT = 'D:\\videoout\\long_video_director\\runs';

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

// Verified installed local models (G313 Plan 1 uncensored unified stack + MOSS-Image Anime pack)
const MODELS = {
  krea2_sfw: 'Krea2\\Krea2-Kroma-fineTurboBf16And_v10_int8_convrot-★★★真实高清.safetensors',
  krea2_artistic: 'Krea2\\Krea2-大师pornmasterKrea2_v4_int8_convrot.safetensors',
  krea2_clip: 'qwen3vl_4b_fp8_scaled.safetensors',
  krea2_vae: 'qwen_image_vae.safetensors',
  krea2_edit_general: 'Krea2-编辑\\krea2_general_edit_v2_r128.safetensors',
  krea2_edit_identity: 'Krea2-编辑\\krea2_identity_edit_v2_r128.safetensors',
  moss_oneobsession: 'Moss_image\\Moss-OneObsession_MOSS_BASE_v1-INT8-25步动漫★★★★.safetensors',
  moss_hassaku: 'Moss_image\\Moss-hassakuMoss_int8_convrot-25步动漫★★★.safetensors',
  moss_dirty: 'Moss_image\\Moss-dirtyMossV2_int8_convrot-25步★★★★.safetensors',
  moss_clip: 'qwen3.5_9b_int8_convrot.safetensors',
  moss_vae: 'flux2-vae_small.safetensors',
  moss_lora_desft: 'Moss_image\\Moss-PornMaster_Moss_de-SFT_rank_256.safetensors',
  moss_lora_real2anime: 'Moss_image\\Moss-漫转真real2anime.safetensors',
  h3_fl2va: 'Minimax_H3\\minimax_h3_fl2va_pruned_int8_convrot.safetensors',
  h3_ref2va: 'Minimax_H3\\minimax_h3_ref2va_pruned_int8_convrot.safetensors',
  h3_clip: 'qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors',
  h3_video_vae: 'minimax_h3_video_vae_fp16.safetensors',
  h3_audio_vae: 'minimax_h3_audio_vae_fp32.safetensors',
  h3_lora_4step: 'minimax_h3\\minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors',
  h3_lora_8step: 'minimax_h3\\minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
  llm_4b: 'Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q6_K.gguf',
  llm_4b_mmproj: 'mmproj-Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-BF16.gguf',
};

const MOSS_STYLES = new Set(['anime', 'anime_cel', 'anime_dirty']);
const VALID_STYLES = new Set(['sfw', 'artistic', 'anime', 'anime_cel', 'anime_dirty']);
const MOSS_DEFAULT_NEGATIVE =
  'worst quality, bad anatomy, watermark, jpeg artifact, amputee, severed hands, severed feet, twisted arms, twisted legs, multiple arms, multiple fingers, multiple thighs, oily skin.';

// Quality presets empirically benchmarked on RTX 5060 8 GB
// - high (默认): 专用 8 步 Turbo LoRA + 8 步去噪，音频底噪最干净、音效指令遵循最强
// - balanced: 6 步 + 4 步 LoRA (0.70)，折中提速
// - fast: 4 步 + 4 步 LoRA (0.75)，快速预览/草稿
const QUALITY_PRESETS = {
  fast: { steps: 4, lora: MODELS.h3_lora_4step, loraStrength: 0.75, secPerStep5s: 15, secPerStep8s: 24 },
  balanced: { steps: 6, lora: MODELS.h3_lora_4step, loraStrength: 0.7, secPerStep5s: 15, secPerStep8s: 24 },
  high: { steps: 8, lora: MODELS.h3_lora_8step, loraStrength: 0.85, secPerStep5s: 15, secPerStep8s: 24 },
};

// Resolution presets (0.4 MP multiple of 32 for H3; ~0.9 MP multiple of 16 for Krea2)
const ASPECT_PRESETS = {
  '16:9': { videoW: 864, videoH: 480, imgW: 1280, imgH: 704 },
  '9:16': { videoW: 480, videoH: 864, imgW: 704, imgH: 1280 },
  '4:3': { videoW: 736, videoH: 544, imgW: 1088, imgH: 816 },
  '3:4': { videoW: 544, videoH: 736, imgW: 816, imgH: 1088 },
  '1:1': { videoW: 640, videoH: 640, imgW: 1024, imgH: 1024 },
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function snapH3Frames(durationSec, fps = 24) {
  const clamped = Math.min(10.0, Math.max(3.5, Number(durationSec) || 6));
  const raw = Math.max(5, Math.round(clamped * fps));
  const rem = raw % 17;
  const frames = raw + ((5 - rem + 17) % 17);
  return { frames, actualSec: Number((frames / fps).toFixed(2)) };
}

function logProg(jobName, doneSteps, totalSteps, detail, startMs) {
  const pct = totalSteps > 0 ? ((doneSteps / totalSteps) * 100).toFixed(1) : '0.0';
  const elapsedMin = (Date.now() - startMs) / 60000;
  const rate = doneSteps > 0 ? elapsedMin / doneSteps : 2.5;
  const etaMin = Math.max(0, (totalSteps - doneSteps) * rate).toFixed(1);
  console.log(`[PROG] ${jobName} ${pct}% (${doneSteps}/${totalSteps}) | ${detail} | ETA ${etaMin}m`);
}

function runFfmpeg(args, label = 'ffmpeg') {
  const bin = resolveFfmpegBin();
  const res = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`${label} failed (code ${res.status}): ${(res.stderr || res.stdout || '').slice(-600)}`);
  }
  return { stdout: res.stdout || '', stderr: res.stderr || '' };
}

function probeMedia(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const bin = resolveFfmpegBin();
  const res = spawnSync(bin, ['-hide_banner', '-i', filePath], { encoding: 'utf8', windowsHide: true });
  const txt = (res.stderr || '') + '\n' + (res.stdout || '');
  const mDur = txt.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = mDur ? Number(mDur[1]) * 3600 + Number(mDur[2]) * 60 + Number(mDur[3]) : 0;
  const mVideo = txt.match(/Video:.*?,\s*(\d{2,5})x(\d{2,5})/);
  const hasAudio = /Stream\s+#\d+:\d+[^:\n]*:\s*Audio:/i.test(txt);
  const sizeBytes = fs.statSync(filePath).size;
  return {
    duration: Number(duration.toFixed(2)),
    sizeMB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
    width: mVideo ? Number(mVideo[1]) : 0,
    height: mVideo ? Number(mVideo[2]) : 0,
    hasAudio,
  };
}

function extractFrame(videoPath, outPng, which = 'tail') {
  ensureDir(path.dirname(outPng));
  if (which === 'first') {
    runFfmpeg(['-y', '-i', videoPath, '-vf', 'select=eq(n\\,0)', '-vframes', '1', outPng], 'extract_first');
  } else {
    runFfmpeg(['-y', '-sseof', '-0.12', '-i', videoPath, '-update', '1', '-q:v', '2', outPng], 'extract_tail');
  }
  if (!fs.existsSync(outPng)) throw new Error(`Failed to extract ${which} frame from ${videoPath}`);
  return outPng;
}

function computeSsim(imgA, imgB) {
  const bin = resolveFfmpegBin();
  const res = spawnSync(
    bin,
    [
      '-hide_banner',
      '-i', imgA,
      '-i', imgB,
      '-lavfi', '[0:v]scale=480:270,format=yuv420p[a];[1:v]scale=480:270,format=yuv420p[b];[a][b]ssim',
      '-f', 'null',
      '-',
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  const txt = (res.stderr || '') + (res.stdout || '');
  const m = txt.match(/All:([0-9.]+)/);
  return m ? Number(Number(m[1]).toFixed(4)) : null;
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
    const st = await comfyJson('/system_stats', { timeoutMs: 4000 });
    return st;
  } catch {
    throw new Error(
      `本地 ComfyUI (${COMFY_URL}) 未启动！请先通过 comfyui-bridge 的 comfyui_start 启动服务后再运行 director。`,
    );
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
    await new Promise((r) => setTimeout(r, 1200));
  } catch {
    /* non-fatal */
  }
}

async function uploadImageToComfy(localPath, subfolder = 'lvd_work') {
  const abs = path.resolve(localPath);
  if (!fs.existsSync(abs)) throw new Error(`找不到本地图片：${abs}`);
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
  for (let i = 0; i < 600; i++) {
    const q = await comfyJson('/queue', { timeoutMs: 5000 });
    if ((q.queue_running || []).length === 0 && (q.queue_pending || []).length === 0) return;
    await new Promise((r) => setTimeout(r, 2000));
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
  if (!pid) throw new Error(`提交 prompt 未返回 prompt_id: ${JSON.stringify(sub)}`);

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
      const files = [];
      const texts = [];
      for (const [nid, out] of Object.entries(entry.outputs || {})) {
        for (const key of ['images', 'videos', 'gifs']) {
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
        if (Array.isArray(out.text)) {
          texts.push(out.text.join('\n'));
        }
      }
      return { promptId: pid, elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)), files, texts };
    }
  }
  throw new Error(`ComfyUI 执行超时（>${timeoutSec}s），prompt_id=${pid}`);
}

// ---------------- Prompt Graph Builders ----------------

function buildKrea2T2iPrompt({ prompt, width, height, seed, style = 'sfw', prefix }) {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: style === 'artistic' ? MODELS.krea2_artistic : MODELS.krea2_sfw, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.krea2_clip, type: 'krea2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: MODELS.krea2_vae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
    '6': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '7': {
      class_type: 'KSamplerAdvanced',
      inputs: {
        model: ['1', 0],
        add_noise: 'enable',
        noise_seed: seed,
        steps: 8,
        cfg: 1.0,
        sampler_name: 'euler',
        scheduler: 'simple',
        positive: ['4', 0],
        negative: ['5', 0],
        latent_image: ['6', 0],
        start_at_step: 0,
        end_at_step: 8,
        return_with_leftover_noise: 'disable',
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
    '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: prefix } },
  };
}

function buildMossT2iPrompt({
  prompt,
  negative = '',
  width,
  height,
  seed,
  style = 'anime',
  mossDesft = false,
  desftStrength = 0.8,
  useSpectrum = true,
  prefix,
}) {
  const unetName =
    style === 'anime_cel'
      ? MODELS.moss_hassaku
      : style === 'anime_dirty'
        ? MODELS.moss_dirty
        : MODELS.moss_oneobsession;

  const g = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unetName, weight_dtype: 'default' } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.moss_clip, type: 'moss_image', device: 'default' } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: MODELS.moss_vae } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: prompt } },
    '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: negative || MOSS_DEFAULT_NEGATIVE } },
    '7': { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
  };

  let modelRef = ['1', 0];
  if (mossDesft) {
    g['1b'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: modelRef, lora_name: MODELS.moss_lora_desft, strength_model: desftStrength },
    };
    modelRef = ['1b', 0];
  }
  if (useSpectrum) {
    g['2'] = {
      class_type: 'SpectrumMOSSImageManual',
      inputs: {
        model: modelRef,
        warmup_steps: 6,
        tail_actual_steps: 2,
        window_size: 2,
        flex_window: 0.75,
        max_consecutive_forecasts: 1,
        history_points: 8,
        chebyshev_degree: 4,
        ridge_lambda: 0.1,
        blend_weight: 0.5,
        cache_device: 'offload_device',
        force_actual_on_control: true,
        debug: false,
        warn_unverified_sampler: true,
      },
    };
    modelRef = ['2', 0];
  }

  g['8'] = {
    class_type: 'KSampler',
    inputs: {
      model: modelRef,
      seed,
      steps: 25,
      cfg: 2.5,
      sampler_name: 'er_sde',
      scheduler: 'simple',
      positive: ['5', 0],
      negative: ['6', 0],
      latent_image: ['7', 0],
      denoise: 1.0,
    },
  };
  g['9'] = { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['4', 0] } };
  g['10'] = { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: prefix } };
  return g;
}

function buildMossCharRefPrompt({
  sourceInputName,
  prompt,
  negative = '',
  width,
  height,
  seed,
  style = 'anime',
  faceCrop = true,
  imageStrength = 1.4,
  mossDesft = false,
  desftStrength = 0.8,
  prefix = 'lvd/moss_ref',
}) {
  const unetName =
    style === 'anime_cel'
      ? MODELS.moss_hassaku
      : style === 'anime_dirty'
        ? MODELS.moss_dirty
        : MODELS.moss_oneobsession;

  // Empirically verified native MOSS VLM character-consistency graph:
  // - Never connect VAE to TextEncodeMOSSImageEdit without an edit LoRA (avoids spatial ghosting)
  // - Optional WeVisOne("脸") -> ThresholdMask(0.35) -> GH_MaskCropV2 eliminates prop/background bleed
  const g = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unetName, weight_dtype: 'default' } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.moss_clip, type: 'moss_image', device: 'default' } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: MODELS.moss_vae } },
    '5': { class_type: 'LoadImage', inputs: { image: sourceInputName } },
    '5s': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['5', 0], upscale_method: 'lanczos', megapixels: 0.5, resolution_steps: 32 } },
    '8': { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: negative || MOSS_DEFAULT_NEGATIVE } },
    '9': { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
  };

  let refImageSocket = ['5s', 0];
  if (faceCrop) {
    g['5c'] = { class_type: 'CLIPLoader', inputs: { clip_name: 'wevisone_vl_2b_int8_convrot.safetensors', type: 'stable_diffusion', device: 'default' } };
    g['5d'] = { class_type: 'WeVisOneDetect', inputs: { clip: ['5c', 0], image: ['5', 0], task: 'segmentation', query: '脸', individual_masks: false, max_length: 4096 } };
    g['5t'] = { class_type: 'ThresholdMask', inputs: { mask: ['5d', 0], value: 0.35 } };
    g['5k'] = {
      class_type: 'GH_MaskCropV2',
      inputs: {
        '图像': ['5', 0],
        '遮罩': ['5t', 0],
        '遮罩填充': true,
        '扩展系数上': 1.5,
        '扩展系数下': 1.3,
        '扩展系数左': 1.4,
        '扩展系数右': 1.4,
        '输出尺寸': '原像素1：1',
        '自定义宽': 512,
        '自定义高': 512,
        '倍数取整': 16,
      },
    };
    refImageSocket = ['5k', 1];
  }

  let modelRef = ['1', 0];
  if (mossDesft) {
    g['1b'] = { class_type: 'LoraLoaderModelOnly', inputs: { model: modelRef, lora_name: MODELS.moss_lora_desft, strength_model: desftStrength } };
    modelRef = ['1b', 0];
  }
  g['2'] = {
    class_type: 'SpectrumMOSSImageManual',
    inputs: {
      model: modelRef,
      warmup_steps: 6,
      tail_actual_steps: 2,
      window_size: 2,
      flex_window: 0.75,
      max_consecutive_forecasts: 1,
      history_points: 8,
      chebyshev_degree: 4,
      ridge_lambda: 0.1,
      blend_weight: 0.5,
      cache_device: 'offload_device',
      force_actual_on_control: true,
      debug: false,
      warn_unverified_sampler: true,
    },
  };
  g['7'] = {
    class_type: 'TextEncodeMOSSImageEdit',
    inputs: { clip: ['3', 0], prompt, edit_format: 'ai-toolkit', 'images.image_0': refImageSocket, image_strength: imageStrength },
  };
  g['10'] = {
    class_type: 'KSampler',
    inputs: {
      model: ['2', 0],
      seed,
      steps: 25,
      cfg: 2.5,
      sampler_name: 'er_sde',
      scheduler: 'simple',
      positive: ['7', 0],
      negative: ['8', 0],
      latent_image: ['9', 0],
      denoise: 1.0,
    },
  };
  g['11'] = { class_type: 'VAEDecode', inputs: { samples: ['10', 0], vae: ['4', 0] } };
  g['12'] = { class_type: 'SaveImage', inputs: { images: ['11', 0], filename_prefix: prefix } };
  return g;
}

function buildMossAnime2RealPrompt({
  sourceInputName,
  prompt = '保持原图人物的发型、服装、构图与所有细节，将人物和背景转为写实电影级真人摄影风格，自然肌肤质感，摄影级光影与景深',
  negative = 'worst quality, bad anatomy, anime, illustration, cel shading, cartoon, watermark, jpeg artifact, oily skin',
  width = 1024,
  height = 1024,
  seed,
  prefix = 'lvd/anime2real',
}) {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: MODELS.moss_dirty, weight_dtype: 'default' } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: MODELS.moss_lora_real2anime, strength_model: 1.0 } },
    '3': {
      class_type: 'SpectrumMOSSImageManual',
      inputs: {
        model: ['2', 0],
        warmup_steps: 6,
        tail_actual_steps: 2,
        window_size: 2,
        flex_window: 0.75,
        max_consecutive_forecasts: 1,
        history_points: 8,
        chebyshev_degree: 4,
        ridge_lambda: 0.1,
        blend_weight: 0.5,
        cache_device: 'offload_device',
        force_actual_on_control: true,
        debug: false,
        warn_unverified_sampler: true,
      },
    },
    '4': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.moss_clip, type: 'moss_image', device: 'default' } },
    '5': { class_type: 'VAELoader', inputs: { vae_name: MODELS.moss_vae } },
    '6': { class_type: 'LoadImage', inputs: { image: sourceInputName } },
    '7': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['6', 0], upscale_method: 'lanczos', megapixels: 1.0, resolution_steps: 32 } },
    '8': {
      class_type: 'TextEncodeMOSSImageEdit',
      inputs: { clip: ['4', 0], vae: ['5', 0], prompt, edit_format: 'ai-toolkit', 'images.image_0': ['7', 0], image_strength: 1.0 },
    },
    '9': {
      class_type: 'TextEncodeMOSSImageEdit',
      inputs: { clip: ['4', 0], vae: ['5', 0], prompt: negative, edit_format: 'ai-toolkit', 'images.image_0': ['7', 0], image_strength: 1.0 },
    },
    '10': { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
    '11': {
      class_type: 'KSampler',
      inputs: {
        model: ['3', 0],
        seed,
        steps: 25,
        cfg: 2.5,
        sampler_name: 'er_sde',
        scheduler: 'simple',
        positive: ['8', 0],
        negative: ['9', 0],
        latent_image: ['10', 0],
        denoise: 1.0,
      },
    },
    '12': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['5', 0] } },
    '13': {
      class_type: 'LayerColor: Levels',
      inputs: { image: ['12', 0], channel: 'RGB', black_point: 0, white_point: 245, gray_point: 1.1, output_black_point: 0, output_white_point: 255 },
    },
    '14': { class_type: 'ImageSmartSharpen+', inputs: { image: ['13', 0], noise_radius: 7, preserve_edges: 0.75, sharpen: 5, ratio: 0.5 } },
    '15': { class_type: 'SaveImage', inputs: { images: ['14', 0], filename_prefix: prefix } },
  };
}

function buildKrea2EditV2Prompt({
  sourceInputName,
  prompt,
  width,
  height,
  seed,
  editMode = 'beside',
  style = 'sfw',
  prefix,
}) {
  // Empirically verified presets:
  // - beside: free pose/camera-angle change while 100% locking face, hair, outfit & world
  // - aligned: pixel-locked in-place edit (expression/lighting/clothing swap without camera motion)
  const isAligned = editMode === 'aligned';
  const refPos = isAligned ? 'aligned (trained)' : 'beside (right of target)';
  const refBoost = isAligned ? 2.0 : 1.0;
  const genStrength = isAligned ? 0.6 : 0.45;
  const idStrength = isAligned ? 0.6 : 0.85;

  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: style === 'artistic' ? MODELS.krea2_artistic : MODELS.krea2_sfw, weight_dtype: 'default' } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: MODELS.krea2_edit_general, strength_model: genStrength } },
    '3': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['2', 0], lora_name: MODELS.krea2_edit_identity, strength_model: idStrength } },
    '4': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.krea2_clip, type: 'krea2', device: 'default' } },
    '5': { class_type: 'VAELoader', inputs: { vae_name: MODELS.krea2_vae } },
    '6': { class_type: 'LoadImage', inputs: { image: sourceInputName } },
    '7': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['6', 0], upscale_method: 'lanczos', megapixels: 0.9, resolution_steps: 16 } },
    '8': { class_type: 'VAEEncode', inputs: { pixels: ['7', 0], vae: ['5', 0] } },
    '9': { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
    '10': {
      class_type: 'Krea2EditModelPatch',
      inputs: {
        model: ['3', 0],
        source_latent: ['8', 0],
        vae: ['5', 0],
        source_image: ['7', 0],
        target_latent: ['9', 0],
        ref_boost: refBoost,
        ref_boost_a: 1.0,
        fit_mode: 'fit',
        ref_position: refPos,
        ref_position_a: refPos,
      },
    },
    '11': { class_type: 'Krea2EditGroundedEncode', inputs: { clip: ['4', 0], prompt, image: ['7', 0], grounding_px: 768, system_prompt: '' } },
    '12': { class_type: 'Krea2EditGroundedEncode', inputs: { clip: ['4', 0], prompt: '', image: ['7', 0], grounding_px: 768, system_prompt: '' } },
    '13': {
      class_type: 'KSampler',
      inputs: {
        model: ['10', 0],
        seed,
        steps: 8,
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

function buildQwenExpandPrompt({ idea, mode, durationSec, noMusic = true, imageInputName = '', seed = 20261208 }) {
  const modeLabel =
    mode === 'ref2v'
      ? '全参考模式(Reference to Video)'
      : mode === 'fl2v'
        ? '首尾帧视频(FL2VA)'
        : mode === 't2v'
          ? '文生视频(T2VA)'
          : '首帧图生视频(I2VA)';

  const extraRule = noMusic ? ' 全程无背景音乐，无字幕，保留真实环境音与动作声。' : ' 无字幕。';
  const promptGraph = {
    '1': {
      class_type: 'QwenTE_ModelLoader',
      inputs: {
        '模型系列': 'Qwen3.5-VL',
        '主模型': MODELS.llm_4b,
        '视觉投影mmproj': MODELS.llm_4b_mmproj,
        '启用思考': false,
        '保留历史think': false,
        '上下文长度': 8192,
        'GPU层数': -1,
        'KV缓存K类型': '默认(F16)',
        'KV缓存V类型': '默认(F16)',
        'MoE专家上CPU': false,
        '前N层专家上CPU': 0,
        'Qwen3.8推理强度': 'xhigh',
        'MTP推测解码': '关闭',
        'MTP草稿token数': 2,
        'Flash Attention': '不开启',
        'MTP草稿模型': '无',
      },
    },
    '2': {
      class_type: 'TE_H3_Prompt_Enhancer',
      inputs: {
        '输入提示词': `${idea}${extraRule}`,
        '任务类型': modeLabel,
        '视频时长': Number(durationSec),
        '参考素材说明': '',
        '增强方式': '本地模板',
        api_key: '',
        api_base_url: '',
        model: '',
        max_output_tokens: 2048,
        temperature: 0.6,
      },
    },
    '3': {
      class_type: 'QwenTE_ImageInfer',
      inputs: {
        'qwen模型': ['1', 0],
        '输入模式': imageInputName ? '图片' : '文本',
        '提示词': ['2', 1],
        '系统提示词': '',
        '最多帧数': 24,
        '最大边长': 1024,
        '最大生成token': 2048,
        '温度': 0.65,
        top_p: 0.9,
        top_k: 20,
        '重复惩罚': 1.0,
        '频率惩罚': 0.0,
        '存在惩罚': 0.0,
        seed,
        '输出think块': false,
        '生成后自动卸载模型': true,
      },
    },
    '4': { class_type: 'ShowText|pysssss', inputs: { text: ['3', 0] } },
  };
  if (imageInputName) {
    promptGraph['5'] = { class_type: 'LoadImage', inputs: { image: imageInputName } };
    promptGraph['3'].inputs['图片'] = ['5', 0];
  }
  return promptGraph;
}

function buildH3SegmentPrompt({
  mode,
  prompt,
  width,
  height,
  frames,
  steps,
  seed,
  firstFrameInput = '',
  lastFrameInput = '',
  refInputs = [],
  prefix,
  quality = 'high',
}) {
  const preset = QUALITY_PRESETS[quality] || QUALITY_PRESETS.high;
  const actualSteps = steps || preset.steps;
  const isRef2v = mode === 'ref2v';
  const unetName = isRef2v ? MODELS.h3_ref2va : MODELS.h3_fl2va;

  const g = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unetName, weight_dtype: 'default' } },
    '2': { class_type: 'MiniMaxH3MemoryEfficientSageAttentionPatch', inputs: { model: ['1', 0] } },
    '3': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['2', 0], lora_name: preset.lora, strength_model: preset.loraStrength } },
    '4': { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.h3_clip, type: 'minimax', device: 'default' } },
    '5': { class_type: 'VAELoader', inputs: { vae_name: MODELS.h3_video_vae } },
    '6': { class_type: 'VAELoader', inputs: { vae_name: MODELS.h3_audio_vae } },
  };

  let nextId = 20;
  const addResizedImage = (inputName) => {
    const loadId = String(nextId++);
    const resId = String(nextId++);
    g[loadId] = { class_type: 'LoadImage', inputs: { image: inputName } };
    g[resId] = {
      class_type: 'ImageResizeKJv2',
      inputs: {
        image: [loadId, 0],
        width,
        height,
        upscale_method: 'lanczos',
        keep_proportion: 'crop',
        pad_color: '0, 0, 0',
        crop_position: 'center',
        divisible_by: 32,
        device: 'cpu',
      },
    };
    return resId;
  };

  if (isRef2v) {
    const refNodeInputs = {
      clip: ['4', 0],
      vae: ['5', 0],
      audio_vae: ['6', 0],
      prompt,
      width,
      height,
      length: frames,
      ref_image_size: 'max',
    };
    refInputs.slice(0, 3).forEach((inp, idx) => {
      const resId = addResizedImage(inp);
      refNodeInputs[`ref_images.ref_image_${idx}`] = [resId, 0];
    });
    g['9'] = { class_type: 'MiniMaxH3ReferenceToVideo', inputs: refNodeInputs };
  } else {
    const i2vInputs = {
      clip: ['4', 0],
      vae: ['5', 0],
      prompt,
      width,
      height,
      length: frames,
    };
    if (firstFrameInput) {
      i2vInputs.first_frame = [addResizedImage(firstFrameInput), 0];
    }
    if (lastFrameInput) {
      i2vInputs.last_frame = [addResizedImage(lastFrameInput), 0];
    }
    g['9'] = { class_type: 'MiniMaxH3ImageToVideo', inputs: i2vInputs };
  }

  g['10'] = { class_type: 'BasicGuider', inputs: { model: ['3', 0], conditioning: ['9', 0] } };
  g['11'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } };
  g['12'] = { class_type: 'BasicScheduler', inputs: { model: ['1', 0], scheduler: 'simple', steps: actualSteps, denoise: 1.0 } };
  g['13'] = { class_type: 'RandomNoise', inputs: { noise_seed: seed } };
  g['14'] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['13', 0],
      guider: ['10', 0],
      sampler: ['11', 0],
      sigmas: ['12', 0],
      latent_image: ['9', 1],
    },
  };
  g['15'] = { class_type: 'VAEDecode', inputs: { samples: ['14', 0], vae: ['5', 0] } };
  g['16'] = { class_type: 'VAEDecodeAudio', inputs: { samples: ['14', 0], vae: ['6', 0] } };
  g['17'] = { class_type: 'CreateVideo', inputs: { images: ['15', 0], audio: ['16', 0], fps: 24, bit_depth: 8 } };
  g['18'] = { class_type: 'SaveVideo', inputs: { video: ['17', 0], filename_prefix: prefix, format: 'auto', codec: 'auto' } };

  return g;
}

// ---------------- Plan Normalization ----------------

function normalizePlan(spec) {
  const aspect = ASPECT_PRESETS[spec.aspect_ratio] ? spec.aspect_ratio : '16:9';
  const dims = ASPECT_PRESETS[aspect];
  const quality = QUALITY_PRESETS[spec.quality] ? spec.quality : 'high';
  const style = VALID_STYLES.has(spec.style) ? spec.style : 'sfw';
  const mossDesft = Boolean(spec.moss_desft);
  const mossDesftStrength = Number(spec.moss_desft_strength ?? 0.8);
  const baseSeed = Number(spec.seed) || 2026120800;
  const noMusic = spec.music !== true;
  const silent = spec.silent === true;
  const audioDenoise = spec.audio_denoise !== false;

  const shots = (spec.shots || []).map((s, idx) => {
    const mode = s.mode || (s.target_end_keyframe || s.end_frame ? 'fl2v' : idx === 0 && !spec.hero?.image && !spec.hero?.prompt ? 't2v' : 'i2v');
    const { frames, actualSec } = snapH3Frames(s.duration_s || 6, 24);
    const preset = QUALITY_PRESETS[quality];
    const steps = Number(s.steps) || preset.steps;
    const estSec = Math.round((actualSec >= 7 ? preset.secPerStep8s : preset.secPerStep5s) * steps + 28);
    return {
      index: idx + 1,
      id: s.id || `shot_${String(idx + 1).padStart(2, '0')}`,
      mode,
      duration_s: Number(s.duration_s || 6),
      frames,
      actual_s: actualSec,
      steps,
      est_render_s: estSec,
      seamless_from_prev: s.seamless_from_prev !== undefined ? Boolean(s.seamless_from_prev) : idx > 0 && mode !== 'ref2v' && mode !== 't2v',
      start_keyframe: s.start_keyframe || null,
      end_keyframe: s.end_keyframe || null,
      ref_keyframes: Array.isArray(s.ref_keyframes) ? s.ref_keyframes : [],
      idea: s.idea || '',
      h3_prompt: s.h3_prompt || '',
      seed: Number(s.seed) || baseSeed + (idx + 1) * 101,
    };
  });

  const keyframes = (spec.keyframes || []).map((kf, idx) => ({
    id: kf.id || `kf_${idx + 1}`,
    source: kf.source || 'hero',
    edit_mode: kf.edit_mode || 'beside',
    prompt: kf.prompt || '',
    image: kf.image || null,
    seed: Number(kf.seed) || baseSeed + 50 + idx * 17,
  }));

  const totalActualSec = Number(shots.reduce((acc, s) => acc + s.actual_s, 0).toFixed(2));
  const estTotalSec =
    (spec.hero?.image ? 0 : MOSS_STYLES.has(style) ? 45 : 32) +
    keyframes.filter((k) => !k.image).length * 48 +
    shots.reduce((acc, s) => acc + s.est_render_s, 0) +
    20;

  return {
    name: (spec.name || 'long_video').replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '_'),
    aspect_ratio: aspect,
    dims,
    quality,
    style,
    moss_desft: mossDesft,
    moss_desft_strength: mossDesftStrength,
    no_music: noMusic,
    silent,
    audio_denoise: audioDenoise,
    base_seed: baseSeed,
    hero: {
      image: spec.hero?.image || null,
      prompt: spec.hero?.prompt || '',
      negative: spec.hero?.negative || '',
      seed: Number(spec.hero?.seed) || baseSeed + 1,
    },
    keyframes,
    shots,
    total_actual_s: totalActualSec,
    est_total_min: Number((estTotalSec / 60).toFixed(1)),
  };
}

// ---------------- Seamless Cinema Stitcher ----------------

function stitchCinemaVideo(segments, outPath, { silent = false, crossfadeSec = 0.06, audioDenoise = true } = {}) {
  if (!segments.length) throw new Error('没有可拼接的视频分段');
  ensureDir(path.dirname(outPath));

  const denoiseChain = audioDenoise ? ',highpass=f=70,afftdn=nf=-28' : '';

  if (segments.length === 1) {
    const args = ['-y', '-i', segments[0].videoPath, '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p'];
    if (silent) {
      args.push('-an');
    } else {
      if (audioDenoise) args.push('-af', 'highpass=f=70,afftdn=nf=-28');
      args.push('-c:a', 'aac', '-b:a', '192k');
    }
    args.push('-movflags', '+faststart', outPath);
    runFfmpeg(args, 'single_finalize');
    return;
  }

  // Build filter_complex:
  // - Continuous handoff segments drop frame 0 (duplicate of prev tail) to eliminate 1-frame freeze!
  // - Audio uses smooth triangular acrossfade (60ms) + optional light denoise (highpass 70Hz + afftdn -28dB)
  const inputs = [];
  const vParts = [];
  const aParts = [];
  let hasAllAudio = !silent;

  segments.forEach((seg, i) => {
    inputs.push('-i', seg.videoPath);
    const info = probeMedia(seg.videoPath);
    if (!info?.hasAudio) hasAllAudio = false;
    if (i > 0 && seg.seamlessFromPrev) {
      vParts.push(`[${i}:v]trim=start_frame=1,setpts=PTS-STARTPTS,fps=24[v${i}]`);
    } else {
      vParts.push(`[${i}:v]setpts=PTS-STARTPTS,fps=24[v${i}]`);
    }
    if (hasAllAudio) {
      const aTrim = i > 0 && seg.seamlessFromPrev ? 'atrim=start=0.0417,asetpts=PTS-STARTPTS,' : 'asetpts=PTS-STARTPTS,';
      aParts.push(`[${i}:a]${aTrim}aresample=48000,aformat=channel_layouts=stereo[a${i}]`);
    }
  });

  const vConcatIn = segments.map((_, i) => `[v${i}]`).join('');
  const filters = [...vParts, `${vConcatIn}concat=n=${segments.length}:v=1:a=0[vout]`];

  let audioMap = [];
  if (hasAllAudio) {
    filters.push(...aParts);
    let prevA = 'a0';
    for (let i = 1; i < segments.length; i++) {
      const isLast = i === segments.length - 1;
      const nextA = isLast ? (audioDenoise ? 'amix_raw' : 'aout') : `amix${i}`;
      filters.push(`[${prevA}][a${i}]acrossfade=d=${crossfadeSec}:c1=tri:c2=tri[${nextA}]`);
      prevA = nextA;
    }
    if (audioDenoise) {
      filters.push(`[amix_raw]highpass=f=70,afftdn=nf=-28[aout]`);
    }
    audioMap = ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'];
  } else {
    audioMap = ['-an'];
  }

  const args = [
    '-y',
    ...inputs,
    '-filter_complex', filters.join(';'),
    '-map', '[vout]',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '18',
    '-pix_fmt', 'yuv420p',
    ...audioMap,
    '-movflags', '+faststart',
    outPath,
  ];
  runFfmpeg(args, 'cinema_stitch');
}

function buildQaStoryboard(videoPath, outPng, cols = 4, rows = 3) {
  const info = probeMedia(videoPath);
  const dur = Math.max(1, info?.duration || 10);
  const totalCells = cols * rows;
  const fpsVal = (totalCells / dur).toFixed(4);
  runFfmpeg(
    [
      '-y',
      '-i', videoPath,
      '-vf', `fps=${fpsVal},scale=320:-2,tile=${cols}x${rows}:padding=3:margin=3:color=0x111827`,
      '-frames:v', '1',
      outPng,
    ],
    'qa_storyboard',
  );
}

// ---------------- Main Orchestrator Pipeline ----------------

async function executeRun(specPath, opts = {}) {
  const rawSpec = JSON.parse(fs.readFileSync(path.resolve(specPath), 'utf8'));
  const plan = normalizePlan(rawSpec);
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const runDir = opts.resumeDir
    ? path.resolve(opts.resumeDir)
    : ensureDir(path.join(RUNS_ROOT, `${ts}_${plan.name}`));
  const kfDir = ensureDir(path.join(runDir, 'keyframes'));
  const segDir = ensureDir(path.join(runDir, 'segments'));

  const stateFile = path.join(runDir, 'state.json');
  const state = fs.existsSync(stateFile)
    ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    : {
        name: plan.name,
        runDir,
        startedAt: new Date().toISOString(),
        keyframes: {},
        prompts: {},
        segments: {},
        finalVideo: null,
        qaStoryboard: null,
      };
  const saveState = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  fs.writeFileSync(path.join(runDir, 'plan.json'), JSON.stringify(plan, null, 2), 'utf8');

  if (opts.dryRun) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  await ensureComfyOnline();

  const needHeroGen = !plan.hero.image && !state.keyframes.hero;
  const needKfGens = plan.keyframes.filter((k) => !k.image && !state.keyframes[k.id]).length;
  const needPromptCompiles = plan.shots.filter((s) => !s.h3_prompt && !state.prompts[s.id]).length;
  const totalWorkUnits = (needHeroGen ? 1 : 0) + needKfGens + (needPromptCompiles > 0 ? 1 : 0) + plan.shots.length + 1;
  let completedUnits = 0;
  const tStart = Date.now();

  console.log(`[START] ${plan.name} | ${plan.shots.length} shots (${plan.total_actual_s}s) | ${plan.aspect_ratio} ${plan.dims.videoW}x${plan.dims.videoH} | quality=${plan.quality} | est ~${plan.est_total_min}m`);
  logProg(plan.name, completedUnits, totalWorkUnits, '初始化完成，开始 Phase 1 关键帧工厂', tStart);

  // -------- PHASE 1: KEYFRAME STUDIO (Hero + Krea2 Identity Edit V2) --------
  let loadedFamily = null;
  if (!opts.stitchOnly) {
    if (plan.hero.image) {
      const dst = path.join(kfDir, 'hero.png');
      fs.copyFileSync(path.resolve(plan.hero.image), dst);
      state.keyframes.hero = dst;
      saveState();
    } else if (!state.keyframes.hero) {
      if (!plan.hero.prompt) throw new Error('未提供 hero.image 时必须提供 hero.prompt');
      const useMossHero = MOSS_STYLES.has(plan.style);
      console.log(
        `[KF] 使用 ${useMossHero ? 'MOSS-Image + Spectrum' : 'Krea2'} 生成 Hero 锚点 (${plan.dims.imgW}x${plan.dims.imgH}, style=${plan.style}${plan.moss_desft ? ', de-SFT' : ''})...`,
      );
      const g = useMossHero
        ? buildMossT2iPrompt({
            prompt: plan.hero.prompt,
            negative: plan.hero.negative,
            width: plan.dims.imgW,
            height: plan.dims.imgH,
            seed: plan.hero.seed,
            style: plan.style,
            mossDesft: plan.moss_desft,
            desftStrength: plan.moss_desft_strength,
            prefix: `lvd/${plan.name}_hero`,
          })
        : buildKrea2T2iPrompt({
            prompt: plan.hero.prompt,
            width: plan.dims.imgW,
            height: plan.dims.imgH,
            seed: plan.hero.seed,
            style: plan.style,
            prefix: `lvd/${plan.name}_hero`,
          });
      const res = await runComfyPrompt(g, { timeoutSec: 300 });
      const outPath = path.join(kfDir, 'hero.png');
      fs.copyFileSync(res.files[0].path, outPath);
      state.keyframes.hero = outPath;
      loadedFamily = useMossHero ? 'moss' : 'krea2';
      saveState();
      completedUnits++;
      logProg(plan.name, completedUnits, totalWorkUnits, `Hero 锚点完成 (${res.elapsedSec}s)`, tStart);
    }

    for (const kf of plan.keyframes) {
      if (state.keyframes[kf.id] && fs.existsSync(state.keyframes[kf.id])) continue;
      if (kf.image) {
        const dst = path.join(kfDir, `${kf.id}.png`);
        fs.copyFileSync(path.resolve(kf.image), dst);
        state.keyframes[kf.id] = dst;
        saveState();
        continue;
      }
      const isMossRefKf = kf.edit_mode === 'moss_ref' || kf.edit_mode === 'moss_face_ref';
      const targetKfFamily = isMossRefKf ? 'moss' : 'krea2';
      if (loadedFamily && loadedFamily !== targetKfFamily) {
        console.log(`[VRAM] 切换图像家族 ${loadedFamily} -> ${targetKfFamily}，释放旧模型...`);
        await freeComfyVram();
        loadedFamily = null;
      }
      const srcPath = state.keyframes[kf.source] || state.keyframes.hero;
      if (!srcPath) throw new Error(`关键帧 ${kf.id} 找不到参考源 ${kf.source}`);
      const uploaded = await uploadImageToComfy(srcPath, 'lvd_work');
      console.log(`[KF] ${isMossRefKf ? 'MOSS VLM 角色参考' : 'Krea2 Edit V2'} (${kf.edit_mode}) 生成关键帧 ${kf.id}...`);
      const g = isMossRefKf
        ? buildMossCharRefPrompt({
            sourceInputName: uploaded,
            prompt: kf.prompt,
            width: plan.dims.imgW,
            height: plan.dims.imgH,
            seed: kf.seed,
            style: MOSS_STYLES.has(plan.style) ? plan.style : 'anime',
            faceCrop: kf.edit_mode === 'moss_face_ref',
            imageStrength: Number(kf.image_strength ?? 1.4),
            mossDesft: plan.moss_desft,
            desftStrength: plan.moss_desft_strength,
            prefix: `lvd/${plan.name}_${kf.id}`,
          })
        : buildKrea2EditV2Prompt({
            sourceInputName: uploaded,
            prompt: kf.prompt,
            width: plan.dims.imgW,
            height: plan.dims.imgH,
            seed: kf.seed,
            editMode: kf.edit_mode,
            style: plan.style === 'artistic' ? 'artistic' : 'sfw',
            prefix: `lvd/${plan.name}_${kf.id}`,
          });
      const res = await runComfyPrompt(g, { timeoutSec: 300 });
      const outPath = path.join(kfDir, `${kf.id}.png`);
      fs.copyFileSync(res.files[0].path, outPath);
      state.keyframes[kf.id] = outPath;
      loadedFamily = targetKfFamily;
      saveState();
      completedUnits++;
      logProg(plan.name, completedUnits, totalWorkUnits, `关键帧 ${kf.id} 完成 (${res.elapsedSec}s)`, tStart);
    }

    if (loadedFamily) {
      await freeComfyVram();
      loadedFamily = null;
    }

    if (opts.keyframesOnly) {
      console.log(`[DONE] ${plan.name} keyframes-only | dir=${kfDir}`);
      return;
    }

    // -------- PHASE 2: PROMPT COMPILER (Qwen3.5-4B-Uncensored) --------
    if (needPromptCompiles > 0) {
      for (const shot of plan.shots) {
        if (shot.h3_prompt || state.prompts[shot.id]) continue;
        const idea = shot.idea || plan.hero.prompt;
        let refImg = '';
        const kfRef = shot.start_keyframe ? state.keyframes[shot.start_keyframe] : state.keyframes.hero;
        if (kfRef && fs.existsSync(kfRef)) refImg = await uploadImageToComfy(kfRef, 'lvd_work');
        console.log(`[LLM] Qwen3.5-4B-Uncensored 编译 ${shot.id} (${shot.mode}, ${shot.actual_s}s) 提示词...`);
        const g = buildQwenExpandPrompt({
          idea,
          mode: shot.mode,
          durationSec: shot.actual_s,
          noMusic: plan.no_music,
          imageInputName: refImg,
          seed: shot.seed,
        });
        const res = await runComfyPrompt(g, { timeoutSec: 180 });
        const compiled = (res.texts[0] || '').trim();
        state.prompts[shot.id] = compiled || idea;
        saveState();
      }
      await freeComfyVram();
      completedUnits++;
      logProg(plan.name, completedUnits, totalWorkUnits, '全部 H3 提示词编译完成', tStart);
    }

    // -------- PHASE 3: VIDEO SEGMENT RENDERING (MiniMax H3) --------
    for (let i = 0; i < plan.shots.length; i++) {
      const shot = plan.shots[i];
      if (state.segments[shot.id]?.videoPath && fs.existsSync(state.segments[shot.id].videoPath)) {
        console.log(`[SKIP] 已有已完成分段 ${shot.id}`);
        completedUnits++;
        continue;
      }

      // Recover pre-existing rendered MP4 on disk when resuming after a post-process interruption
      const preExistingMp4 = path.join(segDir, `${shot.id}.mp4`);
      if (opts.resumeDir && fs.existsSync(preExistingMp4) && fs.statSync(preExistingMp4).size > 50_000) {
        console.log(`[RECOVER] 检测到磁盘已有 ${shot.id}.mp4，直接抽帧校验复用`);
        const firstPng = extractFrame(preExistingMp4, path.join(segDir, `${shot.id}_first.png`), 'first');
        const tailPng = extractFrame(preExistingMp4, path.join(segDir, `${shot.id}_tail.png`), 'tail');
        const mediaInfo = probeMedia(preExistingMp4);
        const startRef = shot.start_keyframe && state.keyframes[shot.start_keyframe] ? state.keyframes[shot.start_keyframe] : (i === 0 ? state.keyframes.hero : '');
        const endRef = shot.end_keyframe && state.keyframes[shot.end_keyframe] ? state.keyframes[shot.end_keyframe] : '';
        state.segments[shot.id] = {
          id: shot.id,
          mode: shot.mode,
          seamlessFromPrev: shot.seamless_from_prev,
          videoPath: preExistingMp4,
          firstPng,
          tailPng,
          durationSec: mediaInfo?.duration || shot.actual_s,
          hasAudio: Boolean(mediaInfo?.hasAudio),
          sizeMB: mediaInfo?.sizeMB || 0,
          renderSec: 0,
          attempts: 0,
          seed: shot.seed,
          startSsim: startRef ? computeSsim(startRef, firstPng) : null,
          endSsim: endRef ? computeSsim(endRef, tailPng) : null,
        };
        saveState();
        completedUnits++;
        logProg(plan.name, completedUnits, totalWorkUnits, `复用 ${shot.id} (startSSIM=${state.segments[shot.id].startSsim ?? '-'}, endSSIM=${state.segments[shot.id].endSsim ?? '-'})`, tStart);
        continue;
      }

      const targetFamily = shot.mode === 'ref2v' ? 'h3_ref2va' : 'h3_fl2va';
      if (loadedFamily && loadedFamily !== targetFamily) {
        console.log(`[VRAM] 切换模型家族 ${loadedFamily} -> ${targetFamily}，释放旧模型...`);
        await freeComfyVram();
      }

      // Resolve start / end / ref images
      let firstFrameLocal = '';
      if (shot.start_keyframe && state.keyframes[shot.start_keyframe]) {
        firstFrameLocal = state.keyframes[shot.start_keyframe];
      } else if (i === 0 && shot.mode !== 't2v' && shot.mode !== 'ref2v') {
        firstFrameLocal = state.keyframes.hero;
      } else if (i > 0 && shot.seamless_from_prev) {
        const prevSeg = state.segments[plan.shots[i - 1].id];
        if (!prevSeg?.tailPng || !fs.existsSync(prevSeg.tailPng)) {
          throw new Error(`分段 ${shot.id} 需要上一段尾帧，但 ${plan.shots[i - 1].id} 尾帧缺失`);
        }
        firstFrameLocal = prevSeg.tailPng;
      }

      let lastFrameLocal = '';
      if (shot.end_keyframe && state.keyframes[shot.end_keyframe]) {
        lastFrameLocal = state.keyframes[shot.end_keyframe];
      }

      const refLocals = [];
      if (shot.mode === 'ref2v') {
        const refIds = shot.ref_keyframes.length ? shot.ref_keyframes : ['hero'];
        for (const rid of refIds) {
          if (state.keyframes[rid]) refLocals.push(state.keyframes[rid]);
        }
      }

      const firstInput = firstFrameLocal ? await uploadImageToComfy(firstFrameLocal, 'lvd_work') : '';
      const lastInput = lastFrameLocal ? await uploadImageToComfy(lastFrameLocal, 'lvd_work') : '';
      const refInputs = [];
      for (const rl of refLocals) refInputs.push(await uploadImageToComfy(rl, 'lvd_work'));

      const h3Prompt = shot.h3_prompt || state.prompts[shot.id] || shot.idea;
      let attempts = 0;
      let lastErr = null;
      let segRecord = null;

      while (attempts < 2 && !segRecord) {
        attempts++;
        const curSeed = shot.seed + (attempts - 1) * 7777;
        console.log(
          `[RENDER] ${shot.id} (${shot.mode}, ${shot.actual_s}s=${shot.frames}f, ${shot.steps} steps, attempt ${attempts})...`,
        );
        try {
          const g = buildH3SegmentPrompt({
            mode: shot.mode,
            prompt: h3Prompt,
            width: plan.dims.videoW,
            height: plan.dims.videoH,
            frames: shot.frames,
            steps: shot.steps,
            seed: curSeed,
            firstFrameInput: firstInput,
            lastFrameInput: lastInput,
            refInputs,
            prefix: `lvd/${plan.name}_${shot.id}`,
            quality: plan.quality,
          });
          const res = await runComfyPrompt(g, { timeoutSec: 900 });
          const mp4Out = res.files.find((f) => /\.mp4$/i.test(f.filename)) || res.files[0];
          if (!mp4Out || !fs.existsSync(mp4Out.path)) throw new Error('ComfyUI 未产出 MP4 文件');

          const localMp4 = path.join(segDir, `${shot.id}.mp4`);
          fs.copyFileSync(mp4Out.path, localMp4);
          const firstPng = extractFrame(localMp4, path.join(segDir, `${shot.id}_first.png`), 'first');
          const tailPng = extractFrame(localMp4, path.join(segDir, `${shot.id}_tail.png`), 'tail');
          const mediaInfo = probeMedia(localMp4);

          const startSsim = firstFrameLocal ? computeSsim(firstFrameLocal, firstPng) : null;
          const endSsim = lastFrameLocal ? computeSsim(lastFrameLocal, tailPng) : null;

          segRecord = {
            id: shot.id,
            mode: shot.mode,
            seamlessFromPrev: shot.seamless_from_prev,
            videoPath: localMp4,
            firstPng,
            tailPng,
            durationSec: mediaInfo?.duration || shot.actual_s,
            hasAudio: Boolean(mediaInfo?.hasAudio),
            sizeMB: mediaInfo?.sizeMB || 0,
            renderSec: res.elapsedSec,
            attempts,
            seed: curSeed,
            startSsim,
            endSsim,
          };
          loadedFamily = targetFamily;
        } catch (err) {
          lastErr = err;
          console.error(`[WARN] ${shot.id} attempt ${attempts} failed: ${err.message}`);
          await freeComfyVram();
          loadedFamily = null;
        }
      }

      if (!segRecord) throw lastErr || new Error(`${shot.id} 渲染失败`);
      state.segments[shot.id] = segRecord;
      saveState();
      completedUnits++;
      logProg(
        plan.name,
        completedUnits,
        totalWorkUnits,
        `${shot.id} 完成 (${segRecord.renderSec}s, startSSIM=${segRecord.startSsim ?? '-'}, endSSIM=${segRecord.endSsim ?? '-'})`,
        tStart,
      );
    }

    await freeComfyVram();
  }

  // -------- PHASE 4: SEAMLESS CINEMA STITCH & QA STORYBOARD --------
  const orderedSegments = plan.shots.map((s) => state.segments[s.id]).filter(Boolean);
  const finalVideo = path.join(runDir, `${plan.name}_final.mp4`);
  const qaBoard = path.join(runDir, `${plan.name}_qa_storyboard.png`);
  console.log(`[STITCH] 正在无痕拼接 ${orderedSegments.length} 段视频 -> ${finalVideo}`);
  stitchCinemaVideo(orderedSegments, finalVideo, { silent: plan.silent, crossfadeSec: 0.06, audioDenoise: plan.audio_denoise });
  buildQaStoryboard(finalVideo, qaBoard, 4, 3);
  const finalInfo = probeMedia(finalVideo);

  state.finalVideo = finalVideo;
  state.qaStoryboard = qaBoard;
  state.finishedAt = new Date().toISOString();
  saveState();

  const report = {
    name: plan.name,
    runDir,
    finalVideo,
    qaStoryboard: qaBoard,
    finalMedia: finalInfo,
    aspectRatio: plan.aspect_ratio,
    quality: plan.quality,
    totalElapsedMin: Number(((Date.now() - tStart) / 60000).toFixed(1)),
    keyframes: state.keyframes,
    segments: orderedSegments,
  };
  fs.writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');

  const mdLines = [
    `# 长视频成片报告：${plan.name}`,
    '',
    `- **成品视频**：\`${finalVideo}\`（${finalInfo?.duration?.toFixed(2) || '?'}s · ${finalInfo?.width}×${finalInfo?.height} · ${finalInfo?.sizeMB} MB · 音轨：${finalInfo?.hasAudio ? '有' : '无'}）`,
    `- **质检分镜图**：\`${qaBoard}\``,
    `- **总耗时**：${report.totalElapsedMin} 分钟`,
    '',
    '| 分镜 | 模式 | 衔接 | 实际时长 | 渲染耗时 | 起始 SSIM | 目标尾帧 SSIM |',
    '|---|---|---|---|---|---|---|',
    ...orderedSegments.map(
      (s) =>
        `| ${s.id} | ${s.mode} | ${s.seamlessFromPrev ? '无缝去重帧' : '硬切/起镜'} | ${s.durationSec.toFixed(2)}s | ${s.renderSec}s | ${s.startSsim ?? '-'} | ${s.endSsim ?? '-'} |`,
    ),
  ];
  fs.writeFileSync(path.join(runDir, 'report.md'), mdLines.join('\n'), 'utf8');

  completedUnits = totalWorkUnits;
  logProg(plan.name, completedUnits, totalWorkUnits, `全部完成 -> ${path.basename(finalVideo)}`, tStart);
  console.log(`[DONE] ${plan.name} | ${finalInfo?.duration?.toFixed(2)}s (${finalInfo?.sizeMB} MB) in ${report.totalElapsedMin}m | ${finalVideo}`);
}

// ---------------- CLI Entrypoint ----------------

function parseCli(argv) {
  const cmd = argv[0] || 'help';
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--spec' || a === '-s') opts.spec = argv[++i];
    else if (a === '--resume') opts.resumeDir = argv[++i];
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--keyframes-only') opts.keyframesOnly = true;
    else if (a === '--stitch-only') opts.stitchOnly = true;
    else if (a === '--idea' || a === '--prompt') opts.prompt = argv[++i];
    else if (a === '--hero' || a === '--image' || a === '--ref') opts.hero = argv[++i];
    else if (a === '--mode') opts.mode = argv[++i];
    else if (a === '--strength') opts.strength = Number(argv[++i]);
    else if (a === '--face-crop') opts.faceCrop = true;
    else if (a === '--full-ref') opts.faceCrop = false;
    else if (a === '--duration') opts.duration = Number(argv[++i]);
    else if (a === '--aspect') opts.aspect = argv[++i];
    else if (a === '--style') opts.style = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--no-music') opts.noMusic = true;
  }
  return { cmd, opts };
}

const { cmd, opts } = parseCli(process.argv.slice(2));

if (cmd === 'plan' && opts.spec) {
  const plan = normalizePlan(JSON.parse(fs.readFileSync(path.resolve(opts.spec), 'utf8')));
  console.log(JSON.stringify(plan, null, 2));
} else if (cmd === 'run' && opts.spec) {
  await executeRun(opts.spec, opts);
} else if (cmd === 'expand' && opts.prompt) {
  await ensureComfyOnline();
  const g = buildQwenExpandPrompt({
    idea: opts.prompt,
    mode: opts.mode || 'i2v',
    durationSec: opts.duration || 8,
    noMusic: opts.noMusic !== false,
  });
  const res = await runComfyPrompt(g, { timeoutSec: 180 });
  const text = res.texts[0] || '';
  if (opts.out) fs.writeFileSync(path.resolve(opts.out), text, 'utf8');
  console.log(text);
} else if (cmd === 'keyframe' && opts.hero && opts.prompt && opts.out) {
  await ensureComfyOnline();
  const dims = ASPECT_PRESETS[opts.aspect || '16:9'] || ASPECT_PRESETS['16:9'];
  const up = await uploadImageToComfy(opts.hero, 'lvd_work');
  const g = buildKrea2EditV2Prompt({
    sourceInputName: up,
    prompt: opts.prompt,
    width: dims.imgW,
    height: dims.imgH,
    seed: Date.now() % 1_000_000_000,
    editMode: opts.mode || 'beside',
    style: opts.style || 'sfw',
    prefix: 'lvd/manual_kf',
  });
  const res = await runComfyPrompt(g, { timeoutSec: 300 });
  ensureDir(path.dirname(path.resolve(opts.out)));
  fs.copyFileSync(res.files[0].path, path.resolve(opts.out));
  await freeComfyVram();
  console.log(JSON.stringify({ ok: true, out: path.resolve(opts.out), elapsedSec: res.elapsedSec }));
} else if (cmd === 'anime2real' && opts.hero && opts.out) {
  await ensureComfyOnline();
  const dims = ASPECT_PRESETS[opts.aspect || '1:1'] || ASPECT_PRESETS['1:1'];
  const up = await uploadImageToComfy(opts.hero, 'lvd_work');
  const g = buildMossAnime2RealPrompt({
    sourceInputName: up,
    prompt: opts.prompt || undefined,
    width: dims.imgW,
    height: dims.imgH,
    seed: Date.now() % 1_000_000_000,
    prefix: 'lvd/anime2real',
  });
  const res = await runComfyPrompt(g, { timeoutSec: 300 });
  ensureDir(path.dirname(path.resolve(opts.out)));
  fs.copyFileSync(res.files[0].path, path.resolve(opts.out));
  await freeComfyVram();
  console.log(JSON.stringify({ ok: true, out: path.resolve(opts.out), elapsedSec: res.elapsedSec }));
} else if (cmd === 'moss-ref' && opts.hero && opts.prompt && opts.out) {
  await ensureComfyOnline();
  const dims = ASPECT_PRESETS[opts.aspect || '3:4'] || ASPECT_PRESETS['3:4'];
  const up = await uploadImageToComfy(opts.hero, 'lvd_work');
  const g = buildMossCharRefPrompt({
    sourceInputName: up,
    prompt: opts.prompt,
    width: dims.imgW,
    height: dims.imgH,
    seed: Date.now() % 1_000_000_000,
    style: opts.style || 'anime',
    faceCrop: opts.faceCrop !== false,
    imageStrength: Number.isFinite(opts.strength) ? opts.strength : 1.4,
    prefix: 'lvd/moss_char_ref',
  });
  const res = await runComfyPrompt(g, { timeoutSec: 300 });
  ensureDir(path.dirname(path.resolve(opts.out)));
  fs.copyFileSync(res.files[0].path, path.resolve(opts.out));
  await freeComfyVram();
  console.log(JSON.stringify({ ok: true, out: path.resolve(opts.out), elapsedSec: res.elapsedSec }));
} else {
  console.log(`long-video-director CLI
用法：
  director plan --spec <story.json>                                预览分段帧数、总时长与耗时估算
  director run  --spec <story.json> [--resume <dir>] [--keyframes-only] [--stitch-only]
  director expand --prompt "<短描述>" --duration 8 --mode fl2v|i2v|ref2v [--no-music]
  director keyframe --hero <hero.png> --prompt "<变化>" --mode beside|aligned --out <out.png>
  director moss-ref --ref <char.png> --prompt "<新场景/服装>" --out <out.png> [--aspect 3:4|16:9|9:16] [--face-crop|--full-ref] [--strength 1.4] [--style anime|anime_cel]
  director anime2real --image <anime.png> --out <real.png> [--aspect 1:1|16:9|9:16|3:4|4:3] [--prompt "<微调>"]`);
  process.exit(cmd === 'help' ? 0 : 2);
}
