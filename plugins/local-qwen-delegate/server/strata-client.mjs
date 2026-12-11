import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.godot',
  '__pycache__',
  '.venv',
  'venv',
  'dist',
  'build',
  '.import',
  '.cache',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.svgz',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.dat', '.pdb',
  '.gguf', '.strata', '.safetensors', '.ckpt', '.pt', '.pth', '.onnx',
  '.mp4', '.mkv', '.avi', '.mov', '.webm', '.mp3', '.wav', '.ogg', '.flac',
  '.zip', '.7z', '.rar', '.tar', '.gz', '.xz',
  '.pdf', '.pptx', '.docx', '.xlsx', '.woff', '.woff2', '.ttf',
]);

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

let managedChild = null;

function cleanupManagedChild() {
  if (managedChild && !managedChild.killed) {
    try {
      managedChild.kill();
    } catch {
      /* ignore */
    }
  }
}
process.on('exit', cleanupManagedChild);

function normalizeBaseUrl(raw, fallback) {
  const val = (raw || fallback).trim();
  return val.replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function getDesktopUrl() {
  return normalizeBaseUrl(process.env.STRATA_DESKTOP_URL || process.env.STRATA_BASE_URL, 'http://127.0.0.1:47831');
}

export function getHeadlessUrl() {
  return normalizeBaseUrl(process.env.STRATA_HEADLESS_URL, 'http://127.0.0.1:18500');
}

export function getDefaultModel() {
  return (process.env.STRATA_DEFAULT_MODEL || 'qwen4-35b-a3b-compact').trim();
}

function getControlDir() {
  return (process.env.STRATA_CONTROL_DIR || 'E:\\Strata\\App\\control').trim();
}

function getComponentsDir() {
  return (
    process.env.STRATA_COMPONENTS_DIR ||
    join(process.env.LOCALAPPDATA || '', 'Strata', 'components')
  ).trim();
}

function getHeadlessConfigPath() {
  return (
    process.env.STRATA_HEADLESS_CONFIG ||
    'C:\\Users\\Administrator\\.gemini\\config\\plugins\\local-qwen-delegate\\server\\headless-compact.json'
  ).trim();
}

function getHeadlessLogPath() {
  return join(process.env.LOCALAPPDATA || '', 'Strata', 'install', 'headless-qwen4.log');
}

function getIdleUnloadSeconds(override) {
  if (override !== undefined && override !== null && Number.isFinite(Number(override))) {
    return Math.max(0, Math.floor(Number(override)));
  }
  const envVal = Number(process.env.STRATA_IDLE_UNLOAD_SECONDS ?? 300);
  return Number.isFinite(envVal) ? Math.max(0, Math.floor(envVal)) : 300;
}

function isAutoStartEnabled(override) {
  if (typeof override === 'boolean') return override;
  return String(process.env.STRATA_AUTO_START ?? 'true').toLowerCase() !== 'false';
}

function buildHeaders(extra = {}) {
  const headers = { 'Content-Type': 'application/json', ...extra };
  const key = (process.env.STRATA_API_KEY || '').trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

export async function getGpuVram() {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.used,memory.free', '--format=csv,noheader,nounits'],
      { timeout: 5000, windowsHide: true },
    );
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return null;
    return lines.map((line) => {
      const [name, total, used, free] = line.split(',').map((s) => s.trim());
      return {
        name,
        total_mib: Number(total),
        used_mib: Number(used),
        free_mib: Number(free),
      };
    });
  } catch {
    return null;
  }
}

export function getSystemRam() {
  const total = totalmem();
  const free = freemem();
  const used = Math.max(0, total - free);
  return {
    total_gb: Number((total / 1024 ** 3).toFixed(2)),
    used_gb: Number((used / 1024 ** 3).toFixed(2)),
    free_gb: Number((free / 1024 ** 3).toFixed(2)),
    percent: total > 0 ? Math.round((used / total) * 100) : 0,
  };
}

async function fetchJsonSafe(url, timeoutMs = 1500) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    const text = await res.text();
    try {
      return { ok: true, status: res.status, data: JSON.parse(text) };
    } catch {
      return { ok: false, status: res.status, data: null };
    }
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err), data: null };
  }
}

