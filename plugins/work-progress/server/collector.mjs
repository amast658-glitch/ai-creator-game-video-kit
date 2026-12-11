import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const DEFAULT_COMFY_ROOT = 'D:\\videoout\\ComfyUI_windows_portable-G313';
const DEFAULT_STRATA_LOCAL = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Strata');

function safeJsonParse(str, fallback = null) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function unwrapMaybeJsonString(val) {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    const parsed = safeJsonParse(trimmed, undefined);
    if (parsed !== undefined) return parsed;
  }
  return val;
}

function readTailText(filePath, maxBytes = 32768) {
  try {
    const st = fs.statSync(filePath);
    const size = st.size;
    if (size === 0) return { text: '', size: 0, mtimeMs: st.mtimeMs };
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);
    return { text: buf.toString('utf8'), size, mtimeMs: st.mtimeMs };
  } catch {
    return { text: '', size: 0, mtimeMs: 0 };
  }
}

function parseLogProgress(text) {
  const rawLines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let percent = null;
  let speed = null;
  let eta = null;
  let detail = null;
  let completedMarker = false;

  for (let i = rawLines.length - 1; i >= 0; i--) {
    const line = rawLines[i];

    // 1. fast_dl.mjs [PROG] format:
    // [PROG] qwen3vl_32b... 85.3% (1595/1870) | 8.13 MB/s | ETA 4.5m
    const mProg = line.match(
      /^\[PROG\]\s+(.+?)\s+(\d+(?:\.\d+)?)%\s*\((\d+\/\d+)\)\s*\|\s*([^|]+?)\s*\|\s*ETA\s*(.+)$/i,
    );
    if (mProg) {
      percent = Math.min(100, Math.max(0, Number(mProg[2])));
      detail = `${mProg[1]} (${mProg[3]})`;
      speed = mProg[4].trim();
      eta = mProg[5].trim();
      break;
    }

    // 2. fast_dl.mjs [DONE] or ALL_..._COMPLETE
    const mDone = line.match(/^\[DONE\]\s+(.+?)\s*\|\s*(.+)$/);
    if (mDone) {
      percent = 100;
      detail = `${mDone[1]} (${mDone[2].trim()})`;
      completedMarker = true;
      break;
    }
    if (/ALL_.*COMPLETE/i.test(line)) {
      percent = 100;
      completedMarker = true;
      detail = line;
      break;
    }

    // 3. tqdm / ComfyUI progress bar: 75%|████| 6/8 [00:10<00:04, 2.06s/it]
    const mTqdm = line.match(
      /(\d{1,3})%\|[^|]*\|\s*(\d+\/\d+)\s*\[([^<\]]+)<([^,\]]+)(?:,\s*([^\]]+))?\]/,
    );
    if (mTqdm) {
      percent = Math.min(100, Math.max(0, Number(mTqdm[1])));
      detail = `步骤 ${mTqdm[2]}`;
      eta = mTqdm[4].trim();
      speed = mTqdm[5]?.trim() || null;
      break;
    }

    // 4. Generic download / yt-dlp / curl percentage line
    const mGen = line.match(/(\d{1,3}(?:\.\d+)?)%/);
    if (mGen && percent === null) {
      const val = Number(mGen[1]);
      if (val >= 0 && val <= 100) {
        percent = val;
        const mSpd = line.match(/(\d+(?:\.\d+)?\s*(?:[KMG]i?B\/s|it\/s|s\/it))/i);
        if (mSpd) speed = mSpd[1];
        const mEta = line.match(/ETA[:\s]+([0-9:hms.]+)/i);
        if (mEta) eta = mEta[1];
        detail = line.slice(0, 96);
        break;
      }
    }
  }

  return {
    percent,
    speed,
    eta,
    detail,
    completedMarker,
    tailLines: rawLines.slice(-6),
  };
}

