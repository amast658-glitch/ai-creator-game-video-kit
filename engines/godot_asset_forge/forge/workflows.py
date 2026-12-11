"""Image pipelines: model discovery, built-in Krea2 t2i, turnaround and upscale.

Installed workflows are surveyed and reported, but several reference models or
node classes that are not installed (Qwen-Image 2.1 encoder nodes, Z-image /
Flux2 / SDXL checkpoints).  The forge therefore builds a validated minimal graph
from the *installed* Krea2 Turbo models, mirroring the Krea2 workflow's sampler
settings, and uses the installed four-view / SeedVR2 workflows where they are
runnable as-is.
"""
from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .comfy import ForgeError, _load_video_agent
from .config import Settings


@dataclass
class ImageModels:
    unet: str
    clip: str
    clip_type: str
    vae: str
    lora: str | None = None
    lora_strength: float = 1.0
    steps: int = 7
    sampler: str = "euler"
    scheduler: str = "simple"
    cfg: float = 1.0
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)


def discover_models(schemas: dict[str, Any], settings: Settings) -> ImageModels:
    def options(node: str, field_name: str) -> list[str]:
        spec = (schemas.get(node) or {}).get("input", {}).get("required", {}).get(field_name)
        if isinstance(spec, list) and spec and isinstance(spec[0], list):
            return [str(item) for item in spec[0]]
        return []

    unets = options("UNETLoader", "unet_name")
    clips = options("CLIPLoader", "clip_name")
    vaes = options("VAELoader", "vae_name")
    loras = options("LoraLoaderModelOnly", "lora_name")

    def pick(candidates: list[str], needles: list[str]) -> str | None:
        for needle in needles:
            for item in candidates:
                if needle.lower() in item.lower():
                    return item
        return None

    unet = pick(unets, ["Krea2-Kroma-fineTurboBf16And_v10_int8_convrot", "Krea2-Kroma", "krea2_turbo_fp8_scaled", "Krea2-MuseByStable_v30Turbo", "krea2"])
    clip = pick(clips, ["qwen3vl_4b_fp8_scaled", "qwen3vl_4b", "qwen3vl_8b"])
    vae = pick(vaes, ["qwen_image_vae", "qwen_image_2.1_vae"])
    if not (unet and clip and vae):
        raise ForgeError("no usable Krea2 image model set found in /object_info")
    notes = []
    if "MuseByStable" in unet:
        notes.append("using Krea2 v30 Turbo (v15 referenced by the saved workflow is not installed)")
    lora = None
    if settings.extra.get("krea2_lora"):
        wanted = str(settings.extra["krea2_lora"])
        lora = next((item for item in loras if wanted.lower() in item.lower()), None)
        if not lora:
            notes.append(f"configured LoRA {wanted!r} is not installed; continuing without it")
    return ImageModels(
        unet=unet, clip=clip, clip_type="krea2", vae=vae, lora=lora,
        steps=int(settings.steps or 7), sampler=settings.sampler, scheduler=settings.scheduler,
        cfg=float(settings.cfg), notes=notes,
    )


class T2IPipeline:
    """Minimal Krea2 Turbo text-to-image graph (validated on this machine)."""

    def __init__(self, models: ImageModels):
        self.models = models

    def build_api(self, prompt: str, negative: str, width: int, height: int, seed: int,
                  steps: int | None = None, cfg: float | None = None,
                  sampler: str | None = None, scheduler: str | None = None,
                  save_prefix: str = "forge/image") -> dict[str, Any]:
        api: dict[str, Any] = {
            "1": {"class_type": "UNETLoader",
                  "inputs": {"unet_name": self.models.unet, "weight_dtype": "default"}},
            "2": {"class_type": "CLIPLoader",
                  "inputs": {"clip_name": self.models.clip, "type": self.models.clip_type}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": self.models.vae}},
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
            "5": {"class_type": "CLIPTextEncode", "inputs": {"text": negative, "clip": ["2", 0]}},
            "6": {"class_type": "EmptyLatentImage",
                  "inputs": {"width": int(width), "height": int(height), "batch_size": 1}},
            "7": {"class_type": "KSampler",
                  "inputs": {
                      "model": ["1", 0], "seed": int(seed),
                      "steps": int(steps if steps is not None else self.models.steps),
                      "cfg": float(cfg if cfg is not None else self.models.cfg),
                      "sampler_name": sampler or self.models.sampler,
                      "scheduler": scheduler or self.models.scheduler,
                      "positive": ["4", 0], "negative": ["5", 0],
                      "latent_image": ["6", 0], "denoise": 1.0,
                  }},
            "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
            "9": {"class_type": "SaveImage",
                  "inputs": {"images": ["8", 0], "filename_prefix": save_prefix}},
        }
        if self.models.lora:
            api["10"] = {"class_type": "LoraLoaderModelOnly",
                         "inputs": {"model": ["1", 0], "lora_name": self.models.lora,
                                    "strength_model": self.models.lora_strength}}
            api["7"]["inputs"]["model"] = ["10", 0]
        return api


# ---------------------------------------------------------------------------
# Qwen-Image 2.1 (ComfyUI-Image, 0.37.1)
# ---------------------------------------------------------------------------
@dataclass
class QwenModels:
    unet: str
    clip: str
    vae: str
    clip_type: str = "qwen_image"
    lora: str | None = None
    lora_strength: float = 1.0
    steps: int = 8
    sampler: str = "euler"
    scheduler: str = "simple"
    cfg: float = 1.0
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)


