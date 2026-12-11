#!/usr/bin/env node
/**
 * Antigravity MCP Stdio Server: local-qwen-delegate
 *
 * 零第三方依赖，遵循 MCP Stdio JSON-RPC 2.0（NDJSON 逐行帧）规范。
 * 支持直连 Strata Desktop (47831) 或在未打开桌面端时按需无界面自动拉起 (18500) + 空闲自动卸载显存。
 */
import { createInterface } from 'node:readline';
import {
  askLocal,
  batchTransform,
  getStatus,
  startHeadless,
  stopHeadless,
  summarizeFiles,
  unloadVram,
  visionInspect,
} from './strata-client.mjs';

const SERVER_INFO = { name: 'local-qwen-delegate', version: '1.1.0' };
const DEFAULT_PROTOCOL = '2025-03-26';

const TOOLS = [
  {
    name: 'qwen_status',
    description:
      'Check local Qwen4 (both Strata Desktop :47831 and Headless :18500), active mode, loaded model ID, context length, vision support, RTX 5060 VRAM, and system RAM.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'qwen_start',
    description:
      'Start the headless Strata Qwen4-35B-A3B-Compact server (:18500, 32K context, Vision enabled, 5-min idle auto-unload) without needing Strata Desktop open. Reuses Desktop if already loaded.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        idle_unload_seconds: {
          type: 'integer',
          minimum: 0,
          maximum: 86400,
          description: 'Auto-unload VRAM after idle seconds (default 300; 0 disables).',
        },
        wait_ready: { type: 'boolean', description: 'Wait until model is loaded and ready (default true).' },
        timeout_seconds: { type: 'integer', minimum: 15, maximum: 300, description: 'Startup wait timeout (default 120).' },
      },
    },
  },
  {
    name: 'qwen_stop',
    description:
      'Unload and terminate the headless Strata Qwen4 server (:18500) to fully release GPU VRAM and system RAM.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'qwen_ask',
    description:
      'Send a single zero-quota mechanical prompt to local Qwen4-35B-A3B-Compact. Automatically starts headless Strata if neither Desktop nor Headless is running.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'User prompt to send to local Qwen4.' },
        system: { type: 'string', description: 'Optional system instruction.' },
        max_tokens: { type: 'integer', minimum: 16, maximum: 16384, description: 'Max output tokens (default 2048).' },
        temperature: { type: 'number', minimum: 0, maximum: 2, description: 'Sampling temperature (default 0.4).' },
        thinking: { type: 'boolean', description: 'Enable thinking mode (default false for fast mechanical tasks).' },
        json_mode: { type: 'boolean', description: 'Request JSON object output (default false).' },
        auto_start: { type: 'boolean', description: 'Auto-start headless Strata if offline (default true).' },
        model: { type: 'string', description: 'Override model ID (default from STRATA_DEFAULT_MODEL).' },
        timeout_seconds: { type: 'integer', minimum: 10, maximum: 600, description: 'Request timeout in seconds (default 180).' },
      },
    },
  },
  {
    name: 'qwen_summarize_files',
    description:
      'Read large local files or directories (logs, docs, codebases) on disk, compress/summarize them locally via Qwen4 with map-reduce, and return only a compact digest to save cloud tokens. Auto-starts headless Strata if offline.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['paths'],
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'List of absolute file or directory paths to read locally.',
        },
        instruction: { type: 'string', description: 'What to extract or summarize.' },
        extensions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional extension filter, e.g. [".log", ".md", ".py"].',
        },
        max_files: { type: 'integer', minimum: 1, maximum: 200, description: 'Max files to read (default 30).' },
        max_chars_per_file: { type: 'integer', minimum: 500, maximum: 60000, description: 'Max chars per file (default 12000).' },
        max_output_tokens: { type: 'integer', minimum: 128, maximum: 8192, description: 'Max summary tokens per step (default 1500).' },
        output_file: { type: 'string', description: 'Optional path to save the full digest.' },
        thinking: { type: 'boolean', description: 'Enable thinking mode (default false).' },
        auto_start: { type: 'boolean', description: 'Auto-start headless Strata if offline (default true).' },
        model: { type: 'string' },
      },
    },
  },
  {
    name: 'qwen_batch_transform',
    description:
      'Sequentially transform many files (writing results directly to output_dir) or an array of {id, text} items via local Qwen4. Auto-starts headless Strata if offline.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['instruction'],
      properties: {
        instruction: { type: 'string', description: 'Transformation rule applied to each file or item.' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Input file paths (requires output_dir).',
        },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['text'],
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
            },
          },
          description: 'Inline items to transform sequentially.',
        },
        system: { type: 'string', description: 'Optional system prompt.' },
        output_dir: { type: 'string', description: 'Directory to write transformed files when using files.' },
        output_suffix: { type: 'string', description: 'Suffix appended to output filenames (default ".out.txt"; pass "" to keep original filename inside output_dir).' },
        output_file: { type: 'string', description: 'Optional JSON file path to store results when using items.' },
        max_tokens_per_item: { type: 'integer', minimum: 64, maximum: 16384, description: 'Max output tokens per item (default 2048).' },
        temperature: { type: 'number', minimum: 0, maximum: 2, description: 'Sampling temperature (default 0.2).' },
        thinking: { type: 'boolean', description: 'Enable thinking mode (default false).' },
        auto_start: { type: 'boolean', description: 'Auto-start headless Strata if offline (default true).' },
        model: { type: 'string' },
      },
    },
  },
  {
    name: 'qwen_vision_inspect',
    description:
      'Inspect one or more local images (PNG/JPG/WEBP/GIF) via local Qwen4 Vision (0 cloud multimodal tokens) for OCR, screenshot reading, or prompt reverse-engineering. Auto-starts headless Strata if offline.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['image_paths'],
      properties: {
        image_paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Absolute paths to local image files.',
        },
        prompt: { type: 'string', description: 'Question or extraction instruction for each image.' },
        max_tokens: { type: 'integer', minimum: 64, maximum: 8192, description: 'Max output tokens per image (default 1024).' },
        output_file: { type: 'string', description: 'Optional Markdown path to save inspection results.' },
        thinking: { type: 'boolean', description: 'Enable thinking mode (default false).' },
        auto_start: { type: 'boolean', description: 'Auto-start headless Strata if offline (default true).' },
        model: { type: 'string' },
      },
    },
  },
  {
    name: 'qwen_unload_vram',
    description:
      'Unload the currently loaded model from Strata (Desktop or Headless) to free GPU VRAM (essential on 8GB RTX 5060 before running ComfyUI).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
];