function summarizeUserTitle(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if ((e.type === 'USER_INPUT' || e.source === 'USER_EXPLICIT' || e.source === 'USER') && typeof e.content === 'string') {
      const cleaned = e.content
        .replace(/<USER_REQUEST>/gi, '')
        .replace(/<\/USER_REQUEST>/gi, '')
        .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
        .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
        .trim();
      if (cleaned && !cleaned.startsWith('The following is a <SYSTEM_MESSAGE>')) {
        const firstLine = cleaned.split(/\r?\n/)[0].trim();
        return firstLine.length > 40 ? firstLine.slice(0, 40) + '…' : firstLine;
      }
    }
  }
  return '活跃对话';
}

function parseTranscriptEntries(transcriptPath) {
  if (!fs.existsSync(transcriptPath)) return [];
  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    const out = [];
    for (const l of lines) {
      if (!l.trim()) continue;
      const obj = safeJsonParse(l);
      if (obj) out.push(obj);
    }
    return out;
  } catch {
    return [];
  }
}

export function listRecentConversations(brainRoot = DEFAULT_BRAIN_ROOT, limit = 8) {
  if (!fs.existsSync(brainRoot)) return [];
  const dirs = [];
  for (const d of fs.readdirSync(brainRoot, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const convPath = path.join(brainRoot, d.name);
    const tlPath = path.join(convPath, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tlPath)) continue;
    try {
      const st = fs.statSync(tlPath);
      dirs.push({ id: d.name, convPath, tlPath, mtimeMs: st.mtimeMs });
    } catch {
      /* ignore */
    }
  }
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return dirs.slice(0, limit).map((d) => {
    const tail = readTailText(d.tlPath, 65536).text;
    const tailEntries = tail
      .split(/\r?\n/)
      .map((l) => safeJsonParse(l))
      .filter(Boolean);
    const title = summarizeUserTitle(tailEntries);
    return {
      id: d.id,
      shortId: d.id.slice(0, 8),
      title,
      updatedAt: new Date(d.mtimeMs).toISOString(),
      updatedMs: d.mtimeMs,
    };
  });
}