def discover_qwen_models(schemas: dict[str, Any], settings: Settings) -> QwenModels:
    def options(node: str, field_name: str) -> list[str]:
        spec = (schemas.get(node) or {}).get("input", {}).get("required", {}).get(field_name)
        if isinstance(spec, list) and spec and isinstance(spec[0], list):
            return [str(item) for item in spec[0]]
        return []

    def pick(candidates: list[str], needles: list[str]) -> str | None:
        for needle in needles:
            for item in candidates:
                if needle.lower() in item.lower():
                    return item
        return None

    unet = pick(options("UNETLoader", "unet_name"), [
        "qwen_image_2.1_int8_convrot", "qwen_image_2.1_bf16", "Qwen21-"])
    clip = pick(options("CLIPLoader", "clip_name"), [
        "qwen3vl_8b_int8_convrot", "qwen3vl_8b", "qwen3vl_4b"])
    vae = pick(options("VAELoader", "vae_name"), [
        "qwen_image_2.1_vae_bf16", "qwen_image_vae"])
    lora = pick(options("LoraLoaderModelOnly", "lora_name"), [
        "Qwen-Image-2.1-LR-8step-lora-r128"])
    if not (unet and clip and vae):
        raise ForgeError("no usable Qwen-Image 2.1 model set found on the Qwen backend")
    notes = []
    if not lora:
        notes.append("8-step LoRA not installed; using 20 steps")
    return QwenModels(unet=unet, clip=clip, vae=vae, lora=lora,
                      steps=8 if lora else 20, notes=notes)


class QwenT2IPipeline:
    """Qwen-Image 2.1 text-to-image through TextEncodeQwenImage21."""

    def __init__(self, models: QwenModels):
        self.models = models

    def build_api(self, prompt: str, negative: str, width: int, height: int, seed: int,
                  steps: int | None = None, cfg: float | None = None,
                  sampler: str | None = None, scheduler: str | None = None,
                  save_prefix: str = "forge/qwen") -> dict[str, Any]:
        api: dict[str, Any] = {
            "1": {"class_type": "UNETLoader",
                  "inputs": {"unet_name": self.models.unet, "weight_dtype": "default"}},
            "2": {"class_type": "LoraLoaderModelOnly",
                  "inputs": {"model": ["1", 0],
                             "lora_name": self.models.lora or "",
                             "strength_model": self.models.lora_strength}},
            "3": {"class_type": "CLIPLoader",
                  "inputs": {"clip_name": self.models.clip, "type": self.models.clip_type}},
            "4": {"class_type": "VAELoader", "inputs": {"vae_name": self.models.vae}},
            "5": {"class_type": "TextEncodeQwenImage21",
                  "inputs": {"clip": ["3", 0], "prompt": prompt, "negative_prompt": negative,
                             "resolution": 1024, "images": {}}},
            "6": {"class_type": "EmptyLatentImage",
                  "inputs": {"width": int(width), "height": int(height), "batch_size": 1}},
            "7": {"class_type": "KSampler",
                  "inputs": {
                      "model": ["2", 0], "seed": int(seed),
                      "steps": int(steps if steps is not None else self.models.steps),
                      "cfg": float(cfg if cfg is not None else self.models.cfg),
                      "sampler_name": sampler or self.models.sampler,
                      "scheduler": scheduler or self.models.scheduler,
                      "positive": ["5", 0], "negative": ["5", 1],
                      "latent_image": ["6", 0], "denoise": 1.0,
                  }},
            "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["4", 0]}},
            "9": {"class_type": "SaveImage",
                  "inputs": {"images": ["8", 0], "filename_prefix": save_prefix}},
        }
        if not self.models.lora:
            api.pop("2", None)
            api["7"]["inputs"]["model"] = ["1", 0]
        return api


