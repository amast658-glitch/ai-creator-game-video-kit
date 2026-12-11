#!/usr/bin/env node
/**
 * Antigravity MCP Stdio Server: video-storyboard
 *
 * 零第三方依赖，遵循 MCP Stdio JSON-RPC 2.0（NDJSON 逐行帧）规范。
 * 单次工具调用即可同时返回文本清单（时间码+音量包络+字幕）与内联 PNG 分镜图（base64）。
 */
import { createInterface } from 'node:readline';
import {
  detectCuts,
  extractFrame,
  generateStoryboard,
  parseTime,
  probe,
  resolveFfmpeg,
  resolveInput,
  short,
} from './pipeline.mjs';

const SERVER_INFO = { name: 'video-storyboard', version: '1.0.0' };
const DEFAULT_PROTOCOL = '2025-03-26';

const FFMPEG_HINT =
  '未找到可用的 ffmpeg。请在机器上安装 ffmpeg（如 C:\\ffmpeg\\ffmpeg.exe）或设置环境变量 FFMPEG。';

const TOOLS = [
  {
    name: 'video_probe',
    description:
      'Inspect a video without generating any images (0 vision tokens): returns duration, resolution, fps, audio/subtitle tracks, and shot cut count. Call this first on long videos, screen recordings, Bilibili BV IDs, or video URLs before choosing a storyboard window.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        input: {
          type: 'string',
          description: 'Local video path, Bilibili BV ID (e.g. BV1xx...), or http(s) video URL.',
        },
        from: { type: 'string', description: 'Optional window start (e.g. "0:30", "90", "1m30s").' },
        to: { type: 'string', description: 'Optional window end.' },
        threshold: {
          type: 'number',
          minimum: 0.05,
          maximum: 0.95,
          description: 'Scene-change threshold (default 0.3). Use ~0.1 for slides/coding tutorials.',
        },
      },
      required: ['input'],
    },
  },
  {
    name: 'video_storyboard',
    description:
      'Compress a video (or a time window of it) into ONE numbered contact-sheet PNG — one representative frame per shot with cell index + timecode burned into pixels — plus a text index of cell -> time range -> loudness bar -> aligned subtitles. Uses shot boundaries (not uniform sampling), caches downloads/cuts for 30 min, and auto-detects .srt/.vtt/embedded subtitles.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        input: { type: 'string', description: 'Local video path, BV ID, or http(s) URL.' },
        from: { type: 'string', description: 'Window start (default: beginning). Accepts 0:30 / 90 / 1m30s.' },
        to: { type: 'string', description: 'Window end (default: whole video, capped at 12 min per call).' },
        cells: { type: 'integer', minimum: 1, maximum: 16, description: 'Number of cells in the grid (default 9).' },
        cols: { type: 'integer', minimum: 1, maximum: 6, description: 'Number of grid columns (default 3).' },
        width: { type: 'integer', minimum: 160, maximum: 640, description: 'Cell width in px (default 320).' },
        threshold: {
          type: 'number',
          minimum: 0.05,
          maximum: 0.95,
          description: 'Scene-change sensitivity (default 0.3; lower ~0.1 for slides/coding screens).',
        },
        sample: {
          type: 'string',
          enum: ['last', 'mid'],
          description: 'Sample near end of shot ("last", default, captures full captions/slides) or midpoint ("mid").',
        },
        srt: { type: 'string', description: 'Optional path to .srt or .vtt subtitle file.' },
        save_to: { type: 'string', description: 'Optional absolute path to also save the generated PNG on disk.' },
      },
      required: ['input'],
    },
  },
  {
    name: 'video_zoom',
    description:
      'Zoom into a narrow time window (e.g. 2:10-2:40) with fewer, larger cells (default 6 cells at 420px width) after video_storyboard locates the target stretch. Both from and to are required.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        input: { type: 'string', description: 'Local video path, BV ID, or http(s) URL.' },
        from: { type: 'string', description: 'Window start (required): e.g. "2:10" or "130".' },
        to: { type: 'string', description: 'Window end (required): e.g. "2:40" or "160".' },
        cells: { type: 'integer', minimum: 1, maximum: 9, description: 'Cells in the sheet (default 6).' },
        cols: { type: 'integer', minimum: 1, maximum: 3, description: 'Grid columns (default 3).' },
        width: { type: 'integer', minimum: 160, maximum: 640, description: 'Cell width in px (default 420).' },
        threshold: { type: 'number', minimum: 0.05, maximum: 0.95, description: 'Scene threshold (default 0.25).' },
        sample: { type: 'string', enum: ['last', 'mid'], description: '"last" (default) or "mid".' },
        srt: { type: 'string', description: 'Optional .srt or .vtt path.' },
        save_to: { type: 'string', description: 'Optional path to also save the PNG.' },
      },
      required: ['input', 'from', 'to'],
    },
  },
  {
    name: 'video_frame',
    description:
      'Extract ONE crisp high-resolution PNG frame at an exact timestamp (default max width 1280px). Use after video_storyboard / video_zoom when you need to read small code text, terminal error dialogs, or fine UI/pixel-art details.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        input: { type: 'string', description: 'Local video path, BV ID, or http(s) URL.' },
        at: { type: 'string', description: 'Exact timestamp (required): e.g. "2:41", "161.5", "2m41s".' },
        max_width: {
          type: 'integer',
          minimum: 320,
          maximum: 1920,
          description: 'Maximum output image width in px (default 1280).',
        },
        burn_time: { type: 'boolean', description: 'Burn timecode badge at top-left (default true).' },
        save_to: { type: 'string', description: 'Optional path to also save the PNG.' },
      },
      required: ['input', 'at'],
    },
  },
];