export function inspectConversation(brainRoot = DEFAULT_BRAIN_ROOT, conversationId = '') {
  const recent = listRecentConversations(brainRoot, 8);
  const chosenId =
    (conversationId && recent.some((r) => r.id === conversationId) ? conversationId : recent[0]?.id) ||
    conversationId ||
    '';

  if (!chosenId) {
    return {
      conversationId: '',
      title: '未找到活跃对话',
      focus: null,
      steps: [],
      stepStats: { total: 0, done: 0, inProgress: 0, pending: 0, failed: 0, percent: 0 },
      backgroundTasks: [],
      recentConversations: recent,
    };
  }

  const convPath = path.join(brainRoot, chosenId);
  const tlPath = path.join(convPath, '.system_generated', 'logs', 'transcript.jsonl');
  const tasksDir = path.join(convPath, '.system_generated', 'tasks');
  const entries = parseTranscriptEntries(tlPath);

  const title = summarizeUserTitle(entries);

  // Extract latest focus & steps
  let focus = null;
  let focusAt = null;
  let steps = [];
  let stepsAt = null;

  const taskMap = new Map(); // taskKey ("task-536") -> metadata
  const killedTasks = new Set();

  for (const e of entries) {
    if (Array.isArray(e.tool_calls)) {
      for (const tc of e.tool_calls) {
        if (tc.name === 'update_focus' && tc.args?.focus != null) {
          const val = unwrapMaybeJsonString(tc.args.focus);
          if (typeof val === 'string' && val.trim()) {
            focus = val.trim();
            focusAt = e.created_at || null;
          }
        } else if (tc.name === 'update_steps' && tc.args?.steps != null) {
          const arr = unwrapMaybeJsonString(tc.args.steps);
          if (Array.isArray(arr)) {
            steps = arr
              .filter((s) => s && typeof s.title === 'string')
              .map((s) => ({
                title: s.title,
                status: s.status || 'pending',
              }));
            stepsAt = e.created_at || null;
          }
        } else if (tc.name === 'manage_task') {
          const action = unwrapMaybeJsonString(tc.args?.Action);
          const tid = unwrapMaybeJsonString(tc.args?.TaskId);
          if (action === 'kill' && typeof tid === 'string') {
            const m = tid.match(/(task-\d+)/);
            if (m) killedTasks.add(m[1]);
          }
        }
      }
    }

    // Detect background task launch step
    if (typeof e.content === 'string' && e.content.includes('running as a background task with task id:')) {
      const mId = e.content.match(/task id:\s*[^\s/]+\/(task-\d+)/);
      if (mId) {
        const key = mId[1];
        const mDesc = e.content.match(/Task Description:\s*([^\n]+)/);
        const rawDesc = mDesc ? mDesc[1].trim() : key;
        taskMap.set(key, {
          id: key,
          stepIndex: e.step_index ?? Number(key.replace('task-', '')),
          summary: rawDesc.slice(0, 84),
          startedAt: e.created_at || null,
          finishedAt: null,
          status: 'running',
          exitCode: null,
        });
      }
    }

    // Detect background task completion system message
    if (
      e.type === 'SYSTEM_MESSAGE' &&
      typeof e.content === 'string' &&
      e.content.includes('finished with result:')
    ) {
      const mFin = e.content.match(/Task id "[^"]+\/(task-\d+)" finished with result:/);
      if (mFin) {
        const key = mFin[1];
        const mExit = e.content.match(/Command exited with code (-?\d+)/);
        const exitCode = mExit ? Number(mExit[1]) : 0;
        const existing = taskMap.get(key) || {
          id: key,
          stepIndex: Number(key.replace('task-', '')) || 0,
          summary: key,
          startedAt: null,
        };
        existing.finishedAt = e.created_at || null;
        existing.exitCode = exitCode;
        existing.status = exitCode === 0 ? 'done' : 'failed';
        taskMap.set(key, existing);
      }
    }
  }

  // Also scan tasksDir for any task-*.log files not captured above
  if (fs.existsSync(tasksDir)) {
    for (const f of fs.readdirSync(tasksDir)) {
      const m = f.match(/^(task-\d+)\.log$/);
      if (!m) continue;
      const key = m[1];
      if (!taskMap.has(key)) {
        taskMap.set(key, {
          id: key,
          stepIndex: Number(key.replace('task-', '')) || 0,
          summary: key,
          startedAt: null,
          finishedAt: null,
          status: 'unknown',
          exitCode: null,
        });
      }
    }
  }

  // Enrich each background task from its log file
  const now = Date.now();
  const backgroundTasks = [];
  for (const [key, meta] of taskMap.entries()) {
    const logPath = path.join(tasksDir, `${key}.log`);
    const logExists = fs.existsSync(logPath);
    let birthMs = 0;
    if (logExists) {
      try { birthMs = fs.statSync(logPath).birthtimeMs || 0; } catch { /* ignore */ }
    }
    const tailInfo = logExists ? readTailText(logPath, 32768) : { text: '', size: 0, mtimeMs: 0 };
    const parsed = parseLogProgress(tailInfo.text);

    let status = meta.status;
    if (killedTasks.has(key) && status !== 'done') {
      status = 'cancelled';
    } else if (status === 'unknown') {
      if (parsed.completedMarker) status = 'done';
      else if (tailInfo.mtimeMs && now - tailInfo.mtimeMs < 90_000) status = 'running';
      else status = 'done';
    } else if (status === 'running' && parsed.completedMarker && tailInfo.mtimeMs && now - tailInfo.mtimeMs > 15_000) {
      status = 'done';
    }

    const startMs = meta.startedAt ? Date.parse(meta.startedAt) : (birthMs || null);
    const endMs = meta.finishedAt ? Date.parse(meta.finishedAt) : status === 'running' ? now : tailInfo.mtimeMs || now;
    const durationSec = startMs && endMs && endMs >= startMs ? Math.round((endMs - startMs) / 1000) : null;

    backgroundTasks.push({
      id: key,
      stepIndex: meta.stepIndex,
      summary: meta.summary,
      status,
      exitCode: meta.exitCode,
      percent: status === 'done' && parsed.percent === null ? 100 : parsed.percent,
      speed: parsed.speed,
      eta: status === 'running' ? parsed.eta : null,
      detail: parsed.detail,
      tailLines: parsed.tailLines,
      logPath: logExists ? logPath : null,
      logSizeKB: Math.round(tailInfo.size / 1024),
      startedAt: meta.startedAt,
      finishedAt: meta.finishedAt,
      lastActivityAt: tailInfo.mtimeMs ? new Date(tailInfo.mtimeMs).toISOString() : null,
      durationSec,
    });
  }

  // Sort: running first, then newest stepIndex first
  backgroundTasks.sort((a, b) => {
    const ra = a.status === 'running' ? 0 : 1;
    const rb = b.status === 'running' ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return (b.stepIndex || 0) - (a.stepIndex || 0);
  });

  const doneCount = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const inProgressCount = steps.filter((s) => s.status === 'in_progress').length;
  const failedCount = steps.filter((s) => s.status === 'failed').length;
  const pendingCount = steps.filter((s) => s.status === 'pending').length;
  const stepPercent = steps.length ? Math.round((doneCount / steps.length) * 100) : 0;

  for (const r of recent) {
    if (r.id === chosenId && title && title !== '活跃对话') {
      r.title = title;
    }
  }

  return {
    conversationId: chosenId,
    shortId: chosenId.slice(0, 8),
    title,
    focus,
    focusAt,
    steps,
    stepsAt,
    stepStats: {
      total: steps.length,
      done: doneCount,
      inProgress: inProgressCount,
      pending: pendingCount,
      failed: failedCount,
      percent: stepPercent,
    },
    backgroundTasks: backgroundTasks.slice(0, 14),
    recentConversations: recent,
  };
}

