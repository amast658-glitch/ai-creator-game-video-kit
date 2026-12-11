import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

interface StepItem {
  title: string;
  status: 'done' | 'in_progress' | 'pending' | 'failed' | 'skipped' | string;
}

interface BgTask {
  id: string;
  stepIndex: number;
  summary: string;
  status: 'running' | 'done' | 'failed' | 'cancelled' | string;
  exitCode: number | null;
  percent: number | null;
  speed: string | null;
  eta: string | null;
  detail: string | null;
  tailLines: string[];
  logPath: string | null;
  logSizeKB: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastActivityAt: string | null;
  durationSec: number | null;
}

interface ActiveDownload {
  filename: string;
  path: string;
  percent: number;
  doneChunks: number;
  totalChunks: number;
  downloadedGB: number;
  totalGB: number;
  updatedAt: string;
}

interface Snapshot {
  timestamp: string;
  summary: {
    stepPercent: number;
    stepsDone: number;
    stepsTotal: number;
    runningBgCount: number;
    activeDownloadCount: number;
    comfyOnline: boolean;
    comfyRunning: number;
    qwenOnline?: boolean;
    qwenLoaded?: boolean;
    qwenMode?: string;
    gpuVramUsedGB?: number | null;
    gpuVramTotalGB?: number | null;
    gpuVramPercent?: number | null;
    ramUsedGB?: number | null;
    ramTotalGB?: number | null;
    ramPercent?: number | null;
    flowActive?: number;
  };
  conversation: {
    conversationId: string;
    shortId: string;
    title: string;
    focus: string | null;
    steps: StepItem[];
    stepStats: {
      total: number;
      done: number;
      inProgress: number;
      pending: number;
      failed: number;
      percent: number;
    };
    backgroundTasks: BgTask[];
    recentConversations: Array<{
      id: string;
      shortId: string;
      title: string;
      updatedAt: string;
    }>;
  };
  downloads: ActiveDownload[];
  comfyui: {
    online: boolean;
    url: string;
    version?: string;
    deviceName?: string;
    vram?: { usedGB: number; totalGB: number; freeGB: number; percent: number };
    ram?: { usedGB: number; totalGB: number; percent: number };
    queueRunning: number;
    queuePending: number;
    activeSampling?: { percent: number | null; speed: string | null; eta: string | null; detail: string | null } | null;
    lastExecutedSec: number | null;
    logPath: string | null;
    recentOutputs: Array<{
      promptId: string;
      status: string;
      files: Array<{ filename: string; path: string; isVideo: boolean }>;
    }>;
  };
  qwen4?: {
    online: boolean;
    loaded: boolean;
    mode: 'desktop' | 'headless' | 'offline' | string;
    url: string;
    model: string;
    instanceId: string | null;
    contextLength: number | null;
    visionSupported: boolean;
    busy: boolean;
    queued: number;
    idleUnloadSec: number | null;
    logPath: string | null;
  };
  hardware?: {
    gpu: {
      name: string;
      usedGB: number;
      totalGB: number;
      freeGB: number;
      percent: number;
      utilPercent: number | null;
      tempC: number | null;
    } | null;
    ram: {
      usedGB: number;
      totalGB: number;
      freeGB: number;
      percent: number;
    };
  };
  flowBridge?: {
    installed: boolean;
    remainingCredits: number;
    monthlyLimit: number;
    pendingTickets: number;
    activeCount: number;
    recentJobs: Array<{
      id: string;
      mode: string;
      status: string;
      aspectRatio: string;
      prompt: string;
      updatedAt: string;
      harvestedCount: number;
      firstOutputPath: string | null;
    }>;
  };
  disks: Array<{ drive: string; totalGB: number; usedGB: number; freeGB: number; percent: number }>;
  customTasks: Array<{ id: string; title: string; tag: string; done: boolean; createdAt: string }>;
}

const app = new App({ name: '工作进度看板', version: '1.0.0' }, {});

const state = {
  snapshot: null as Snapshot | null,
  selectedConvId: '',
  comfyPort: 8188,
  autoRefresh: true,
  polling: false,
  bgFilter: 'all' as 'all' | 'running' | 'done' | 'failed',
  expandedLogPath: null as string | null,
  expandedLogLines: [] as string[],
  expandedLogMeta: '',
  canMessage: false,
  canOpenFile: true,
  errorText: '' as string,
};

