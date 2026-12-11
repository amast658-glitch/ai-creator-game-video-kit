import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const FLOW_URL = 'https://flow.google.com';
export const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
export const DEFAULT_COMFY_ROOT = 'D:\\videoout\\ComfyUI_windows_portable-G313';
export const DEFAULT_COMFY_OUTPUT = path.join(DEFAULT_COMFY_ROOT, 'ComfyUI', 'output');
export const DEFAULT_COMFY_INPUT = path.join(DEFAULT_COMFY_ROOT, 'ComfyUI', 'input');
export const DEFAULT_FLOW_OUTPUT = path.join(DEFAULT_COMFY_OUTPUT, 'from_flow');
export const DEFAULT_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'flow-bridge');

const DEFAULT_CONFIG = {
  flowUrl: FLOW_URL,
  defaultOutputDir: DEFAULT_FLOW_OUTPUT,
  comfyInputDir: DEFAULT_COMFY_INPUT,
  quota: {
    remaining: 1000,
    monthlyLimit: 1000,
    minCreditsReserve: 50,
    estimatedCost: {
      create_image: 10,
      text_to_video_fast: 20,
      frames_to_video_fast: 20,
      ingredients_to_video_fast: 20,
      veo_quality: 100,
    },
    updatedAt: null,
  },
  policy: {
    maxFlowDurationSec: 10,
    allowNsfwOnCloud: false,
    preferFlowForSfwShortClips: true,
    autoCopyToComfyInput: false,
  },
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return structuredClone(fallback);
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return structuredClone(fallback);
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function getDataPaths(dataDir = DEFAULT_DATA_DIR) {
  const root = dataDir || DEFAULT_DATA_DIR;
  ensureDir(root);
  const pendingDir = ensureDir(path.join(root, 'queue', 'pending'));
  const archiveDir = ensureDir(path.join(root, 'queue', 'archived'));
  return {
    root,
    configFile: path.join(root, 'config.json'),
    jobsFile: path.join(root, 'jobs.json'),
    pendingDir,
    archiveDir,
  };
}

export function loadConfig(dataDir) {
  const { configFile } = getDataPaths(dataDir);
  const saved = safeReadJson(configFile, {});
  return {
    ...DEFAULT_CONFIG,
    ...saved,
    quota: {
      ...DEFAULT_CONFIG.quota,
      ...(saved.quota || {}),
      estimatedCost: {
        ...DEFAULT_CONFIG.quota.estimatedCost,
        ...(saved.quota?.estimatedCost || {}),
      },
    },
    policy: {
      ...DEFAULT_CONFIG.policy,
      ...(saved.policy || {}),
    },
  };
}

export function updateConfig(dataDir, patch = {}) {
  const { configFile } = getDataPaths(dataDir);
  const cur = loadConfig(dataDir);
  if (patch.remaining != null) {
    cur.quota.remaining = Math.max(0, Number(patch.remaining));
    cur.quota.updatedAt = new Date().toISOString();
  }
  if (patch.monthly_limit != null) cur.quota.monthlyLimit = Math.max(0, Number(patch.monthly_limit));
  if (patch.min_credits_reserve != null) cur.quota.minCreditsReserve = Math.max(0, Number(patch.min_credits_reserve));
  if (patch.max_flow_duration_sec != null) cur.policy.maxFlowDurationSec = Math.max(1, Number(patch.max_flow_duration_sec));
  if (patch.auto_copy_to_comfy_input != null) cur.policy.autoCopyToComfyInput = Boolean(patch.auto_copy_to_comfy_input);
  if (patch.default_output_dir) cur.defaultOutputDir = path.resolve(patch.default_output_dir);
  writeJsonAtomic(configFile, cur);
  return cur;
}

export function loadJobs(dataDir) {
  const { jobsFile } = getDataPaths(dataDir);
  const arr = safeReadJson(jobsFile, []);
  return Array.isArray(arr) ? arr : [];
}

function saveJobs(dataDir, jobs) {
  const { jobsFile } = getDataPaths(dataDir);
  writeJsonAtomic(jobsFile, jobs.slice(0, 100));
}

export function detectActiveConversationId(explicitId = '') {
  if (explicitId && fs.existsSync(path.join(DEFAULT_BRAIN_ROOT, explicitId))) {
    return explicitId;
  }
  if (process.env.ANTIGRAVITY_CONVERSATION_ID) {
    const envId = process.env.ANTIGRAVITY_CONVERSATION_ID;
    if (fs.existsSync(path.join(DEFAULT_BRAIN_ROOT, envId))) return envId;
  }
  if (!fs.existsSync(DEFAULT_BRAIN_ROOT)) return explicitId || '';
  let best = { id: '', mtime: 0 };
  for (const d of fs.readdirSync(DEFAULT_BRAIN_ROOT, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const tl = path.join(DEFAULT_BRAIN_ROOT, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tl)) continue;
    try {
      const mtime = fs.statSync(tl).mtimeMs;
      if (mtime > best.mtime) best = { id: d.name, mtime };
    } catch {
      /* ignore */
    }
  }
  return best.id || explicitId || '';
}

/**
 * Pure-Node image header inspector (PNG / JPEG / WEBP) — zero external dependencies.
 */
export function inspectImageHeader(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(Math.min(65536, stat.size));
  fs.readSync(fd, buf, 0, buf.length, 0);
  fs.closeSync(fd);

  let format = 'unknown';
  let width = null;
  let height = null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR at offset 16..24
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    format = 'png';
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
  }
  // JPEG: FF D8
  else if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    format = 'jpg';
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9) continue;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (offset + 7 < buf.length) {
          height = buf.readUInt16BE(offset + 3);
          width = buf.readUInt16BE(offset + 5);
        }
        break;
      }
      if (segLen < 2) break;
      offset += segLen;
    }
  }
  // WEBP: RIFF....WEBP
  else if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    format = 'webp';
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    } else if (chunk === 'VP8 ' && buf.length >= 30) {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
      width = 1 + (((b1 & 0x3f) << 8) | b0);
      height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    }
  }

  let orientation = 'unknown';
  if (width && height) {
    if (width > height * 1.05) orientation = 'landscape';
    else if (height > width * 1.05) orientation = 'portrait';
    else orientation = 'square';
  }

  return {
    path: filePath,
    sizeBytes: stat.size,
    sizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
    format,
    width,
    height,
    orientation,
  };
}