function pickModelEntry(modelsPayload) {
  const list = Array.isArray(modelsPayload?.data) ? modelsPayload.data : [];
  const preferred = getDefaultModel();
  return (
    list.find((m) => m.id === preferred && m.status?.value === 'loaded') ||
    list.find((m) => m.status?.value === 'loaded') ||
    list[0] ||
    null
  );
}

export async function probeDesktop() {
  const baseUrl = getDesktopUrl();
  const modelsRes = await fetchJsonSafe(`${baseUrl}/v1/models`, 1500);
  if (!modelsRes.ok) {
    return {
      online: false,
      loaded: false,
      base_url: `${baseUrl}/v1`,
      active_model: null,
      instance_id: null,
      context_length: null,
      vision_supported: false,
      models: [],
    };
  }
  const list = Array.isArray(modelsRes.data?.data) ? modelsRes.data.data : [];
  const active = pickModelEntry(modelsRes.data);
  const loaded = active?.status?.value === 'loaded';
  const modalities = active?.architecture?.input_modalities;
  return {
    online: true,
    loaded,
    base_url: `${baseUrl}/v1`,
    active_model: active?.id ?? null,
    instance_id: active?.meta?.instanceId ?? null,
    context_length: active?.context_length ?? active?.meta?.n_ctx ?? null,
    vision_supported: Array.isArray(modalities) ? modalities.includes('image') : false,
    models: list,
  };
}

export async function probeHeadless() {
  const baseUrl = getHeadlessUrl();
  const [healthRes, modelsRes] = await Promise.all([
    fetchJsonSafe(`${baseUrl}/health`, 1500),
    fetchJsonSafe(`${baseUrl}/v1/models`, 1500),
  ]);
  const health = healthRes.ok ? healthRes.data : null;
  if (!health && !modelsRes.ok) {
    return {
      online: false,
      loaded: false,
      base_url: `${baseUrl}/v1`,
      active_model: null,
      context_length: null,
      vision_supported: false,
      models: [],
    };
  }
  const list = Array.isArray(modelsRes.data?.data) ? modelsRes.data.data : [];
  const active = pickModelEntry(modelsRes.data);
  const loaded = Boolean(health?.loaded) || active?.status?.value === 'loaded';
  const modalities = active?.architecture?.input_modalities;
  return {
    online: true,
    loaded,
    base_url: `${baseUrl}/v1`,
    active_model: health?.model || active?.id || getDefaultModel(),
    context_length: health?.max_context ?? active?.context_length ?? active?.meta?.n_ctx ?? 32768,
    vision_supported: Boolean(health?.images) || (Array.isArray(modalities) ? modalities.includes('image') : false),
    models: list,
  };
}

export async function getStatus() {
  const [desktop, headless, gpu] = await Promise.all([
    probeDesktop(),
    probeHeadless(),
    getGpuVram(),
  ]);
  const ram = getSystemRam();

  let mode = 'offline';
  let active = null;
  if (desktop.online && desktop.loaded) {
    mode = 'desktop';
    active = desktop;
  } else if (headless.online) {
    mode = 'headless';
    active = headless;
  } else if (desktop.online) {
    mode = 'desktop_idle';
    active = desktop;
  }

  return {
    ok: mode === 'desktop' || mode === 'headless',
    mode,
    online: Boolean(desktop.online || headless.online),
    loaded: Boolean(active?.loaded),
    active_base_url: active?.base_url ?? `${getHeadlessUrl()}/v1`,
    active_model: active?.active_model ?? null,
    instance_id: desktop.loaded ? desktop.instance_id : null,
    context_length: active?.context_length ?? null,
    vision_supported: Boolean(active?.vision_supported),
    auto_start: isAutoStartEnabled(),
    idle_unload_s: getIdleUnloadSeconds(),
    desktop,
    headless,
    gpu,
    ram,
  };
}

