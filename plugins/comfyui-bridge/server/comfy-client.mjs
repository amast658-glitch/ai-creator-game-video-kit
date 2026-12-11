/**
 * Local ComfyUI Bridge Client (zero external npm dependencies, Node 22 ESM).
 *
 * Strictly scoped to managing and calling the configured local ComfyUI server
 * (default: D:\videoout\ComfyUI_windows_portable-G313 on http://127.0.0.1:8188).
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative } from 'node:path';

export const PORTABLE_ROOT = process.env.COMFYUI_PORTABLE_ROOT || 'D:\\videoout\\ComfyUI_windows_portable-G313';
export const DEFAULT_URL = (process.env.COMFYUI_URL || 'http://127.0.0.1:8188').replace(/\/+$/, '');

export const COMFY_DIR = join(PORTABLE_ROOT, 'ComfyUI');
export const PYTHON_EXE = join(PORTABLE_ROOT, 'python_embeded', 'python.exe');
export const CACHE_DIR = join(PORTABLE_ROOT, '_cache');
export const LOG_FILE = join(CACHE_DIR, 'mcp_comfyui.log');
export const PID_FILE = join(CACHE_DIR, 'mcp_comfyui.pid');
export const MODELS_DIR = join(COMFY_DIR, 'models');
export const WORKFLOWS_DIR = join(COMFY_DIR, 'user', 'default', 'workflows');
export const OUTPUT_DIR = join(COMFY_DIR, 'output');
export const INPUT_DIR = join(COMFY_DIR, 'input');
export const SKILLS_DIR = join(COMFY_DIR, 'custom_nodes', 'comfyUI-llama-TE', 'skills');

let managedPid = null;

function urlForPort(port) {
  if (!port) return DEFAULT_URL;
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) return DEFAULT_URL;
  return `http://127.0.0.1:${p}`;
}

function portFromUrl(url) {
  try {
    const u = new URL(url);
    return Number(u.port || 8188);
  } catch {
    return 8188;
  }
}

function readSavedPid() {
  if (managedPid) return managedPid;
  try {
    if (existsSync(PID_FILE)) {
      const n = Number(readFileSync(PID_FILE, 'utf8').trim());
      if (Number.isInteger(n) && n > 0) return n;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function stripAnsi(s) {
  return String(s ?? '').replace(/\x1B\[[0-9;]*[A-Za-z]/g, '');
}

async function fetchJson(url, options = {}, timeoutMs = 15_000) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

function fmtGb(bytes) {
  if (!Number.isFinite(bytes)) return '?';
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function runHelper(bin, args, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, out, err: String(e) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

export async function getStatus(port) {
  const baseUrl = urlForPort(port);
  const pid = readSavedPid();
  const pidAlive = isPidAlive(pid);
  try {
    const [statsRes, queueRes] = await Promise.all([
      fetchJson(`${baseUrl}/system_stats`, {}, 4_000),
      fetchJson(`${baseUrl}/queue`, {}, 4_000),
    ]);
    if (!statsRes.ok || !statsRes.json) {
      return {
        running: false,
        url: baseUrl,
        portableRoot: PORTABLE_ROOT,
        managedPid: pidAlive ? pid : null,
        error: `HTTP ${statsRes.status}`,
      };
    }
    const sys = statsRes.json.system || {};
    const devices = (statsRes.json.devices || []).map((d) => ({
      name: d.name,
      type: d.type,
      vram_total: fmtGb(d.vram_total),
      vram_free: fmtGb(d.vram_free),
      torch_vram_total: fmtGb(d.torch_vram_total),
      torch_vram_free: fmtGb(d.torch_vram_free),
    }));
    const q = queueRes.json || {};
    return {
      running: true,
      url: baseUrl,
      portableRoot: PORTABLE_ROOT,
      managedPid: pidAlive ? pid : null,
      comfyui_version: sys.comfyui_version,
      python_version: sys.python_version,
      pytorch_version: sys.pytorch_version,
      ram_total: fmtGb(sys.ram_total),
      ram_free: fmtGb(sys.ram_free),
      devices,
      queue_running: Array.isArray(q.queue_running) ? q.queue_running.length : 0,
      queue_pending: Array.isArray(q.queue_pending) ? q.queue_pending.length : 0,
    };
  } catch (e) {
    return {
      running: false,
      url: baseUrl,
      portableRoot: PORTABLE_ROOT,
      managedPid: pidAlive ? pid : null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function startServer({
  port,
  waitReady = true,
  timeoutSeconds = 120,
  autoLaunchBrowser = false,
  sageAttention = false,
} = {}) {
  const baseUrl = urlForPort(port);
  const resolvedPort = portFromUrl(baseUrl);

  const cur = await getStatus(resolvedPort);
  if (cur.running) {
    return { ok: true, alreadyRunning: true, status: cur };
  }

  if (!existsSync(PYTHON_EXE)) {
    return { ok: false, error: `找不到嵌入版 Python：${PYTHON_EXE}` };
  }
  const mainPy = join(COMFY_DIR, 'main.py');
  if (!existsSync(mainPy)) {
    return { ok: false, error: `找不到 ComfyUI main.py：${mainPy}` };
  }

  mkdirSync(CACHE_DIR, { recursive: true });
  for (const sub of ['cupy', 'matplotlib', 'ultralytics', 'huggingface', 'tmp', 'localappdata']) {
    mkdirSync(join(CACHE_DIR, sub), { recursive: true });
  }

  const args = [
    '-s',
    mainPy,
    '--listen',
    '127.0.0.1',
    '--port',
    String(resolvedPort),
    '--windows-standalone-build',
    '--cuda-malloc',
    '--fast',
    'fp16_accumulation',
  ];
  if (!autoLaunchBrowser) args.push('--disable-auto-launch');
  if (sageAttention) args.push('--use-sage-attention');

  const env = {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    TEMP: join(CACHE_DIR, 'tmp'),
    TMP: join(CACHE_DIR, 'tmp'),
    LOCALAPPDATA: join(CACHE_DIR, 'localappdata'),
    CUPY_CACHE_DIR: join(CACHE_DIR, 'cupy'),
    MPLCONFIGDIR: join(CACHE_DIR, 'matplotlib'),
    YOLO_CONFIG_DIR: join(CACHE_DIR, 'ultralytics'),
    HF_HOME: join(CACHE_DIR, 'huggingface'),
  };

  const logFd = openSync(LOG_FILE, 'w');
  let child;
  try {
    child = spawn(PYTHON_EXE, args, {
      cwd: PORTABLE_ROOT,
      env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
    child.unref();
  } finally {
    closeSync(logFd);
  }

  managedPid = child.pid ?? null;
  if (managedPid) {
    try { writeFileSync(PID_FILE, String(managedPid), 'utf8'); } catch { /* ignore */ }
  }

  if (!waitReady) {
    return { ok: true, started: true, ready: false, pid: managedPid, url: baseUrl, logFile: LOG_FILE };
  }

  const deadline = Date.now() + Math.max(15, Math.min(600, Number(timeoutSeconds) || 120)) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const st = await getStatus(resolvedPort);
    if (st.running) {
      const logSummary = readLogs({ lines: 40, errorsOnly: true });
      return {
        ok: true,
        started: true,
        ready: true,
        pid: managedPid,
        status: st,
        logFile: LOG_FILE,
        startupWarnings: logSummary.highlights,
      };
    }
    if (managedPid && !isPidAlive(managedPid)) {
      const tail = readLogs({ lines: 60, errorsOnly: false });
      return {
        ok: false,
        error: `ComfyUI 进程（PID ${managedPid}）在就绪前异常退出`,
        logFile: LOG_FILE,
        logTail: tail.text,
      };
    }
  }

  const tail = readLogs({ lines: 60, errorsOnly: false });
  return {
    ok: false,
    error: `等待 ComfyUI 在 ${baseUrl} 就绪超时（${timeoutSeconds}s），进程仍在后台初始化中`,
    pid: managedPid,
    logFile: LOG_FILE,
    logTail: tail.text,
  };
}