export function listLatestLocalAssets({ limit = 12, kind = 'all', extraDir = '' } = {}) {
  const dirs = [DEFAULT_COMFY_OUTPUT];
  if (extraDir && fs.existsSync(extraDir)) dirs.unshift(extraDir);
  const exts =
    kind === 'image'
      ? /\.(png|jpe?g|webp)$/i
      : kind === 'video'
        ? /\.(mp4|webm|mov|mkv)$/i
        : /\.(png|jpe?g|webp|mp4|webm|mov|mkv)$/i;

  const found = [];
  function walk(dir, depth) {
    if (depth > 3 || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (['.git', 'node_modules'].includes(e.name)) continue;
        walk(full, depth + 1);
      } else if (exts.test(e.name)) {
        try {
          const st = fs.statSync(full);
          found.push({
            filename: e.name,
            path: full,
            isVideo: /\.(mp4|webm|mov|mkv)$/i.test(e.name),
            sizeMB: Number((st.size / (1024 * 1024)).toFixed(2)),
            mtimeMs: st.mtimeMs,
            updatedAt: new Date(st.mtimeMs).toISOString(),
          });
        } catch {
          /* ignore */
        }
      }
    }
  }
  for (const d of dirs) walk(d, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, Math.min(50, Math.max(1, limit)));
}

