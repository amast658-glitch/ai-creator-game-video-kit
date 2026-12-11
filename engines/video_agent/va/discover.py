"""Start-up resource discovery (doc §2).

Produces ``resource_index.json``: every workflow, its capability categories,
the chosen pipeline per category (with parameter summary), and the model tree.
Subsequent calls read this index instead of rescanning.
"""
from __future__ import annotations

import json
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from . import __version__
from .client import ComfyClient, ComfyError
from .config import Settings
from .env import discover_comfy_root, discover_ffmpeg, server_alive
from .graph import (
    CapabilityError,
    VideoPipeline,
    build_reverse_template,
    build_video_template,
    classify_workflow,
    find_prompt_reverse,
    load_graph,
)

Log = Callable[[str], None]
MODEL_DIRS = ["checkpoints", "loras", "diffusion_models", "vae", "clip", "text_encoders", "LLM", "unet"]
CATEGORIES = ["i2v", "flf2v", "r2v", "t2v", "prompt_reverse", "concat"]


def _say(log: Log | None, message: str) -> None:
    if log:
        log(message)


def _extra_model_dirs(root: Path):
    """Yield (category, directory) from ComfyUI's extra_model_paths.yaml.

    The one-server setup shares the G313 model tree through this file.  The
    discovery scanner must see those files too, otherwise it reports every video
    model as missing even though the server can load them.
    """
    yaml_path = root / "extra_model_paths.yaml"
    if not yaml_path.is_file():
        return
    base: Path | None = None
    try:
        lines = yaml_path.read_text(encoding="utf-8").splitlines()
    except Exception:
        return
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("base_path:"):
            value = line.split(":", 1)[1].strip().strip("'\"")
            if value:
                candidate = Path(value)
                base = candidate if candidate.is_absolute() else (root / candidate)
            continue
        if base is None or ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip()
        value = value.strip().strip("'\"")
        if key in MODEL_DIRS and value:
            yield key, base / value


def list_models(root: Path) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {}
    for folder in MODEL_DIRS:
        base = root / "models" / folder
        if not base.is_dir():
            continue
        files = []
        for path in base.rglob("*"):
            if path.is_file() and path.suffix.lower() in (".safetensors", ".gguf", ".ckpt", ".pt", ".pth", ".bin", ".sft"):
                files.append(path.relative_to(base).as_posix())
        if files:
            result[folder] = sorted(files)

    for folder, base in _extra_model_dirs(root):
        if not base.is_dir():
            continue
        files = set(result.get(folder, []))
        for path in base.rglob("*"):
            if path.is_file() and path.suffix.lower() in (".safetensors", ".gguf", ".ckpt", ".pt", ".pth", ".bin", ".sft"):
                files.add(path.relative_to(base).as_posix())
        if files:
            result[folder] = sorted(files)
    return result


class ModelIndex:
    """Case-insensitive basename index over the ComfyUI model tree."""

    def __init__(self, models: dict[str, list[str]]):
        self.models = models
        self.basenames: dict[str, list[str]] = {}
        for folder, files in models.items():
            for rel in files:
                base = Path(rel).name.lower()
                self.basenames.setdefault(base, []).append(f"{folder}/{rel}")

    def exists(self, wanted: str) -> bool:
        if not wanted:
            return True
        wanted = wanted.replace("\\", "/")
        base = Path(wanted).name.lower()
        if base in self.basenames:
            return True
        # loader values may be given relative to their own directory
        for folder, files in self.models.items():
            for rel in files:
                if rel.lower().endswith(wanted.lower()):
                    return True
        return False