function num(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function frac(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function errResult(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

async function callTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const ff = await resolveFfmpeg();
  if (!ff) return errResult(FFMPEG_HINT);

  if (name === 'video_probe') {
    const resolved = await resolveInput(ff, args.input);
    if (!resolved.ok) return errResult(resolved.why);
    const p = await probe(ff, resolved.file);
    if (!p.ok) return errResult(p.why);
    const info = p.info;
    const from = Math.min(parseTime(args.from) ?? 0, info.total);
    const to = Math.min(parseTime(args.to) ?? info.total, info.total);
    const threshold = frac(args.threshold, 0.3, 0.05, 0.95);
    const lines = [
      `视频：${resolved.label}${resolved.fromCache ? '（命中下载缓存）' : ''}`,
      `规格：时长 ${short(info.total)} · ${info.width}x${info.height} · ${info.fps ? info.fps + 'fps' : 'fps 未知'} · 音轨:${info.hasAudio ? '有' : '无'} · 字幕:${resolved.autoSrt ? `外挂(${resolved.autoSrt})` : info.hasEmbeddedTextSub ? '内嵌文本轨' : '无'}`,
      `窗口：${short(from)}–${short(to)}（跨度 ${short(Math.max(0, to - from))}）`,
    ];
    if (to > from) {
      const cuts = await detectCuts(ff, resolved.file, from, to, threshold);
      lines.push(
        cuts.length === 0
          ? `切镜：未检测到镜头切换（阈值 ${threshold}，可能是一镜到底/幻灯片/录屏）；出图会按时间均分或可把 threshold 调低到 0.1。`
          : `切镜：检测到 ${cuts.length} 个镜头切换（阈值 ${threshold}）；可直接调用 video_storyboard / video_zoom 出图。`,
      );
    }
    return { content: [{ type: 'text', text: lines.join('\n') }], isError: false };
  }

  if (name === 'video_storyboard' || name === 'video_zoom') {
    const zoom = name === 'video_zoom';
    const from = parseTime(args.from);
    const to = parseTime(args.to);
    if (zoom && (from === null || to === null)) {
      return errResult('video_zoom 必须同时提供 from 和 to（例如 from="2:10", to="2:40"）。');
    }
    if (from !== null && to !== null && to <= from) {
      return errResult('时间窗口为空：to 必须晚于 from。');
    }
    const resolved = await resolveInput(ff, args.input);
    if (!resolved.ok) return errResult(resolved.why);

    const res = await generateStoryboard(ff, resolved.file, {
      displayLabel: resolved.label,
      maxSeconds: zoom ? 900 : 720,
      cells: num(args.cells, zoom ? 6 : 9, 1, zoom ? 9 : 16),
      cols: num(args.cols, 3, 1, zoom ? 3 : 6),
      width: num(args.width, zoom ? 420 : 320, 160, 640),
      threshold: frac(args.threshold, zoom ? 0.25 : 0.3, 0.05, 0.95),
      sample: String(args.sample ?? '') === 'mid' ? 'mid' : 'last',
      from,
      to,
      srt: typeof args.srt === 'string' && args.srt.trim() ? args.srt.trim() : undefined,
      autoSrt: resolved.autoSrt,
      saveTo: typeof args.save_to === 'string' && args.save_to.trim() ? args.save_to.trim() : undefined,
    });
    const content = [{ type: 'text', text: res.text }];
    if (res.sheetBase64) {
      content.push({ type: 'image', data: res.sheetBase64, mimeType: 'image/png' });
    }
    return { content, isError: !res.ok && !res.sheetBase64 };
  }

  if (name === 'video_frame') {
    const at = parseTime(args.at);
    if (at === null) return errResult('video_frame 需要有效的 at 时间点（例如 "2:41" 或 "161.5"）。');
    const resolved = await resolveInput(ff, args.input);
    if (!resolved.ok) return errResult(resolved.why);

    const res = await extractFrame(ff, resolved.file, {
      displayLabel: resolved.label,
      at,
      maxWidth: num(args.max_width, 1280, 320, 1920),
      burnTime: args.burn_time !== false,
      saveTo: typeof args.save_to === 'string' && args.save_to.trim() ? args.save_to.trim() : undefined,
    });
    if (!res.ok) return errResult(res.text);
    return {
      content: [
        { type: 'text', text: res.text },
        { type: 'image', data: res.base64, mimeType: 'image/png' },
      ],
      isError: false,
    };
  }

  return errResult(`未知工具：${name}`);
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // Notification（无 id）：不返回响应
  if (id === undefined || id === null) return;

  try {
    switch (method) {
      case 'initialize': {
        const clientVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL;
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: clientVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
          },
        });
        return;
      }
      case 'ping':
        send({ jsonrpc: '2.0', id, result: {} });
        return;
      case 'tools/list':
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;
      case 'resources/list':
        send({ jsonrpc: '2.0', id, result: { resources: [] } });
        return;
      case 'prompts/list':
        send({ jsonrpc: '2.0', id, result: { prompts: [] } });
        return;
      case 'tools/call': {
        const result = await callTool(String(params?.name ?? ''), params?.arguments);
        send({ jsonrpc: '2.0', id, result });
        return;
      }
      default:
        send({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
    }
  } catch (e) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: e instanceof Error ? e.message : String(e) },
    });
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (e) {
    process.stderr.write(`[video-storyboard] invalid json: ${String(e)}\n`);
    return;
  }
  void handleMessage(parsed);
});
