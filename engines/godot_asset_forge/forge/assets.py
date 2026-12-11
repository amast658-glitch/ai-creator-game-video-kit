"""Asset pack orchestration: generate, post-process, export."""
from __future__ import annotations

import json
import random
import re
import time
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Any

from . import godot, post, prompts
from .comfy import client_module
from .config import Settings
from .workflows import ImageModels, T2IPipeline


class AssetError(RuntimeError):
    pass


def slug(text: str, limit: int = 40) -> str:
    cleaned = re.sub(r"[^0-9A-Za-z_\-\u4e00-\u9fff]+", "_", text or "asset").strip("_")
    return (cleaned or "asset")[:limit]


def load_spec(path: Path | str) -> dict[str, Any]:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise AssetError("pack spec must be a JSON object")
    if not payload.get("pack"):
        raise AssetError("pack spec needs a 'pack' name")
    assets = payload.get("assets")
    if not isinstance(assets, list) or not assets:
        raise AssetError("pack spec needs a non-empty 'assets' array")
    for index, asset in enumerate(assets):
        if not isinstance(asset, dict):
            raise AssetError(f"assets[{index}] must be an object")
        if not asset.get("id"):
            raise AssetError(f"assets[{index}] needs an id")
        if not (asset.get("prompt") or asset.get("subject")):
            raise AssetError(f"assets[{index}] needs a prompt")
    return payload


def _download_first_image(client: ComfyClient, entry: dict, dest: Path) -> Path:
    outputs = entry.get("outputs") or {}
    for node_out in outputs.values():
        if not isinstance(node_out, dict):
            continue
        for value in node_out.values():
            if not isinstance(value, list):
                continue
            for item in value:
                if isinstance(item, dict) and item.get("filename"):
                    return client.download(item["filename"], item.get("subfolder") or "",
                                           item.get("type") or "output", dest)
    raise AssetError("ComfyUI returned no image outputs")


def generate_raw(client: Any, pipeline: T2IPipeline, prompt: str, negative: str,
                 width: int, height: int, seed: int, steps: int | None,
                 out_path: Path, poll_interval: float = 2.0, timeout_s: int = 900) -> dict[str, Any]:
    api = pipeline.build_api(
        prompt=prompt, negative=negative, width=width, height=height, seed=seed,
        steps=steps, save_prefix=f"forge/{slug(out_path.stem)}",
    )
    started = time.time()
    prompt_id = client.submit(api)
    entry = client.wait(prompt_id, timeout_s=timeout_s, interval=poll_interval)
    error = _entry_error(entry)
    if error:
        raise AssetError(f"generation failed: {error}")
    path = _download_first_image(client, entry, out_path)
    return {"path": str(path), "prompt_id": prompt_id, "elapsed_s": round(time.time() - started, 1)}


def generate_edit(client: Any, pipeline: Any, ref_name: str, prompt: str, negative: str,
                  seed: int, out_path: Path, steps: int | None = None,
                  megapixels: float = 1.0, size: tuple[int, int] | None = None,
                  poll_interval: float = 2.0, timeout_s: int = 900) -> dict[str, Any]:
    api = pipeline.build_api(
        image=ref_name, prompt=prompt, negative=negative, seed=seed,
        steps=steps, megapixels=megapixels, size=size,
        save_prefix=f"forge/{slug(out_path.stem)}",
    )
    started = time.time()
    prompt_id = client.submit(api)
    entry = client.wait(prompt_id, timeout_s=timeout_s, interval=poll_interval)
    error = _entry_error(entry)
    if error:
        raise AssetError(f"edit failed: {error}")
    path = _download_first_image(client, entry, out_path)
    return {"path": str(path), "prompt_id": prompt_id, "elapsed_s": round(time.time() - started, 1)}


def _entry_error(entry: dict[str, Any]) -> str | None:
    status = entry.get("status") or {}
    for item in status.get("messages") or []:
        if isinstance(item, (list, tuple)) and len(item) == 2 and item[0] == "execution_error":
            data = item[1] or {}
            node = data.get("node_type") or data.get("node_id") or "?"
            return f"{node}: {data.get('exception_message') or 'execution error'}"
    if status.get("status_str") == "error":
        return "execution failed"
    return None