class QwenEditPipeline:
    """Qwen-Image 2.1 reference edit / reframe (TextEncodeQwenImage21 latent)."""

    def __init__(self, models: QwenModels):
        self.models = models

    def build_api(self, image: str, prompt: str, negative: str, seed: int,
                  steps: int | None = None, megapixels: float = 1.0,
                  size: tuple[int, int] | None = None,
                  save_prefix: str = "forge/qwen_edit") -> dict[str, Any]:
        api: dict[str, Any] = {
            "1": {"class_type": "UNETLoader",
                  "inputs": {"unet_name": self.models.unet, "weight_dtype": "default"}},
            "2": {"class_type": "LoraLoaderModelOnly",
                  "inputs": {"model": ["1", 0],
                             "lora_name": self.models.lora or "",
                             "strength_model": self.models.lora_strength}},
            "3": {"class_type": "CLIPLoader",
                  "inputs": {"clip_name": self.models.clip, "type": self.models.clip_type}},
            "4": {"class_type": "VAELoader", "inputs": {"vae_name": self.models.vae}},
            "5": {"class_type": "LoadImage", "inputs": {"image": image}},
            "6": {"class_type": "ImageScaleToTotalPixels", "inputs": {
                "image": ["5", 0], "upscale_method": "lanczos",
                "megapixels": float(megapixels), "resolution_steps": 32}},
            "7": {"class_type": "TextEncodeQwenImage21", "inputs": {
                "clip": ["3", 0], "prompt": prompt, "negative_prompt": negative,
                "resolution": 1024, "images.image_1": ["6", 0], "vae": ["4", 0]}},
            "8": {"class_type": "KSampler", "inputs": {
                "model": ["2", 0], "seed": int(seed),
                "steps": int(steps if steps is not None else self.models.steps),
                "cfg": float(self.models.cfg),
                "sampler_name": self.models.sampler, "scheduler": self.models.scheduler,
                "positive": ["7", 0], "negative": ["7", 1],
                "latent_image": ["7", 2], "denoise": 1.0}},
            "9": {"class_type": "VAEDecode", "inputs": {"samples": ["8", 0], "vae": ["4", 0]}},
            "10": {"class_type": "SaveImage",
                   "inputs": {"images": ["9", 0], "filename_prefix": save_prefix}},
        }
        if size:
            api["11"] = {"class_type": "EmptyLatentImage",
                         "inputs": {"width": int(size[0]), "height": int(size[1]), "batch_size": 1}}
            api["8"]["inputs"]["latent_image"] = ["11", 0]
        if not self.models.lora:
            api.pop("2", None)
            api["8"]["inputs"]["model"] = ["1", 0]
        return api


