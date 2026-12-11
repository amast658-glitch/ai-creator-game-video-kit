r"""Generate a target tail frame for MiniMax flf2v.

Two modes:

* `--image first.png` (preferred): Qwen-Image 2.1 image-to-image edit.  It keeps
  the input composition and changes only the pose/expression, so the following
  flf2v can stay in the same shot.
* no `--image`: Qwen-Image 2.1 text-to-image, useful when there is no first frame
  (it creates a new composition, not an edit).

Examples:
    python tools\qwen_tail.py --image first.jpg --prompt "抬头，狼耳女孩遮脸" --output D:\out\tail.png
    python tools\qwen_tail.py --prompt "少女在废墟中挥手" --output D:\out\tail.png
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from va.client import ComfyClient, ComfyError
from va.config import Settings
from va.graph import UIGraph, load_graph, prune_prompt

I2I_WORKFLOW = Path(
    r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\user\default\workflows\Qwen image 2.1 多合一图像编辑 加速工作流.json"
)
I2I_FALLBACK = Path(
    r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\user\default\workflows\Qwen image 2.1 多合一图像编辑 加速工作流.json"
)
T2I_WORKFLOW = Path(
    r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\user\default\workflows\▶▷Qwen-image21-功能流(高分局部编辑&扩图).json"
)
T2I_FALLBACK = Path(
    r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\user\default\workflows\▶▷Qwen-image21-功能流(高分局部编辑&扩图).json"
)


def _pick_workflow(explicit: str | None, image_mode: bool) -> Path:
    if explicit:
        path = Path(explicit)
        if path.is_file():
            return path
        raise FileNotFoundError(path)
    primary, fallback = (I2I_WORKFLOW, I2I_FALLBACK) if image_mode else (T2I_WORKFLOW, T2I_FALLBACK)
    if primary.is_file():
        return primary
    if fallback.is_file():
        return fallback
    raise FileNotFoundError(primary)


def _build_t2i(workflow: Path, schemas: dict, prompt: str, args: argparse.Namespace) -> dict:
    graph = load_graph(workflow)
    api = prune_prompt(UIGraph(graph).to_api([871], schemas, ignore_mode=True), ["871"])
    required = {"871", "872", "873", "878"}
    if not required <= set(api):
        raise RuntimeError(f"unexpected T2I graph; missing {sorted(required - set(api))}")
    api["873"]["inputs"]["value"] = prompt
    api["878"]["inputs"]["aspect_ratio"] = args.aspect
    api["878"]["inputs"]["megapixels"] = float(args.megapixels or 0.4)
    api["872"]["inputs"]["seed"] = int(args.seed)
    api["872"]["inputs"]["steps"] = int(args.steps or 8)
    api["871"]["inputs"]["filename_prefix"] = f"video_agent/qwen_tail_{time.strftime('%Y%m%d-%H%M%S')}"
    return api


def _build_i2i(workflow: Path, schemas: dict, prompt: str, image_name: str, args: argparse.Namespace) -> dict:
    graph = load_graph(workflow)
    api = prune_prompt(UIGraph(graph).to_api([542], schemas, ignore_mode=True), ["542"])
    required = {"477", "479", "480", "481", "484", "485", "542", "545", "568", "597"}
    if not required <= set(api):
        raise RuntimeError(f"unexpected I2I graph; missing {sorted(required - set(api))}")

    # The workflow's optional 9B prompt enhancer is not installed.  Drop that
    # branch and feed TextEncodeQwenImage21 directly from the prompt node.
    for node_id in (
        "494", "549", "580", "603",
        "476", "567", "513", "569", "514", "570", "517", "571", "518", "572",
        "527", "526", "525", "523", "509", "573",
    ):
        api.pop(node_id, None)
    api["498"]["inputs"].pop("any_01", None)
    api["545"]["inputs"] = {
        k: v for k, v in api["545"]["inputs"].items()
        if not k.startswith("images.image_") or k == "images.image_1"
    }
    api["484"]["inputs"].update({
        "model": ["574", 0],
        "latent_image": ["485", 0],
        "seed": int(args.seed),
        "steps": int(args.steps or 12),
    })
    api["485"]["inputs"]["switch"] = False
    api["13"]["inputs"]["aspect_ratio"] = args.aspect
    api["13"]["inputs"]["megapixels"] = float(args.megapixels or 0.5)
    api["568"]["inputs"]["megapixels"] = float(args.megapixels or 0.5)
    api["597"]["inputs"]["value"] = prompt
    api["477"]["inputs"]["image"] = image_name

    # SaveImageAdvanced gained required format sub-inputs in the newer frontend;
    # plain SaveImage is sufficient here and is stable across versions.
    api["542"] = {
        "class_type": "SaveImage",
        "inputs": {
            "images": ["483", 0],
            "filename_prefix": f"video_agent/qwen_tail_{time.strftime('%Y%m%d-%H%M%S')}",
        },
    }

    # The workflow stores a lowercase Windows path; the enum is case-sensitive.
    unet_options = schemas["UNETLoader"]["input"]["required"]["unet_name"][0]
    wanted_unet = api["479"]["inputs"]["unet_name"].lower()
    api["479"]["inputs"]["unet_name"] = next(
        (option for option in unet_options if option.lower() == wanted_unet),
        api["479"]["inputs"]["unet_name"],
    )
    return prune_prompt(api, ["542"])


def _submit_and_download(client: ComfyClient, api: dict, out: Path, timeout: float) -> int:
    try:
        prompt_id = client.submit(api)
        print(f"submitted: {prompt_id}")
        entry = client.wait(prompt_id, timeout_s=timeout, interval=2.0)
    except ComfyError as exc:
        print(f"submit failed: {exc}")
        print(json.dumps(exc.node_errors, ensure_ascii=False, indent=2))
        return 2

    error = ComfyClient.error_of(entry)
    if error:
        print(f"execution failed: {error}")
        return 2

    outputs = entry.get("outputs") or {}
    candidates: list[dict] = []
    for node_out in outputs.values():
        for value in node_out.values():
            if isinstance(value, list):
                for item in value:
                    if isinstance(item, dict) and item.get("filename"):
                        candidates.append(item)
    if not candidates:
        print("no output image")
        return 2

    chosen = candidates[0]
    client.download(chosen["filename"], chosen.get("subfolder") or "", chosen.get("type") or "output", out)
    print(f"saved: {out} ({out.stat().st_size} bytes)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate a Qwen-Image 2.1 tail frame for MiniMax flf2v")
    parser.add_argument("--prompt", required=True, help="pose/action or full scene description")
    parser.add_argument("--output", required=True)
    parser.add_argument("--image", help="first frame to edit (i2i mode); omit for t2i")
    parser.add_argument("--workflow", help="override the Qwen workflow JSON")
    parser.add_argument("--aspect", default="9:16 (Portrait Widescreen)")
    parser.add_argument("--megapixels", type=float, default=0.0,
                        help="0=default (0.5 i2i, 0.4 t2i)")
    parser.add_argument("--steps", type=int, default=0,
                        help="0=default (12 i2i, 8 t2i)")
    parser.add_argument("--seed", type=int, default=20261105)
    parser.add_argument("--timeout", type=float, default=600.0)
    parser.add_argument("--keep-model", action="store_true")
    args = parser.parse_args()

    image_mode = bool(args.image)
    if image_mode and not Path(args.image).is_file():
        print(f"image not found: {args.image}", file=sys.stderr)
        return 3
    try:
        workflow = _pick_workflow(args.workflow, image_mode)
    except FileNotFoundError as exc:
        print(f"workflow not found: {exc}", file=sys.stderr)
        return 3

    settings = Settings.load()
    client = ComfyClient(settings.comfy_url)
    try:
        schemas = client.object_info()
    except ComfyError as exc:
        print(f"ComfyUI unavailable: {exc}", file=sys.stderr)
        return 3

    try:
        if image_mode:
            image_name = client.upload_image(Path(args.image), subfolder=settings.upload_subfolder)
            api = _build_i2i(workflow, schemas, args.prompt, image_name, args)
        else:
            api = _build_t2i(workflow, schemas, args.prompt, args)
    except Exception as exc:
        print(f"build failed: {exc}", file=sys.stderr)
        return 3

    print(f"mode: {'i2i' if image_mode else 't2i'}")
    print(f"workflow: {workflow}")
    print(f"steps={args.steps or (12 if image_mode else 8)}, seed={args.seed}")
    print(f"prompt: {args.prompt}")
    result = _submit_and_download(client, api, Path(args.output), args.timeout)
    if not args.keep_model:
        client.free(unload_models=True, free_memory=True)
    return result


if __name__ == "__main__":
    raise SystemExit(main())