function jsonResult(data, isError = false) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

async function callTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  try {
    switch (name) {
      case 'qwen_status': {
        const res = await getStatus();
        return jsonResult(res, false);
      }
      case 'qwen_start': {
        const res = await startHeadless({
          idleUnloadSeconds: args.idle_unload_seconds,
          waitReady: args.wait_ready !== false,
          timeoutSeconds: args.timeout_seconds,
        });
        return jsonResult(res, !res.ok);
      }
      case 'qwen_stop': {
        const res = await stopHeadless();
        return jsonResult(res, !res.ok);
      }
      case 'qwen_ask': {
        const res = await askLocal({
          prompt: args.prompt,
          system: args.system,
          model: args.model,
          maxTokens: args.max_tokens,
          temperature: args.temperature,
          thinking: Boolean(args.thinking),
          jsonMode: Boolean(args.json_mode),
          autoStart: args.auto_start !== false,
          timeoutSeconds: args.timeout_seconds,
        });
        return jsonResult(res, !res.ok);
      }
      case 'qwen_summarize_files': {
        const res = await summarizeFiles({
          paths: args.paths,
          instruction: args.instruction,
          extensions: args.extensions,
          maxFiles: args.max_files,
          maxCharsPerFile: args.max_chars_per_file,
          maxOutputTokens: args.max_output_tokens,
          outputFile: args.output_file,
          thinking: Boolean(args.thinking),
          autoStart: args.auto_start !== false,
          model: args.model,
        });
        return jsonResult(res, !res.ok);
      }
      case 'qwen_batch_transform': {
        const res = await batchTransform({
          files: args.files,
          items: args.items,
          instruction: args.instruction,
          system: args.system,
          outputDir: args.output_dir,
          outputSuffix: args.output_suffix,
          outputFile: args.output_file,
          maxTokensPerItem: args.max_tokens_per_item,
          temperature: args.temperature,
          thinking: Boolean(args.thinking),
          autoStart: args.auto_start !== false,
          model: args.model,
        });
        return jsonResult(res, !res.ok);
      }
      case 'qwen_vision_inspect': {
        const res = await visionInspect({
          imagePaths: args.image_paths,
          prompt: args.prompt,
          maxTokens: args.max_tokens,
          outputFile: args.output_file,
          thinking: Boolean(args.thinking),
          autoStart: args.auto_start !== false,
          model: args.model,
        });
        return jsonResult(res, !res.ok);
      }
      case 'qwen_unload_vram': {
        const res = await unloadVram();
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
    process.stderr.write(`[local-qwen-delegate] invalid json: ${String(e)}\n`);
    return;
  }
  void handleMessage(parsed);
});