export function scanActiveDownloads(roots = [path.join(DEFAULT_COMFY_ROOT, 'ComfyUI', 'models')]) {
  const results = [];
  function walk(dir, depth) {
    if (depth > 4 || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (['.git', 'node_modules', '__pycache__'].includes(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.name.endsWith('.part.state.json')) {
        try {
          const st = JSON.parse(fs.readFileSync(full, 'utf8'));
          const stat = fs.statSync(full);
          const total = Number(st.total) || 0;
          const chunkSize = Number(st.chunkSize) || 8 * 1024 * 1024;
          const totalChunks = total > 0 ? Math.ceil(total / chunkSize) : 0;
          const doneChunks = Array.isArray(st.done) ? st.done.length : 0;
          const downloadedBytes = Math.min(total, doneChunks * chunkSize);
          const pct = totalChunks > 0 ? Number(((doneChunks / totalChunks) * 100).toFixed(1)) : 0;
          results.push({
            filename: e.name.replace(/\.part\.state\.json$/, ''),
            path: full,
            percent: pct,
            doneChunks,
            totalChunks,
            downloadedGB: Number((downloadedBytes / 1024 / 1024 / 1024).toFixed(2)),
            totalGB: Number((total / 1024 / 1024 / 1024).toFixed(2)),
            updatedAt: new Date(stat.mtimeMs).toISOString(),
          });
        } catch {
          /* ignore */
        }
      }
    }
  }
  for (const r of roots) walk(r, 0);
  return results;
}

export async function collectComfyUI(port = 8188, comfyRoot = DEFAULT_COMFY_ROOT) {
  const baseUrl = `http://127.0.0.1:${port}`;
  const logFile = path.join(comfyRoot, '_cache', 'mcp_comfyui.log');
  const logTail = readTailText(logFile, 16384);
  const logProgress = parseLogProgress(logTail.text);

  let lastExecutedSec = null;
  const mExec = [...logTail.text.matchAll(/Prompt executed in (\d+(?:\.\d+)?) seconds/g)].pop();
  if (mExec) lastExecutedSec = Number(mExec[1]);

  try {
    const [statsRes, queueRes, histRes] = await Promise.all([
      fetch(`${baseUrl}/system_stats`, { signal: AbortSignal.timeout(1200) }),
      fetch(`${baseUrl}/queue`, { signal: AbortSignal.timeout(1200) }),
      fetch(`${baseUrl}/history?max_items=5`, { signal: AbortSignal.timeout(1200) }),
    ]);
    if (!statsRes.ok) throw new Error(`HTTP ${statsRes.status}`);
    const stats = await statsRes.json();
    const queue = queueRes.ok ? await queueRes.json() : { queue_running: [], queue_pending: [] };
    const hist = histRes.ok ? await histRes.json() : {};

    const dev = (stats.devices || [])[0] || null;
    const vramTotal = dev?.vram_total || 0;
    const vramFree = dev?.vram_free || 0;
    const vramUsed = Math.max(0, vramTotal - vramFree);
    const ramTotal = stats.system?.ram_total || 0;
    const ramFree = stats.system?.ram_free || 0;
    const ramUsed = Math.max(0, ramTotal - ramFree);

    const runningCount = (queue.queue_running || []).length;
    const pendingCount = (queue.queue_pending || []).length;

    const recentOutputs = [];
    const outputDir = path.join(comfyRoot, 'ComfyUI', 'output');
    for (const [pid, rec] of Object.entries(hist).slice(-5).reverse()) {
      const files = [];
      for (const out of Object.values(rec.outputs || {})) {
        for (const list of [out.images, out.videos, out.gifs]) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            if (!item.filename) continue;
            const fullPath = path.join(outputDir, item.subfolder || '', item.filename);
            files.push({
              filename: item.filename,
              path: fullPath,
              isVideo: /\.(mp4|webm|mov|mkv)$/i.test(item.filename),
            });
          }
        }
      }
      if (files.length) {
        recentOutputs.push({
          promptId: pid.slice(0, 8),
          status: rec.status?.status_str || 'success',
          files: files.slice(0, 3),
        });
      }
    }

    return {
      online: true,
      url: baseUrl,
      version: stats.system?.comfyui_version || 'unknown',
      deviceName: dev?.name?.replace(/^cuda:\d+\s*/, '').split(':')[0].trim() || 'GPU',
      vram: {
        usedGB: Number((vramUsed / 1024 ** 3).toFixed(2)),
        totalGB: Number((vramTotal / 1024 ** 3).toFixed(2)),
        freeGB: Number((vramFree / 1024 ** 3).toFixed(2)),
        percent: vramTotal > 0 ? Math.round((vramUsed / vramTotal) * 100) : 0,
      },
      ram: {
        usedGB: Number((ramUsed / 1024 ** 3).toFixed(1)),
        totalGB: Number((ramTotal / 1024 ** 3).toFixed(1)),
        percent: ramTotal > 0 ? Math.round((ramUsed / ramTotal) * 100) : 0,
      },
      queueRunning: runningCount,
      queuePending: pendingCount,
      activeSampling: runningCount > 0 ? logProgress : null,
      lastExecutedSec,
      logPath: fs.existsSync(logFile) ? logFile : null,
      recentOutputs,
    };
  } catch {
    return {
      online: false,
      url: baseUrl,
      queueRunning: 0,
      queuePending: 0,
      lastExecutedSec,
      logPath: fs.existsSync(logFile) ? logFile : null,
      recentOutputs: [],
    };
  }
}

