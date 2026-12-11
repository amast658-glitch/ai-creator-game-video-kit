"""Godot project integration: detection, asset layout, SpriteFrames, manifests."""
from __future__ import annotations

import hashlib
import json
import shutil
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from PIL import Image


class GodotError(RuntimeError):
    pass


def find_project(start: Path | str | None = None) -> Path | None:
    current = Path(start or Path.cwd()).resolve()
    for candidate in (current, *current.parents):
        if (candidate / "project.godot").is_file():
            return candidate
    return None


def _res_path(project: Path, path: Path) -> str:
    return "res://" + path.resolve().relative_to(project.resolve()).as_posix()


def _resource_id(path: str) -> str:
    return "1_" + hashlib.md5(path.encode("utf-8")).hexdigest()[:6]


def write_sprite_frames(dest: Path, animation: str, frame_paths: list[Path], project: Path,
                        speed: float = 8.0, loop: bool = True) -> Path:
    if not frame_paths:
        raise GodotError("SpriteFrames needs at least one frame")
    lines = [f'[gd_resource type="SpriteFrames" load_steps={len(frame_paths) + 1} format=3]', ""]
    entries = []
    for image_path in frame_paths:
        res = _res_path(project, image_path)
        rid = _resource_id(res)
        lines.append(f'[ext_resource type="Texture2D" path="{res}" id="{rid}"]')
        entries.append((rid, image_path))
    frames = ", ".join(
        f'{{\n"duration": 1.0,\n"texture": ExtResource("{rid}")\n}}' for rid, _ in entries
    )
    lines += [
        "",
        "[resource]",
        'animations = [{',
        f'"frames": [{frames}],',
        f'"loop": {str(bool(loop)).lower()},',
        f'"name": &"{animation}",',
        f'"speed": {float(speed)}',
        "}]",
        "",
    ]
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text("\n".join(lines), encoding="utf-8")
    return dest


def _set_project_setting(project_file: Path, value: int) -> bool:
    """Set rendering/textures/canvas_textures/default_texture_filter (0 = nearest)."""
    text = project_file.read_text(encoding="utf-8")
    lines = text.splitlines()
    key = "textures/canvas_textures/default_texture_filter"
    section_start = None
    section_end = len(lines)
    for index, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            if section_start is not None:
                section_end = index
                break
            if stripped == "[rendering]":
                section_start = index
    new_line = f"{key}={value}"
    if section_start is None:
        lines += ["", "[rendering]", new_line]
    else:
        for index in range(section_start + 1, section_end):
            if lines[index].strip().startswith(key + "="):
                lines[index] = new_line
                break
        else:
            lines.insert(section_end, new_line)
    changed = "\n".join(lines) + ("\n" if text.endswith("\n") else "")
    if changed == text:
        return False
    backup = project_file.with_name("project.godot.forge.bak")
    if not backup.exists():
        backup.write_text(text, encoding="utf-8")
    project_file.write_text(changed, encoding="utf-8")
    return True


@dataclass
class ExportRecord:
    id: str
    type: str
    file: str                      # processed PNG filename inside the pack
    size: tuple[int, int]
    pivot: tuple[float, float] = (0.5, 0.5)
    tags: list[str] = field(default_factory=list)
    prompt: str = ""
    negative: str = ""
    seed: int | None = None
    model: str = ""
    workflow: str = ""
    logical_size: tuple[int, int] | None = None
    tile: tuple[int, int] | None = None
    frames: list[str] = field(default_factory=list)
    animation: str = ""
    fps: float = 8.0
    notes: str = ""
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "file": self.file,
            "size": list(self.size),
            "pivot": list(self.pivot),
            "tags": self.tags,
            "prompt": self.prompt,
            "negative": self.negative,
            "seed": self.seed,
            "model": self.model,
            "workflow": self.workflow,
            "logical_size": list(self.logical_size) if self.logical_size else None,
            "tile": list(self.tile) if self.tile else None,
            "frames": self.frames,
            "animation": self.animation,
            "fps": self.fps,
            "notes": self.notes,
            **self.extra,
        }


def export_pack(pack: str, records: list[ExportRecord], source_files: dict[str, Path],
                out_dir: Path, godot_project: Path | None = None,
                asset_dir: str = "assets/generated", nearest_filter: bool = True,
                style: str = "") -> dict[str, Any]:
    """Copy processed PNGs into a Godot project (or a portable out folder) and write metadata."""
    if godot_project is not None:
        project = godot_project.resolve()
        if not (project / "project.godot").is_file():
            raise GodotError(f"not a Godot project: {project}")
        dest = project / asset_dir / pack
    else:
        project = None
        dest = out_dir / pack / "assets" / "generated" / pack
    dest.mkdir(parents=True, exist_ok=True)

    for record in records:
        source = source_files.get(record.id)
        if source is None or not source.is_file():
            raise GodotError(f"missing processed file for {record.id}")
        shutil.copy2(source, dest / record.file)

    manifest_assets = []
    for record in records:
        entry = record.to_dict()
        if project is not None:
            entry["res_path"] = _res_path(project, dest / record.file)
        if record.frames and project is not None:
            frame_paths = [dest / frame for frame in record.frames]
            sprite_frames = dest / f"{record.id}.tres"
            write_sprite_frames(sprite_frames, record.animation or record.id,
                                frame_paths, project, speed=record.fps)
            entry["sprite_frames"] = _res_path(project, sprite_frames)
        manifest_assets.append(entry)

    manifest = {
        "schema": 1,
        "pack": pack,
        "generator": "godot-asset-forge",
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "style": style,
        "asset_count": len(records),
        "assets": manifest_assets,
        "godot": {
            "project": str(project) if project else None,
            "asset_dir": asset_dir,
            "texture_filter": "nearest" if nearest_filter else "project-default",
        },
    }
    manifest_path = dest / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")

    readme = dest / "README.md"
    readme.write_text(
        f"# {pack}\n\n"
        f"由 godot-asset-forge 生成，共 {len(records)} 个素材。\n\n"
        "- `manifest.json`：素材元数据（尺寸、轴心、标签、提示词、种子、逻辑像素、平铺尺寸）。\n"
        "- 带 `sprite_frames` 的条目同目录下有 `.tres`，可直接挂到 `AnimatedSprite2D.sprite_frames`。\n"
        "- 像素素材建议项目设置 `rendering/textures/canvas_textures/default_texture_filter = 0`（Nearest）。\n",
        encoding="utf-8",
    )

    changed = False
    if project is not None and nearest_filter:
        changed = _set_project_setting(project / "project.godot", 0)
        manifest["godot"]["nearest_filter_applied"] = changed
    return {"dest": str(dest), "manifest": str(manifest_path), "project": str(project) if project else None,
            "nearest_applied": changed}