async function probeLocalComfy(port = 8188) {
  try {
    const [statsRes, queueRes] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/system_stats`, { signal: AbortSignal.timeout(900) }),
      fetch(`http://127.0.0.1:${port}/queue`, { signal: AbortSignal.timeout(900) }),
    ]);
    if (!statsRes.ok) return { online: false, busy: false };
    const queue = queueRes.ok ? await queueRes.json() : {};
    const running = (queue.queue_running || []).length;
    const pending = (queue.queue_pending || []).length;
    return { online: true, busy: running > 0 || pending > 0, running, pending };
  } catch {
    return { online: false, busy: false, running: 0, pending: 0 };
  }
}

export async function routeTask(dataDir, opts = {}) {
  const cfg = loadConfig(dataDir);
  const {
    task_type = 'i2v',
    content_rating = 'sfw',
    duration_sec = 5,
    prefer_speed = true,
    need_precise_control = false,
    batch_count = 1,
    comfyui_port = 8188,
  } = opts;

  const comfy = await probeLocalComfy(comfyui_port);
  const isVideo = ['t2v', 'i2v', 'fl2v', 'ingredients2v'].includes(task_type);
  const estCost = isVideo
    ? cfg.quota.estimatedCost.frames_to_video_fast * Math.max(1, batch_count)
    : cfg.quota.estimatedCost.create_image * Math.max(1, batch_count);

  const reasons = [];
  let target = 'google_flow';
  let recommendedMode =
    task_type === 't2i' || task_type === 'i2i'
      ? 'create_image'
      : task_type === 't2v'
        ? 'text_to_video'
        : task_type === 'ingredients2v'
          ? 'ingredients_to_video'
          : 'frames_to_video';

  if (content_rating !== 'sfw' && !cfg.policy.allowNsfwOnCloud) {
    target = 'comfyui_local';
    reasons.push('题材属于非 SFW / 敏感私房尺度：强制走本地无审查 ComfyUI（大师 V4 / MiniMax H3 Heretic），避免触发云端审核浪费积分。');
  } else if (need_precise_control) {
    target = 'comfyui_local';
    reasons.push('需要精确局部控制（AnyPaint / Identity Edit V2 / 特定 LoRA）：走本地 ComfyUI 更可控。');
  } else if (isVideo && duration_sec > cfg.policy.maxFlowDurationSec) {
    target = 'comfyui_local';
    reasons.push(`视频时长 ${duration_sec}s 超过云端单镜阈值（${cfg.policy.maxFlowDurationSec}s）：建议走本地 MiniMax H3 分段工作流。`);
  } else if (cfg.quota.remaining - estCost < cfg.quota.minCreditsReserve) {
    target = 'comfyui_local';
    reasons.push(
      `预估消耗 ${estCost} 积分后余额将低于保留阈值（当前记录余额 ${cfg.quota.remaining}，保留线 ${cfg.quota.minCreditsReserve}）：自动回退本地 ComfyUI 免费跑。`,
    );
  } else {
    target = 'google_flow';
    reasons.push(
      `SFW 常规尺度且体量适中（${isVideo ? `${duration_sec}s 短视频` : '快速概念图'}），预估消耗约 ${estCost} 积分（当前余额 ${cfg.quota.remaining}）。`,
    );
    if (!comfy.online && prefer_speed) {
      reasons.push('本地 ComfyUI 当前未启动，走云端 Flow 可省去约 35 GB 模型冷加载时间，直接追求出片速度。');
    } else if (comfy.busy) {
      reasons.push(`本地 ComfyUI 正忙（运行 ${comfy.running} / 排队 ${comfy.pending}），走云端 Flow 可并行出片不抢 8 GB 显存。`);
    }
  }

  return {
    target,
    recommendedMode: target === 'google_flow' ? recommendedMode : task_type,
    recommendedEngine:
      target === 'google_flow'
        ? isVideo
          ? 'Google Labs Flow (Veo 3.1 Fast)'
          : 'Google Labs Flow (Imagen / Nano Banana)'
        : isVideo
          ? 'Local ComfyUI (MiniMax H3 + Heretic NVFP4)'
          : 'Local ComfyUI (Krea2 V4 / Kroma INT8)',
    estimatedCredits: target === 'google_flow' ? estCost : 0,
    quotaRemaining: cfg.quota.remaining,
    comfyuiStatus: comfy,
    reasons,
  };
}