def _as_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def process_asset(raw_path: Path, spec: dict[str, Any], prompt_info: dict[str, Any],
                  settings: Settings, out_path: Path) -> dict[str, Any]:
    image = post.open_rgba(raw_path)
    background = prompt_info["background"]
    if background != "none":
        image = post.key_background(image, background, settings.key_tolerance, settings.despill)
    if settings.trim:
        image = post.trim(image, settings.trim_padding)

    pixel_size = _as_int(spec.get("pixel_size"), _as_int(settings.pixel_size))
    palette = _as_int(spec.get("palette"), _as_int(settings.palette))
    logical_size = None
    if pixel_size:
        logical_size = _as_int(spec.get("logical_size"), pixel_size)
        image = post.pixelate(image, logical_size, palette=palette)
        scale = _as_int(spec.get("pixel_scale"), _as_int(settings.pixel_scale, 1)) or 1
        image = post.upscale_nearest(image, scale)
    else:
        target = spec.get("out_size") or spec.get("size")
        if target:
            image = post.fit_canvas(image, (int(target[0]), int(target[1])))
        elif prompt_info["type"] in ("icon", "item", "ui", "vfx"):
            side = max(image.width, image.height)
            image = post.fit_canvas(image, (side, side))
    post.save_png(image, out_path)
    info = post.describe(image)
    return {
        **info,
        "logical_size": [logical_size, logical_size] if logical_size else None,
        "raw": str(raw_path),
    }


@dataclass
class PackResult:
    pack: str
    records: list[godot.ExportRecord] = field(default_factory=list)
    files: dict[str, Path] = field(default_factory=dict)
    skipped: list[str] = field(default_factory=list)
    elapsed_s: float = 0.0
    export: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "pack": self.pack,
            "asset_count": len(self.records),
            "files": {key: str(value) for key, value in self.files.items()},
            "skipped": self.skipped,
            "elapsed_s": self.elapsed_s,
            "export": self.export,
            "assets": [record.to_dict() for record in self.records],
        }