export async function stopServer({ force = false } = {}) {
  const pid = readSavedPid();
  if (pid && isPidAlive(pid)) {
    if (process.platform === 'win32') {
      await runHelper('taskkill', ['/PID', String(pid), '/T', '/F'], 15_000);
    } else {
      try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ }
    }
    managedPid = null;
    try { rmSync(PID_FILE, { force: true }); } catch { /* ignore */ }
    return { ok: true, stoppedPid: pid, method: 'managed_pid' };
  }

  if (!force) {
    const st = await getStatus();
    if (!st.running) {
      return { ok: true, alreadyStopped: true, message: 'ComfyUI 当前未运行。' };
    }
    return {
      ok: false,
      error: 'ComfyUI 正在运行，但并非由本桥接启动（例如通过 TE 启动器启动）。如需强制关闭，请传 force=true。',
    };
  }

  // Strictly only terminate python processes running ComfyUI\main.py under PORTABLE_ROOT
  if (process.platform === 'win32') {
    const ps = `Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -like '*ComfyUI*main.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output $_.ProcessId }`;
    const r = await runHelper('powershell.exe', ['-NoProfile', '-Command', ps], 15_000);
    managedPid = null;
    try { rmSync(PID_FILE, { force: true }); } catch { /* ignore */ }
    const killed = r.out.trim().split(/\r?\n/).filter(Boolean);
    return { ok: true, stoppedPids: killed, method: 'force_comfyui_main' };
  }
  return { ok: false, error: '当前仅支持 Windows 强制停止。' };
}