class WorkflowPipeline:
    """A pipeline converted from an installed UI workflow, patched in memory."""

    def __init__(self, workflow: Path, root_id: int, api: dict[str, Any], roles: dict[str, str]):
        self.workflow = workflow
        self.root_id = root_id
        self.api = api
        self.roles = roles

    @classmethod
    def from_workflow(cls, workflow: Path, root_id: int, schemas: dict[str, Any],
                      ignore_mode: bool = True) -> "WorkflowPipeline":
        graph = _load_video_agent(Settings())["graph"]
        ui = graph.UIGraph(graph.load_graph(workflow))
        api = ui.to_api([root_id], schemas, ignore_mode=ignore_mode)
        roles = _detect_roles(api)
        return cls(workflow=workflow, root_id=root_id, api=api, roles=roles)

    def materialize(self, *, prompt: str | None = None, negative: str | None = None,
                    image: str | None = None, width: int | None = None, height: int | None = None,
                    seed: int | None = None, steps: int | None = None,
                    save_prefix: str | None = None, resolution: int | None = None,
                    extra: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
        api = copy.deepcopy(self.api)
        if prompt is not None and "positive" in self.roles:
            api[self.roles["positive"]]["inputs"]["prompt"] = prompt
        if negative is not None and "negative" in self.roles:
            api[self.roles["negative"]]["inputs"]["prompt"] = negative
        if image is not None and "image" in self.roles:
            api[self.roles["image"]]["inputs"]["image"] = image
        if seed is not None and "sampler" in self.roles:
            inputs = api[self.roles["sampler"]]["inputs"]
            if "seed" in inputs:
                inputs["seed"] = int(seed)
            elif "noise_seed" in inputs:
                inputs["noise_seed"] = int(seed)
        if steps is not None and "sampler" in self.roles:
            inputs = api[self.roles["sampler"]]["inputs"]
            if "steps" in inputs:
                inputs["steps"] = int(steps)
        if width is not None and height is not None and "latent" in self.roles:
            api[self.roles["latent"]]["inputs"]["width"] = int(width)
            api[self.roles["latent"]]["inputs"]["height"] = int(height)
        if resolution is not None and "upscaler" in self.roles:
            api[self.roles["upscaler"]]["inputs"]["resolution"] = int(resolution)
        if save_prefix is not None and "save" in self.roles:
            api[self.roles["save"]]["inputs"]["filename_prefix"] = save_prefix
        for node_id, patch in (extra or {}).items():
            if node_id in api:
                api[node_id]["inputs"].update(patch)
        return api


def _detect_roles(api: dict[str, Any]) -> dict[str, str]:
    roles: dict[str, str] = {}
    # SaveImage
    save = next((nid for nid, e in api.items() if e["class_type"] == "SaveImage"), None)
    if save:
        roles["save"] = save
    # sampler / seed / size
    sampler = next((nid for nid, e in api.items()
                    if e["class_type"] in ("KSampler", "KSamplerAdvanced")), None)
    if sampler:
        roles["sampler"] = sampler
        positive = api[sampler]["inputs"].get("positive")
        negative = api[sampler]["inputs"].get("negative")
        if isinstance(positive, list) and str(positive[0]) in api:
            roles["positive"] = str(positive[0])
        if isinstance(negative, list) and str(negative[0]) in api:
            roles["negative"] = str(negative[0])
    latent = next((nid for nid, e in api.items()
                   if e["class_type"] in ("EmptyLatentImage", "EmptySD3LatentImage")), None)
    if latent:
        roles["latent"] = latent
    image = next((nid for nid, e in api.items() if e["class_type"] == "LoadImage"), None)
    if image:
        roles["image"] = image
    upscaler = next((nid for nid, e in api.items()
                     if e["class_type"] == "SeedVR2VideoUpscaler"), None)
    if upscaler:
        roles["upscaler"] = upscaler
    # edit workflows put the prompt on a grounded encoder instead of CLIPTextEncode
    if "positive" not in roles:
        grounded = [nid for nid, e in api.items() if "GroundedEncode" in e["class_type"]]
        if grounded:
            roles["positive"] = grounded[0]
    if "negative" not in roles:
        grounded = [nid for nid, e in api.items() if "GroundedEncode" in e["class_type"]]
        if len(grounded) > 1:
            roles["negative"] = grounded[1]
    return roles


# ---------------------------------------------------------------------------
# workflow survey
# ---------------------------------------------------------------------------
MODEL_INPUT_KEYS = {
    "UNETLoader": ["unet_name"],
    "UnetLoaderGGUF": ["unet_name"],
    "CLIPLoader": ["clip_name"],
    "CLIPLoaderGGUF": ["clip_name"],
    "VAELoader": ["vae_name"],
    "LoraLoaderModelOnly": ["lora_name"],
    "LoraLoader": ["lora_name"],
    "CheckpointLoaderSimple": ["ckpt_name"],
}


def _model_options(schemas: dict[str, Any], node_type: str, input_name: str) -> list[str]:
    spec = (schemas.get(node_type) or {}).get("input", {}).get("required", {}).get(input_name)
    if isinstance(spec, list) and spec and isinstance(spec[0], list):
        return [str(item) for item in spec[0]]
    if isinstance(spec, list) and spec and isinstance(spec[0], str) and spec[0] in ("COMBO",):
        options = (spec[1] or {}).get("options") if len(spec) > 1 and isinstance(spec[1], dict) else None
        return [str(item) for item in options or []]
    return []


def _workflow_models(data: dict[str, Any], schemas: dict[str, Any]) -> tuple[list[str], list[str]]:
    """Return (model references, missing model references) for a UI workflow."""
    refs: list[str] = []
    missing: list[str] = []
    for node in data.get("nodes", []):
        node_type = node.get("type", "")
        keys = MODEL_INPUT_KEYS.get(node_type)
        if not keys:
            continue
        values = node.get("widgets_values") or []
        if isinstance(values, dict):
            for key in keys:
                if key in values:
                    refs.append(str(values[key]))
        else:
            for index, key in enumerate(keys):
                if index < len(values) and isinstance(values[index], str):
                    refs.append(values[index])
    for ref in refs:
        base = Path(ref.replace("\\", "/")).name.lower()
        found = False
        for node_type, keys in MODEL_INPUT_KEYS.items():
            for key in keys:
                options = _model_options(schemas, node_type, key)
                if any(Path(option.replace("\\", "/")).name.lower() == base for option in options):
                    found = True
                    break
            if found:
                break
        if not found:
            missing.append(ref)
    return refs, missing


CATEGORY_HINTS = [
    ("turnaround", ("四视图", "QuadView")),
    ("upscale", ("放大", "SeedVR2")),
    ("prompt_reverse", ("提示词反推", "Qwen3.5")),
    ("t2i", ("生图", "Image")),
    ("edit", ("编辑", "Edit", "扩图")),
]


def survey_workflows(workflows_dir: Path, schemas: dict[str, Any]) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    if not workflows_dir.is_dir():
        return results
    for path in sorted(workflows_dir.glob("*.json")):
        try:
            graph = _load_video_agent(Settings())["graph"]
            data = graph.load_graph(path)
        except Exception as exc:
            results.append({"file": path.name, "error": str(exc)})
            continue
        node_types = {node.get("type") for node in data.get("nodes", [])}
        categories = [name for name, tokens in CATEGORY_HINTS
                      if any(token in path.name or any(token in t for t in node_types) for token in tokens)]
        missing_nodes = sorted(t for t in node_types if t not in schemas and t not in (
            "Note", "MarkdownNote", "Label (rgthree)", "Fast Groups Bypasser (rgthree)",
            "Reroute", "PrimitiveNode",
        ))
        refs, missing_models = _workflow_models(data, schemas)
        save_roots = [node["id"] for node in data.get("nodes", [])
                      if node.get("type") in ("SaveImage", "PreviewImage")]
        active_roots = [node["id"] for node in data.get("nodes", [])
                        if node.get("type") in ("SaveImage", "PreviewImage") and node.get("mode", 0) == 0]
        results.append({
            "file": path.name,
            "path": str(path),
            "categories": categories,
            "nodes": len(data.get("nodes", [])),
            "save_roots": save_roots,
            "active_roots": active_roots,
            "missing_node_classes": missing_nodes[:20],
            "missing_models": sorted(set(missing_models))[:20],
            "runnable": not missing_nodes and not missing_models and bool(active_roots),
        })
    return results


def tool_workflow_json(prompt: str, negative: str, width: int, height: int, seed: int,
                       steps: int, save_prefix: str = "game_material/comfy") -> dict[str, Any]:
    """API workflow with game_material placeholders for its ComfyUI image backend."""
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "__UNET__", "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "__CLIP__", "type": "krea2"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": "__VAE__"}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": negative, "clip": ["2", 0]}},
        "6": {"class_type": "EmptyLatentImage",
              "inputs": {"width": width, "height": height, "batch_size": 1}},
        "7": {"class_type": "KSampler", "inputs": {
            "model": ["1", 0], "seed": seed, "steps": steps, "cfg": 1.0,
            "sampler_name": "euler", "scheduler": "simple",
            "positive": ["4", 0], "negative": ["5", 0],
            "latent_image": ["6", 0], "denoise": 1.0}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": save_prefix}},
    }