function sanitizeBasename(rawPath, prefix, idx, extHint = '.png') {
  const parsed = path.parse(rawPath);
  const ext = (parsed.ext || extHint).toLowerCase();
  const safeStem = parsed.name
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28) || 'img';
  return `${prefix}_${idx}_${safeStem}${ext}`;
}

export function resolveImageSpec(spec) {
  if (spec === 'latest_comfyui' || spec === 'latest_image') {
    const latest = listLatestLocalAssets({ limit: 1, kind: 'image' })[0];
    if (!latest) throw new Error('未在 ComfyUI output 目录找到最新图片');
    return latest.path;
  }
  const abs = path.resolve(spec);
  if (!fs.existsSync(abs)) throw new Error(`找不到本地图片：${abs}`);
  return abs;
}

export function stageImagesForBrowser(dataDir, { images = [], conversation_id = '', also_stage_reference = false, job_prefix = '' } = {}) {
  const convId = detectActiveConversationId(conversation_id);
  if (!convId) {
    throw new Error('未能自动识别当前对话 ID，请显式传入 conversation_id。');
  }
  const artifactDir = path.join(DEFAULT_BRAIN_ROOT, convId);
  const uploadsDir = ensureDir(path.join(artifactDir, 'browser_sandbox', 'uploads'));
  const refsDir = also_stage_reference ? ensureDir(path.join(artifactDir, 'browser_sandbox', 'references')) : null;
  const prefix = (job_prefix || `flow_${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '');

  const staged = [];
  for (let i = 0; i < images.length; i++) {
    const srcPath = resolveImageSpec(images[i]);
    const info = inspectImageHeader(srcPath);
    if (info.format === 'unknown') {
      throw new Error(`不支持的图片格式（仅支持 PNG/JPG/WEBP）：${srcPath}`);
    }
    const extHint = info.format === 'jpg' ? '.jpg' : `.${info.format}`;
    const bareName = sanitizeBasename(srcPath, prefix, i + 1, extHint);
    const uploadPath = path.join(uploadsDir, bareName);
    fs.copyFileSync(srcPath, uploadPath);

    let referencePath = null;
    if (refsDir) {
      referencePath = path.join(refsDir, bareName);
      fs.copyFileSync(srcPath, referencePath);
    }

    staged.push({
      index: i + 1,
      sourcePath: srcPath,
      uploadFilename: bareName,
      uploadFullPath: uploadPath,
      referenceFullPath: referencePath,
      format: info.format,
      width: info.width,
      height: info.height,
      orientation: info.orientation,
      sizeMB: info.sizeMB,
    });
  }

  return {
    conversationId: convId,
    uploadsDir,
    downloadsDir: path.join(artifactDir, 'browser_sandbox', 'downloads'),
    staged,
  };
}

function buildBrowserDelegationPrompt(job, stagedInfo) {
  const modeLabelMap = {
    frames_to_video: 'Frames to Video（首帧/首尾帧图生视频）',
    ingredients_to_video: 'Ingredients to Video（多参考图素材生视频）',
    text_to_video: 'Text to Video（文生视频）',
    create_image: 'Create Image（生图 / 图生图）',
  };
  const modeLabel = modeLabelMap[job.mode] || job.mode;
  const filesBlock = stagedInfo.staged.length
    ? stagedInfo.staged
        .map((s) => `- 文件 ${s.index}：bare filename = "${s.uploadFilename}"（原图 ${s.width || '?'}x${s.height || '?'} ${s.format.toUpperCase()}）`)
        .join('\n')
    : '- 本次无需上传图片（纯文本生成）';

  return [
    `目标：在 Google Labs Flow (${FLOW_URL}) 执行一次 ${modeLabel} 生成并下载结果到本地。`,
    `任务编号：${job.id}`,
    `1. 打开 ${FLOW_URL}。`,
    `2. 重要合规约束：如果页面跳转到 Google 登录、二次验证或出现任何 reCAPTCHA / 人机验证，立刻停止操作并向父代理回复 BLOCKED / NEEDS_USER_LOGIN（绝对不要尝试绕过或破解验证码），等待用户在浏览器界面亲自登录后再继续。`,
    `3. 登录后进入或新建一个 Flow Project，在底部生成栏切换到模式：${modeLabel}；画幅设为 ${job.aspectRatio}；模型优先选择 ${job.modelHint}（若界面名称略有差异，选择最接近的 Fast/默认可用档位，注意不要误选高消耗档除非指定）。`,
    `4. 上传已暂存的本地图片（全部位于 uploads 沙箱目录，使用 fileChooser.setFiles / setInputFiles 直接传入下方裸文件名）：\n${filesBlock}`,
    `5. 在提示词输入框填入以下提示词：\n"""\n${job.prompt}\n"""`,
    `6. 点击生成按钮并等待渲染完成（通常 20–120 秒）。若界面提示积分不足或内容政策拒绝，立刻停止并如实回报具体提示文案。`,
    `7. 生成完成后，点击该结果的下载按钮（Download MP4 / PNG）将成品保存到浏览器下载目录，并在回复中明确报告：实际下载的文件名、界面显示的剩余积分（如果可见）、以及最终截图确认。`,
  ].join('\n\n');
}

export function prepareFlowJob(dataDir, opts = {}) {
  const cfg = loadConfig(dataDir);
  const {
    mode = 'frames_to_video',
    prompt = '',
    first_frame = '',
    last_frame = '',
    ingredients = [],
    aspect_ratio = '16:9',
    model_hint = 'Veo 3.1 Fast',
    conversation_id = '',
    target_output_dir = '',
    also_to_comfy_input = cfg.policy.autoCopyToComfyInput,
    source_ticket_id = '',
  } = opts;

  if (!prompt || !prompt.trim()) {
    throw new Error('prompt 不能为空');
  }

  const imageList = [];
  if (first_frame) imageList.push(first_frame);
  if (last_frame) imageList.push(last_frame);
  if (Array.isArray(ingredients)) {
    for (const img of ingredients) {
      if (img) imageList.push(img);
    }
  }

  const jobId = `flow-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  const stagedInfo = stageImagesForBrowser(dataDir, {
    images: imageList,
    conversation_id,
    also_stage_reference: true,
    job_prefix: jobId,
  });

  // Check orientation mismatch warnings
  const warnings = [];
  for (const s of stagedInfo.staged) {
    if (aspect_ratio === '9:16' && s.orientation === 'landscape') {
      warnings.push(`图片 ${s.uploadFilename} 为横图 (${s.width}x${s.height})，而目标画幅为 9:16，Flow 可能会裁切左右边缘。`);
    } else if (aspect_ratio === '16:9' && s.orientation === 'portrait') {
      warnings.push(`图片 ${s.uploadFilename} 为竖图 (${s.width}x${s.height})，而目标画幅为 16:9，Flow 可能会裁切上下边缘。`);
    }
  }

  const job = {
    id: jobId,
    sourceTicketId: source_ticket_id || null,
    mode,
    prompt: prompt.trim(),
    aspectRatio: aspect_ratio,
    modelHint: model_hint,
    conversationId: stagedInfo.conversationId,
    targetOutputDir: target_output_dir ? path.resolve(target_output_dir) : cfg.defaultOutputDir,
    alsoToComfyInput: Boolean(also_to_comfy_input),
    stagedImages: stagedInfo.staged.map((s) => ({
      sourcePath: s.sourcePath,
      uploadFilename: s.uploadFilename,
      width: s.width,
      height: s.height,
    })),
    status: 'staged',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    harvestedFiles: [],
    creditsSpent: null,
    note: '',
  };

  const jobs = loadJobs(dataDir);
  jobs.unshift(job);
  saveJobs(dataDir, jobs);

  // If created from a pending external script ticket, move ticket to archived
  if (source_ticket_id) {
    const { pendingDir, archiveDir } = getDataPaths(dataDir);
    const pendingFile = path.join(pendingDir, `${source_ticket_id}.json`);
    if (fs.existsSync(pendingFile)) {
      fs.renameSync(pendingFile, path.join(archiveDir, `${source_ticket_id}.json`));
    }
  }

  return {
    ok: true,
    job,
    uploadsDir: stagedInfo.uploadsDir,
    downloadsDir: stagedInfo.downloadsDir,
    uploadFilenames: stagedInfo.staged.map((s) => s.uploadFilename),
    warnings,
    browserPrompt: buildBrowserDelegationPrompt(job, stagedInfo),
  };
}

export function listQueueAndJobs(dataDir, { limit = 15 } = {}) {
  const { pendingDir } = getDataPaths(dataDir);
  const pendingTickets = [];
  if (fs.existsSync(pendingDir)) {
    for (const f of fs.readdirSync(pendingDir).filter((x) => x.endsWith('.json'))) {
      const full = path.join(pendingDir, f);
      const t = safeReadJson(full, null);
      if (t) pendingTickets.push({ ticketId: f.replace(/\.json$/, ''), ...t });
    }
  }
  pendingTickets.sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));

  const jobs = loadJobs(dataDir).slice(0, limit);
  const cfg = loadConfig(dataDir);

  return {
    pendingExternalTickets: pendingTickets,
    jobs,
    quota: cfg.quota,
    policy: cfg.policy,
  };
}