const rootEl = document.getElementById('app')!;

function esc(s: string | null | undefined): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '-';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function fmtClock(iso: string | null | undefined): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function toFileUri(winPath: string): string {
  const norm = winPath.replace(/\\/g, '/');
  return norm.startsWith('/') ? `file://${encodeURI(norm)}` : `file:///${encodeURI(norm)}`;
}

function statusLabel(s: string): string {
  switch (s) {
    case 'running': return '运行中';
    case 'done': return '已完成';
    case 'failed': return '失败';
    case 'cancelled': return '已取消';
    case 'in_progress': return '进行中';
    case 'pending': return '待执行';
    case 'skipped': return '已跳过';
    case 'staged': return '已暂存待传';
    case 'paused_auth': return '等待登录';
    default: return s;
  }
}

function stepIconChar(s: string): string {
  switch (s) {
    case 'done': return '✓';
    case 'in_progress': return '●';
    case 'failed': return '✕';
    case 'skipped': return '↷';
    default: return '○';
  }
}

async function openFileInAuxPane(filePath: string) {
  try {
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri: toFileUri(filePath) },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    if (res?.isError) {
      state.canOpenFile = false;
      render();
    }
  } catch {
    state.canOpenFile = false;
    render();
  }
}

async function pollNow() {
  if (state.polling) return;
  state.polling = true;
  try {
    const res = await app.callServerTool({
      name: 'poll_progress_snapshot',
      arguments: {
        conversation_id: state.selectedConvId || undefined,
        comfyui_port: state.comfyPort,
      },
    });
    if (res?.structuredContent) {
      state.snapshot = res.structuredContent as unknown as Snapshot;
      if (!state.selectedConvId && state.snapshot.conversation.conversationId) {
        state.selectedConvId = state.snapshot.conversation.conversationId;
      }
      state.errorText = '';
    }
    if (state.expandedLogPath) {
      await fetchLogTail(state.expandedLogPath, true);
    }
  } catch (err: any) {
    state.errorText = err?.message || '轮询失败';
  } finally {
    state.polling = false;
    render();
  }
}

async function fetchLogTail(logPath: string, silent = false) {
  try {
    const res = await app.callServerTool({
      name: 'read_task_log',
      arguments: { log_path: logPath, lines: 120 },
    });
    const sc = res?.structuredContent as any;
    if (sc?.ok) {
      state.expandedLogPath = logPath;
      state.expandedLogLines = Array.isArray(sc.lines) ? sc.lines : [];
      state.expandedLogMeta = `${sc.sizeKB ?? 0} KB · 更新于 ${fmtClock(sc.updatedAt)}`;
    } else if (!silent) {
      state.expandedLogLines = [sc?.error || '无法读取日志'];
    }
  } catch (e: any) {
    if (!silent) state.expandedLogLines = [e?.message || '读取日志失败'];
  }
  if (!silent) render();
}

async function mutateTodo(action: 'add' | 'toggle' | 'delete' | 'clear_done', payload: { title?: string; id?: string } = {}) {
  try {
    const res = await app.callServerTool({
      name: 'manage_custom_task',
      arguments: { action, ...payload },
    });
    const sc = res?.structuredContent as any;
    if (state.snapshot && Array.isArray(sc?.customTasks)) {
      state.snapshot.customTasks = sc.customTasks;
      render();
    }
  } catch {
    /* ignore */
  }
}

async function unloadQwenNow() {
  try {
    const res = await app.callServerTool({
      name: 'unload_local_qwen',
      arguments: {
        conversation_id: state.selectedConvId || undefined,
        comfyui_port: state.comfyPort,
      },
    });
    if (res?.structuredContent) {
      state.snapshot = res.structuredContent as unknown as Snapshot;
    }
    if (res?.isError) {
      state.errorText = (res.content?.[0] as any)?.text || '卸载千问 4 失败';
    } else {
      state.errorText = '';
    }
    render();
  } catch (e: any) {
    state.errorText = e?.message || '卸载千问 4 失败';
    render();
  }
}