export function collectDisks(drives = ['E:\\', 'D:\\', 'C:\\']) {
  const out = [];
  for (const drive of drives) {
    try {
      const st = fs.statfsSync(drive);
      const total = st.blocks * st.bsize;
      const free = st.bavail * st.bsize;
      const used = Math.max(0, total - free);
      out.push({
        drive: drive.replace(/\\+$/, ''),
        totalGB: Number((total / 1024 ** 3).toFixed(1)),
        usedGB: Number((used / 1024 ** 3).toFixed(1)),
        freeGB: Number((free / 1024 ** 3).toFixed(1)),
        percent: total > 0 ? Math.round((used / total) * 100) : 0,
      });
    } catch {
      /* skip missing drive */
    }
  }
  return out;
}

function customTasksFile(dataDir) {
  const dir = dataDir || path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'work-progress');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'custom_tasks.json');
}

export function readCustomTasks(dataDir) {
  const fp = customTasksFile(dataDir);
  if (!fs.existsSync(fp)) return [];
  const parsed = safeJsonParse(fs.readFileSync(fp, 'utf8'), []);
  return Array.isArray(parsed) ? parsed : [];
}

export function mutateCustomTasks(dataDir, { action, title, id, tag }) {
  const tasks = readCustomTasks(dataDir);
  if (action === 'add' && typeof title === 'string' && title.trim()) {
    tasks.unshift({
      id: `ct-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title: title.trim().slice(0, 120),
      tag: (tag || '待办').trim().slice(0, 20),
      done: false,
      createdAt: new Date().toISOString(),
    });
  } else if (action === 'toggle' && id) {
    const item = tasks.find((t) => t.id === id);
    if (item) item.done = !item.done;
  } else if (action === 'delete' && id) {
    const idx = tasks.findIndex((t) => t.id === id);
    if (idx >= 0) tasks.splice(idx, 1);
  } else if (action === 'clear_done') {
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (tasks[i].done) tasks.splice(i, 1);
    }
  }
  fs.writeFileSync(customTasksFile(dataDir), JSON.stringify(tasks, null, 2), 'utf8');
  return tasks;
}

export function readTaskLogTail(logPath, maxLines = 120) {
  if (!logPath || !fs.existsSync(logPath)) {
    return { ok: false, error: '日志文件不存在', lines: [] };
  }
  // Restrict reads strictly to Antigravity brain task logs, ComfyUI _cache log, or Strata logs
  const norm = path.resolve(logPath).toLowerCase();
  const allowed1 = path.resolve(DEFAULT_BRAIN_ROOT).toLowerCase();
  const allowed2 = path.resolve(path.join(DEFAULT_COMFY_ROOT, '_cache')).toLowerCase();
  const allowed3 = path.resolve(DEFAULT_STRATA_LOCAL).toLowerCase();
  if (!norm.startsWith(allowed1) && !norm.startsWith(allowed2) && !norm.startsWith(allowed3)) {
    return { ok: false, error: '仅允许读取任务日志目录下的文件', lines: [] };
  }
  const { text, size, mtimeMs } = readTailText(logPath, 65536);
  const all = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  const clamped = Math.min(400, Math.max(10, Number(maxLines) || 120));
  return {
    ok: true,
    logPath,
    sizeKB: Math.round(size / 1024),
    updatedAt: mtimeMs ? new Date(mtimeMs).toISOString() : null,
    lines: all.slice(-clamped),
  };
}

export function collectFlowBridge() {
  const root = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'flow-bridge');
  const cfg = safeJsonParse(
    fs.existsSync(path.join(root, 'config.json')) ? fs.readFileSync(path.join(root, 'config.json'), 'utf8') : '{}',
    {},
  );
  const jobs = safeJsonParse(
    fs.existsSync(path.join(root, 'jobs.json')) ? fs.readFileSync(path.join(root, 'jobs.json'), 'utf8') : '[]',
    [],
  );
  const pendingDir = path.join(root, 'queue', 'pending');
  let pendingTickets = 0;
  if (fs.existsSync(pendingDir)) {
    try {
      pendingTickets = fs.readdirSync(pendingDir).filter((f) => f.endsWith('.json')).length;
    } catch {
      /* ignore */
    }
  }
  const jobList = Array.isArray(jobs) ? jobs : [];
  const activeCount = jobList.filter((j) => j.status === 'running' || j.status === 'staged' || j.status === 'paused_auth').length;
  return {
    installed: fs.existsSync(path.join(os.homedir(), '.gemini', 'config', 'plugins', 'flow-bridge', 'plugin.json')),
    remainingCredits: cfg?.quota?.remaining ?? 1000,
    monthlyLimit: cfg?.quota?.monthlyLimit ?? 1000,
    pendingTickets,
    activeCount,
    recentJobs: jobList.slice(0, 5).map((j) => ({
      id: j.id,
      mode: j.mode,
      status: j.status,
      aspectRatio: j.aspectRatio,
      prompt: (j.prompt || '').slice(0, 64),
      updatedAt: j.updatedAt,
      harvestedCount: Array.isArray(j.harvestedFiles) ? j.harvestedFiles.length : 0,
      firstOutputPath: j.harvestedFiles?.[0]?.path || null,
    })),
  };
}

async function fetchJsonQuick(url, timeoutMs = 900) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function collectSystemHardware() {
  const ramTotal = os.totalmem();
  const ramFree = os.freemem();
  const ramUsed = Math.max(0, ramTotal - ramFree);
  const ram = {
    usedGB: Number((ramUsed / 1024 ** 3).toFixed(1)),
    totalGB: Number((ramTotal / 1024 ** 3).toFixed(1)),
    freeGB: Number((ramFree / 1024 ** 3).toFixed(1)),
    percent: ramTotal > 0 ? Math.round((ramUsed / ramTotal) * 100) : 0,
  };

  let gpu = null;
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      [
        '--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu,temperature.gpu',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 1800, windowsHide: true },
    );
    const first = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)[0];
    if (first) {
      const [name, totalMib, usedMib, freeMib, util, temp] = first.split(',').map((s) => s.trim());
      const total = Number(totalMib) || 0;
      const used = Number(usedMib) || 0;
      const free = Number(freeMib) || 0;
      gpu = {
        name: name || 'NVIDIA GPU',
        usedGB: Number((used / 1024).toFixed(2)),
        totalGB: Number((total / 1024).toFixed(2)),
        freeGB: Number((free / 1024).toFixed(2)),
        percent: total > 0 ? Math.round((used / total) * 100) : 0,
        utilPercent: Number.isFinite(Number(util)) ? Number(util) : null,
        tempC: Number.isFinite(Number(temp)) ? Number(temp) : null,
      };
    }
  } catch {
    gpu = null;
  }

  return { gpu, ram };
}

export async function collectQwen4(desktopPort = 47831, headlessPort = 18500) {
  const desktopBase = `http://127.0.0.1:${desktopPort}`;
  const headlessBase = `http://127.0.0.1:${headlessPort}`;

  const [desktopModels, hHealth, hModels, hStatus] = await Promise.all([
    fetchJsonQuick(`${desktopBase}/v1/models`, 900),
    fetchJsonQuick(`${headlessBase}/health`, 900),
    fetchJsonQuick(`${headlessBase}/v1/models`, 900),
    fetchJsonQuick(`${headlessBase}/v1/status`, 900),
  ]);

  const dList = Array.isArray(desktopModels?.data) ? desktopModels.data : [];
  const dLoaded = dList.find((m) => m.status?.value === 'loaded') || null;
  const dEntry = dLoaded || dList[0] || null;

  const hList = Array.isArray(hModels?.data) ? hModels.data : [];
  const hLoadedEntry = hList.find((m) => m.status?.value === 'loaded') || hList[0] || null;
  const hOnline = Boolean(hHealth || hModels);
  const hLoaded = Boolean(hHealth?.loaded) || hLoadedEntry?.status?.value === 'loaded';

  const headlessLog = path.join(DEFAULT_STRATA_LOCAL, 'install', 'headless-qwen4.log');
  const installLog = path.join(DEFAULT_STRATA_LOCAL, 'install', 'strata-qwen4-35b-a3b-compact.log');

  if (dLoaded) {
    const mods = dLoaded.architecture?.input_modalities;
    return {
      online: true,
      loaded: true,
      mode: 'desktop',
      url: `${desktopBase}/v1`,
      model: dLoaded.id || 'qwen4-35b-a3b-compact',
      instanceId: dLoaded.meta?.instanceId || null,
      contextLength: dLoaded.context_length ?? dLoaded.meta?.n_ctx ?? null,
      visionSupported: Array.isArray(mods) ? mods.includes('image') : false,
      busy: false,
      queued: 0,
      idleUnloadSec: null,
      logPath: fs.existsSync(installLog) ? installLog : null,
    };
  }

  if (hOnline) {
    const mods = hLoadedEntry?.architecture?.input_modalities;
    return {
      online: true,
      loaded: hLoaded,
      mode: 'headless',
      url: `${headlessBase}/v1`,
      model: hHealth?.model || hLoadedEntry?.id || 'qwen4-35b-a3b-compact',
      instanceId: null,
      contextLength: hHealth?.max_context ?? hLoadedEntry?.context_length ?? 32768,
      visionSupported: Boolean(hHealth?.images) || (Array.isArray(mods) ? mods.includes('image') : false),
      busy: Boolean(hStatus?.busy),
      queued: Number(hStatus?.queued || 0),
      idleUnloadSec: 300,
      logPath: fs.existsSync(headlessLog) ? headlessLog : fs.existsSync(installLog) ? installLog : null,
    };
  }

  if (desktopModels) {
    return {
      online: true,
      loaded: false,
      mode: 'desktop',
      url: `${desktopBase}/v1`,
      model: dEntry?.id || 'qwen4-35b-a3b-compact',
      instanceId: null,
      contextLength: dEntry?.context_length ?? null,
      visionSupported: false,
      busy: false,
      queued: 0,
      idleUnloadSec: null,
      logPath: fs.existsSync(installLog) ? installLog : null,
    };
  }

  return {
    online: false,
    loaded: false,
    mode: 'offline',
    url: `${headlessBase}/v1`,
    model: 'qwen4-35b-a3b-compact',
    instanceId: null,
    contextLength: null,
    visionSupported: false,
    busy: false,
    queued: 0,
    idleUnloadSec: 300,
    logPath: fs.existsSync(headlessLog) ? headlessLog : fs.existsSync(installLog) ? installLog : null,
  };
}

export async function unloadLocalQwen(desktopPort = 47831, headlessPort = 18500) {
  const qwen = await collectQwen4(desktopPort, headlessPort);
  if (!qwen.loaded) {
    return { ok: true, message: '千问 4 当前未占用显存' };
  }
  const targets = [];
  if (qwen.mode === 'desktop') {
    const base = `http://127.0.0.1:${desktopPort}`;
    if (qwen.instanceId) targets.push(`${base}/api/native/instances/${qwen.instanceId}/unload`);
    targets.push(`${base}/api/models/unload`);
  } else if (qwen.mode === 'headless') {
    const base = `http://127.0.0.1:${headlessPort}`;
    targets.push(`${base}/v1/unload`, `${base}/unload`);
  }

  for (const url of targets) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        await new Promise((r) => setTimeout(r, 1200));
        return { ok: true, message: '已卸载本地千问 4 并释放显存' };
      }
    } catch {
      /* try next */
    }
  }
  return { ok: false, message: '未能卸载千问 4，请检查是否有请求正在运行' };
}