def run_pack(spec: dict[str, Any], settings: Settings, client: Any, pipeline: Any,
             log=print, force: bool = False, godot_project: Path | None = None,
             assets_filter: list[str] | None = None, edit_pipeline: Any = None,
             edit_megapixels: float = 1.0) -> PackResult:
    pack = slug(str(spec["pack"]))
    style = str(spec.get("style") or "handpainted")
    bible = prompts.style_bible(style, str(spec.get("style_bible") or ""), str(spec.get("palette") or ""))
    base_seed = int(spec.get("seed") or settings.seed or random.randint(1, 2**31 - 1))
    raw_dir = Path(settings.out_dir) / "_raw" / pack
    work_dir = Path(settings.out_dir) / pack
    raw_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    result = PackResult(pack=pack)
    started = time.time()

    # Preserve full metadata for assets skipped because their PNG already exists.
    previous_records: dict[str, dict[str, Any]] = {}
    record_dir = work_dir / ".records"
    record_dir.mkdir(parents=True, exist_ok=True)
    for path in record_dir.glob("*.json"):
        try:
            previous_records[path.stem] = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
    previous_report = work_dir / "forge_report.json"
    if previous_report.is_file():
        try:
            data = json.loads(previous_report.read_text(encoding="utf-8"))
            for item in data.get("assets") or []:
                previous_records.setdefault(item["id"], item)
        except Exception:
            pass
    record_fields = {field.name for field in fields(godot.ExportRecord)}

    for index, asset_spec in enumerate(spec["assets"]):
        asset_id = slug(str(asset_spec["id"]))
        if assets_filter and asset_id not in assets_filter:
            continue
        effective = dict(asset_spec)
        for key in ("pixel_size", "pixel_scale", "out_size", "background", "size"):
            if effective.get(key) is None and spec.get(key) is not None:
                effective[key] = spec[key]
        if effective.get("palette") is None and isinstance(spec.get("palette"), int):
            effective["palette"] = spec["palette"]
        if effective.get("palette") is not None and not str(effective["palette"]).isdigit():
            effective.pop("palette", None)
        edit_from = effective.get("edit_from")
        if edit_from and "background" not in asset_spec and "background" not in spec:
            effective["background"] = "none"  # an edit keeps the source composition/style
        out_path = work_dir / f"{asset_id}.png"
        raw_path = raw_dir / f"{asset_id}.png"
        if out_path.exists() and not force:
            log(f"[skip] {asset_id}: {out_path} exists (use --force to regenerate)")
            result.skipped.append(asset_id)
            previous = previous_records.get(asset_id) or {}
            if previous:
                record = godot.ExportRecord(**{key: value for key, value in previous.items()
                                               if key in record_fields})
            else:
                record = godot.ExportRecord(
                    id=asset_id, type=str(asset_spec.get("type") or "icon"), file=out_path.name,
                    size=(0, 0), tags=list(asset_spec.get("tags") or []),
                )
            try:
                from PIL import Image

                with Image.open(out_path) as image:
                    record.size = image.size
            except Exception:
                pass
            result.records.append(record)
            result.files[asset_id] = out_path
            continue

        request = prompts.build_request(effective, style_bible=bible)
        prompt_info = prompts.build_prompt(request)
        seed = int(asset_spec.get("seed") or base_seed + index)
        steps = int(asset_spec["steps"]) if asset_spec.get("steps") else None
        width, height = prompt_info["size"]
        if edit_from:
            ref_path = Path(str(edit_from)).expanduser()
            if not ref_path.is_absolute():
                ref_path = (Path.cwd() / ref_path).resolve()
            if not ref_path.is_file():
                raise AssetError(f"{asset_id}: edit_from image not found: {ref_path}")
            if edit_pipeline is None:
                raise AssetError("edit_from requires the Qwen backend (--backend qwen)")
            ref_name = client.upload_image(ref_path)
            edit_size = effective.get("edit_size")
            log(f"[edit] {asset_id} from {ref_path.name} seed={seed} -> {out_path.name}")
            raw = generate_edit(
                client, edit_pipeline, ref_name, prompt_info["prompt"], prompt_info["negative"],
                seed, raw_path, steps=steps, megapixels=edit_megapixels,
                size=tuple(edit_size) if edit_size else None,
                poll_interval=settings.poll_interval_s, timeout_s=settings.timeout_s,
            )
        else:
            log(f"[gen] {asset_id} {width}x{height} seed={seed} style={prompt_info['style']} -> {out_path.name}")
            raw = generate_raw(client, pipeline, prompt_info["prompt"], prompt_info["negative"],
                               width, height, seed, steps, raw_path,
                               settings.poll_interval_s, settings.timeout_s)
        processed = process_asset(raw_path, effective, prompt_info, settings, out_path)
        log(f"[ok] {asset_id} {processed['size'][0]}x{processed['size'][1]} in {raw['elapsed_s']}s")

        record = godot.ExportRecord(
            id=asset_id,
            type=prompt_info["type"],
            file=out_path.name,
            size=tuple(processed["size"]),
            pivot=tuple(spec.get("pivot") or prompt_info["pivot"]),
            tags=list(asset_spec.get("tags") or []),
            prompt=prompt_info["prompt"],
            negative=prompt_info["negative"],
            seed=seed,
            model=(f"{pipeline.models.unet} + {pipeline.models.clip}" + (" (edit)" if edit_from else "")),
            workflow=("qwen-image-2.1-edit" if edit_from else
                      ("qwen-image-2.1" if pipeline.__class__.__name__ == "QwenT2IPipeline" else "krea2-turbo")),
            logical_size=tuple(processed["logical_size"]) if processed["logical_size"] else None,
            tile=tuple(asset_spec["tile"]) if asset_spec.get("tile") else None,
            notes=str(asset_spec.get("notes") or ""),
            extra={"generation_seconds": raw["elapsed_s"]},
        )
        result.records.append(record)
        result.files[asset_id] = out_path
        (record_dir / f"{asset_id}.json").write_text(
            json.dumps(record.to_dict(), indent=2, ensure_ascii=False), encoding="utf-8"
        )

    target_project = godot_project or (Path(settings.godot_project) if settings.godot_project else None)
    if target_project is None:
        target_project = godot.find_project(Path.cwd())

    export = godot.export_pack(
        pack, result.records, result.files, Path(settings.out_dir),
        godot_project=target_project, asset_dir=settings.godot_asset_dir,
        nearest_filter=settings.nearest_filter, style=style,
    )
    result.export = export
    result.elapsed_s = round(time.time() - started, 1)
    (work_dir / "forge_report.json").write_text(
        json.dumps({"export": export, **result.to_dict(), "style_bible": bible}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    log(f"[export] {export['dest']} ({len(result.records)} assets, {result.elapsed_s}s)")
    return result