function render() {
  const snap = state.snapshot;
  if (!snap) {
    rootEl.innerHTML = `<div class="panel"><div class="empty">正在加载工作与后台进度数据…</div></div>`;
    return;
  }

  const s = snap.summary;
  const conv = snap.conversation;
  const isBusy = s.runningBgCount > 0 || s.activeDownloadCount > 0 || s.comfyRunning > 0 || Boolean(snap.qwen4?.busy) || conv.stepStats.inProgress > 0;
  const dDisk = snap.disks.find((d) => d.drive.toUpperCase().startsWith('E')) || snap.disks.find((d) => d.drive.toUpperCase().startsWith('D')) || snap.disks[0];
  const gpu = snap.hardware?.gpu || null;
  const ram = snap.hardware?.ram || null;
  const qwen = snap.qwen4;

  const filteredBg = conv.backgroundTasks.filter((t) => {
    if (state.bgFilter === 'all') return true;
    if (state.bgFilter === 'failed') return t.status === 'failed' || t.status === 'cancelled';
    return t.status === state.bgFilter;
  });

  const convOptions = conv.recentConversations
    .map(
      (c) =>
        `<option value="${esc(c.id)}" ${c.id === conv.conversationId ? 'selected' : ''}>${esc(c.shortId)} · ${esc(c.title)}</option>`,
    )
    .join('');

  const stepsHtml = conv.steps.length
    ? `
      <div class="bar-track"><div class="bar-fill ${conv.stepStats.percent === 100 ? 'ok' : ''}" style="width:${conv.stepStats.percent}%"></div></div>
      <div class="step-list">
        ${conv.steps
          .map(
            (st) => `
          <div class="step-row ${esc(st.status)}">
            <span class="step-icon ${esc(st.status)}">${stepIconChar(st.status)}</span>
            <span class="step-title">${esc(st.title)}</span>
            <span class="pill ${esc(st.status === 'in_progress' ? 'running' : st.status)}">${statusLabel(st.status)}</span>
          </div>`,
          )
          .join('')}
      </div>`
    : `<div class="empty">当前对话暂无活跃步骤清单</div>`;

  const downloadsHtml = snap.downloads.length
    ? snap.downloads
        .map(
          (dl) => `
        <div class="task-card running">
          <div class="task-top">
            <span class="task-id">断点下载</span>
            <span class="pill running">${dl.percent}%</span>
          </div>
          <div class="task-summary">${esc(dl.filename)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${dl.percent}%"></div></div>
          <div class="task-meta">
            <span>${dl.downloadedGB} / ${dl.totalGB} GB</span>
            <span>分片 ${dl.doneChunks}/${dl.totalChunks}</span>
            <span>更新 ${fmtClock(dl.updatedAt)}</span>
          </div>
        </div>`,
        )
        .join('')
    : '';

  const bgHtml = filteredBg.length
    ? filteredBg
        .map((t) => {
          const isOpen = state.expandedLogPath && state.expandedLogPath === t.logPath;
          const pct = t.percent;
          const barClass =
            t.status === 'failed'
              ? 'err'
              : t.status === 'done'
                ? 'ok'
                : pct === null && t.status === 'running'
                  ? 'indeterminate'
                  : '';
          const barWidth = pct !== null ? pct : t.status === 'done' ? 100 : 35;

          return `
          <div class="task-card ${esc(t.status)}">
            <div class="task-top">
              <span class="task-id">${esc(t.id)}</span>
              <span class="pill ${esc(t.status)}">${statusLabel(t.status)}${pct != null ? ` · ${pct}%` : ''}</span>
            </div>
            <div class="task-summary">${esc(t.summary)}</div>
            ${
              t.status === 'running' || pct != null
                ? `<div class="bar-track"><div class="bar-fill ${barClass}" style="width:${barWidth}%"></div></div>`
                : ''
            }
            <div class="task-meta">
              ${t.speed ? `<span>速度 ${esc(t.speed)}</span>` : ''}
              ${t.eta ? `<span>ETA ${esc(t.eta)}</span>` : ''}
              <span>耗时 ${fmtDuration(t.durationSec)}</span>
              ${t.logSizeKB ? `<span>日志 ${t.logSizeKB} KB</span>` : ''}
              ${t.exitCode !== null ? `<span>exit=${t.exitCode}</span>` : ''}
            </div>
            ${t.detail ? `<div class="kpi-sub" title="${esc(t.detail)}">${esc(t.detail)}</div>` : ''}
            <div class="task-actions">
              ${
                t.logPath
                  ? `<button class="btn sm ${isOpen ? 'active' : ''}" data-action="toggle-log" data-path="${esc(t.logPath)}">${isOpen ? '收起实时日志' : '展开实时日志'}</button>`
                  : ''
              }
              ${
                t.logPath && state.canOpenFile
                  ? `<button class="btn sm" data-action="open-file" data-path="${esc(t.logPath)}">侧栏打开日志</button>`
                  : ''
              }
            </div>
            ${
              isOpen
                ? `<div class="log-drawer"><div style="color:#64748b;margin-bottom:4px">${esc(state.expandedLogMeta)}</div>${esc(state.expandedLogLines.join('\n') || '(空日志)')}</div>`
                : ''
            }
          </div>`;
        })
        .join('')
    : `<div class="empty">该筛选条件下暂无后台任务记录</div>`;

  const qwenLogOpen = Boolean(qwen?.logPath && state.expandedLogPath === qwen.logPath);
  const qwenModeText = qwen?.mode === 'desktop' ? '桌面端 :47831' : qwen?.mode === 'headless' ? '无界面 :18500' : '离线·按需自动拉起';
  const qwenCtxText = qwen?.contextLength ? `${Math.round(qwen.contextLength / 1024)}K` : '-';
  const qwenHtml = `
    ${
      gpu
        ? `<div class="metric-row">
            <div class="metric-head"><span>GPU 显存 (${esc(gpu.name)})</span><span class="metric-val">${gpu.usedGB} / ${gpu.totalGB} GB (${gpu.percent}%)${gpu.utilPercent != null ? ` · 负载 ${gpu.utilPercent}%` : ''}${gpu.tempC != null ? ` · ${gpu.tempC}°C` : ''}</span></div>
            <div class="bar-track"><div class="bar-fill ${gpu.percent > 85 ? 'warn' : ''}" style="width:${gpu.percent}%"></div></div>
          </div>`
        : ''
    }
    ${
      ram
        ? `<div class="metric-row">
            <div class="metric-head"><span>系统内存占用</span><span class="metric-val">${ram.usedGB} / ${ram.totalGB} GB (${ram.percent}% · 余 ${ram.freeGB} GB)</span></div>
            <div class="bar-track"><div class="bar-fill ${ram.percent > 85 ? 'warn' : 'ok'}" style="width:${ram.percent}%"></div></div>
          </div>`
        : ''
    }
    ${
      qwen?.loaded
        ? `<div class="task-card ${qwen.busy ? 'running' : ''}">
            <div class="task-top">
              <span class="task-id">${esc(qwen.model)}</span>
              <span class="pill ${qwen.busy ? 'running' : 'done'}">${qwen.busy ? `推理中 · 排队 ${qwen.queued}` : '模型已驻留就绪'}</span>
            </div>
            <div class="task-meta">
              <span>${esc(qwenModeText)}</span>
              <span>上下文 ${esc(qwenCtxText)}</span>
              <span>识图 ${qwen.visionSupported ? '已启用' : '未启用'}</span>
              ${qwen.idleUnloadSec ? `<span>空闲 ${Math.round(qwen.idleUnloadSec / 60)}m 自动卸载</span>` : ''}
            </div>
            <div class="kpi-sub">提示：与 ComfyUI 共享 8 GB 显存，切回生图/生视频前请先点右上角卸载</div>
          </div>`
        : `<div class="empty">${qwen?.online ? `无界面千问4待机中（${esc(qwenModeText)}，下次调用自动重新加载）` : '千问4 当前离线（0 显存占用 · Antigravity 委派时自动无界面拉起）'}</div>`
    }
  `;

  const comfy = snap.comfyui;
  const comfyLogOpen = state.expandedLogPath && state.expandedLogPath === comfy.logPath;
  const comfyHtml = comfy.online
    ? `
      <div class="metric-row">
        <div class="metric-head"><span>GPU 显存 (${esc(comfy.deviceName)})</span><span class="metric-val">${comfy.vram?.usedGB} / ${comfy.vram?.totalGB} GB (${comfy.vram?.percent}%)</span></div>
        <div class="bar-track"><div class="bar-fill ${(comfy.vram?.percent || 0) > 85 ? 'warn' : ''}" style="width:${comfy.vram?.percent || 0}%"></div></div>
      </div>
      <div class="metric-row">
        <div class="metric-head"><span>系统内存</span><span class="metric-val">${comfy.ram?.usedGB} / ${comfy.ram?.totalGB} GB (${comfy.ram?.percent}%)</span></div>
        <div class="bar-track"><div class="bar-fill ok" style="width:${comfy.ram?.percent || 0}%"></div></div>
      </div>
      ${
        comfy.queueRunning > 0
          ? `<div class="task-card running">
              <div class="task-top"><span class="task-id">正在推理</span><span class="pill running">运行 ${comfy.queueRunning} · 排队 ${comfy.queuePending}</span></div>
              <div class="bar-track"><div class="bar-fill ${comfy.activeSampling?.percent == null ? 'indeterminate' : ''}" style="width:${comfy.activeSampling?.percent ?? 40}%"></div></div>
              <div class="task-meta">
                ${comfy.activeSampling?.detail ? `<span>${esc(comfy.activeSampling.detail)}</span>` : '<span>模型加载或采样中…</span>'}
                ${comfy.activeSampling?.speed ? `<span>${esc(comfy.activeSampling.speed)}</span>` : ''}
                ${comfy.activeSampling?.eta ? `<span>ETA ${esc(comfy.activeSampling.eta)}</span>` : ''}
              </div>
            </div>`
          : `<div class="task-meta"><span>队列空闲（运行 0 · 排队 ${comfy.queuePending}）</span>${comfy.lastExecutedSec != null ? `<span>上次耗时 ${comfy.lastExecutedSec}s</span>` : ''}</div>`
      }
      ${
        comfy.recentOutputs.length
          ? `<div class="output-list">
              ${comfy.recentOutputs
                .flatMap((o) => o.files)
                .slice(0, 4)
                .map(
                  (f) => `
                <div class="output-item">
                  <span class="output-name">${f.isVideo ? '🎬' : '🖼️'} ${esc(f.filename)}</span>
                  ${state.canOpenFile ? `<button class="btn sm" data-action="open-file" data-path="${esc(f.path)}">查看</button>` : ''}
                </div>`,
                )
                .join('')}
            </div>`
          : ''
      }`
    : `<div class="empty">本地 ComfyUI (${esc(comfy.url)}) 当前已停止（显存已释放）${comfy.lastExecutedSec != null ? ` · 上次任务耗时 ${comfy.lastExecutedSec}s` : ''}</div>`;

  const disksHtml = snap.disks
    .map(
      (d) => `
      <div class="metric-row">
        <div class="metric-head"><span>磁盘 ${esc(d.drive)}</span><span class="metric-val">剩余 ${d.freeGB} GB / 共 ${d.totalGB} GB (${d.percent}%)</span></div>
        <div class="bar-track"><div class="bar-fill ${d.percent > 85 ? 'warn' : 'ok'}" style="width:${d.percent}%"></div></div>
      </div>`,
    )
    .join('');

  const todosHtml = snap.customTasks.length
    ? snap.customTasks
        .map(
          (t) => `
        <div class="todo-item ${t.done ? 'done' : ''}">
          <input type="checkbox" ${t.done ? 'checked' : ''} data-action="todo-toggle" data-id="${esc(t.id)}" />
          <span class="todo-title" data-action="todo-toggle" data-id="${esc(t.id)}">${esc(t.title)}</span>
          <button class="btn sm" data-action="todo-delete" data-id="${esc(t.id)}">删</button>
        </div>`,
        )
        .join('')
    : `<div class="empty">可在此记录临时跟进项，关闭面板后自动持久化</div>`;

  rootEl.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <span class="pulse-dot ${!state.autoRefresh ? 'paused' : isBusy ? 'busy' : ''}"></span>
        <span class="brand-title">工作进度看板</span>
        <span class="brand-time">${fmtClock(snap.timestamp)}</span>
      </div>
      <div class="controls">
        ${convOptions ? `<select class="conv-select" id="convSelect">${convOptions}</select>` : ''}
        <button class="btn ${state.autoRefresh ? 'active' : ''}" id="toggleAutoBtn">${state.autoRefresh ? '自动 3s' : '已暂停'}</button>
        <button class="btn" id="refreshBtn">刷新</button>
      </div>
    </div>

    ${state.errorText ? `<div class="focus-bar" style="border-color:var(--err)"><span class="focus-tag" style="color:var(--err)">提示</span><span class="focus-text">${esc(state.errorText)}</span></div>` : ''}

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label"><span>对话步骤</span><span class="pill ${conv.stepStats.percent === 100 && conv.stepStats.total > 0 ? 'done' : 'running'}">${s.stepPercent}%</span></div>
        <div class="kpi-value">${s.stepsDone} / ${s.stepsTotal}</div>
        <div class="kpi-sub">进行中 ${conv.stepStats.inProgress} · 待办 ${conv.stepStats.pending}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>后台进程</span><span class="pill ${s.runningBgCount > 0 ? 'running' : 'done'}">${s.runningBgCount > 0 ? '活跃' : '空闲'}</span></div>
        <div class="kpi-value">${s.runningBgCount} <span style="font-size:12px;font-weight:500;color:var(--fg-2)">运行中</span></div>
        <div class="kpi-sub">共追踪 ${conv.backgroundTasks.length} 个任务 · 下载 ${s.activeDownloadCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>本地千问 4</span><span class="pill ${qwen?.loaded ? (qwen.busy ? 'running' : 'done') : qwen?.online ? 'warn' : ''}">${qwen?.loaded ? (qwen.busy ? '推理中' : '已加载') : qwen?.online ? '待机' : '离线'}</span></div>
        <div class="kpi-value">${gpu ? `${gpu.usedGB} GB` : qwen?.loaded ? '驻留' : '空闲'}</div>
        <div class="kpi-sub">${qwen?.loaded ? `${qwen.mode === 'desktop' ? '桌面端' : '无界面'} · ${qwenCtxText} · 内存 ${ram ? `${ram.usedGB}/${ram.totalGB}G` : '-'}` : `显存余 ${gpu ? `${gpu.freeGB}G` : '-'} · 委派时自动拉起`}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>本地 ComfyUI</span><span class="pill ${comfy.online ? (comfy.queueRunning > 0 ? 'running' : 'done') : ''}">${comfy.online ? (comfy.queueRunning > 0 ? '运行中' : '在线') : '离线'}</span></div>
        <div class="kpi-value">${comfy.online && comfy.vram ? `${comfy.vram.usedGB} GB` : '空闲'}</div>
        <div class="kpi-sub">${comfy.online && comfy.vram ? `显存 ${comfy.vram.usedGB}/${comfy.vram.totalGB} GB · 队列 ${comfy.queueRunning}` : '8188 未启动，0 显存占用'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>磁盘 ${esc(dDisk?.drive || 'E:')}</span><span class="pill ${(dDisk?.percent || 0) > 85 ? 'warn' : 'done'}">${dDisk ? `${dDisk.percent}%` : '-'}</span></div>
        <div class="kpi-value">${dDisk ? `${dDisk.freeGB} GB` : '-'}</div>
        <div class="kpi-sub">${dDisk ? `可用 ${dDisk.freeGB} / 总计 ${dDisk.totalGB} GB` : ''}</div>
      </div>
    </div>

    ${
      conv.focus
        ? `<div class="focus-bar"><span class="focus-tag">当前焦点</span><span class="focus-text" title="${esc(conv.focus)}">${esc(conv.focus)}</span></div>`
        : ''
    }

    <div class="layout-grid">
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">📋 前台步骤进度</span>
          <span class="pill ${conv.stepStats.percent === 100 && conv.stepStats.total > 0 ? 'done' : 'running'}">${s.stepsDone}/${s.stepsTotal}</span>
        </div>
        ${stepsHtml}
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">⚙️ 后台进程与下载进度</span>
          <div class="filter-row">
            <button class="btn sm ${state.bgFilter === 'all' ? 'active' : ''}" data-filter="all">全部(${conv.backgroundTasks.length})</button>
            <button class="btn sm ${state.bgFilter === 'running' ? 'active' : ''}" data-filter="running">运行(${s.runningBgCount})</button>
            <button class="btn sm ${state.bgFilter === 'done' ? 'active' : ''}" data-filter="done">完成</button>
            <button class="btn sm ${state.bgFilter === 'failed' ? 'active' : ''}" data-filter="failed">异常</button>
          </div>
        </div>
        ${downloadsHtml}
        <div class="task-list">${bgHtml}</div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">🧠 本地千问 4 (Strata) 实时占用</span>
          <div class="controls">
            ${qwen?.visionSupported ? `<span class="pill done">识图✓</span>` : ''}
            ${
              qwen?.logPath
                ? `<button class="btn sm ${qwenLogOpen ? 'active' : ''}" data-action="toggle-log" data-path="${esc(qwen.logPath)}">${qwenLogOpen ? '收起日志' : '运行日志'}</button>`
                : ''
            }
            ${
              qwen?.loaded
                ? `<button class="btn sm" data-action="unload-qwen">卸载释放显存</button>`
                : ''
            }
            <span class="pill ${qwen?.loaded ? 'done' : qwen?.online ? 'warn' : ''}">${esc(qwenModeText)}</span>
          </div>
        </div>
        ${qwenHtml}
        ${
          qwenLogOpen && qwen?.logPath
            ? `<div class="log-drawer"><div style="color:#64748b;margin-bottom:4px">${esc(state.expandedLogMeta)}</div>${esc(state.expandedLogLines.join('\n') || '(空日志)')}</div>`
            : ''
        }
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">🎨 本地 ComfyUI 实时状态</span>
          <div class="controls">
            ${
              comfy.logPath
                ? `<button class="btn sm ${comfyLogOpen ? 'active' : ''}" data-action="toggle-log" data-path="${esc(comfy.logPath)}">${comfyLogOpen ? '收起日志' : '运行日志'}</button>`
                : ''
            }
            <span class="pill ${comfy.online ? 'done' : ''}">${comfy.online ? `v${esc(comfy.version || '')}` : '离线'}</span>
          </div>
        </div>
        ${comfyHtml}
        ${
          comfyLogOpen
            ? `<div class="log-drawer"><div style="color:#64748b;margin-bottom:4px">${esc(state.expandedLogMeta)}</div>${esc(state.expandedLogLines.join('\n') || '(空日志)')}</div>`
            : ''
        }
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">💾 磁盘容量 & 自定义待办</span>
          ${
            snap.customTasks.some((t) => t.done)
              ? `<button class="btn sm" id="clearDoneBtn">清理已完成</button>`
              : ''
          }
        </div>
        ${disksHtml}
        <form class="todo-form" id="todoForm">
          <input class="todo-input" id="todoInput" placeholder="输入自定义跟进任务，回车添加…" maxlength="120" />
          <button class="btn" type="submit">添加</button>
        </form>
        <div class="task-list">${todosHtml}</div>
      </div>

      ${
        snap.flowBridge?.installed
          ? `<div class="panel">
              <div class="panel-head">
                <span class="panel-title">🌊 云端 Flow 桥接队列</span>
                <span class="pill ${snap.flowBridge.activeCount + snap.flowBridge.pendingTickets > 0 ? 'running' : 'done'}">积分 ${snap.flowBridge.remainingCredits}/${snap.flowBridge.monthlyLimit}</span>
              </div>
              <div class="task-meta">
                <span>本地脚本待认领 ${snap.flowBridge.pendingTickets}</span>
                <span>进行中/已暂存 ${snap.flowBridge.activeCount}</span>
              </div>
              ${
                snap.flowBridge.recentJobs.length
                  ? `<div class="task-list">
                      ${snap.flowBridge.recentJobs
                        .map(
                          (j) => `
                        <div class="task-card ${j.status === 'running' || j.status === 'staged' ? 'running' : ''}">
                          <div class="task-top">
                            <span class="task-id">${esc(j.id)}</span>
                            <span class="pill ${j.status === 'done' ? 'done' : j.status === 'failed' ? 'failed' : j.status === 'paused_auth' ? 'warn' : 'running'}">${statusLabel(j.status)}</span>
                          </div>
                          <div class="task-summary">${esc(j.prompt)}</div>
                          <div class="task-meta"><span>${esc(j.mode)} · ${esc(j.aspectRatio)}</span><span>成品 ${j.harvestedCount}</span><span>${fmtClock(j.updatedAt)}</span></div>
                          ${j.firstOutputPath && state.canOpenFile ? `<div class="task-actions"><button class="btn sm" data-action="open-file" data-path="${esc(j.firstOutputPath)}">查看成品</button></div>` : ''}
                        </div>`,
                        )
                        .join('')}
                    </div>`
                  : `<div class="empty">暂无 Flow 云端任务记录（SFW 轻量出片时自动路由）</div>`
              }
            </div>`
          : ''
      }
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.getElementById('refreshBtn')?.addEventListener('click', () => {
    void pollNow();
  });

  document.getElementById('toggleAutoBtn')?.addEventListener('click', () => {
    state.autoRefresh = !state.autoRefresh;
    render();
  });

  document.getElementById('convSelect')?.addEventListener('change', (ev) => {
    const sel = ev.target as HTMLSelectElement;
    state.selectedConvId = sel.value;
    state.expandedLogPath = null;
    void pollNow();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.bgFilter = (btn.dataset.filter as any) || 'all';
      render();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-action="toggle-log"]').forEach((el) => {
    el.addEventListener('click', () => {
      const p = el.dataset.path || '';
      if (state.expandedLogPath === p) {
        state.expandedLogPath = null;
        state.expandedLogLines = [];
        render();
      } else {
        state.expandedLogPath = p;
        state.expandedLogLines = ['正在加载日志…'];
        render();
        void fetchLogTail(p);
      }
    });
  });

  document.querySelectorAll<HTMLElement>('[data-action="open-file"]').forEach((el) => {
    el.addEventListener('click', () => {
      const p = el.dataset.path || '';
      if (p) void openFileInAuxPane(p);
    });
  });

  document.getElementById('todoForm')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const inp = document.getElementById('todoInput') as HTMLInputElement | null;
    const val = inp?.value.trim() || '';
    if (!val) return;
    if (inp) inp.value = '';
    void mutateTodo('add', { title: val });
  });

  document.querySelectorAll<HTMLElement>('[data-action="todo-toggle"]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.id;
      if (id) void mutateTodo('toggle', { id });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-action="todo-delete"]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.id;
      if (id) void mutateTodo('delete', { id });
    });
  });

  document.getElementById('clearDoneBtn')?.addEventListener('click', () => {
    void mutateTodo('clear_done');
  });

  document.querySelectorAll<HTMLElement>('[data-action="unload-qwen"]').forEach((el) => {
    el.addEventListener('click', () => {
      void unloadQwenNow();
    });
  });
}

// Register MCP App handlers BEFORE connect()
app.ontoolinput = ({ arguments: args }: any) => {
  if (args?.conversation_id) state.selectedConvId = String(args.conversation_id);
  if (args?.comfyui_port) state.comfyPort = Number(args.comfyui_port);
  render();
};

app.ontoolresult = (result: any) => {
  if (result?.structuredContent) {
    state.snapshot = result.structuredContent as Snapshot;
    if (!state.selectedConvId && state.snapshot.conversation?.conversationId) {
      state.selectedConvId = state.snapshot.conversation.conversationId;
    }
    render();
  }
};

app.onhostcontextchanged = (ctx: any) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot() {
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  const caps = app.getHostCapabilities();
  state.canMessage = Boolean((caps as any)?.message);

  // If opened directly from aux_pane / global entrypoint before result arrives, poll right away
  if (!state.snapshot) {
    void pollNow();
  }

  window.setInterval(() => {
    if (state.autoRefresh && !document.hidden) {
      void pollNow();
    }
  }, 3000);
}

void boot();
