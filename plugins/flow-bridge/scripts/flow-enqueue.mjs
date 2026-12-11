#!/usr/bin/env node
/**
 * flow-enqueue: 本地脚本桥接 CLI
 *
 * 允许任意本地 Python / PowerShell / Node / ComfyUI 脚本把图片与生成需求投递到
 * flow-bridge 任务队列（或直接暂存到当前活跃 Antigravity 对话的 browser_sandbox/uploads）。
 *
 * 示例：
 *   flow-enqueue --mode frames_to_video --image "D:\videoout\frame1.png" --prompt "Slow cinematic dolly in" --aspect 9:16
 *   flow-enqueue --mode create_image --prompt "Minimalist game potion icon" --aspect 1:1
 *   flow-enqueue --mode frames_to_video --image latest_comfyui --prompt "Gentle camera pan" --stage-now
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_DATA_DIR,
  getDataPaths,
  inspectImageHeader,
  prepareFlowJob,
  resolveImageSpec,
  routeTask,
} from '../server/flow-core.mjs';

function parseArgs(argv) {
  const out = { ingredients: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--stage-now') out.stageNow = true;
    else if (a === '--route-only') out.routeOnly = true;
    else if (a === '--to-comfy-input') out.alsoToComfyInput = true;
    else if (a === '--mode') out.mode = argv[++i];
    else if (a === '--image' || a === '--first-frame' || a === '-i') out.firstFrame = argv[++i];
    else if (a === '--last-frame') out.lastFrame = argv[++i];
    else if (a === '--ingredient') out.ingredients.push(argv[++i]);
    else if (a === '--prompt' || a === '-p') out.prompt = argv[++i];
    else if (a === '--aspect') out.aspect = argv[++i];
    else if (a === '--model') out.model = argv[++i];
    else if (a === '--out-dir') out.outDir = argv[++i];
    else if (a === '--rating') out.rating = argv[++i];
    else if (a === '--duration') out.duration = Number(argv[++i]);
    else if (a === '--conv') out.conv = argv[++i];
    else if (a === '--data-dir') out.dataDir = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || (!args.routeOnly && !args.prompt)) {
  console.log(`用法：flow-enqueue [选项]
  --mode <frames_to_video|ingredients_to_video|text_to_video|create_image>  默认 frames_to_video
  --image, -i <路径|latest_comfyui>     首帧或参考图本地路径
  --last-frame <路径>                   可选尾帧路径（首尾帧视频）
  --ingredient <路径>                   多参考图路径（可重复传多次）
  --prompt, -p <文本>                   生成提示词（必填）
  --aspect <16:9|9:16|1:1>              画幅比例（默认 16:9）
  --model <文本>                        模型偏好（默认 "Veo 3.1 Fast"）
  --rating <sfw|artistic_sensual|nsfw>  尺度标记（默认 sfw；非 sfw 会提示走本地 ComfyUI）
  --duration <秒>                       目标视频秒数（默认 5）
  --out-dir <目录>                      成品回收目录（默认 ComfyUI/output/from_flow）
  --to-comfy-input                      回收时同时复制到 ComfyUI/input
  --stage-now                           立刻暂存到当前活跃对话的 browser_sandbox/uploads
  --route-only                          仅输出云地路由决策，不入队`);
  process.exit(args.help ? 0 : 2);
}

const dataDir = args.dataDir || DEFAULT_DATA_DIR;
const mode = args.mode || (args.firstFrame ? 'frames_to_video' : 'text_to_video');
const taskTypeMap = {
  create_image: args.firstFrame || args.ingredients.length ? 'i2i' : 't2i',
  text_to_video: 't2v',
  frames_to_video: args.lastFrame ? 'fl2v' : 'i2v',
  ingredients_to_video: 'ingredients2v',
};

const decision = await routeTask(dataDir, {
  task_type: taskTypeMap[mode] || 'i2v',
  content_rating: args.rating || 'sfw',
  duration_sec: args.duration || 5,
});

if (args.routeOnly) {
  console.log(JSON.stringify(decision, null, 2));
  process.exit(0);
}

if (decision.target !== 'google_flow') {
  console.log(
    JSON.stringify(
      {
        ok: false,
        routedTo: decision.target,
        message: '路由引擎建议走本地 ComfyUI，未投入云端 Flow 队列。',
        decision,
      },
      null,
      2,
    ),
  );
  process.exit(3);
}

// Validate local image paths upfront
const resolvedFirst = args.firstFrame ? resolveImageSpec(args.firstFrame) : '';
const resolvedLast = args.lastFrame ? resolveImageSpec(args.lastFrame) : '';
const resolvedIngredients = args.ingredients.map((p) => resolveImageSpec(p));
for (const p of [resolvedFirst, resolvedLast, ...resolvedIngredients].filter(Boolean)) {
  const info = inspectImageHeader(p);
  if (info.format === 'unknown') {
    console.error(`不支持的图片格式：${p}`);
    process.exit(1);
  }
}

if (args.stageNow) {
  const res = prepareFlowJob(dataDir, {
    mode,
    prompt: args.prompt,
    first_frame: resolvedFirst,
    last_frame: resolvedLast,
    ingredients: resolvedIngredients,
    aspect_ratio: args.aspect || '16:9',
    model_hint: args.model || 'Veo 3.1 Fast',
    conversation_id: args.conv || '',
    target_output_dir: args.outDir || '',
    also_to_comfy_input: Boolean(args.alsoToComfyInput),
  });
  console.log(JSON.stringify(res, null, 2));
  process.exit(0);
}

const { pendingDir } = getDataPaths(dataDir);
const ticketId = `tkt-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
const ticket = {
  ticketId,
  mode,
  prompt: args.prompt,
  first_frame: resolvedFirst || undefined,
  last_frame: resolvedLast || undefined,
  ingredients: resolvedIngredients,
  aspect_ratio: args.aspect || '16:9',
  model_hint: args.model || 'Veo 3.1 Fast',
  target_output_dir: args.outDir ? path.resolve(args.outDir) : '',
  also_to_comfy_input: Boolean(args.alsoToComfyInput),
  createdAt: new Date().toISOString(),
  source: 'local-cli',
};
const ticketPath = path.join(pendingDir, `${ticketId}.json`);
fs.writeFileSync(ticketPath, JSON.stringify(ticket, null, 2), 'utf8');
console.log(
  JSON.stringify(
    {
      ok: true,
      ticketId,
      ticketPath,
      routing: decision,
      nextStep: '在 Antigravity 对话中说“处理 Flow 队列”或调用 flow_claim_script_ticket 即可自动上传执行。',
    },
    null,
    2,
  ),
);
