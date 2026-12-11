#!/usr/bin/env node
/**
 * Antigravity MCP Stdio Server: flow-bridge
 *
 * 零第三方依赖，为 Google Labs Flow (labs.google/fx/tools/flow) 与本地 ComfyUI / 脚本
 * 提供智能云地路由、本地图片沙箱自动中转、外部脚本任务队列认领、下载成品回收与积分记账。
 */
import { createInterface } from 'node:readline';
import {
  claimPendingTicket,
  collectFlowDownloads,
  listLatestLocalAssets,
  listQueueAndJobs,
  loadConfig,
  prepareFlowJob,
  routeTask,
  stageImagesForBrowser,
  updateConfig,
  updateJobStatus,
} from './flow-core.mjs';

let DATA_DIR = '';
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--data_dir=')) DATA_DIR = arg.slice('--data_dir='.length);
}

const SERVER_INFO = { name: 'flow-bridge', version: '1.0.0' };
const DEFAULT_PROTOCOL = '2025-03-26';

const TOOLS = [
  {
    name: 'flow_route_task',
    description:
      'Decide whether a generation task should run on cloud Google Labs Flow (fast SFW short clips/images) or local ComfyUI (NSFW/restricted, precise control, long video, or low Flow credits).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_type: {
          type: 'string',
          enum: ['t2i', 'i2i', 't2v', 'i2v', 'fl2v', 'ingredients2v'],
          description: 'Generation task type (default i2v).',
        },
        content_rating: {
          type: 'string',
          enum: ['sfw', 'artistic_sensual', 'nsfw'],
          description: 'Content sensitivity rating; non-SFW always routes to local uncensored ComfyUI.',
        },
        duration_sec: { type: 'number', minimum: 1, maximum: 120, description: 'Target video duration in seconds (default 5).' },
        prefer_speed: { type: 'boolean', description: 'Prefer fastest turnaround without cold-loading local models (default true).' },
        need_precise_control: { type: 'boolean', description: 'True when needing local LoRAs/AnyPaint/Identity Edit V2 (default false).' },
        batch_count: { type: 'integer', minimum: 1, maximum: 20, description: 'Number of variations/clips (default 1).' },
        comfyui_port: { type: 'integer', minimum: 1024, maximum: 65535, description: 'Local ComfyUI port (default 8188).' },
      },
    },
  },
  {
    name: 'flow_prepare_job',
    description:
      'Stage local images (or "latest_comfyui") into the active conversation browser_sandbox/uploads directory, record a Flow job ticket, and return the exact bare upload filenames and compliance-safe browser subagent prompt.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        mode: {
          type: 'string',
          enum: ['frames_to_video', 'ingredients_to_video', 'text_to_video', 'create_image'],
          description: 'Google Labs Flow creation mode (default frames_to_video).',
        },
        prompt: { type: 'string', description: 'Generation prompt for Google Labs Flow.' },
        first_frame: { type: 'string', description: 'Local path to first/start frame image, or "latest_comfyui".' },
        last_frame: { type: 'string', description: 'Optional local path to end frame image for FL2V.' },
        ingredients: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of local reference image paths for Ingredients to Video / Image edit.',
        },
        aspect_ratio: { type: 'string', enum: ['16:9', '9:16', '1:1'], description: 'Target aspect ratio (default 16:9).' },
        model_hint: { type: 'string', description: 'Preferred Flow model tier (default "Veo 3.1 Fast").' },
        conversation_id: { type: 'string', description: 'Active Antigravity conversation ID (auto-detected if omitted).' },
        target_output_dir: { type: 'string', description: 'Optional custom local folder for harvested outputs.' },
        also_to_comfy_input: { type: 'boolean', description: 'Also copy downloaded Flow result into ComfyUI/input for chaining.' },
      },
    },
  },
  {
    name: 'flow_stage_images',
    description:
      'Validate PNG/JPG/WEBP headers & dimensions and copy local images into <conversation>/browser_sandbox/uploads/ as clean single-segment filenames ready for browser subagent setInputFiles.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['images'],
      properties: {
        images: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
          description: 'Absolute local image paths (or "latest_comfyui").',
        },
        conversation_id: { type: 'string', description: 'Conversation ID (auto-detected if omitted).' },
        also_stage_reference: { type: 'boolean', description: 'Also copy into browser_sandbox/references/ (default false).' },
      },
    },
  },
  {
    name: 'flow_list_queue',
    description:
      'Inspect pending Flow jobs enqueued by external local scripts (flow-enqueue CLI), recent Flow job history, and current Flow credit quota/policy.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max recent jobs to return (default 15).' },
      },
    },
  },
  {
    name: 'flow_claim_script_ticket',
    description:
      'Claim a pending Flow job ticket enqueued by a local script (via flow-enqueue.cmd), stage its local images into browser_sandbox/uploads/, and return the ready-to-run browser subagent prompt.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ticket_id: { type: 'string', description: 'Optional ticket ID (defaults to oldest pending ticket).' },
        conversation_id: { type: 'string', description: 'Active conversation ID (auto-detected if omitted).' },
      },
    },
  },
  {
    name: 'flow_collect_downloads',
    description:
      'Harvest newly downloaded Flow MP4/PNG results from browser_sandbox/downloads (and optionally Windows Downloads) into ComfyUI/output/from_flow/ (and optionally ComfyUI/input/), writing sidecar metadata and updating job/credit state.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        job_id: { type: 'string', description: 'Target Flow job ID (defaults to most recent job).' },
        conversation_id: { type: 'string', description: 'Conversation ID (auto-detected if omitted).' },
        since_minutes: { type: 'integer', minimum: 1, maximum: 1440, description: 'Fallback lookback minutes if no job timestamp (default 20).' },
        include_system_downloads: { type: 'boolean', description: 'Also scan %USERPROFILE%\\Downloads (default true).' },
        also_to_comfy_input: { type: 'boolean', description: 'Also copy harvested files into ComfyUI/input.' },
        credits_spent: { type: 'number', minimum: 0, description: 'Estimated credits spent by this job.' },
        remaining_credits: { type: 'number', minimum: 0, description: 'Actual remaining credits observed in Flow UI (overrides estimate).' },
      },
    },
  },
  {
    name: 'flow_quota_and_policy',
    description:
      'View or update recorded Google Labs Flow credit balance, reserve threshold, max cloud video duration, and default output directory.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        remaining: { type: 'number', minimum: 0, description: 'Set current remaining Flow credits.' },
        monthly_limit: { type: 'number', minimum: 0, description: 'Set monthly Flow credit allowance.' },
        min_credits_reserve: { type: 'number', minimum: 0, description: 'Fallback to local ComfyUI when remaining drops below this threshold.' },
        max_flow_duration_sec: { type: 'number', minimum: 1, maximum: 120, description: 'Max video seconds routed to Flow.' },
        auto_copy_to_comfy_input: { type: 'boolean', description: 'Auto-copy harvested Flow outputs into ComfyUI/input.' },
        default_output_dir: { type: 'string', description: 'Default output directory for harvested Flow assets.' },
      },
    },
  },
  {
    name: 'flow_update_job',
    description: 'Update status/notes/credits of a tracked Flow job (e.g., running, paused_auth, failed, done).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['job_id'],
      properties: {
        job_id: { type: 'string' },
        status: { type: 'string', enum: ['staged', 'running', 'paused_auth', 'done', 'failed'] },
        note: { type: 'string' },
        credits_spent: { type: 'number', minimum: 0 },
        remaining_credits: { type: 'number', minimum: 0 },
      },
    },
  },
  {
    name: 'flow_latest_local_assets',
    description: 'List the most recently generated local ComfyUI images/videos so they can be staged into Flow without typing paths manually.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        kind: { type: 'string', enum: ['all', 'image', 'video'] },
        extra_dir: { type: 'string', description: 'Optional additional folder to scan.' },
      },
    },
  },
];

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function callTool(name, args = {}) {
  switch (name) {
    case 'flow_route_task':
      return await routeTask(DATA_DIR, args);
    case 'flow_prepare_job':
      return prepareFlowJob(DATA_DIR, args);
    case 'flow_stage_images':
      return stageImagesForBrowser(DATA_DIR, args);
    case 'flow_list_queue':
      return listQueueAndJobs(DATA_DIR, args);
    case 'flow_claim_script_ticket':
      return claimPendingTicket(DATA_DIR, args);
    case 'flow_collect_downloads':
      return collectFlowDownloads(DATA_DIR, args);
    case 'flow_quota_and_policy':
      return Object.keys(args).length ? updateConfig(DATA_DIR, args) : loadConfig(DATA_DIR);
    case 'flow_update_job':
      return updateJobStatus(DATA_DIR, args);
    case 'flow_latest_local_assets':
      return {
        ok: true,
        assets: listLatestLocalAssets({
          limit: args.limit || 12,
          kind: args.kind || 'all',
          extraDir: args.extra_dir || '',
        }),
      };
    default:
      throw new Error(`未知工具：${name}`);
  }
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;

  try {
    switch (method) {
      case 'initialize':
        sendResult(id, {
          protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        });
        return;
      case 'ping':
        sendResult(id, {});
        return;
      case 'tools/list':
        sendResult(id, { tools: TOOLS });
        return;
      case 'tools/call': {
        const data = await callTool(params?.name, params?.arguments || {});
        const isErr = data && typeof data === 'object' && data.ok === false;
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          isError: Boolean(isErr),
        });
        return;
      }
      default:
        if (id != null) sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (id != null) {
      if (method === 'tools/call') {
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2) }],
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
  const s = line.trim();
  if (!s) return;
  let parsed;
  try {
    parsed = JSON.parse(s);
  } catch {
    return;
  }
  handleMessage(parsed).catch((e) => {
    process.stderr.write(`[flow-bridge] unhandled: ${e?.stack || e}\n`);
  });
});
process.stdin.on('end', () => process.exit(0));
