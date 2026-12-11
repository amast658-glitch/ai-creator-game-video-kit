#!/usr/bin/env node
/**
 * Antigravity MCP Stdio Server: comfyui-bridge
 *
 * 零第三方依赖，遵循 MCP Stdio JSON-RPC 2.0（NDJSON 逐行帧）规范。
 * 为本机 ComfyUI（D:\videoout\ComfyUI_windows_portable-G313）提供宿主机侧启停、
 * 实时节点/模型校验、显存释放、图片上传与 API 工作流执行能力。
 */
import { createInterface } from 'node:readline';
import {
  freeVram,
  getHistory,
  getStatus,
  interrupt,
  listModels,
  listWorkflows,
  readLogs,
  runPrompt,
  startServer,
  stopServer,
  uploadImage,
  verifyWorkflow,
} from './comfy-client.mjs';

const SERVER_INFO = { name: 'comfyui-bridge', version: '1.0.0' };
const DEFAULT_PROTOCOL = '2025-03-26';

const TOOLS = [
  {
    name: 'comfyui_status',
    description:
      'Check whether the local ComfyUI server is running, plus ComfyUI/PyTorch version, GPU VRAM free/total, and queue counts.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: { type: 'integer', minimum: 1024, maximum: 65535, description: 'ComfyUI port (default 8188).' },
      },
    },
  },
  {
    name: 'comfyui_start',
    description:
      'Start the configured local ComfyUI portable server (with UTF-8, _cache dirs, cuda-malloc, fp16_accumulation) and wait until HTTP ready.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: { type: 'integer', minimum: 1024, maximum: 65535, description: 'Port to listen on (default 8188).' },
        wait_ready: { type: 'boolean', description: 'Wait until /system_stats returns 200 (default true).' },
        timeout_seconds: { type: 'integer', minimum: 15, maximum: 600, description: 'Startup wait timeout in seconds (default 120).' },
        auto_launch_browser: { type: 'boolean', description: 'Open browser automatically on start (default false).' },
        sage_attention: { type: 'boolean', description: 'Pass --use-sage-attention (default false).' },
      },
    },
  },
  {
    name: 'comfyui_stop',
    description:
      'Stop the ComfyUI server started by this bridge to fully free GPU VRAM. Pass force=true to also stop an externally started ComfyUI\\main.py instance.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        force: { type: 'boolean', description: 'Force-stop any python.exe running ComfyUI\\main.py (default false).' },
      },
    },
  },
  {
    name: 'comfyui_logs',
    description:
      'Read the local ComfyUI server startup/runtime log and highlight IMPORT FAILED / Traceback / ERROR lines.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        lines: { type: 'integer', minimum: 10, maximum: 400, description: 'Number of tail lines to return (default 80).' },
        errors_only: { type: 'boolean', description: 'Only return highlighted error/import-failed lines (default false).' },
      },
    },
  },
  {
    name: 'comfyui_free_vram',
    description:
      'Call POST /free on ComfyUI to unload models from GPU VRAM and clear node cache (essential on 8GB RTX 5060).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
        unload_models: { type: 'boolean', description: 'Unload models from VRAM (default true).' },
        free_memory: { type: 'boolean', description: 'Free execution cache (default true).' },
      },
    },
  },
  {
    name: 'comfyui_interrupt',
    description: 'Interrupt the currently executing ComfyUI job and optionally clear pending queue items.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
        clear_queue: { type: 'boolean', description: 'Also clear all pending queue items (default false).' },
      },
    },
  },
  {
    name: 'comfyui_list_models',
    description:
      'List installed models by category (uses live /object_info when online, falls back to disk scan when offline).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        category: {
          type: 'string',
          enum: ['all', 'diffusion_models', 'loras', 'text_encoders', 'vae', 'LLM', 'checkpoints', 'upscale_models'],
          description: 'Model category to list (default "all").',
        },
        filter: { type: 'string', description: 'Optional case-insensitive substring filter (e.g. "krea2", "qwen").' },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
    },
  },
  {
    name: 'comfyui_list_workflows',
    description: 'List saved .json workflow files in ComfyUI\\user\\default\\workflows.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        filter: { type: 'string', description: 'Optional substring filter on workflow filename.' },
      },
    },
  },
  {
    name: 'comfyui_verify_workflow',
    description:
      'Validate a saved UI workflow JSON (including subgraphs) against the live ComfyUI /object_info to detect any missing node classes or missing models.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        workflow: { type: 'string', description: 'Workflow filename inside user/default/workflows or an absolute path.' },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
      required: ['workflow'],
    },
  },
  {
    name: 'comfyui_upload_image',
    description: 'Upload a local image file to ComfyUI input directory via POST /upload/image for use in LoadImage nodes.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        file_path: { type: 'string', description: 'Absolute path to local image file.' },
        subfolder: { type: 'string', description: 'Optional subfolder inside ComfyUI input directory.' },
        overwrite: { type: 'boolean', description: 'Overwrite if filename already exists (default true).' },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'comfyui_run_prompt',
    description:
      'Submit a ComfyUI API-format prompt JSON (either inline object or prompt_file path), optionally wait for completion, optionally free VRAM after, and return absolute output file paths.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prompt: { type: 'object', description: 'ComfyUI API-format prompt object (nodeId -> {class_type, inputs}).' },
        prompt_file: { type: 'string', description: 'Alternative: absolute path to a JSON file containing an API-format prompt.' },
        wait: { type: 'boolean', description: 'Wait until execution finishes (default true).' },
        timeout_seconds: { type: 'integer', minimum: 10, maximum: 1800, description: 'Execution wait timeout in seconds (default 300).' },
        free_after: { type: 'boolean', description: 'Call POST /free after completion to release VRAM (default false).' },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
    },
  },
  {
    name: 'comfyui_history',
    description: 'Fetch recent completed ComfyUI jobs (or a specific prompt_id) and their absolute output file paths.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max recent items (default 10).' },
        prompt_id: { type: 'string', description: 'Optional specific prompt_id to inspect.' },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
    },
  },
];

