"""Command line interface for the Godot game-asset forge.

Exit codes: 0 success, 2 partial/runtime failure, 3 configuration error.
"""
from __future__ import annotations

import argparse
import json
import random
import sys
import time
import urllib.request
from pathlib import Path

from . import __version__, assets, godot, pixel_char, pixel_scene, post, prompts
from .comfy import ForgeError, client as make_client, client_module, ensure_backend, ensure_server
from .config import Settings
from .workflows import (
    QwenEditPipeline,
    QwenT2IPipeline,
    T2IPipeline,
    WorkflowPipeline,
    discover_models,
    discover_qwen_models,
    qwen_tool_workflow_json,
    survey_workflows,
    tool_workflow_json,
)


def _setup_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def _backend(settings: Settings, backend: str | None = None):
    client, schemas, root, name = ensure_backend(settings, backend, log)
    if name == "qwen":
        models = discover_qwen_models(schemas, settings)
        pipeline = QwenT2IPipeline(models)
    else:
        models = discover_models(schemas, settings)
        pipeline = T2IPipeline(models)
    return client, schemas, models, pipeline, root, name


def _workflow_path(settings: Settings, token: str) -> Path:
    root = Path(settings.comfy_root or "")
    folder = root / "user" / "default" / "workflows"
    for path in folder.glob("*.json"):
        if token in path.name:
            return path
    raise ForgeError(f"workflow containing {token!r} not found in {folder}")


def _workflow_pipeline(settings: Settings, schemas: dict, token: str, root_id: int,
                       ignore_mode: bool = True) -> WorkflowPipeline:
    path = _workflow_path(settings, token)
    return WorkflowPipeline.from_workflow(path, root_id, schemas, ignore_mode=ignore_mode)