export function claimPendingTicket(dataDir, { ticket_id = '', conversation_id = '' } = {}) {
  const { pendingDir } = getDataPaths(dataDir);
  const files = fs.existsSync(pendingDir) ? fs.readdirSync(pendingDir).filter((x) => x.endsWith('.json')).sort() : [];
  if (!files.length) {
    return { ok: false, error: '当前没有来自本地脚本的待处理 Flow 队列任务。' };
  }
  const targetFile = ticket_id ? `${ticket_id.replace(/\.json$/, '')}.json` : files[0];
  const full = path.join(pendingDir, targetFile);
  if (!fs.existsSync(full)) {
    return { ok: false, error: `未找到队列任务：${ticket_id}` };
  }
  const ticket = safeReadJson(full, null);
  if (!ticket) return { ok: false, error: `队列任务 JSON 损坏：${full}` };

  return prepareFlowJob(dataDir, {
    mode: ticket.mode || 'frames_to_video',
    prompt: ticket.prompt || '',
    first_frame: ticket.first_frame || ticket.image || '',
    last_frame: ticket.last_frame || '',
    ingredients: ticket.ingredients || [],
    aspect_ratio: ticket.aspect_ratio || '16:9',
    model_hint: ticket.model_hint || 'Veo 3.1 Fast',
    conversation_id,
    target_output_dir: ticket.target_output_dir || '',
    also_to_comfy_input: ticket.also_to_comfy_input,
    source_ticket_id: targetFile.replace(/\.json$/, ''),
  });
}