export function readLogs({ lines = 80, errorsOnly = false } = {}) {
  if (!existsSync(LOG_FILE)) {
    return { ok: false, logFile: LOG_FILE, text: '日志文件尚不存在（尚未通过 comfyui_start 启动过）。', highlights: [] };
  }
  const raw = stripAnsi(readFileSync(LOG_FILE, 'utf8'));
  const all = raw.replace(/\r/g, '').split('\n');
  const highlights = all.filter((l) => /IMPORT FAILED|Traceback|Error:|Exception:|ModuleNotFoundError|RuntimeError|CUDA out of memory/i.test(l));
  const limit = Math.max(10, Math.min(400, Number(lines) || 80));
  const slice = errorsOnly ? highlights.slice(-limit) : all.slice(-limit);
  return {
    ok: true,
    logFile: LOG_FILE,
    totalLines: all.length,
    highlightCount: highlights.length,
    highlights: highlights.slice(-30),
    text: slice.join('\n'),
  };
}

export async function freeVram({ port, unloadModels = true, freeMemory = true } = {}) {
  const baseUrl = urlForPort(port);
  const res = await fetchJson(
    `${baseUrl}/free`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: Boolean(unloadModels), free_memory: Boolean(freeMemory) }),
    },
    30_000,
  );
  if (!res.ok) return { ok: false, error: `POST /free 失败：HTTP ${res.status} ${res.text}` };
  const status = await getStatus(port);
  return { ok: true, unloadModels, freeMemory, devices: status.devices || [] };
}

export async function interrupt({ port, clearQueue = false } = {}) {
  const baseUrl = urlForPort(port);
  const r1 = await fetchJson(`${baseUrl}/interrupt`, { method: 'POST' }, 10_000);
  if (!r1.ok) return { ok: false, error: `POST /interrupt 失败：HTTP ${r1.status}` };
  if (clearQueue) {
    await fetchJson(
      `${baseUrl}/queue`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      },
      10_000,
    );
  }
  return { ok: true, interrupted: true, clearedQueue: Boolean(clearQueue) };
}

function walkFiles(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(full, base));
    else if (/\.(safetensors|gguf|ckpt|pt|pth|onnx|bin|torchscript)$/i.test(e.name)) {
      const st = statSync(full);
      out.push({ name: relative(base, full), gb: Number((st.size / 1024 / 1024 / 1024).toFixed(2)) });
    }
  }
  return out;
}

function extractCombo(objInfo, nodeName, fieldName) {
  const spec = objInfo?.[nodeName]?.input?.required?.[fieldName] ?? objInfo?.[nodeName]?.input?.optional?.[fieldName];
  if (!Array.isArray(spec) || spec.length === 0) return [];
  if (Array.isArray(spec[0])) return spec[0].map(String);
  if (spec[0] === 'COMBO' && Array.isArray(spec[1]?.options)) return spec[1].options.map(String);
  return [];
}