function jsonResult(data, isError = false) {
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
    isError,
  };
}

async function callTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  try {
    switch (name) {
      case 'comfyui_status':
        return jsonResult(await getStatus(args.port), false);
      case 'comfyui_start': {
        const res = await startServer({
          port: args.port,
          waitReady: args.wait_ready !== false,
          timeoutSeconds: args.timeout_seconds,
          autoLaunchBrowser: Boolean(args.auto_launch_browser),
          sageAttention: Boolean(args.sage_attention),
        });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_stop': {
        const res = await stopServer({ force: Boolean(args.force) });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_logs': {
        const res = readLogs({ lines: args.lines, errorsOnly: Boolean(args.errors_only) });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_free_vram': {
        const res = await freeVram({
          port: args.port,
          unloadModels: args.unload_models !== false,
          freeMemory: args.free_memory !== false,
        });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_interrupt': {
        const res = await interrupt({ port: args.port, clearQueue: Boolean(args.clear_queue) });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_list_models': {
        const res = await listModels({ category: args.category || 'all', filter: args.filter || '', port: args.port });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_list_workflows': {
        const res = listWorkflows({ filter: args.filter || '' });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_verify_workflow': {
        const res = await verifyWorkflow({ workflow: args.workflow, port: args.port });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_upload_image': {
        const res = await uploadImage({
          filePath: args.file_path,
          subfolder: args.subfolder || '',
          overwrite: args.overwrite !== false,
          port: args.port,
        });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_run_prompt': {
        const res = await runPrompt({
          prompt: args.prompt,
          promptFile: args.prompt_file,
          wait: args.wait !== false,
          timeoutSeconds: args.timeout_seconds,
          freeAfter: Boolean(args.free_after),
          port: args.port,
        });
        return jsonResult(res, !res.ok);
      }
      case 'comfyui_history': {
        const res = await getHistory({ limit: args.limit, promptId: args.prompt_id || '', port: args.port });
        return jsonResult(res, !res.ok);
      }
      default:
        return jsonResult(`未知工具：${name}`, true);
    }
  } catch (e) {
    return jsonResult(`执行 ${name} 异常：${e instanceof Error ? e.message : String(e)}`, true);
  }
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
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
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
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
    process.stderr.write(`[comfyui-bridge] invalid json: ${String(e)}\n`);
    return;
  }
  void handleMessage(parsed);
});
