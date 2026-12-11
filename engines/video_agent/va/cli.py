"""Command line interface.

Exit codes:
  0  success (or dry-run completed)
  2  partial / aborted / failed run (report still written)
  3  fatal configuration or task error
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

from . import __version__
from .client import ComfyClient, ComfyError
from .config import Settings
from .discover import run_discovery
from .env import discover_comfy_root, discover_ffmpeg, server_alive
from .graph import CapabilityError
from .orchestrator import Runner
from .plan import parse_task, plan_task


def _setup_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def _load_task(args: argparse.Namespace):
    raw = args.task
    if raw == "-":
        payload = json.loads(sys.stdin.read())
    elif raw.strip().startswith("{"):
        payload = json.loads(raw)
    else:
        path = Path(raw)
        if not path.is_file():
            raise SystemExit(f"task file not found: {path}")
        payload = json.loads(path.read_text(encoding="utf-8"))
    return parse_task(payload)


def cmd_discover(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    index = run_discovery(settings, log=log)
    caps = index["capabilities"]

    def line(name: str) -> str:
        cap = caps.get(name)
        if not cap:
            return f"  {name:<14} MISSING"
        return (f"  {name:<14} {cap.get('workflow')}  root={cap.get('root_id')} "
                f"active={cap.get('active')} models_ok={not cap.get('missing_models')}")

    print(f"ComfyUI root : {index['comfyui']['root']}")
    print(f"server       : {index['comfyui']['url']} online={index['comfyui']['online']} "
          f"v{index['comfyui'].get('version', '?')} ({index['comfyui'].get('device', '?')})")
    print(f"workflows    : {index['counts']['workflows']} files, {index['counts']['pipelines']} video pipelines")
    print(f"models       : {index['counts']['models']} files")
    print(f"index        : {Path(settings.runs_dir) / 'resource_index.json'} ({index['elapsed_s']}s)")
    print("capabilities :")
    for name in ("i2v", "flf2v", "r2v", "t2v", "prompt_reverse", "concat"):
        print(line(name))
    for gap in index.get("gaps") or []:
        print(f"  gap: {gap}")
    return 0


def cmd_plan(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    task = _load_task(args)
    settings = settings.apply_overrides(task.params)
    index = run_discovery(settings, log=log)
    plan = plan_task(task, settings, index.get("capabilities"))
    if args.json:
        print(json.dumps(plan.to_dict(), indent=2, ensure_ascii=False))
    else:
        print(f"task: {task.name} total={task.total_duration_s:.2f}s consistency={task.consistency} "
              f"audio={task.needs_audio}")
        print(f"segments: {len(plan.segments)} planned={plan.total_planned_s:.2f}s")
        for segment in plan.segments:
            print(f"  {segment.index:02d} {segment.mode:<6} {segment.duration_s:5.2f}s "
                  f"scene{segment.scene_index + 1} {segment.reason}")
        for warning in plan.warnings:
            print(f"  warning: {warning}")
        for error in plan.errors:
            print(f"  error: {error}")
    return 0 if not plan.errors else 2


def cmd_run(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    task = _load_task(args)
    if args.no_start:
        settings.comfy_auto_start = False
    if args.max_segments:
        task.params["max_segments"] = args.max_segments
    run_dir = Path(args.run_dir) if args.run_dir else None
    runner = Runner(task, settings=settings, log=log, run_dir=run_dir, force=args.force, limit=args.limit)
    if args.dry_run:
        try:
            runner.prepare()
        except Exception as exc:
            log(f"dry-run failed: {exc}")
            return 3
        plan = runner.plan
        print(json.dumps(plan.to_dict(), indent=2, ensure_ascii=False))
        print(f"\ndry run OK: {len(plan.segments)} segments, {plan.total_planned_s:.2f}s")
        return 0
    report = runner.run()
    print()
    print(report.to_markdown())
    print(f"run dir: {report.run_dir}")
    return 0 if report.status == "success" else 2


def cmd_status(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    for name in ("state.json", "report.json"):
        path = run_dir / name
        if path.is_file():
            data = json.loads(path.read_text(encoding="utf-8"))
            if name == "state.json":
                print(f"state: {data.get('status')} segments={len(data.get('segments') or {})} "
                      f"final={data.get('final')}")
            else:
                print(f"report: {data.get('status')} final={data.get('final_video')} "
                      f"duration={data.get('final_duration_s')}s errors={len(data.get('errors') or [])}")
    if not (run_dir / "state.json").is_file():
        print(f"no run state in {run_dir}")
        return 3
    return 0


def cmd_probe(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    root = discover_comfy_root(settings, log=log)
    stats = server_alive(settings.comfy_url)
    print(f"config      : {settings.comfy_url}")
    print(f"root        : {root}")
    tools = discover_ffmpeg(settings, root) if root else None
    print(f"ffmpeg      : {tools[0] if tools else 'MISSING'}")
    print(f"ffprobe     : {tools[1] if tools and tools[1] else 'MISSING'}")
    if stats:
        device = (stats.get("devices") or [{}])[0]
        print(f"server      : online | {device.get('name')} | "
              f"vram {(device.get('vram_total') or 0) / 1024 ** 2:.0f}MB free "
              f"{(device.get('vram_free') or 0) / 1024 ** 2:.0f}MB")
    else:
        print("server      : offline (run starts it when comfy_auto_start=true)")
    if root:
        index_path = Path(settings.runs_dir) / "resource_index.json"
        if index_path.is_file():
            index = json.loads(index_path.read_text(encoding="utf-8"))
            print(f"index       : {index.get('generated_at')} | "
                  f"{', '.join(k for k, v in (index.get('capabilities') or {}).items() if v)}")
    return 0 if root and tools else 2


def cmd_reverse(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    index = run_discovery(settings, log=log)
    capability = (index.get("capabilities") or {}).get("prompt_reverse")
    if not capability:
        print("prompt_reverse workflow unavailable")
        return 3
    from .env import ensure_server
    from .graph import build_reverse_template, load_graph, materialize_reverse
    from .orchestrator import _slug
    from .prompts import build_reverse_system_prompt, compact_style

    root = discover_comfy_root(settings)
    ensure_server(settings, root, Path(settings.runs_dir) / "comfyui_server.log", log)
    client = ComfyClient(settings.comfy_url, log=log)
    schemas = client.object_info()
    path = Path(capability["workflow_path"])
    template = build_reverse_template(load_graph(path), path, schemas)
    image = Path(args.image)
    subfolder = settings.upload_subfolder
    name = client.upload_image(image, subfolder=subfolder)
    prompt = materialize_reverse(
        template, image=name, system_prompt=build_reverse_system_prompt(args.kind), max_tokens=400,
        seed=1, save_prefix=f"video_agent/reverse_{_slug(image.stem)}",
    )
    prompt_id = client.submit(prompt)
    entry = client.wait(prompt_id, timeout_s=settings.task_timeout_s, interval=1.5)
    error = ComfyClient.error_of(entry)
    if error:
        print(f"reverse failed: {error}")
        return 2
    node_out = (entry.get("outputs") or {}).get(template.save_node) or {}
    values = node_out.get("text")
    text = str(values[0]) if isinstance(values, list) and values else (values or "")
    print(text)
    if args.style:
        print("\n--- style block ---")
        print(compact_style(text, args.max_chars))
    return 0


def cmd_expand(args: argparse.Namespace) -> int:
    """Expand a simple idea into a full MiniMax H3 structured prompt."""
    settings = Settings.load(args.config)
    index = run_discovery(settings, log=log)
    capability = (index.get("capabilities") or {}).get("prompt_reverse")
    if not capability:
        print("prompt_reverse workflow unavailable")
        return 3

    from .env import ensure_server
    from .graph import build_reverse_template, load_graph, materialize_reverse, prune_prompt
    from .prompts import build_h3_expand_system_prompt

    root = discover_comfy_root(settings)
    ensure_server(settings, root, Path(settings.runs_dir) / "comfyui_server.log", log)
    client = ComfyClient(settings.comfy_url, log=log)
    schemas = client.object_info()
    path = Path(capability["workflow_path"])
    template = build_reverse_template(load_graph(path), path, schemas)

    system_prompt = build_h3_expand_system_prompt(
        args.duration, no_music=args.no_music, no_subtitles=args.no_subtitles
    )
    prompt = materialize_reverse(
        template,
        image="",
        system_prompt=system_prompt,
        max_tokens=args.max_tokens,
        seed=args.seed,
        save_prefix="video_agent/h3_expand",
    )
    infer = prompt[template.infer_node]["inputs"]
    infer["输入模式"] = "文本"
    infer["提示词"] = args.prompt
    infer["输出think块"] = False
    infer.pop("图片", None)
    prompt.pop(template.image_node, None)
    prompt = prune_prompt(prompt, [template.save_node])

    prompt_id = client.submit(prompt)
    entry = client.wait(prompt_id, timeout_s=settings.task_timeout_s, interval=1.5)
    error = ComfyClient.error_of(entry)
    if error:
        print(f"expand failed: {error}")
        return 2
    node_out = (entry.get("outputs") or {}).get(template.save_node) or {}
    values = node_out.get("text")
    text = str(values[0]) if isinstance(values, list) and values else str(values or "")
    if not text.strip():
        print("expand failed: empty output")
        return 2
    if args.output:
        out_path = Path(args.output)
    else:
        out_path = Path(settings.runs_dir) / f"h3_prompt_{time.strftime('%Y%m%d-%H%M%S')}.txt"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(text, encoding="utf-8")
    print(text)
    print(f"\nsaved: {out_path}")
    if not args.keep_model:
        client.free(unload_models=True, free_memory=True)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="va", description="Local ComfyUI long-video orchestrator")
    parser.add_argument("--version", action="version", version=f"video_agent {__version__}")
    parser.add_argument("--config", help="path to config.json", default=None)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("discover", help="scan ComfyUI and write resource_index.json")
    p.set_defaults(func=cmd_discover)

    p = sub.add_parser("plan", help="plan a task without generating")
    p.add_argument("--task", required=True, help="task JSON path, '-' for stdin, or inline JSON")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_plan)

    p = sub.add_parser("run", help="plan and generate a video")
    p.add_argument("--task", required=True)
    p.add_argument("--run-dir", help="reuse/resume an existing run directory")
    p.add_argument("--force", action="store_true", help="regenerate completed segments")
    p.add_argument("--limit", type=int, help="only generate the first N segments (smoke test)")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--no-start", action="store_true", help="never auto-start ComfyUI")
    p.add_argument("--max-segments", type=int)
    p.set_defaults(func=cmd_run)

    p = sub.add_parser("status", help="print a run's state/report")
    p.add_argument("run_dir")
    p.set_defaults(func=cmd_status)

    p = sub.add_parser("probe", help="show resolved paths and server state")
    p.set_defaults(func=cmd_probe)

    p = sub.add_parser("reverse", help="run prompt-reverse on a single image")
    p.add_argument("--image", required=True)
    p.add_argument("--kind", default="style", choices=["style", "drift"])
    p.add_argument("--style", action="store_true", help="also print the compact style block")
    p.add_argument("--max-chars", type=int, default=260)
    p.set_defaults(func=cmd_reverse)

    p = sub.add_parser("expand", help="expand a simple idea into a MiniMax H3 prompt")
    p.add_argument("--prompt", required=True, help="simple idea in natural language")
    p.add_argument("--duration", type=float, default=10.0, help="target clip duration in seconds")
    p.add_argument("--no-music", action="store_true", help="force non_diegetic_music: N/A")
    p.add_argument("--no-subtitles", action="store_true", help="explicitly forbid subtitles/text")
    p.add_argument("--max-tokens", type=int, default=2000)
    p.add_argument("--seed", type=int, default=20261105)
    p.add_argument("--keep-model", action="store_true", help="keep Qwen loaded after expansion")
    p.add_argument("--output", help="write the expanded prompt to this txt path")
    p.set_defaults(func=cmd_expand)
    return parser


def main(argv: list[str] | None = None) -> int:
    _setup_stdout()
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args) or 0)
    except (CapabilityError, ComfyError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 3
    except KeyboardInterrupt:
        print("interrupted", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