export function updateJobStatus(dataDir, { job_id, status, note, credits_spent, remaining_credits } = {}) {
  const jobs = loadJobs(dataDir);
  const job = jobs.find((j) => j.id === job_id);
  if (!job) throw new Error(`未找到任务：${job_id}`);
  if (status) job.status = status;
  if (note !== undefined) job.note = String(note);
  if (credits_spent != null) job.creditsSpent = Number(credits_spent);
  job.updatedAt = new Date().toISOString();
  saveJobs(dataDir, jobs);

  let quota = loadConfig(dataDir).quota;
  if (remaining_credits != null) {
    quota = updateConfig(dataDir, { remaining: Number(remaining_credits) }).quota;
  } else if (credits_spent != null) {
    quota = updateConfig(dataDir, { remaining: Math.max(0, quota.remaining - Number(credits_spent)) }).quota;
  }

  return { ok: true, job, quota };
}

export function collectFlowDownloads(
  dataDir,
  {
    job_id = '',
    conversation_id = '',
    since_minutes = 20,
    include_system_downloads = true,
    also_to_comfy_input = null,
    credits_spent = null,
    remaining_credits = null,
  } = {},
) {
  const cfg = loadConfig(dataDir);
  const jobs = loadJobs(dataDir);
  const job = job_id ? jobs.find((j) => j.id === job_id) : jobs[0] || null;
  const convId = detectActiveConversationId(conversation_id || job?.conversationId || '');

  const searchDirs = [];
  if (convId) {
    const sbDl = path.join(DEFAULT_BRAIN_ROOT, convId, 'browser_sandbox', 'downloads');
    if (fs.existsSync(sbDl)) searchDirs.push({ dir: sbDl, source: 'browser_sandbox' });
  }
  if (include_system_downloads) {
    const sysDl = path.join(os.homedir(), 'Downloads');
    if (fs.existsSync(sysDl)) searchDirs.push({ dir: sysDl, source: 'system_downloads' });
  }

  const cutoffMs = job?.createdAt
    ? Math.min(Date.parse(job.createdAt) - 5000, Date.now() - 1000)
    : Date.now() - Math.max(1, since_minutes) * 60_000;

  const mediaRe = /\.(mp4|webm|mov|png|jpe?g|webp)$/i;
  const candidates = [];
  for (const { dir, source } of searchDirs) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !mediaRe.test(e.name)) continue;
      if (e.name.endsWith('.crdownload') || e.name.endsWith('.part')) continue;
      const full = path.join(dir, e.name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs >= cutoffMs && st.size > 1024) {
          candidates.push({
            filename: e.name,
            srcPath: full,
            source,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        /* ignore */
      }
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const outBase = job?.targetOutputDir || cfg.defaultOutputDir;
  const destDir = ensureDir(path.join(outBase, dateTag));
  const copyToInput = also_to_comfy_input != null ? Boolean(also_to_comfy_input) : Boolean(job?.alsoToComfyInput);
  if (copyToInput) ensureDir(cfg.comfyInputDir);

  const harvested = [];
  for (const c of candidates) {
    const prefix = job ? `${job.id}_` : `flow_${Date.now().toString(36)}_`;
    const dstName = c.filename.startsWith(prefix) ? c.filename : `${prefix}${c.filename}`;
    const dstPath = path.join(destDir, dstName);
    if (!fs.existsSync(dstPath) || fs.statSync(dstPath).size !== c.sizeBytes) {
      fs.copyFileSync(c.srcPath, dstPath);
    }
    let comfyInputPath = null;
    if (copyToInput) {
      comfyInputPath = path.join(cfg.comfyInputDir, dstName);
      fs.copyFileSync(dstPath, comfyInputPath);
    }
    harvested.push({
      filename: dstName,
      path: dstPath,
      comfyInputPath,
      source: c.source,
      sizeMB: Number((c.sizeBytes / (1024 * 1024)).toFixed(2)),
      isVideo: /\.(mp4|webm|mov)$/i.test(dstName),
    });
  }

  if (job && harvested.length) {
    job.harvestedFiles = harvested;
    job.status = 'done';
    job.updatedAt = new Date().toISOString();
    if (credits_spent != null) job.creditsSpent = Number(credits_spent);
    saveJobs(dataDir, jobs);

    // Save sidecar metadata
    writeJsonAtomic(path.join(destDir, `${job.id}.meta.json`), {
      jobId: job.id,
      mode: job.mode,
      prompt: job.prompt,
      aspectRatio: job.aspectRatio,
      modelHint: job.modelHint,
      stagedImages: job.stagedImages,
      harvestedFiles: harvested,
      collectedAt: new Date().toISOString(),
    });
  }

  let quota = cfg.quota;
  if (remaining_credits != null) {
    quota = updateConfig(dataDir, { remaining: Number(remaining_credits) }).quota;
  } else if (credits_spent != null) {
    quota = updateConfig(dataDir, { remaining: Math.max(0, quota.remaining - Number(credits_spent)) }).quota;
  }

  return {
    ok: true,
    jobId: job?.id || null,
    destDir,
    harvestedCount: harvested.length,
    harvested,
    quota,
    searchedDirs: searchDirs.map((s) => s.dir),
  };
}