def qwen_tool_workflow_json(models: QwenModels, steps: int | None = None,
                            save_prefix: str = "game_material/qwen") -> dict[str, Any]:
    """Qwen-Image 2.1 workflow with game_material placeholders."""
    api = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": models.unet, "weight_dtype": "default"}},
        "3": {"class_type": "CLIPLoader", "inputs": {"clip_name": models.clip, "type": models.clip_type}},
        "4": {"class_type": "VAELoader", "inputs": {"vae_name": models.vae}},
        "5": {"class_type": "TextEncodeQwenImage21", "inputs": {
            "clip": ["3", 0], "prompt": "{{prompt}}", "negative_prompt": "{{negative_prompt}}",
            "resolution": 1024, "images": {}}},
        "6": {"class_type": "EmptyLatentImage", "inputs": {
            "width": "{{width}}", "height": "{{height}}", "batch_size": 1}},
        "7": {"class_type": "KSampler", "inputs": {
            "model": ["1", 0], "seed": "{{seed}}", "steps": int(steps or models.steps), "cfg": 1.0,
            "sampler_name": "euler", "scheduler": "simple",
            "positive": ["5", 0], "negative": ["5", 1],
            "latent_image": ["6", 0], "denoise": 1.0}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["4", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": save_prefix}},
    }
    if models.lora:
        api["2"] = {"class_type": "LoraLoaderModelOnly", "inputs": {
            "model": ["1", 0], "lora_name": models.lora, "strength_model": models.lora_strength}}
        api["7"]["inputs"]["model"] = ["2", 0]
    return api