def _pipeline_summary(graph: dict[str, Any], pipeline: VideoPipeline, schemas: dict[str, Any]) -> dict[str, Any]:
    summary: dict[str, Any] = {
        "workflow": pipeline.workflow.name,
        "workflow_path": str(pipeline.workflow),
        "category": pipeline.category,
        "root_id": pipeline.root_id,
        "video_node_id": pipeline.video_id,
        "video_type": pipeline.video_type,
        "active": pipeline.active,
        "inputs": {
            "first_frame": pipeline.has_first,
            "last_frame": pipeline.has_last,
            "ref_images": pipeline.ref_slots,
        },
        "models": {},
        "sampling": {},
        "output": {},
        "missing_models": [],
    }
    try:
        template = build_video_template(graph, pipeline, schemas)
    except CapabilityError as exc:
        summary["error"] = str(exc)
        return summary
    api = template.prompt

    def first(class_type: str) -> dict[str, Any] | None:
        for entry in api.values():
            if entry.get("class_type") == class_type:
                return entry
        return None

    for entry in api.values():
        ctype = entry.get("class_type")
        inputs = entry.get("inputs", {})
        if ctype in ("UNETLoader", "UnetLoaderGGUF"):
            summary["models"]["unet"] = inputs.get("unet_name")
        elif ctype in ("CLIPLoader", "CLIPLoaderGGUF"):
            summary["models"]["clip"] = inputs.get("clip_name")
        elif ctype == "VAELoader":
            name = inputs.get("vae_name")
            summary["models"].setdefault("vae", [])
            if name not in summary["models"]["vae"]:
                summary["models"]["vae"].append(name)
        elif ctype == "LoraLoaderModelOnly":
            summary["models"].setdefault("lora", []).append(
                {"name": inputs.get("lora_name"), "strength": inputs.get("strength_model")}
            )
    sampler = first("KSamplerSelect") or {}
    scheduler = first("BasicScheduler") or {}
    summary["sampling"] = {
        "sampler": sampler.get("inputs", {}).get("sampler_name"),
        "scheduler": scheduler.get("inputs", {}).get("scheduler"),
        "steps": scheduler.get("inputs", {}).get("steps"),
        "denoise": scheduler.get("inputs", {}).get("denoise"),
    }
    create = first("CreateVideo") or {}
    save = first("SaveVideo") or {}
    summary["output"] = {
        "fps": create.get("inputs", {}).get("fps"),
        "bit_depth": create.get("inputs", {}).get("bit_depth"),
        "filename_prefix": save.get("inputs", {}).get("filename_prefix"),
        "format": save.get("inputs", {}).get("format"),
        "codec": save.get("inputs", {}).get("codec"),
    }
    selector = first("ResolutionSelector") or {}
    summary["resolution"] = {
        "aspect_ratio": selector.get("inputs", {}).get("aspect_ratio"),
        "megapixels": selector.get("inputs", {}).get("megapixels"),
        "multiple": selector.get("inputs", {}).get("multiple"),
    }
    summary["inputs"]["image_slots"] = sorted(template.image_nodes)
    summary["inputs"]["ref_slots"] = template.ref_slots
    return summary