async function readLogTail(logPath, linesCount = 20) {
  try {
    const raw = await readFile(logPath, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    return lines.slice(-linesCount).join('\n');
  } catch {
    return '';
  }
}

export async function startHeadless({
  idleUnloadSeconds,
  waitReady = true,
  timeoutSeconds = 120,
} = {}) {
  const [desktop, headless, gpu] = await Promise.all([
    probeDesktop(),
    probeHeadless(),
    getGpuVram(),
  ]);

  if (desktop.online && desktop.loaded) {
    return {
      ok: true,
      mode: 'desktop',
      already_running: true,
      base_url: desktop.base_url,
      active_model: desktop.active_model,
      vision_supported: desktop.vision_supported,
      context_length: desktop.context_length,
      gpu,
      ram: getSystemRam(),
    };
  }

  const headlessUrl = getHeadlessUrl();
  if (headless.online && headless.loaded) {
    return {
      ok: true,
      mode: 'headless',
      already_running: true,
      base_url: headless.base_url,
      active_model: headless.active_model,
      vision_supported: headless.vision_supported,
      context_length: headless.context_length,
      gpu,
      ram: getSystemRam(),
    };
  }

  // Headless process is alive in idle-unloaded state: trigger reload via /v1/load
  if (headless.online && !headless.loaded) {
    const primaryGpu = gpu?.[0];
    if (primaryGpu && primaryGpu.free_mib < 5000) {
      throw new Error(
        `GPU 可用显存不足（当前剩余 ${primaryGpu.free_mib} MiB，需至少 5000 MiB），请先释放 ComfyUI 或其他程序占用的显存。`,
      );
    }
    const loadRes = await fetch(`${headlessUrl}/v1/load`, {
      method: 'POST',
      headers: buildHeaders(),
      body: '{}',
      signal: AbortSignal.timeout(Math.max(30, timeoutSeconds) * 1000),
    });
    if (!loadRes.ok) {
      const txt = await loadRes.text();
      throw new Error(`重新加载无界面千问4失败 (${loadRes.status}): ${txt.slice(0, 300)}`);
    }
    const after = await probeHeadless();
    return {
      ok: true,
      mode: 'headless',
      reloaded_from_idle: true,
      base_url: after.base_url,
      active_model: after.active_model,
      vision_supported: after.vision_supported,
      context_length: after.context_length,
      gpu: await getGpuVram(),
      ram: getSystemRam(),
    };
  }

  // Fresh spawn of headless server.py
  const primaryGpu = gpu?.[0];
  if (primaryGpu && primaryGpu.free_mib < 5000) {
    throw new Error(
      `GPU 可用显存不足（当前剩余 ${primaryGpu.free_mib} MiB，需至少 5000 MiB），请先释放 ComfyUI 或其他程序占用的显存。`,
    );
  }

  const controlDir = getControlDir();
  const pythonExe = join(controlDir, 'python', 'python.exe');
  const serverScript = join(controlDir, 'serve', 'server.py');
  const configPath = getHeadlessConfigPath();
  if (!existsSync(pythonExe) || !existsSync(serverScript) || !existsSync(configPath)) {
    throw new Error(`Strata 无界面启动文件缺失：请检查 ${pythonExe}、${serverScript} 和 ${configPath}`);
  }

  const port = Number(new URL(headlessUrl).port || 18500);
  const idleSec = getIdleUnloadSeconds(idleUnloadSeconds);
  const logPath = getHeadlessLogPath();
  await mkdir(dirname(logPath), { recursive: true });
  const logFd = openSync(logPath, 'w');

  const cleanEnv = { ...process.env };
  delete cleanEnv.PYTHONHOME;
  delete cleanEnv.PYTHONPATH;
  delete cleanEnv.PYTHONSTARTUP;
  delete cleanEnv.VIRTUAL_ENV;
  delete cleanEnv.STRATA_API_KEY;
  cleanEnv.PYTHONNOUSERSITE = '1';
  cleanEnv.PYTHONUTF8 = '1';
  cleanEnv.PYTHONIOENCODING = 'utf-8';
  cleanEnv.PYTHONUNBUFFERED = '1';
  cleanEnv.STRATA_NO_ACQUIRE = '1';
  cleanEnv.STRATA_CONTROL_DIR = controlDir;
  cleanEnv.STRATA_COMPONENTS_DIR = getComponentsDir();
  cleanEnv.STRATA_SETTINGS_FILE = join(process.env.LOCALAPPDATA || '', 'Strata', 'app-settings.json');

  let exitedEarly = false;
  let exitInfo = '';
  const child = spawn(
    pythonExe,
    [serverScript, '--engine', 'strata', '--config', configPath, '--port', String(port), '--idle-unload', String(idleSec)],
    {
      cwd: controlDir,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
      env: cleanEnv,
    },
  );
  managedChild = child;
  closeSync(logFd);

  child.on('exit', (code, signal) => {
    exitedEarly = true;
    exitInfo = `code=${code}, signal=${signal}`;
    if (managedChild === child) managedChild = null;
  });

  if (!waitReady) {
    return {
      ok: true,
      mode: 'headless',
      started: true,
      ready: false,
      pid: child.pid,
      base_url: `${headlessUrl}/v1`,
      idle_unload_s: idleSec,
      log_path: logPath,
    };
  }

  const deadline = Date.now() + Math.max(15, timeoutSeconds) * 1000;
  while (Date.now() < deadline) {
    if (exitedEarly) {
      const tail = await readLogTail(logPath, 25);
      throw new Error(`Strata 无界面服务启动异常退出 (${exitInfo})。\n日志尾部：\n${tail}`);
    }
    const check = await probeHeadless();
    if (check.online && check.loaded) {
      return {
        ok: true,
        mode: 'headless',
        started: true,
        pid: child.pid,
        base_url: check.base_url,
        active_model: check.active_model,
        vision_supported: check.vision_supported,
        context_length: check.context_length,
        idle_unload_s: idleSec,
        log_path: logPath,
        gpu: await getGpuVram(),
        ram: getSystemRam(),
      };
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  cleanupManagedChild();
  const tail = await readLogTail(logPath, 25);
  throw new Error(`等待无界面千问4加载超时 (${timeoutSeconds}s)。\n日志尾部：\n${tail}`);
}

export async function stopHeadless() {
  const headlessUrl = getHeadlessUrl();
  const vramBefore = await getGpuVram();
  const before = await probeHeadless();

  if (before.online && before.loaded) {
    for (const ep of [`${headlessUrl}/v1/unload`, `${headlessUrl}/unload`]) {
      try {
        const res = await fetch(ep, {
          method: 'POST',
          headers: buildHeaders(),
          body: '{}',
          signal: AbortSignal.timeout(10000),
        });
        if (res.ok) break;
      } catch {
        /* try next */
      }
    }
  }

  cleanupManagedChild();
  managedChild = null;

  // Also terminate any externally spawned headless server still listening on headlessUrl port
  const port = Number(new URL(headlessUrl).port || 18500);
  const checkAgain = await probeHeadless();
  if (checkAgain.online) {
    try {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`,
        ],
        { timeout: 5000, windowsHide: true },
      );
    } catch {
      /* ignore */
    }
  }

  await new Promise((r) => setTimeout(r, 1500));
  const after = await probeHeadless();
  return {
    ok: !after.online,
    stopped: !after.online,
    vram_before: vramBefore,
    vram_after: await getGpuVram(),
    ram_after: getSystemRam(),
  };
}

async function ensureActiveBaseUrl({ autoStart } = {}) {
  const desktop = await probeDesktop();
  if (desktop.online && desktop.loaded) {
    return { baseUrl: getDesktopUrl(), mode: 'desktop', autoStarted: false };
  }

  const headless = await probeHeadless();
  if (headless.online) {
    if (!headless.loaded) {
      // Trigger clean reload (checks VRAM before loading)
      const started = await startHeadless({ waitReady: true });
      return { baseUrl: getHeadlessUrl(), mode: started.mode, autoStarted: true };
    }
    return { baseUrl: getHeadlessUrl(), mode: 'headless', autoStarted: false };
  }

  if (isAutoStartEnabled(autoStart)) {
    const started = await startHeadless({ waitReady: true });
    return { baseUrl: getHeadlessUrl(), mode: started.mode, autoStarted: true };
  }

  throw new Error(
    '本地千问4未运行（Strata 桌面端未加载且无界面服务未启动）。请先调用 qwen_start 或开启 auto_start。',
  );
}

function cleanThinkOutput(rawText) {
  const text = String(rawText ?? '');
  const match = text.match(/^\s*<think>([\s\S]*?)<\/think>\s*/i);
  if (match) {
    return {
      content: text.slice(match[0].length).trim(),
      inlineReasoning: match[1].trim(),
    };
  }
  return { content: text.trim(), inlineReasoning: '' };
}

async function postChat(baseUrl, payload, timeoutSeconds) {
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Math.max(10, timeoutSeconds) * 1000),
  });
  const bodyText = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    parsed = null;
  }
  return { ok: res.ok, status: res.status, bodyText, parsed };
}

export async function chatCompletion({
  messages,
  model,
  maxTokens = 2048,
  temperature = 0.4,
  thinking = false,
  timeoutSeconds = 180,
  jsonMode = false,
  autoStart = true,
}) {
  const { baseUrl, mode, autoStarted } = await ensureActiveBaseUrl({ autoStart });
  const targetModel = (model || getDefaultModel()).trim();
  const basePayload = {
    model: targetModel,
    messages,
    max_tokens: maxTokens,
    temperature,
  };
  if (jsonMode) {
    basePayload.response_format = { type: 'json_object' };
  }

  const payload = thinking
    ? { ...basePayload }
    : {
        ...basePayload,
        reasoning_effort: 'none',
        chat_template_kwargs: { enable_thinking: false },
      };

  const t0 = Date.now();
  let result = await postChat(baseUrl, payload, timeoutSeconds);

  if (!result.ok && !thinking && (result.status === 400 || result.status === 422)) {
    result = await postChat(baseUrl, basePayload, timeoutSeconds);
  }

  const elapsedS = Number(((Date.now() - t0) / 1000).toFixed(2));
  if (!result.ok || !result.parsed?.choices?.[0]) {
    const msg =
      result.parsed?.error?.message ||
      result.parsed?.message ||
      result.bodyText?.slice(0, 400) ||
      `HTTP ${result.status}`;
    throw new Error(`Strata API error (${result.status}): ${msg}`);
  }

  const choice = result.parsed.choices[0];
  const msg = choice.message || {};
  const { content, inlineReasoning } = cleanThinkOutput(msg.content ?? '');
  const reasoning = (msg.reasoning_content || inlineReasoning || '').trim();
  const usage = result.parsed.usage || null;
  const timings = result.parsed.timings || null;
  const completionTokens = usage?.completion_tokens ?? timings?.predicted_n ?? null;
  const tokPerS =
    timings?.predicted_per_second ??
    (completionTokens && elapsedS > 0 ? Number((completionTokens / elapsedS).toFixed(1)) : null);

  return {
    model: result.parsed.model || targetModel,
    mode,
    auto_started: autoStarted,
    content,
    reasoning_preview: reasoning ? reasoning.slice(0, 200) : null,
    finish_reason: choice.finish_reason ?? null,
    usage,
    elapsed_s: elapsedS,
    tok_per_s: tokPerS,
  };
}

export async function askLocal({
  prompt,
  system = '',
  model,
  maxTokens = 2048,
  temperature = 0.4,
  thinking = false,
  jsonMode = false,
  timeoutSeconds = 180,
  autoStart = true,
}) {
  if (!prompt || !String(prompt).trim()) {
    throw new Error('prompt 不能为空');
  }
  const messages = [];
  if (system && String(system).trim()) {
    messages.push({ role: 'system', content: String(system).trim() });
  }
  messages.push({ role: 'user', content: String(prompt) });

  const res = await chatCompletion({
    messages,
    model,
    maxTokens,
    temperature,
    thinking,
    jsonMode,
    timeoutSeconds,
    autoStart,
  });

  return { ok: true, ...res };
}

async function collectFiles(paths, { extensions = [], maxFiles = 30 } = {}) {
  const allowedExts = new Set(
    (Array.isArray(extensions) ? extensions : [])
      .map((e) => String(e).trim().toLowerCase())
      .filter(Boolean)
      .map((e) => (e.startsWith('.') ? e : `.${e}`)),
  );

  const collected = [];
  const seen = new Set();

  async function walk(target) {
    if (collected.length >= maxFiles) return;
    const abs = resolve(target);
    if (seen.has(abs)) return;
    let st;
    try {
      st = await stat(abs);
    } catch {
      return;
    }

    if (st.isFile()) {
      const ext = extname(abs).toLowerCase();
      if (BINARY_EXTS.has(ext)) return;
      if (allowedExts.size > 0 && !allowedExts.has(ext)) return;
      seen.add(abs);
      collected.push(abs);
      return;
    }

    if (st.isDirectory()) {
      const entries = await readdir(abs, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (collected.length >= maxFiles) break;
        if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
        await walk(join(abs, entry.name));
      }
    }
  }

  for (const p of paths) {
    if (collected.length >= maxFiles) break;
    await walk(String(p));
  }
  return collected;
}

export async function summarizeFiles({
  paths,
  instruction = '请对以下文件内容进行结构化总结：提炼核心目的、关键逻辑/配置、重要符号名或报错线索，剔除冗余细节。',
  extensions = [],
  maxFiles = 30,
  maxCharsPerFile = 12000,
  maxOutputTokens = 1500,
  outputFile = '',
  thinking = false,
  autoStart = true,
  model,
}) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error('paths 必须是非空的文件或目录路径数组');
  }

  const files = await collectFiles(paths, { extensions, maxFiles });
  if (files.length === 0) {
    return {
      ok: false,
      error: '未找到符合条件的文本文件',
      files_read: 0,
    };
  }

  const fileBlocks = [];
  let totalCharsRead = 0;
  for (const filePath of files) {
    let raw = '';
    try {
      raw = await readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    const truncated = raw.length > maxCharsPerFile;
    const snippet = truncated
      ? `${raw.slice(0, maxCharsPerFile)}\n...[truncated ${raw.length - maxCharsPerFile} chars]`
      : raw;
    totalCharsRead += snippet.length;
    fileBlocks.push(`=== FILE: ${filePath} ===\n${snippet}`);
  }

  if (fileBlocks.length === 0) {
    return { ok: false, error: '所有匹配文件均无法以 UTF-8 读取', files_read: 0 };
  }

  const MAX_BATCH_CHARS = 24000;
  const batches = [];
  let current = '';
  for (const block of fileBlocks) {
    if (current && current.length + block.length + 2 > MAX_BATCH_CHARS) {
      batches.push(current);
      current = block;
    } else {
      current = current ? `${current}\n\n${block}` : block;
    }
  }
  if (current) batches.push(current);

  const t0 = Date.now();
  let totalCompletionTokens = 0;
  const chunkSummaries = [];
  let modeUsed = null;

  for (let i = 0; i < batches.length; i++) {
    const prompt = `${instruction}\n\n（第 ${i + 1}/${batches.length} 批文件，共 ${fileBlocks.length} 个文件）\n\n${batches[i]}`;
    const res = await chatCompletion({
      messages: [
        { role: 'system', content: '你是高效的技术文档与日志压缩助手，只输出准确、紧凑、结构化的中文摘要，不编造未出现的文件或符号。' },
        { role: 'user', content: prompt },
      ],
      model,
      maxTokens: maxOutputTokens,
      temperature: 0.2,
      thinking,
      autoStart,
      timeoutSeconds: 240,
    });
    modeUsed = res.mode;
    chunkSummaries.push(res.content);
    totalCompletionTokens += res.usage?.completion_tokens ?? 0;
  }

  let finalSummary = chunkSummaries[0];
  if (chunkSummaries.length > 1) {
    const merged = chunkSummaries.map((s, idx) => `--- 批次 ${idx + 1} 摘要 ---\n${s}`).join('\n\n');
    const reduceRes = await chatCompletion({
      messages: [
        { role: 'system', content: '请将多批局部摘要合并为一份去重、分条清晰的总摘要，保留所有关键文件路径、报错和参数。' },
        { role: 'user', content: `原始任务要求：${instruction}\n\n${merged}` },
      ],
      model,
      maxTokens: maxOutputTokens,
      temperature: 0.2,
      thinking,
      autoStart,
      timeoutSeconds: 240,
    });
    finalSummary = reduceRes.content;
    totalCompletionTokens += reduceRes.usage?.completion_tokens ?? 0;
  }

  let savedPath = null;
  if (outputFile && String(outputFile).trim()) {
    savedPath = resolve(String(outputFile).trim());
    await mkdir(dirname(savedPath), { recursive: true });
    await writeFile(savedPath, `${finalSummary}\n`, 'utf8');
  }

  return {
    ok: true,
    mode: modeUsed,
    files_read: fileBlocks.length,
    file_list: files,
    total_chars_read: totalCharsRead,
    chunks: batches.length,
    total_completion_tokens: totalCompletionTokens,
    elapsed_s: Number(((Date.now() - t0) / 1000).toFixed(2)),
    output_file: savedPath,
    summary: finalSummary,
  };
}

export async function batchTransform({
  files = [],
  items = [],
  instruction,
  system = '严格按照用户要求处理输入内容。只输出处理后的目标内容，不要添加多余寒暄或解释。',
  outputDir = '',
  outputSuffix = '.out.txt',
  outputFile = '',
  maxTokensPerItem = 2048,
  temperature = 0.2,
  thinking = false,
  autoStart = true,
  model,
}) {
  if (!instruction || !String(instruction).trim()) {
    throw new Error('instruction 不能为空');
  }

  const hasFiles = Array.isArray(files) && files.length > 0;
  const hasItems = Array.isArray(items) && items.length > 0;
  if (!hasFiles && !hasItems) {
    throw new Error('必须提供 files 或 items 中的至少一项');
  }

  const t0 = Date.now();

  if (hasFiles) {
    if (!outputDir || !String(outputDir).trim()) {
      throw new Error('批量处理文件时必须指定 output_dir，避免直接覆盖原文件');
    }
    const targetDir = resolve(String(outputDir).trim());
    await mkdir(targetDir, { recursive: true });

    const results = [];
    for (const rawPath of files) {
      const src = resolve(String(rawPath));
      try {
        const text = await readFile(src, 'utf8');
        if (text.length > 48000) {
          results.push({
            source: src,
            ok: false,
            error: `文件过大 (${text.length} 字符 > 48000 上限)，请拆分后处理`,
          });
          continue;
        }
        const res = await chatCompletion({
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: `${instruction}\n\n输入内容（${basename(src)}）：\n${text}` },
          ],
          model,
          maxTokens: maxTokensPerItem,
          temperature,
          thinking,
          autoStart,
          timeoutSeconds: 240,
        });

        const base = basename(src);
        const destName = outputSuffix ? `${base}${outputSuffix}` : base;
        const dest = join(targetDir, destName);
        await writeFile(dest, res.content, 'utf8');
        results.push({
          source: src,
          output: dest,
          ok: true,
          chars_out: res.content.length,
          elapsed_s: res.elapsed_s,
          tok_per_s: res.tok_per_s,
        });
      } catch (err) {
        results.push({
          source: src,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      ok: results.every((r) => r.ok),
      mode: 'files',
      processed: results.length,
      succeeded: results.filter((r) => r.ok).length,
      elapsed_s: Number(((Date.now() - t0) / 1000).toFixed(2)),
      results,
    };
  }

  const itemResults = [];
  for (let i = 0; i < items.length; i++) {
    const entry = items[i];
    const id = entry?.id ?? `item_${i + 1}`;
    const text = String(entry?.text ?? '');
    try {
      const res = await chatCompletion({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: `${instruction}\n\n输入：\n${text}` },
        ],
        model,
        maxTokens: maxTokensPerItem,
        temperature,
        thinking,
        autoStart,
        timeoutSeconds: 240,
      });
      itemResults.push({
        id,
        ok: true,
        output: res.content,
        elapsed_s: res.elapsed_s,
        tok_per_s: res.tok_per_s,
      });
    } catch (err) {
      itemResults.push({
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let savedPath = null;
  if (outputFile && String(outputFile).trim()) {
    savedPath = resolve(String(outputFile).trim());
    await mkdir(dirname(savedPath), { recursive: true });
    await writeFile(savedPath, JSON.stringify(itemResults, null, 2), 'utf8');
  }

  return {
    ok: itemResults.every((r) => r.ok),
    mode: 'items',
    processed: itemResults.length,
    succeeded: itemResults.filter((r) => r.ok).length,
    elapsed_s: Number(((Date.now() - t0) / 1000).toFixed(2)),
    output_file: savedPath,
    results: savedPath
      ? itemResults.map(({ id, ok, elapsed_s, error }) => ({ id, ok, elapsed_s, error }))
      : itemResults,
  };
}

export async function visionInspect({
  imagePaths,
  prompt = '请仔细观察这张图片，提取图片中的所有关键文字、数值或界面状态，并简要描述画面核心内容。',
  maxTokens = 1024,
  outputFile = '',
  thinking = false,
  autoStart = true,
  model,
}) {
  if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
    throw new Error('image_paths 必须是非空的本地图片路径数组');
  }

  const t0 = Date.now();
  const inspections = [];

  for (const rawPath of imagePaths) {
    const abs = resolve(String(rawPath));
    const ext = extname(abs).toLowerCase();
    const mime = IMAGE_MIME[ext];
    if (!mime) {
      inspections.push({
        image: abs,
        ok: false,
        error: `不支持的图片扩展名 ${ext || '(无)'}，仅支持 png/jpg/jpeg/webp/gif`,
      });
      continue;
    }

    try {
      const buf = await readFile(abs);
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      const res = await chatCompletion({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
        model,
        maxTokens,
        temperature: 0.2,
        thinking,
        autoStart,
        timeoutSeconds: 240,
      });
      inspections.push({
        image: abs,
        ok: true,
        mode: res.mode,
        elapsed_s: res.elapsed_s,
        tok_per_s: res.tok_per_s,
        result: res.content,
      });
    } catch (err) {
      inspections.push({
        image: abs,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let savedPath = null;
  if (outputFile && String(outputFile).trim()) {
    savedPath = resolve(String(outputFile).trim());
    await mkdir(dirname(savedPath), { recursive: true });
    const md = inspections
      .map((item) => `## ${item.image}\n${item.ok ? item.result : `ERROR: ${item.error}`}`)
      .join('\n\n');
    await writeFile(savedPath, `${md}\n`, 'utf8');
  }

  return {
    ok: inspections.every((r) => r.ok),
    count: inspections.length,
    elapsed_s: Number(((Date.now() - t0) / 1000).toFixed(2)),
    output_file: savedPath,
    inspections,
  };
}

export async function unloadVram() {
  const desktopUrl = getDesktopUrl();
  const headlessUrl = getHeadlessUrl();
  const vramBefore = await getGpuVram();
  const [desktop, headless] = await Promise.all([probeDesktop(), probeHeadless()]);

  if (!desktop.loaded && !headless.loaded) {
    return {
      ok: true,
      message: '当前 Desktop 与无界面千问4均未加载模型，显存已是空闲状态',
      vram_before: vramBefore,
      vram_after: vramBefore,
    };
  }

  const actions = [];
  if (desktop.online && desktop.loaded) {
    const candidates = [];
    if (desktop.instance_id) {
      candidates.push(`${desktopUrl}/api/native/instances/${desktop.instance_id}/unload`);
    }
    candidates.push(`${desktopUrl}/api/models/unload`);
    let ok = false;
    let errMsg = null;
    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: buildHeaders(),
          body: '{}',
          signal: AbortSignal.timeout(15000),
        });
        if (res.ok) {
          ok = true;
          actions.push({ target: 'desktop', ok: true, endpoint: url });
          break;
        }
        errMsg = `HTTP ${res.status}`;
      } catch (e) {
        errMsg = e instanceof Error ? e.message : String(e);
      }
    }
    if (!ok) actions.push({ target: 'desktop', ok: false, error: errMsg });
  }

  if (headless.online && headless.loaded) {
    let ok = false;
    let errMsg = null;
    for (const url of [`${headlessUrl}/v1/unload`, `${headlessUrl}/unload`]) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: buildHeaders(),
          body: '{}',
          signal: AbortSignal.timeout(15000),
        });
        if (res.ok) {
          ok = true;
          actions.push({ target: 'headless', ok: true, endpoint: url });
          break;
        }
        errMsg = `HTTP ${res.status}`;
      } catch (e) {
        errMsg = e instanceof Error ? e.message : String(e);
      }
    }
    if (!ok) actions.push({ target: 'headless', ok: false, error: errMsg });
  }

  await new Promise((r) => setTimeout(r, 2000));
  const [desktopAfter, headlessAfter, vramAfter] = await Promise.all([
    probeDesktop(),
    probeHeadless(),
    getGpuVram(),
  ]);

  return {
    ok: actions.every((a) => a.ok),
    actions,
    still_loaded: Boolean(desktopAfter.loaded || headlessAfter.loaded),
    vram_before: vramBefore,
    vram_after: vramAfter,
  };
}