export async function listModels({ category = 'all', filter = '', port } = {}) {
  const baseUrl = urlForPort(port);
  const needle = String(filter || '').trim().toLowerCase();
  const cats =
    category === 'all'
      ? ['diffusion_models', 'loras', 'text_encoders', 'vae', 'LLM', 'checkpoints', 'upscale_models']
      : [category];

  // Try live /object_info first when server is online
  let liveInfo = null;
  try {
    const r = await fetchJson(`${baseUrl}/object_info`, {}, 8_000);
    if (r.ok && r.json) liveInfo = r.json;
  } catch {
    liveInfo = null;
  }

  const nodeMap = {
    diffusion_models: ['UNETLoader', 'unet_name'],
    loras: ['LoraLoaderModelOnly', 'lora_name'],
    text_encoders: ['CLIPLoader', 'clip_name'],
    vae: ['VAELoader', 'vae_name'],
    checkpoints: ['CheckpointLoaderSimple', 'ckpt_name'],
    upscale_models: ['UpscaleModelLoader', 'model_name'],
    LLM: ['QwenTE_ModelLoader', '主模型名称'],
  };

  const result = {};
  for (const c of cats) {
    let items = [];
    if (liveInfo && nodeMap[c]) {
      const [node, field] = nodeMap[c];
      items = extractCombo(liveInfo, node, field);
    }
    if (items.length === 0) {
      items = walkFiles(join(MODELS_DIR, c)).map((x) => `${x.name} (${x.gb} GB)`);
    }
    if (needle) items = items.filter((x) => x.toLowerCase().includes(needle));
    result[c] = items;
  }

  return { ok: true, source: liveInfo ? 'live_object_info' : 'disk_scan', models: result };
}

export function listWorkflows({ filter = '' } = {}) {
  if (!existsSync(WORKFLOWS_DIR)) {
    return { ok: false, error: `工作流目录不存在：${WORKFLOWS_DIR}` };
  }
  const needle = String(filter || '').trim().toLowerCase();
  const files = readdirSync(WORKFLOWS_DIR)
    .filter((f) => f.toLowerCase().endsWith('.json'))
    .filter((f) => !needle || f.toLowerCase().includes(needle))
    .map((f) => {
      const full = join(WORKFLOWS_DIR, f);
      const st = statSync(full);
      return {
        name: f,
        path: full,
        kb: Number((st.size / 1024).toFixed(1)),
        modified: st.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.modified.localeCompare(a.modified));
  return { ok: true, workflowsDir: WORKFLOWS_DIR, count: files.length, workflows: files };
}

const FRONTEND_ONLY_NODES = new Set([
  'Note',
  'MarkdownNote',
  'Reroute',
  'PrimitiveNode',
  'SetNode',
  'GetNode',
  'Label (rgthree)',
  'Fast Groups Bypasser (rgthree)',
  'Fast Groups Muter (rgthree)',
  'Fast Bypasser (rgthree)',
  'Fast Muter (rgthree)',
  'Image Comparer (rgthree)',
  'Any Switch (rgthree)',
  'Context (rgthree)',
  'Context Big (rgthree)',
  'Power Prompt (rgthree)',
]);

function walkSkills(dir, base = dir) {
  const out = new Set();
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      for (const x of walkSkills(full, base)) out.add(x);
    } else if (/\.(md|txt)$/i.test(e.name)) {
      out.add(relative(base, full).replace(/\\/g, '/').toLowerCase());
      out.add(e.name.toLowerCase());
    }
  }
  return out;
}