def run_discovery(settings: Settings, client: ComfyClient | None = None, log: Log | None = None,
                  write: bool = True) -> dict[str, Any]:
    started = time.time()
    log = log or (lambda _m: None)
    root = discover_comfy_root(settings, log)
    if root is None:
        raise CapabilityError("ComfyUI installation directory not found (set COMFYUI_ROOT)")
    workflows_dir = root / "user" / "default" / "workflows"
    if not workflows_dir.is_dir():
        raise CapabilityError(f"workflow directory not found: {workflows_dir}")

    stats = server_alive(settings.comfy_url)
    schemas: dict[str, Any] = {}
    server_info: dict[str, Any] = {"url": settings.comfy_url, "online": bool(stats)}
    if stats:
        server_info.update({
            "version": (stats.get("system") or {}).get("comfyui_version"),
            "python": (stats.get("system") or {}).get("python_version"),
            "device": ((stats.get("devices") or [{}])[0]).get("name"),
            "vram_total_mb": round(((stats.get("devices") or [{}])[0]).get("vram_total") or 0) // (1024 * 1024),
            "argv": (stats.get("system") or {}).get("argv"),
        })
        client = client or ComfyClient(settings.comfy_url, log=log)
        try:
            schemas = client.object_info()
            server_info["node_classes"] = len(schemas)
        except ComfyError as exc:
            server_info["object_info_error"] = str(exc)
    else:
        _say(log, "ComfyUI server is offline; classification will not validate node classes")

    models = list_models(root)
    model_index = ModelIndex(models)
    ffmpeg = discover_ffmpeg(settings, root)

    workflow_files = sorted(p for p in workflows_dir.rglob("*.json") if p.is_file())
    workflows: list[dict[str, Any]] = []
    capability_candidates: dict[str, list[dict[str, Any]]] = {key: [] for key in CATEGORIES}

    for path in workflow_files:
        try:
            info = classify_workflow(path)
        except Exception as exc:
            workflows.append({"file": path.name, "path": str(path), "error": str(exc), "categories": []})
            continue
        graph = load_graph(path)
        entry: dict[str, Any] = {
            "file": path.name,
            "path": str(path),
            "rel_path": path.relative_to(workflows_dir).as_posix(),
            "node_count": info.node_count,
            "categories": info.categories,
            "pipelines": [],
        }
        missing: list[str] = []
        for pipeline in info.pipelines:
            summary = _pipeline_summary(graph, pipeline, schemas)
            # model availability
            pipeline_missing = []
            for value in _iter_model_values(summary.get("models", {})):
                if value and not model_index.exists(value):
                    pipeline_missing.append(value)
            summary["missing_models"] = pipeline_missing
            missing.extend(pipeline_missing)
            score = 0.0
            score += 100 if pipeline.active else 0
            score += 30 if not pipeline_missing else -40 * len(pipeline_missing)
            score += 10 if summary.get("sampling", {}).get("steps") else 0
            summary["score"] = score
            entry["pipelines"].append(summary)
            if not summary.get("error"):
                capability_candidates[pipeline.category].append(summary)
        entry["missing_models"] = sorted(set(missing))
        if info.has_prompt_reverse:
            entry["prompt_reverse"] = _reverse_summary(graph, path, schemas, model_index)
            if entry["prompt_reverse"].get("ok"):
                capability_candidates["prompt_reverse"].append(entry["prompt_reverse"])
        if info.has_concat:
            merge_bonus = 50 if any(token in path.name.lower() for token in ("merge", "concat", "合并")) else 0
            capability_candidates["concat"].append({
                "workflow": path.name, "workflow_path": str(path), "category": "concat",
                "score": 10 + merge_bonus,
            })
        workflows.append(entry)

    capabilities: dict[str, Any] = {}
    gaps: list[str] = []
    for category, candidates in capability_candidates.items():
        if not candidates:
            gaps.append(f"{category}: no workflow")
            capabilities[category] = None
            continue
        candidates.sort(key=lambda c: (c.get("score", 0), c.get("node_count", 0)), reverse=True)
        best = candidates[0]
        best = dict(best)
        best["alternatives"] = [c.get("workflow") for c in candidates[1:]]
        capabilities[category] = best

    # i2v-only fallback notes
    if capabilities.get("flf2v") is None:
        gaps.append("flf2v: no workflow; scene transitions fall back to i2v/r2v")
    if capabilities.get("r2v") is None:
        gaps.append("r2v: no workflow; strict consistency falls back to i2v + strong prompt")

    index = {
        "schema_version": 1,
        "generator": f"video_agent {__version__}",
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "elapsed_s": round(time.time() - started, 2),
        "comfyui": {**server_info, "root": str(root), "workflows_dir": str(workflows_dir)},
        "tools": {
            "ffmpeg": str(ffmpeg[0]) if ffmpeg else None,
            "ffprobe": str(ffmpeg[1]) if ffmpeg and ffmpeg[1] else None,
        },
        "counts": {
            "workflows": len(workflows),
            "pipelines": sum(len(w.get("pipelines", [])) for w in workflows),
            "models": sum(len(v) for v in models.values()),
        },
        "capabilities": capabilities,
        "gaps": gaps,
        "models": models,
        "workflows": workflows,
    }
    if write:
        target = Path(settings.runs_dir)
        target.mkdir(parents=True, exist_ok=True)
        (target / "resource_index.json").write_text(json.dumps(index, indent=2, ensure_ascii=False), encoding="utf-8")
        _say(log, f"resource index written: {target / 'resource_index.json'} ({index['elapsed_s']}s)")
    return index


def _iter_model_values(models: dict[str, Any]):
    for key, value in models.items():
        if isinstance(value, str):
            yield value
        elif isinstance(value, list):
            for item in value:
                if isinstance(item, str):
                    yield item
                elif isinstance(item, dict):
                    yield item.get("name")


def _reverse_summary(graph: dict[str, Any], path: Path, schemas: dict[str, Any], model_index: ModelIndex) -> dict[str, Any]:
    found = find_prompt_reverse(graph)
    summary: dict[str, Any] = {
        "workflow": path.name,
        "workflow_path": str(path),
        "category": "prompt_reverse",
        "score": 10,
        "ok": False,
    }
    if not found:
        summary["error"] = "no QwenTE_*Infer node with an image input"
        return summary
    infer_id, image_id, model_id = found
    try:
        template = build_reverse_template(graph, path, schemas)
    except CapabilityError as exc:
        summary["error"] = str(exc)
        return summary
    entry = template.prompt.get(str(model_id), {}).get("inputs", {}) if model_id else {}
    summary.update({
        "ok": True,
        "infer_node": str(infer_id),
        "model": entry.get("主模型"),
        "mmproj": entry.get("视觉投影mmproj"),
        "notes": template.notes,
        "missing_models": [v for v in (entry.get("主模型"), entry.get("视觉投影mmproj")) if v and not model_index.exists(v)],
    })
    return summary
