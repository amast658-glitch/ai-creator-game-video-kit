#!/usr/bin/env node
/**
 * Antigravity MCP App Server: work-progress (工作进度看板)
 *
 * 遵循 MCP Stdio JSON-RPC 2.0 + SEP-1865 (ext-apps) 规范：
 * - 提供 ui://work-progress/dashboard.html 单文件自包含可视化界面
 * - 注册 aux_pane（右侧辅助栏）与 global（左侧全屏入口）双入口
 * - 提供 app-only 实时轮询、日志读取、自定义任务管理接口
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import {
  collectFullSnapshot,
  mutateCustomTasks,
  readTaskLogTail,
  unloadLocalQwen,
} from './collector.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const APP_URI = 'ui://work-progress/dashboard.html';
const APP_MIME = 'text/html;profile=mcp-app';

// Parse --data_dir=...
let DATA_DIR = '';
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--data_dir=')) {
    DATA_DIR = arg.slice('--data_dir='.length);
  }
}

const SERVER_INFO = { name: 'work-progress', version: '1.0.0' };
const DEFAULT_PROTOCOL = '2025-03-26';

function loadAppHtml() {
  const htmlPath = process.env.WORK_PROGRESS_APP_HTML || path.join(PLUGIN_ROOT, 'ui', 'dist', 'dashboard.html');
  if (!fs.existsSync(htmlPath)) {
    return '<!doctype html><html><body style="font-family:sans-serif;padding:24px;color:#e2e8f0;background:#0f172a"><h3>work-progress UI 未构建</h3><p>缺少 ui/dist/dashboard.html</p></body></html>';
  }
  return fs.readFileSync(htmlPath, 'utf8');
}

const RESOURCES = [
  {
    uri: APP_URI,
    name: '工作进度看板',
    description: '实时展示 Antigravity 步骤清单、后台任务进度/日志、下载进度、本地千问4与 ComfyUI 显存内存占用及磁盘空间',
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
];

const TOOLS = [
  {
    name: 'open_progress_dashboard',
    title: '工作进度看板',
    description:
      'Open the live Work Progress Dashboard (工作进度看板) UI showing Antigravity checklist steps, background task progress/ETA/logs, chunked downloads, local Qwen4 (Strata) & RTX 5060 VRAM/RAM usage, local ComfyUI GPU/queue progress, disk usage, and custom pinned milestones.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        conversation_id: {
          type: 'string',
          description: 'Optional Antigravity conversation ID to monitor (defaults to most recently active).',
        },
        comfyui_port: {
          type: 'integer',
          minimum: 1024,
          maximum: 65535,
          description: 'Local ComfyUI port to monitor (default 8188).',
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '工作进度看板' },
          { type: 'global', title: '工作进度看板' },
        ],
      },
    },
  },
  {
    name: 'poll_progress_snapshot',
    title: '刷新工作进度快照',
    description: 'App-only polling endpoint returning the latest live work & background progress snapshot.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        conversation_id: { type: 'string' },
        comfyui_port: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'read_task_log',
    title: '读取任务实时日志',
    description: 'App-only tool to fetch the latest lines of a background task log or ComfyUI log.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['log_path'],
      properties: {
        log_path: { type: 'string' },
        lines: { type: 'integer', minimum: 10, maximum: 400 },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'manage_custom_task',
    title: '管理自定义待办任务',
    description: 'App-only tool to add, toggle, delete, or clear completed custom milestone items.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['add', 'toggle', 'delete', 'clear_done'] },
        title: { type: 'string' },
        tag: { type: 'string' },
        id: { type: 'string' },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'unload_local_qwen',
    title: '卸载本地千问4释放显存',
    description: 'App-only tool to unload local Qwen4 from Strata Desktop or Headless and refresh GPU VRAM status.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        conversation_id: { type: 'string' },
        comfyui_port: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function formatTextSummary(snap) {
  const s = snap.summary;
  const focusLine = snap.conversation.focus ? `当前焦点：${snap.conversation.focus}` : '当前焦点：空闲';
  const bgRunning = snap.conversation.backgroundTasks.filter((t) => t.status === 'running');
  const bgPart = bgRunning.length
    ? `运行中后台任务 ${bgRunning.length} 个（${bgRunning.map((t) => `${t.id}${t.percent != null ? ` ${t.percent}%` : ''}`).join(', ')}）`
    : `无运行中后台任务（历史 ${snap.conversation.backgroundTasks.length} 条）`;
  const comfyPart = snap.comfyui.online
    ? `ComfyUI 在线（显存 ${snap.comfyui.vram.usedGB}/${snap.comfyui.vram.totalGB} GB，队列运行 ${snap.comfyui.queueRunning} / 等待 ${snap.comfyui.queuePending}）`
    : 'ComfyUI 离线';
  const qwenPart = snap.qwen4?.loaded
    ? `千问4 已加载(${snap.qwen4.mode === 'desktop' ? '桌面端' : '无界面'})`
    : snap.qwen4?.online
      ? '千问4 待机'
      : '千问4 离线';
  const gpuPart = snap.hardware?.gpu
    ? `GPU显存 ${snap.hardware.gpu.usedGB}/${snap.hardware.gpu.totalGB} GB · 内存 ${snap.hardware.ram?.usedGB}/${snap.hardware.ram?.totalGB} GB`
    : '';
  return `工作进度看板已更新｜步骤 ${s.stepsDone}/${s.stepsTotal}（${s.stepPercent}%）｜${focusLine}｜${bgPart}｜${qwenPart}${gpuPart ? `（${gpuPart}）` : ''}｜${comfyPart}`;
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'open_progress_dashboard':
    case 'poll_progress_snapshot': {
      const snap = await collectFullSnapshot({
        conversationId: args.conversation_id || '',
        comfyuiPort: args.comfyui_port || 8188,
        dataDir: DATA_DIR,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(snap) }],
        structuredContent: snap,
        isError: false,
      };
    }
    case 'read_task_log': {
      const res = readTaskLogTail(args.log_path, args.lines || 120);
      return {
        content: [{ type: 'text', text: res.ok ? `已读取 ${res.lines.length} 行日志` : res.error }],
        structuredContent: res,
        isError: !res.ok,
      };
    }
    case 'manage_custom_task': {
      const tasks = mutateCustomTasks(DATA_DIR, {
        action: args.action,
        title: args.title,
        tag: args.tag,
        id: args.id,
      });
      return {
        content: [{ type: 'text', text: `自定义待办已更新（共 ${tasks.length} 项）` }],
        structuredContent: { customTasks: tasks },
        isError: false,
      };
    }
    case 'unload_local_qwen': {
      const unloadRes = await unloadLocalQwen();
      const snap = await collectFullSnapshot({
        conversationId: args.conversation_id || '',
        comfyuiPort: args.comfyui_port || 8188,
        dataDir: DATA_DIR,
      });
      return {
        content: [{ type: 'text', text: unloadRes.message }],
        structuredContent: snap,
        isError: !unloadRes.ok,
      };
    }
    default:
      throw new Error(`未知工具：${name}`);
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    switch (method) {
      case 'initialize': {
        const clientProto = params?.protocolVersion || DEFAULT_PROTOCOL;
        sendResult(id, {
          protocolVersion: clientProto,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: SERVER_INFO,
        });
        return;
      }
      case 'ping': {
        sendResult(id, {});
        return;
      }
      case 'resources/list': {
        sendResult(id, { resources: RESOURCES });
        return;
      }
      case 'resources/read': {
        const uri = params?.uri;
        if (uri !== APP_URI) {
          sendError(id, -32602, `Unknown resource URI: ${uri}`);
          return;
        }
        sendResult(id, {
          contents: [
            {
              uri: APP_URI,
              mimeType: APP_MIME,
              text: loadAppHtml(),
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        });
        return;
      }
      case 'tools/list': {
        sendResult(id, { tools: TOOLS });
        return;
      }
      case 'tools/call': {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        const result = await handleToolCall(toolName, toolArgs);
        sendResult(id, result);
        return;
      }
      default: {
        if (id !== undefined && id !== null) {
          sendError(id, -32601, `Method not found: ${method}`);
        }
      }
    }
  } catch (err) {
    if (id !== undefined && id !== null) {
      if (method === 'tools/call') {
        sendResult(id, {
          content: [{ type: 'text', text: `工具执行失败：${err?.message || String(err)}` }],
          isError: true,
        });
      } else {
        sendError(id, -32000, err?.message || String(err));
      }
    }
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  handleRequest(parsed).catch((err) => {
    process.stderr.write(`[work-progress] unhandled error: ${err?.stack || err}\n`);
  });
});

process.stdin.on('end', () => process.exit(0));