export async function verifyWorkflow({ workflow, port } = {}) {
  if (!workflow) return { ok: false, error: '请提供 workflow 文件名或完整路径。' };
  const wfPath = isAbsolute(workflow) ? workflow : join(WORKFLOWS_DIR, workflow);
  if (!existsSync(wfPath)) return { ok: false, error: `找不到工作流文件：${wfPath}` };

  const baseUrl = urlForPort(port);
  const infoRes = await fetchJson(`${baseUrl}/object_info`, {}, 15_000).catch((e) => ({ ok: false, error: String(e) }));
  if (!infoRes.ok || !infoRes.json) {
    return {
      ok: false,
      error: `无法读取 ${baseUrl}/object_info（ComfyUI 未运行或仍在启动）。请先调用 comfyui_start。`,
    };
  }
  const objInfo = infoRes.json;

  const normSet = (arr) => new Set(arr.map((x) => String(x).replace(/\//g, '\\').toLowerCase()));
  const unets = new Set([
    ...normSet(extractCombo(objInfo, 'UNETLoader', 'unet_name')),
    ...normSet(extractCombo(objInfo, 'UnetLoaderGGUF', 'unet_name')),
  ]);
  const clips = normSet(extractCombo(objInfo, 'CLIPLoader', 'clip_name'));
  const vaes = normSet(extractCombo(objInfo, 'VAELoader', 'vae_name'));
  const loras = normSet(extractCombo(objInfo, 'LoraLoaderModelOnly', 'lora_name'));
  const ckpts = normSet(extractCombo(objInfo, 'CheckpointLoaderSimple', 'ckpt_name'));
  const llms = normSet(walkFiles(join(MODELS_DIR, 'LLM')).map((x) => x.name));
  const skills = walkSkills(SKILLS_DIR);

  const json = JSON.parse(readFileSync(wfPath, 'utf8'));
  const sgIds = new Set((json.definitions?.subgraphs || []).map((s) => s.id));
  const missingNodesActive = new Set();
  const missingNodesBypassed = new Set();
  const missingModelsActive = [];
  const missingModelsBypassed = [];

  const checkModel = (type, val) => {
    if (!val || typeof val !== 'string') return true;
    const norm = val.replace(/\//g, '\\').toLowerCase();
    if (type === 'UNETLoader' || type === 'UnetLoaderGGUF') return unets.has(norm);
    if (type === 'CLIPLoader') return clips.has(norm);
    if (type === 'VAELoader') return vaes.has(norm);
    if (type === 'LoraLoaderModelOnly' || type === 'LoraLoader') return loras.has(norm);
    if (type === 'CheckpointLoaderSimple') return ckpts.has(norm);
    if (type === 'QwenTE_ModelLoader') return llms.has(norm);
    if (type === 'QwenTE_SkillLoader') return skills.has(val.replace(/\\/g, '/').toLowerCase());
    return true;
  };

  const inspectNodes = (nodes, inheritedBypass) => {
    for (const n of nodes || []) {
      const bypassed = inheritedBypass || n.mode === 4 || n.mode === 2;
      const t = n.type;
      if (t && !sgIds.has(t) && !FRONTEND_ONLY_NODES.has(t) && !Object.prototype.hasOwnProperty.call(objInfo, t)) {
        (bypassed ? missingNodesBypassed : missingNodesActive).add(t);
      }
      if (Array.isArray(n.widgets_values)) {
        const pushMissing = (label) => (bypassed ? missingModelsBypassed : missingModelsActive).push(label);
        if (['UNETLoader', 'UnetLoaderGGUF', 'CLIPLoader', 'VAELoader', 'LoraLoaderModelOnly', 'LoraLoader', 'CheckpointLoaderSimple'].includes(t)) {
          if (!checkModel(t, n.widgets_values[0])) pushMissing(`${t}: ${n.widgets_values[0]}`);
        } else if (t === 'QwenTE_ModelLoader') {
          if (!checkModel(t, n.widgets_values[1])) pushMissing(`LLM: ${n.widgets_values[1]}`);
          if (!checkModel(t, n.widgets_values[2])) pushMissing(`MMPROJ: ${n.widgets_values[2]}`);
        } else if (t === 'QwenTE_SkillLoader' && n.widgets_values[1]) {
          if (!checkModel(t, n.widgets_values[1])) pushMissing(`SKILL: ${n.widgets_values[1]}`);
        }
      }
    }
  };

  inspectNodes(json.nodes, false);
  for (const sg of json.definitions?.subgraphs || []) {
    const parent = (json.nodes || []).find((n) => n.type === sg.id);
    const parentBypassed = parent ? parent.mode === 4 || parent.mode === 2 : false;
    inspectNodes(sg.nodes, parentBypassed);
  }

  return {
    ok: true,
    workflow: basename(wfPath),
    path: wfPath,
    registeredNodeClasses: Object.keys(objInfo).length,
    runnable: missingNodesActive.size === 0 && missingModelsActive.length === 0,
    missingNodesActive: [...missingNodesActive],
    missingModelsActive,
    missingNodesBypassed: [...missingNodesBypassed],
    missingModelsBypassed,
  };
}

export async function uploadImage({ filePath, subfolder = '', overwrite = true, port } = {}) {
  if (!filePath || !existsSync(filePath)) {
    return { ok: false, error: `本地图片不存在：${filePath}` };
  }
  const baseUrl = urlForPort(port);
  const ext = extname(filePath).toLowerCase();
  const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp' };
  const blob = new Blob([readFileSync(filePath)], { type: mimeMap[ext] || 'application/octet-stream' });
  const form = new FormData();
  form.append('image', blob, basename(filePath));
  form.append('type', 'input');
  form.append('overwrite', overwrite ? 'true' : 'false');
  if (subfolder) form.append('subfolder', subfolder);

  const res = await fetch(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) return { ok: false, error: `上传失败 HTTP ${res.status}: ${text}` };
  const data = JSON.parse(text);
  const loadImageValue = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
  return { ok: true, ...data, loadImageValue };
}

function extractOutputs(historyEntry) {
  const files = [];
  const texts = [];
  const outputs = historyEntry?.outputs || {};
  for (const [nodeId, out] of Object.entries(outputs)) {
    for (const mediaKey of ['images', 'gifs', 'videos', 'audio']) {
      if (!Array.isArray(out?.[mediaKey])) continue;
      for (const item of out[mediaKey]) {
        const root = item.type === 'temp' ? join(COMFY_DIR, 'temp') : item.type === 'input' ? INPUT_DIR : OUTPUT_DIR;
        const abs = item.subfolder ? join(root, item.subfolder, item.filename) : join(root, item.filename);
        files.push({ nodeId, kind: mediaKey, filename: item.filename, subfolder: item.subfolder || '', type: item.type || 'output', path: abs });
      }
    }
    if (Array.isArray(out?.text)) {
      texts.push({ nodeId, text: out.text.map(String).join('\n') });
    }
  }
  return { files, texts };
}

export async function runPrompt({
  prompt,
  promptFile,
  wait = true,
  timeoutSeconds = 300,
  freeAfter = false,
  port,
} = {}) {
  const baseUrl = urlForPort(port);
  let payloadPrompt = prompt;
  if (!payloadPrompt && promptFile) {
    if (!existsSync(promptFile)) return { ok: false, error: `prompt_file 不存在：${promptFile}` };
    payloadPrompt = JSON.parse(readFileSync(promptFile, 'utf8'));
  }
  if (!payloadPrompt || typeof payloadPrompt !== 'object' || Array.isArray(payloadPrompt)) {
    return { ok: false, error: '需要提供有效的 ComfyUI API 格式 prompt 对象（或 prompt_file）。' };
  }
  if (Array.isArray(payloadPrompt.nodes) && Array.isArray(payloadPrompt.links)) {
    return {
      ok: false,
      error: '检测到这是 UI 格式工作流（含 nodes/links），而非 API prompt 格式（nodeId -> {class_type, inputs}）。请传入 API 格式 prompt。',
    };
  }

  const clientId = `agy-comfy-bridge-${randomUUID().slice(0, 8)}`;
  const submit = await fetchJson(
    `${baseUrl}/prompt`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: payloadPrompt, client_id: clientId }),
    },
    30_000,
  );
  if (!submit.ok || !submit.json?.prompt_id) {
    return {
      ok: false,
      error: `提交 prompt 失败（HTTP ${submit.status}）`,
      details: submit.json || submit.text,
    };
  }

  const promptId = submit.json.prompt_id;
  if (!wait) {
    return { ok: true, promptId, queued: true, number: submit.json.number };
  }

  const deadline = Date.now() + Math.max(10, Math.min(1800, Number(timeoutSeconds) || 300)) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    const h = await fetchJson(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {}, 15_000);
    if (h.ok && h.json && h.json[promptId]) {
      const entry = h.json[promptId];
      const statusStr = entry.status?.status_str || 'unknown';
      const completed = Boolean(entry.status?.completed);
      if (completed || statusStr === 'error' || statusStr === 'success') {
        const { files, texts } = extractOutputs(entry);
        if (freeAfter) {
          await freeVram({ port, unloadModels: true, freeMemory: true }).catch(() => {});
        }
        return {
          ok: statusStr !== 'error',
          promptId,
          status: statusStr,
          completed,
          messages: statusStr === 'error' ? entry.status?.messages : undefined,
          files,
          texts,
        };
      }
    }
  }

  return { ok: false, promptId, error: `等待任务 ${promptId} 完成超时（${timeoutSeconds}s），任务可能仍在执行中。` };
}

export async function getHistory({ limit = 10, promptId = '', port } = {}) {
  const baseUrl = urlForPort(port);
  const endpoint = promptId
    ? `${baseUrl}/history/${encodeURIComponent(promptId)}`
    : `${baseUrl}/history?max_items=${Math.max(1, Math.min(50, Number(limit) || 10))}`;
  const res = await fetchJson(endpoint, {}, 15_000);
  if (!res.ok || !res.json) {
    return { ok: false, error: `读取 history 失败：HTTP ${res.status}` };
  }
  const entries = Object.entries(res.json).map(([id, entry]) => {
    const { files, texts } = extractOutputs(entry);
    return {
      promptId: id,
      status: entry.status?.status_str || 'unknown',
      completed: Boolean(entry.status?.completed),
      files,
      texts,
    };
  });
  return { ok: true, count: entries.length, entries };
}