export async function collectFullSnapshot({ conversationId = '', comfyuiPort = 8188, dataDir = '' } = {}) {
  const conv = inspectConversation(DEFAULT_BRAIN_ROOT, conversationId);
  const downloads = scanActiveDownloads();
  const [comfyui, qwen4, hardware] = await Promise.all([
    collectComfyUI(comfyuiPort),
    collectQwen4(),
    collectSystemHardware(),
  ]);
  const disks = collectDisks();
  const customTasks = readCustomTasks(dataDir);
  const flowBridge = collectFlowBridge();

  const runningBgCount = conv.backgroundTasks.filter((t) => t.status === 'running').length;

  return {
    timestamp: new Date().toISOString(),
    summary: {
      stepPercent: conv.stepStats.percent,
      stepsDone: conv.stepStats.done,
      stepsTotal: conv.stepStats.total,
      runningBgCount,
      activeDownloadCount: downloads.length,
      comfyOnline: comfyui.online,
      comfyRunning: comfyui.queueRunning,
      qwenOnline: qwen4.online,
      qwenLoaded: qwen4.loaded,
      qwenMode: qwen4.mode,
      gpuVramUsedGB: hardware.gpu?.usedGB ?? null,
      gpuVramTotalGB: hardware.gpu?.totalGB ?? null,
      gpuVramPercent: hardware.gpu?.percent ?? null,
      ramUsedGB: hardware.ram?.usedGB ?? null,
      ramTotalGB: hardware.ram?.totalGB ?? null,
      ramPercent: hardware.ram?.percent ?? null,
      flowActive: flowBridge.activeCount + flowBridge.pendingTickets,
    },
    conversation: conv,
    downloads,
    comfyui,
    qwen4,
    hardware,
    flowBridge,
    disks,
    customTasks,
  };
}