def cmd_probe(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    client, schemas, models, pipeline, root, name = _backend(settings, args.backend)
    url = settings.qwen_url if name == "qwen" else settings.comfy_url
    project = godot.find_project(args.godot_project or None) if args.godot_project else godot.find_project()
    print(f"backend    : {name}  {url}")
    print(f"root       : {root}")
    print(f"image model: {models.unet}")
    print(f"text enc.  : {models.clip} ({models.clip_type})")
    print(f"vae        : {models.vae}")
    print(f"sampler    : {models.sampler}/{models.scheduler} {models.steps} steps cfg {models.cfg}")
    for note in models.notes:
        print(f"note       : {note}")
    other = "krea" if name == "qwen" else "qwen"
    other_url = settings.comfy_url if other == "krea" else settings.qwen_url
    try:
        with urllib.request.urlopen(other_url.rstrip("/") + "/system_stats", timeout=2):
            other_status = "online"
    except Exception:
        other_status = "offline"
    print(f"other      : {other} {other_url} ({other_status})")
    if project:
        print(f"godot      : {project} (found)")
    else:
        print("godot      : no project.godot found (portable export to out/)")
    return 0


def cmd_discover(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    client, schemas, models, _pipeline, root, name = _backend(settings, args.backend)
    url = settings.qwen_url if name == "qwen" else settings.comfy_url
    workflows = survey_workflows(Path(root) / "user" / "default" / "workflows", schemas)
    payload = {
        "comfyui": {"backend": name, "root": str(root), "url": url, "classes": len(schemas)},
        "models": models.to_dict(),
        "workflows": workflows,
    }
    target = Path(settings.out_dir) / "workflow_index.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    runnable = [w for w in workflows if w.get("runnable")]
    print(f"workflows  : {len(workflows)} scanned, {len(runnable)} runnable as-is")
    for entry in workflows:
        missing = entry.get("missing_node_classes") or []
        flag = "OK " if entry.get("runnable") else "gap"
        detail = f" missing nodes: {missing[:3]}" if missing else ""
        print(f"  [{flag}] {entry['file']}{detail}")
    print(f"index      : {target}")
    return 0


def cmd_gen(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    client, schemas, models, pipeline, root, name = _backend(settings, args.backend)
    pack = args.pack or "game_assets"
    asset_id = args.name or assets.slug(args.prompt.split("，")[0][:24])
    spec = {
        "pack": pack,
        "style": args.style,
        "style_bible": args.style_bible or "",
        "seed": args.seed,
        "assets": [{
            "id": asset_id,
            "type": args.type,
            "prompt": args.prompt,
            "style": args.style,
            "background": args.background,
            "negative": args.negative or "",
            "size": [int(x) for x in args.size.lower().split("x")],
            "pixel_size": args.pixel,
            "palette": args.palette,
            "pixel_scale": args.scale,
            "out_size": [int(x) for x in args.out_size.lower().split("x")] if args.out_size else None,
            "tags": args.tag,
        }],
    }
    project = Path(args.godot_project) if args.godot_project else None
    result = assets.run_pack(spec, settings, client, pipeline, log=log, force=True,
                             godot_project=project)
    print(json.dumps(result.to_dict(), indent=2, ensure_ascii=False))
    return 0 if result.records else 2


def cmd_pack(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    spec = assets.load_spec(args.spec)
    client, _schemas, models, pipeline, _root, name = _backend(settings, args.backend)
    edit_pipeline = QwenEditPipeline(models) if name == "qwen" else None
    project = Path(args.godot_project) if args.godot_project else None
    result = assets.run_pack(spec, settings, client, pipeline, log=log, force=args.force,
                             godot_project=project, assets_filter=args.only or None,
                             edit_pipeline=edit_pipeline)
    print(f"\npack: {result.pack} | assets: {len(result.records)} | {result.elapsed_s}s")
    for record in result.records:
        print(f"  {record.id:<24} {record.type:<10} {record.size[0]}x{record.size[1]}")
    print(f"export: {result.export.get('dest', Path(settings.out_dir) / result.pack)}")
    return 0


def cmd_post(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    source = Path(args.image)
    image = post.open_rgba(source)
    if args.background and args.background != "none":
        image = post.key_background(image, args.background, settings.key_tolerance, settings.despill)
        image = post.trim(image, settings.trim_padding)
    if args.pixel:
        image = post.pixelate(image, args.pixel, palette=args.palette)
        image = post.upscale_nearest(image, args.scale)
    target = Path(args.out)
    post.save_png(image, target)
    print(f"saved {target} {image.width}x{image.height}")
    return 0


def cmd_turnaround(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    root, _stats = ensure_server(settings, log)
    client = make_client(settings)
    schemas = client.object_info()
    pipeline = _workflow_pipeline(settings, schemas, "四视图", 5, ignore_mode=True)
    name = client.upload_image(Path(args.image))
    api = pipeline.materialize(
        prompt=args.prompt or None, image=name, seed=args.seed or random.randint(1, 2**31 - 1),
        save_prefix="forge/turnaround",
    )
    prompt_id = client.submit(api)
    entry = client.wait(prompt_id, timeout_s=settings.timeout_s, interval=settings.poll_interval_s)
    error = client_module(settings).ComfyClient.error_of(entry)
    if error:
        print(f"turnaround failed: {error}", file=sys.stderr)
        return 2
    dest = Path(args.out)
    dest.parent.mkdir(parents=True, exist_ok=True)
    outputs = entry.get("outputs") or {}
    for node_out in outputs.values():
        for value in (node_out or {}).values():
            if isinstance(value, list):
                for item in value:
                    if isinstance(item, dict) and item.get("filename"):
                        client.download(item["filename"], item.get("subfolder") or "", "output", dest)
                        print(f"saved {dest}")
                        return 0
    print("no output image", file=sys.stderr)
    return 2


def cmd_upscale(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    _root, _stats = ensure_server(settings, log)
    client = make_client(settings)
    schemas = client.object_info()
    pipeline = _workflow_pipeline(settings, schemas, "SeedVR2", 22, ignore_mode=False)
    name = client.upload_image(Path(args.image))
    api = pipeline.materialize(image=name, seed=args.seed or random.randint(1, 2**31 - 1),
                               resolution=args.resolution, save_prefix="forge/upscale")
    prompt_id = client.submit(api)
    entry = client.wait(prompt_id, timeout_s=settings.timeout_s, interval=settings.poll_interval_s)
    error = client_module(settings).ComfyClient.error_of(entry)
    if error:
        print(f"upscale failed: {error}", file=sys.stderr)
        return 2
    dest = Path(args.out)
    dest.parent.mkdir(parents=True, exist_ok=True)
    for node_out in (entry.get("outputs") or {}).values():
        for value in (node_out or {}).values():
            if isinstance(value, list):
                for item in value:
                    if isinstance(item, dict) and item.get("filename"):
                        client.download(item["filename"], item.get("subfolder") or "", "output", dest)
                        print(f"saved {dest}")
                        return 0
    return 2


def _edit_asset(settings: Settings, client, edit_pipeline, ref_path: Path, prompt: str,
                name: str, pack: str, args: argparse.Namespace, seed: int):
    raw_dir = Path(settings.out_dir) / "_raw" / pack
    work_dir = Path(settings.out_dir) / pack
    raw_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    raw_path = raw_dir / f"{name}.png"
    ref_name = client.upload_image(ref_path)
    size = None
    if getattr(args, "reframe", ""):
        try:
            size = tuple(int(v) for v in args.reframe.lower().split("x"))
        except Exception:
            raise ForgeError(f"--reframe must look like 1280x720, got {args.reframe!r}")
    negative = args.negative or settings.negative
    log(f"[edit] {name} from {ref_path.name} seed={seed}" + (f" reframe={size}" if size else ""))
    result = assets.generate_edit(
        client, edit_pipeline, ref_name, prompt, negative, seed, raw_path,
        steps=args.steps, megapixels=args.megapixels, size=size,
        poll_interval=settings.poll_interval_s, timeout_s=settings.timeout_s,
    )
    image = post.open_rgba(raw_path)
    background = args.background
    if background in ("auto", ""):
        background = "none"
    if background != "none":
        image = post.key_background(image, background, settings.key_tolerance, settings.despill)
    if settings.trim:
        image = post.trim(image, settings.trim_padding)
    if args.pixel:
        image = post.pixelate(image, args.pixel, palette=args.palette)
        image = post.upscale_nearest(image, args.scale)
    elif args.out_size:
        image = post.fit_canvas(image, tuple(int(v) for v in args.out_size.lower().split("x")))
    elif args.type in ("icon", "item", "ui", "vfx"):
        side = max(image.width, image.height)
        image = post.fit_canvas(image, (side, side))
    out_path = work_dir / f"{name}.png"
    post.save_png(image, out_path)
    log(f"[ok] {name} {image.width}x{image.height} in {result['elapsed_s']}s")
    record = godot.ExportRecord(
        id=name,
        type=args.type,
        file=out_path.name,
        size=image.size,
        pivot=tuple(prompts.TYPE_PRESETS.get(args.type, {}).get("pivot", (0.5, 0.5))),
        tags=list(args.tag or []),
        prompt=prompt,
        negative=negative,
        seed=seed,
        model="Qwen-Image 2.1 (edit)",
        workflow="qwen-image-2.1-edit",
        notes=f"edit_from: {ref_path}",
        extra={"generation_seconds": result["elapsed_s"]},
    )
    return record, out_path


def _export_edits(settings: Settings, pack: str, records, files, args: argparse.Namespace):
    project = Path(args.godot_project) if getattr(args, "godot_project", None) else None
    export = godot.export_pack(
        pack, records, files, Path(settings.out_dir), godot_project=project,
        asset_dir=settings.godot_asset_dir, nearest_filter=settings.nearest_filter, style="edit",
    )
    if getattr(args, "out", None) and records:
        target = Path(args.out)
        target.parent.mkdir(parents=True, exist_ok=True)
        import shutil

        shutil.copy2(files[records[0].id], target)
        log(f"[copy] {target}")
    print(json.dumps({"pack": pack, "assets": [r.to_dict() for r in records],
                      "export": export}, indent=2, ensure_ascii=False))
    return 0


def cmd_edit(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    client, _schemas, models, _pipeline, _root, name = _backend(settings, args.backend)
    if name != "qwen":
        raise ForgeError("edit requires the Qwen backend (omit --backend or use --backend qwen)")
    ref_path = Path(args.image).expanduser()
    if not ref_path.is_file():
        raise ForgeError(f"reference image not found: {ref_path}")
    pack = args.pack or "edits"
    asset_id = args.name or assets.slug(args.prompt.split("，")[0][:24])
    seed = args.seed if args.seed is not None else random.randint(1, 2**31 - 1)
    record, path = _edit_asset(settings, client, QwenEditPipeline(models), ref_path,
                               args.prompt, asset_id, pack, args, seed)
    return _export_edits(settings, pack, [record], {record.id: path}, args)


def cmd_variation(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    client, _schemas, models, _pipeline, _root, name = _backend(settings, args.backend)
    if name != "qwen":
        raise ForgeError("variation requires the Qwen backend")
    ref_path = Path(args.image).expanduser()
    if not ref_path.is_file():
        raise ForgeError(f"reference image not found: {ref_path}")
    variants = [item.strip() for item in args.variants.split(",") if item.strip()]
    if not variants:
        raise ForgeError("--variants is empty")
    if "{variant}" not in args.prompt_template:
        raise ForgeError("--prompt-template must contain {variant}")
    pack = args.pack or "variants"
    base_name = args.name or "variant"
    pipeline = QwenEditPipeline(models)
    records = []
    files = {}
    for index, variant in enumerate(variants):
        prompt = args.prompt_template.replace("{variant}", variant)
        asset_id = assets.slug(f"{base_name}_{variant}")
        seed = (args.seed + index) if args.seed is not None else random.randint(1, 2**31 - 1)
        record, path = _edit_asset(settings, client, pipeline, ref_path, prompt, asset_id,
                                   pack, args, seed)
        records.append(record)
        files[record.id] = path
    return _export_edits(settings, pack, records, files, args)


def cmd_scene_slice(args: argparse.Namespace) -> int:
    result = pixel_scene.slice_foreground(
        fg_path=args.fg,
        out_dir=args.out_dir,
        ground_path=args.ground or None,
        background=args.background,
        key_tolerance=args.tolerance,
        despill=args.despill,
        min_area=args.min_area,
        merge_gap=args.merge_gap,
        foot_ratio=args.foot_ratio,
    )
    print(json.dumps({
        "prop_count": result["prop_count"],
        "size": result["size"],
        "qa_overlay": result["qa_overlay"],
        "manifest": str((Path(args.out_dir) / "scene_manifest.json").resolve()),
    }, indent=2, ensure_ascii=False))
    return 0


def cmd_scene_tile_prep(args: argparse.Namespace) -> int:
    result = pixel_scene.prepare_overlap_tile(
        base_path=args.base,
        direction=args.direction,
        overlap_ratio=args.overlap,
        out_dir=args.out_dir,
    )
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


def cmd_scene_tile_stitch(args: argparse.Namespace) -> int:
    result = pixel_scene.stitch_overlap_tile(
        base_path=args.base,
        expanded_path=args.expanded,
        direction=args.direction,
        overlap_ratio=args.overlap,
        out_path=args.out,
    )
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


def cmd_scene_to_godot(args: argparse.Namespace) -> int:
    result = pixel_scene.export_godot_ysort_scene(
        manifest_path=args.manifest,
        godot_project=args.godot_project,
        scene_name=args.scene_name,
        player_sprite_frames=args.player_frames or None,
        player_offset_y=args.player_offset_y,
    )
    if args.qa_out:
        qa_path = pixel_scene.render_ysort_walkthrough_qa(
            manifest_path=args.manifest,
            sprite_path=args.qa_sprite or None,
            out_path=args.qa_out,
        )
        result["qa_walkthrough"] = str(qa_path.resolve())
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


def cmd_char_sheet(args: argparse.Namespace) -> int:
    tier_map: dict[str, Path] = {}
    for item in args.tier:
        if "=" not in item:
            raise ForgeError(f"--tier must be KEY=PATH, got {item!r}")
        key, path = item.split("=", 1)
        tier_map[key.strip()] = Path(path.strip())
    out = pixel_char.build_proportion_sheet(tier_map, args.out, display_h=args.display_h)
    print(json.dumps({"out": str(out.resolve()), "tiers": list(tier_map.keys())}, indent=2, ensure_ascii=False))
    return 0


def cmd_char_pad(args: argparse.Namespace) -> int:
    preset = pixel_char.PROPORTION_PRESETS.get(args.tier) if args.tier else None
    char_wh = pixel_char.parse_wh(args.char_size) if args.char_size else (
        preset["char_size"] if preset else (96, 128)
    )
    canvas_wh = pixel_char.parse_wh(args.canvas) if args.canvas else (
        preset["canvas_size"] if preset else (160, 160)
    )
    foot_margin = args.foot_margin if args.foot_margin is not None else (
        preset["foot_margin"] if preset else 16
    )
    res = pixel_char.pad_to_anim_canvas(
        sprite_path=args.image,
        char_size=char_wh,
        canvas_size=canvas_wh,
        foot_margin=foot_margin,
        bg_color=args.bg,
        key_bg=args.key_bg,
        video_scale=args.video_scale,
        out_logical=args.out_logical,
        out_video_first_frame=args.out_video or None,
    )
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0


def cmd_char_sample(args: argparse.Namespace) -> int:
    canvas_wh = pixel_char.parse_wh(args.canvas)
    res = pixel_char.sample_pixel_animation(
        video_or_dir=args.input,
        out_dir=args.out_dir,
        target_frames=args.frames,
        canvas_size=canvas_wh,
        foot_margin=args.foot_margin,
        bg_color=args.bg,
        palette=args.palette,
        upscale=args.upscale,
        fps=args.fps,
        strategy=args.strategy,
        godot_project=args.godot_project or None,
        sprite_id=args.id,
    )
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0


def cmd_gm_workflow(args: argparse.Namespace) -> int:
    settings = Settings.load(args.config)
    _client, _schemas, models, _pipeline, _root, name = _backend(settings, args.backend)
    if name == "qwen":
        workflow = qwen_tool_workflow_json(models)
        url = settings.qwen_url
        filename = "game_material_qwen_workflow.json"
    else:
        workflow = tool_workflow_json(
            prompt="{{prompt}}",
            negative="{{negative_prompt}}",
            width="{{width}}",
            height="{{height}}",
            seed="{{seed}}",
            steps=models.steps,
        )
        workflow["1"]["inputs"]["unet_name"] = models.unet
        workflow["2"]["inputs"]["clip_name"] = models.clip
        workflow["3"]["inputs"]["vae_name"] = models.vae
        url = settings.comfy_url
        filename = "game_material_comfy_workflow.json"
    target = Path(settings.out_dir) / filename
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(workflow, indent=2, ensure_ascii=False), encoding="utf-8")
    payload = {
        "imageProvider": "custom",
        "customProtocol": "comfyui",
        "customBaseUrl": url,
        "customWorkflow": json.dumps(workflow, ensure_ascii=False),
        "customSize": f"{settings.width}x{settings.height}",
        "customSteps": models.steps,
        "customCfgScale": models.cfg,
        "customSampler": models.sampler,
        "customNegativePrompt": settings.negative,
        "customTimeoutMs": settings.timeout_s * 1000,
    }
    payload_path = Path(settings.out_dir) / "game_material_save_config.json"
    payload_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"backend    : {name} {url}")
    print(f"workflow   : {target}")
    print(f"saveConfig : {payload_path}")
    print("call game_material({action:'call', method:'saveConfig', payload:<payload>}) and then testCustomImage().")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="forge", description="Local ComfyUI game-asset forge for Godot")
    parser.add_argument("--version", action="version", version=f"forge {__version__}")
    parser.add_argument("--config", default=None)
    parser.add_argument("--backend", choices=("qwen", "krea"), default=None,
                        help="image backend: qwen (ComfyUI-Image, default) or krea (portable G313)")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("probe", help="show ComfyUI/model/Godot status")
    p.add_argument("--godot-project")
    p.set_defaults(func=cmd_probe)

    p = sub.add_parser("discover", help="scan installed image workflows")
    p.set_defaults(func=cmd_discover)

    p = sub.add_parser("gen", help="generate one asset")
    p.add_argument("--prompt", required=True)
    p.add_argument("--type", default="icon", choices=sorted(prompts.TYPE_PRESETS))
    p.add_argument("--style", default="handpainted", choices=sorted(prompts.STYLE_PRESETS))
    p.add_argument("--size", default="768x768")
    p.add_argument("--background", default="auto")
    p.add_argument("--negative", default="")
    p.add_argument("--pixel", type=int, default=0, help="logical pixel size (0 = off)")
    p.add_argument("--palette", type=int, default=0, help="quantize to N colours")
    p.add_argument("--scale", type=int, default=4, help="nearest upscale after pixelation")
    p.add_argument("--out-size", default="")
    p.add_argument("--name", default="")
    p.add_argument("--pack", default="game_assets")
    p.add_argument("--tag", action="append", default=[])
    p.add_argument("--style-bible", default="")
    p.add_argument("--seed", type=int, default=None)
    p.add_argument("--godot-project", default=None)
    p.set_defaults(func=cmd_gen)

    p = sub.add_parser("pack", help="generate a whole pack from a JSON spec")
    p.add_argument("--spec", required=True)
    p.add_argument("--force", action="store_true")
    p.add_argument("--only", action="append", default=[], help="only these asset ids")
    p.add_argument("--godot-project", default=None)
    p.set_defaults(func=cmd_pack)

    p = sub.add_parser("edit", help="edit/recolor/outfit/reframe a reference image (Qwen 2.1)")
    p.add_argument("--image", required=True, help="reference image")
    p.add_argument("--prompt", required=True, help="edit instruction")
    p.add_argument("--name", default="")
    p.add_argument("--pack", default="edits")
    p.add_argument("--type", default="icon", choices=sorted(prompts.TYPE_PRESETS))
    p.add_argument("--background", default="none", help="none|green|magenta|white|black")
    p.add_argument("--negative", default="")
    p.add_argument("--pixel", type=int, default=0)
    p.add_argument("--palette", type=int, default=0)
    p.add_argument("--scale", type=int, default=4)
    p.add_argument("--out-size", default="")
    p.add_argument("--reframe", default="", help="output canvas WxH, e.g. 1280x720 (reframe/expand)")
    p.add_argument("--megapixels", type=float, default=1.0)
    p.add_argument("--steps", type=int, default=None)
    p.add_argument("--seed", type=int, default=None)
    p.add_argument("--out", default="", help="also copy the processed image here")
    p.add_argument("--tag", action="append", default=[])
    p.add_argument("--godot-project", default=None)
    p.set_defaults(func=cmd_edit)

    p = sub.add_parser("variation", help="generate several variants from one reference image")
    p.add_argument("--image", required=True)
    p.add_argument("--prompt-template", required=True, help="must contain {variant}")
    p.add_argument("--variants", required=True, help="comma separated, e.g. 红,蓝,紫")
    p.add_argument("--name", default="variant")
    p.add_argument("--pack", default="variants")
    p.add_argument("--type", default="icon", choices=sorted(prompts.TYPE_PRESETS))
    p.add_argument("--background", default="none")
    p.add_argument("--negative", default="")
    p.add_argument("--pixel", type=int, default=0)
    p.add_argument("--palette", type=int, default=0)
    p.add_argument("--scale", type=int, default=4)
    p.add_argument("--out-size", default="")
    p.add_argument("--reframe", default="")
    p.add_argument("--megapixels", type=float, default=1.0)
    p.add_argument("--steps", type=int, default=None)
    p.add_argument("--seed", type=int, default=None)
    p.add_argument("--out", default="")
    p.add_argument("--tag", action="append", default=[])
    p.add_argument("--godot-project", default=None)
    p.set_defaults(func=cmd_variation)

    p = sub.add_parser("post", help="re-process an existing PNG without ComfyUI")
    p.add_argument("--image", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--background", default="green")
    p.add_argument("--pixel", type=int, default=0)
    p.add_argument("--palette", type=int, default=0)
    p.add_argument("--scale", type=int, default=1)
    p.set_defaults(func=cmd_post)

    p = sub.add_parser("turnaround", help="character sheet via the installed Krea2 four-view workflow")
    p.add_argument("--image", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--prompt", default="")
    p.add_argument("--seed", type=int, default=None)
    p.set_defaults(func=cmd_turnaround)

    p = sub.add_parser("upscale", help="SeedVR2 upscale via the installed workflow")
    p.add_argument("--image", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--resolution", type=int, default=1536)
    p.add_argument("--seed", type=int, default=None)
    p.set_defaults(func=cmd_upscale)

    p = sub.add_parser("gm-workflow", help="emit a ComfyUI workflow for game_material's image backend")
    p.set_defaults(func=cmd_gm_workflow)

    p = sub.add_parser("scene-slice", help="slice foreground pixel props by contour and compute Y-Sort pivots/collision")
    p.add_argument("--fg", required=True, help="foreground layer image")
    p.add_argument("--ground", default="", help="optional ground layer image for QA overlay")
    p.add_argument("--out-dir", required=True, help="output directory for props/ and scene_manifest.json")
    p.add_argument("--background", default="none", help="none|magenta|green|blue|white|black")
    p.add_argument("--tolerance", type=int, default=46)
    p.add_argument("--despill", type=float, default=0.55)
    p.add_argument("--min-area", type=int, default=64)
    p.add_argument("--merge-gap", type=int, default=2)
    p.add_argument("--foot-ratio", type=float, default=0.30)
    p.set_defaults(func=cmd_scene_slice)

    p = sub.add_parser("scene-tile-prep", help="create a 30%%-overlap continuation template and mask")
    p.add_argument("--base", required=True, help="base scene image")
    p.add_argument("--direction", required=True, choices=("right", "left", "down", "up"))
    p.add_argument("--overlap", type=float, default=0.30)
    p.add_argument("--out-dir", required=True)
    p.set_defaults(func=cmd_scene_tile_prep)

    p = sub.add_parser("scene-tile-stitch", help="stitch an expanded overlap tile back onto the base scene")
    p.add_argument("--base", required=True)
    p.add_argument("--expanded", required=True)
    p.add_argument("--direction", required=True, choices=("right", "left", "down", "up"))
    p.add_argument("--overlap", type=float, default=0.30)
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_scene_tile_stitch)

    p = sub.add_parser("scene-to-godot", help="export sliced pixel scene to Godot 4 Y-Sort + StaticBody2D project")
    p.add_argument("--manifest", required=True, help="path to scene_manifest.json")
    p.add_argument("--godot-project", required=True, help="target Godot 4 project directory")
    p.add_argument("--scene-name", default="pixel_town")
    p.add_argument("--player-frames", default="", help="optional res://...tres SpriteFrames path")
    p.add_argument("--player-offset-y", type=float, default=-64.0)
    p.add_argument("--qa-out", default="", help="optional output PNG for Y-Sort walkthrough QA")
    p.add_argument("--qa-sprite", default="", help="optional hero sprite PNG for Y-Sort walkthrough QA")
    p.set_defaults(func=cmd_scene_to_godot)

    p = sub.add_parser("char-sheet", help="build a uniform-height pixel proportion comparison card")
    p.add_argument("--tier", action="append", required=True, help="KEY=PATH e.g. 32x48=a.png")
    p.add_argument("--out", required=True)
    p.add_argument("--display-h", type=int, default=256)
    p.set_defaults(func=cmd_char_sheet)

    p = sub.add_parser("char-pad", help="snap character sprite and pad onto fixed-pivot animation canvas")
    p.add_argument("--image", required=True)
    p.add_argument("--tier", default="", choices=("", *pixel_char.PROPORTION_PRESETS.keys()))
    p.add_argument("--char-size", default="", help="override WxH")
    p.add_argument("--canvas", default="", help="override canvas WxH")
    p.add_argument("--foot-margin", type=int, default=None)
    p.add_argument("--key-bg", default="auto", help="auto|none|green|magenta|blue|white|black")
    p.add_argument("--bg", default="green", help="chroma backdrop for video first frame")
    p.add_argument("--video-scale", type=int, default=4)
    p.add_argument("--out-logical", required=True)
    p.add_argument("--out-video", default="")
    p.set_defaults(func=cmd_char_pad)

    p = sub.add_parser("char-sample", help="sample video/frames preserving ends, key bg, and export SpriteFrames")
    p.add_argument("--input", required=True, help="MP4 video or folder of frames")
    p.add_argument("--out-dir", required=True)
    p.add_argument("--frames", type=int, default=12)
    p.add_argument("--canvas", default="160x160")
    p.add_argument("--foot-margin", type=int, default=16)
    p.add_argument("--bg", default="auto")
    p.add_argument("--palette", type=int, default=40)
    p.add_argument("--upscale", type=int, default=1)
    p.add_argument("--fps", type=float, default=6.0)
    p.add_argument("--strategy", default="preserve_ends", choices=("preserve_ends",))
    p.add_argument("--godot-project", default="")
    p.add_argument("--id", default="hero_action")
    p.set_defaults(func=cmd_char_sample)
    return parser


def main(argv: list[str] | None = None) -> int:
    _setup_stdout()
    args = build_parser().parse_args(argv)
    try:
        return int(args.func(args) or 0)
    except (ForgeError, assets.AssetError, ValueError, FileNotFoundError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 3
    except KeyboardInterrupt:
        print("interrupted", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
