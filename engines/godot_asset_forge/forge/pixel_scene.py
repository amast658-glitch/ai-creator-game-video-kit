"""Pixel 2D scene pipeline: foreground slicing, 30%-overlap tiling, Godot 4 Y-Sort export."""
from __future__ import annotations

import json
import shutil
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from . import godot, post


class SceneError(RuntimeError):
    pass


def _dilate_binary(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return mask
    try:
        from scipy import ndimage  # type: ignore

        size = 2 * radius + 1
        return ndimage.binary_dilation(mask, structure=np.ones((size, size), dtype=bool))
    except Exception:
        pil_mask = Image.fromarray((mask.astype(np.uint8)) * 255, mode="L")
        dilated = pil_mask.filter(ImageFilter.MaxFilter(2 * radius + 1))
        return np.asarray(dilated, dtype=np.uint8) > 0


def _label_components(mask: np.ndarray) -> tuple[np.ndarray, int]:
    """8-connected component labeling with pure-NumPy/BFS fallback."""
    try:
        from scipy import ndimage  # type: ignore

        structure = np.ones((3, 3), dtype=int)
        labels, count = ndimage.label(mask, structure=structure)
        return labels.astype(np.int32), int(count)
    except Exception:
        pass

    h, w = mask.shape
    labels = np.zeros((h, w), dtype=np.int32)
    current = 0
    neighbors = (
        (-1, -1), (-1, 0), (-1, 1),
        (0, -1),           (0, 1),
        (1, -1),  (1, 0),  (1, 1),
    )
    for sy in range(h):
        for sx in range(w):
            if not mask[sy, sx] or labels[sy, sx] != 0:
                continue
            current += 1
            labels[sy, sx] = current
            queue: deque[tuple[int, int]] = deque([(sy, sx)])
            while queue:
                y, x = queue.popleft()
                for dy, dx in neighbors:
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and labels[ny, nx] == 0:
                        labels[ny, nx] = current
                        queue.append((ny, nx))
    return labels, current


def _draw_checkerboard(size: tuple[int, int], cell: int = 16) -> Image.Image:
    w, h = size
    yy, xx = np.indices((h, w))
    checker = ((xx // cell) + (yy // cell)) % 2
    rgb = np.where(checker[..., None] == 0, 42, 58).astype(np.uint8)
    rgb = np.repeat(rgb, 3, axis=2)
    return Image.fromarray(rgb, mode="RGB").convert("RGBA")


def slice_foreground(
    fg_path: Path | str,
    out_dir: Path | str,
    ground_path: Path | str | None = None,
    background: str = "none",
    key_tolerance: int = 46,
    despill: float = 0.55,
    min_area: int = 64,
    merge_gap: int = 2,
    foot_ratio: float = 0.30,
    alpha_thresh: int = 20,
) -> dict[str, Any]:
    """Slice a transparent (or chroma-keyed) foreground layer into full-contour props."""
    fg_src = Path(fg_path)
    if not fg_src.is_file():
        raise SceneError(f"foreground image not found: {fg_src}")
    out = Path(out_dir)
    props_dir = out / "props"
    props_dir.mkdir(parents=True, exist_ok=True)
    for old_png in props_dir.glob("prop_*.png"):
        old_png.unlink()

    fg_img = post.open_rgba(fg_src)
    if background and background != "none":
        fg_img = post.key_background(
            fg_img,
            color=background,
            tolerance=key_tolerance,
            despill=despill,
            border_connected=False,
        )
        # Save keyed full foreground for inspection/reuse
        post.save_png(fg_img, out / "foreground_keyed.png")

    arr = np.asarray(fg_img, dtype=np.uint8)
    h, w = arr.shape[:2]
    opaque = arr[..., 3] >= alpha_thresh
    if not np.any(opaque):
        raise SceneError("foreground has no opaque pixels after keying")

    dilated = _dilate_binary(opaque, merge_gap)
    labels, count = _label_components(dilated)

    raw_props: list[dict[str, Any]] = []
    for label_id in range(1, count + 1):
        comp_mask = (labels == label_id) & opaque
        area = int(np.count_nonzero(comp_mask))
        if area < min_area:
            continue
        ys, xs = np.where(comp_mask)
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        y0, y1 = int(ys.min()), int(ys.max()) + 1
        pw, ph = x1 - x0, y1 - y0

        band_h = max(2, int(round(ph * 0.15)))
        band_y0 = max(y0, y1 - band_h)
        band_mask = comp_mask[band_y0:y1, x0:x1]
        _, bxs = np.where(band_mask)
        foot_x = int(round(x0 + float(bxs.mean()))) if bxs.size > 0 else (x0 + x1) // 2
        foot_y = y1

        col_h = max(4, min(ph, int(round(ph * foot_ratio))))
        inset = min(max(0, (pw - 4) // 2), int(round(pw * 0.10)))
        col_rect = [x0 + inset, y1 - col_h, x1 - inset, y1]

        sub_rgba = arr[y0:y1, x0:x1].copy()
        sub_mask = comp_mask[y0:y1, x0:x1]
        sub_rgba[~sub_mask, 3] = 0
        raw_props.append({
            "_rgba": sub_rgba,
            "bbox": [x0, y0, x1, y1],
            "size": [pw, ph],
            "foot_pivot": [foot_x, foot_y],
            "collision_rect": col_rect,
            "area": area,
        })

    raw_props.sort(key=lambda item: (item["foot_pivot"][1], item["bbox"][0]))

    props_meta: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_props):
        prop_id = f"prop_{idx:02d}"
        prop_file = props_dir / f"{prop_id}.png"
        rgba = item.pop("_rgba")
        post.save_png(Image.fromarray(rgba, mode="RGBA"), prop_file)
        props_meta.append({
            "id": prop_id,
            "file": f"props/{prop_id}.png",
            **item,
        })

    ground_resolved: str | None = None
    if ground_path is not None and Path(ground_path).is_file():
        ground_resolved = str(Path(ground_path).resolve())
        bg_canvas = post.open_rgba(ground_path)
        if bg_canvas.size != (w, h):
            bg_canvas = bg_canvas.resize((w, h), Image.NEAREST)
    else:
        bg_canvas = _draw_checkerboard((w, h))

    overlay = bg_canvas.copy()
    overlay.alpha_composite(fg_img)
    draw = ImageDraw.Draw(overlay, "RGBA")
    for idx, prop in enumerate(props_meta):
        x0, y0, x1, y1 = prop["bbox"]
        cx0, cy0, cx1, cy1 = prop["collision_rect"]
        fx, fy = prop["foot_pivot"]
        draw.rectangle([x0, y0, x1 - 1, y1 - 1], outline=(0, 255, 255, 230), width=2)
        draw.rectangle([cx0, cy0, cx1 - 1, cy1 - 1], fill=(255, 50, 50, 75), outline=(255, 60, 60, 245), width=2)
        draw.ellipse([fx - 4, fy - 4, fx + 4, fy + 4], fill=(255, 230, 0, 255), outline=(0, 0, 0, 255))
        draw.rectangle([x0, max(0, y0 - 16), min(w, x0 + 54), max(16, y0)], fill=(0, 0, 0, 190))
        draw.text((x0 + 4, max(2, y0 - 14)), f"#{idx:02d}", fill=(0, 255, 255, 255))

    qa_overlay = out / "qa_scene_overlay.png"
    post.save_png(overlay, qa_overlay)

    manifest = {
        "schema": 1,
        "fg_source": str(fg_src.resolve()),
        "ground_source": ground_resolved,
        "size": [w, h],
        "prop_count": len(props_meta),
        "props": props_meta,
        "qa_overlay": str(qa_overlay.resolve()),
    }
    manifest_path = out / "scene_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest


def prepare_overlap_tile(
    base_path: Path | str,
    direction: str,
    overlap_ratio: float = 0.30,
    out_dir: Path | str = ".",
) -> dict[str, Any]:
    """Build a 30%-overlap continuation template and outpaint mask for infinite scene expansion."""
    if direction not in ("right", "left", "down", "up"):
        raise SceneError(f"direction must be right|left|down|up, got {direction!r}")
    if not (0.05 <= overlap_ratio <= 0.80):
        raise SceneError(f"overlap_ratio must be in [0.05, 0.80], got {overlap_ratio}")

    base = post.open_rgba(base_path)
    w, h = base.size
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    template = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    mask = Image.new("L", (w, h), 255)
    mask_draw = ImageDraw.Draw(mask)

    if direction == "right":
        ov = max(1, int(round(w * overlap_ratio)))
        strip = base.crop((w - ov, 0, w, h))
        template.paste(strip, (0, 0))
        mask_draw.rectangle([0, 0, ov - 1, h - 1], fill=0)
    elif direction == "left":
        ov = max(1, int(round(w * overlap_ratio)))
        strip = base.crop((0, 0, ov, h))
        template.paste(strip, (w - ov, 0))
        mask_draw.rectangle([w - ov, 0, w - 1, h - 1], fill=0)
    elif direction == "down":
        ov = max(1, int(round(h * overlap_ratio)))
        strip = base.crop((0, h - ov, w, h))
        template.paste(strip, (0, 0))
        mask_draw.rectangle([0, 0, w - 1, ov - 1], fill=0)
    else:  # up
        ov = max(1, int(round(h * overlap_ratio)))
        strip = base.crop((0, 0, w, ov))
        template.paste(strip, (0, h - ov))
        mask_draw.rectangle([0, h - ov, w - 1, h - 1], fill=0)

    template_rgb = Image.new("RGB", (w, h), (128, 128, 128))
    template_rgb.paste(template, (0, 0), template)

    tpl_path = out / f"tile_template_{direction}.png"
    tpl_rgb_path = out / f"tile_template_{direction}_rgb.png"
    mask_path = out / f"tile_mask_{direction}.png"
    post.save_png(template, tpl_path)
    post.save_png(template_rgb, tpl_rgb_path)
    mask.save(mask_path, "PNG")

    meta = {
        "base": str(Path(base_path).resolve()),
        "direction": direction,
        "overlap_ratio": overlap_ratio,
        "overlap_px": ov,
        "base_size": [w, h],
        "template": str(tpl_path.resolve()),
        "template_rgb": str(tpl_rgb_path.resolve()),
        "mask": str(mask_path.resolve()),
    }
    (out / f"tile_prep_{direction}.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    return meta


def stitch_overlap_tile(
    base_path: Path | str,
    expanded_path: Path | str,
    direction: str,
    overlap_ratio: float = 0.30,
    out_path: Path | str = "stitched.png",
) -> dict[str, Any]:
    """Stitch an expanded 30%-overlap tile back onto the base canvas and emit a seam QA zoom."""
    if direction not in ("right", "left", "down", "up"):
        raise SceneError(f"direction must be right|left|down|up, got {direction!r}")

    base = post.open_rgba(base_path)
    expanded = post.open_rgba(expanded_path)
    w, h = base.size
    if expanded.size != (w, h):
        expanded = expanded.resize((w, h), Image.NEAREST)

    base_arr = np.asarray(base, dtype=np.float32)
    exp_arr = np.asarray(expanded, dtype=np.float32)

    if direction in ("right", "left"):
        ov = max(1, int(round(w * overlap_ratio)))
        step = w - ov
        out_w, out_h = w + step, h
        canvas = np.zeros((out_h, out_w, 4), dtype=np.float32)
        cut = ov // 2
        blend_half = min(4, max(1, ov // 8))
        if direction == "right":
            canvas[:, :w] = base_arr
            canvas[:, w:] = exp_arr[:, ov:]
            # Crossfade a narrow strip around seam_x = step + cut
            seam_x = step + cut
            x_a = max(step, seam_x - blend_half)
            x_b = min(w, seam_x + blend_half)
            for x in range(x_a, w):
                alpha = 1.0 if x >= x_b else (x - x_a) / max(1, (x_b - x_a))
                canvas[:, x] = base_arr[:, x] * (1.0 - alpha) + exp_arr[:, x - step] * alpha
        else:
            canvas[:, step:] = base_arr
            canvas[:, :step] = exp_arr[:, :step]
            seam_x = step + cut
            x_a = max(step, seam_x - blend_half)
            x_b = min(w, seam_x + blend_half)
            for x in range(step, x_b):
                alpha = 0.0 if x <= x_a else (x - x_a) / max(1, (x_b - x_a))
                canvas[:, x] = exp_arr[:, x] * (1.0 - alpha) + base_arr[:, x - step] * alpha
    else:
        ov = max(1, int(round(h * overlap_ratio)))
        step = h - ov
        out_w, out_h = w, h + step
        canvas = np.zeros((out_h, out_w, 4), dtype=np.float32)
        cut = ov // 2
        blend_half = min(4, max(1, ov // 8))
        if direction == "down":
            canvas[:h, :] = base_arr
            canvas[h:, :] = exp_arr[ov:, :]
            seam_y = step + cut
            y_a = max(step, seam_y - blend_half)
            y_b = min(h, seam_y + blend_half)
            for y in range(y_a, h):
                alpha = 1.0 if y >= y_b else (y - y_a) / max(1, (y_b - y_a))
                canvas[y, :] = base_arr[y, :] * (1.0 - alpha) + exp_arr[y - step, :] * alpha
        else:
            canvas[step:, :] = base_arr
            canvas[:step, :] = exp_arr[:step, :]
            seam_y = step + cut
            y_a = max(step, seam_y - blend_half)
            y_b = min(h, seam_y + blend_half)
            for y in range(step, y_b):
                alpha = 0.0 if y <= y_a else (y - y_a) / max(1, (y_b - y_a))
                canvas[y, :] = exp_arr[y, :] * (1.0 - alpha) + base_arr[y - step, :] * alpha

    stitched_img = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8), mode="RGBA")
    out_file = Path(out_path)
    post.save_png(stitched_img, out_file)

    # Seam zoom QA image
    if direction in ("right", "left"):
        cx = seam_x
        crop_box = (max(0, cx - 120), 0, min(out_w, cx + 120), out_h)
        seam_crop = stitched_img.crop(crop_box).resize(
            (min(720, (crop_box[2] - crop_box[0]) * 2), min(720, out_h)), Image.NEAREST
        )
        draw = ImageDraw.Draw(seam_crop)
        zx = int((cx - crop_box[0]) * (seam_crop.width / max(1, crop_box[2] - crop_box[0])))
        draw.line([(zx, 0), (zx, 24)], fill=(255, 220, 0), width=3)
        draw.line([(zx, seam_crop.height - 24), (zx, seam_crop.height)], fill=(255, 220, 0), width=3)
    else:
        cy = seam_y
        crop_box = (0, max(0, cy - 120), out_w, min(out_h, cy + 120))
        seam_crop = stitched_img.crop(crop_box).resize(
            (min(720, out_w), min(720, (crop_box[3] - crop_box[1]) * 2)), Image.NEAREST
        )
        draw = ImageDraw.Draw(seam_crop)
        zy = int((cy - crop_box[1]) * (seam_crop.height / max(1, crop_box[3] - crop_box[1])))
        draw.line([(0, zy), (24, zy)], fill=(255, 220, 0), width=3)
        draw.line([(seam_crop.width - 24, zy), (seam_crop.width, zy)], fill=(255, 220, 0), width=3)

    qa_seam = out_file.with_name(f"{out_file.stem}_qa_seam.png")
    post.save_png(seam_crop, qa_seam)
    return {
        "out": str(out_file.resolve()),
        "qa_seam": str(qa_seam.resolve()),
        "size": [out_w, out_h],
        "overlap_px": ov,
    }


def _ensure_godot_project(project: Path, scene_name: str, viewport_size: tuple[int, int]) -> None:
    for sub in ("assets", "scenes", "scripts", "data", "autoloads"):
        (project / sub).mkdir(parents=True, exist_ok=True)
    gitignore = project / ".gitignore"
    if not gitignore.is_file():
        gitignore.write_text(".godot/\n*.tmp\nexport_presets.cfg\n", encoding="utf-8")

    pg_file = project / "project.godot"
    if not pg_file.is_file():
        vw, vh = viewport_size
        pg_file.write_text(
            "; Engine configuration file.\n"
            "; Generated by godot-asset-forge pixel_scene.\n\n"
            "config_version=5\n\n"
            "[application]\n\n"
            f'config/name="{scene_name}"\n'
            f'run/main_scene="res://scenes/{scene_name}.tscn"\n\n'
            "[display]\n\n"
            f"window/size/viewport_width={vw}\n"
            f"window/size/viewport_height={vh}\n"
            "window/size/window_width_override=1280\n"
            "window/size/window_height_override=720\n"
            'window/stretch/mode="viewport"\n\n'
            "[rendering]\n\n"
            'renderer/rendering_method="gl_compatibility"\n'
            "textures/default_filters/use_nearest_mipmap_filter=false\n"
            "textures/canvas_textures/default_texture_filter=0\n",
            encoding="utf-8",
        )
    else:
        godot._set_project_setting(pg_file, 0)


_PLAYER_WALKER_GD = '''extends CharacterBody2D
class_name PlayerWalker

@export var move_speed: float = 135.0
@export var world_bounds: Rect2 = Rect2(0.0, 0.0, 1024.0, 1024.0)

@onready var anim_sprite: AnimatedSprite2D = $AnimatedSprite2D
@onready var fallback_rect: ColorRect = $FallbackBody


func _ready() -> void:
	if anim_sprite.sprite_frames != null:
		fallback_rect.visible = false
		if anim_sprite.sprite_frames.get_animation_names().size() > 0:
			anim_sprite.play(anim_sprite.sprite_frames.get_animation_names()[0])
	else:
		fallback_rect.visible = true


func _physics_process(_delta: float) -> void:
	var dir: Vector2 = Vector2.ZERO
	if Input.is_key_pressed(KEY_A) or Input.is_key_pressed(KEY_LEFT):
		dir.x -= 1.0
	if Input.is_key_pressed(KEY_D) or Input.is_key_pressed(KEY_RIGHT):
		dir.x += 1.0
	if Input.is_key_pressed(KEY_W) or Input.is_key_pressed(KEY_UP):
		dir.y -= 1.0
	if Input.is_key_pressed(KEY_S) or Input.is_key_pressed(KEY_DOWN):
		dir.y += 1.0

	if dir.length_squared() > 0.0:
		dir = dir.normalized()
		if absf(dir.x) > 0.05:
			anim_sprite.flip_h = dir.x < 0.0

	velocity = dir * move_speed
	move_and_slide()
	global_position.x = clampf(global_position.x, world_bounds.position.x + 12.0, world_bounds.end.x - 12.0)
	global_position.y = clampf(global_position.y, world_bounds.position.y + 12.0, world_bounds.end.y - 4.0)
'''


def export_godot_ysort_scene(
    manifest_path: Path | str,
    godot_project: Path | str,
    scene_name: str = "pixel_town",
    player_sprite_frames: str | None = None,
    player_offset_y: float = -64.0,
) -> dict[str, Any]:
    """Generate a runnable Godot 4 Y-Sort + collision scene from a sliced scene manifest."""
    mpath = Path(manifest_path)
    if not mpath.is_file():
        raise SceneError(f"scene manifest not found: {mpath}")
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    manifest_dir = mpath.parent
    project = Path(godot_project).resolve()

    w, h = int(manifest["size"][0]), int(manifest["size"][1])
    _ensure_godot_project(project, scene_name, (640, 360))

    asset_dest = project / "assets" / "scenes" / scene_name
    asset_dest.mkdir(parents=True, exist_ok=True)

    ext_resources: list[str] = []
    ground_ext_id: str | None = None
    ground_src = manifest.get("ground_source")
    if ground_src and Path(ground_src).is_file():
        g_dst = asset_dest / "ground.png"
        shutil.copy2(ground_src, g_dst)
        g_res = godot._res_path(project, g_dst)
        ground_ext_id = "ext_ground"
        ext_resources.append(f'[ext_resource type="Texture2D" path="{g_res}" id="{ground_ext_id}"]')

    prop_entries: list[dict[str, Any]] = []
    for prop in manifest.get("props", []):
        src = manifest_dir / prop["file"]
        if not src.is_file():
            raise SceneError(f"missing prop PNG: {src}")
        dst = asset_dest / f"{prop['id']}.png"
        shutil.copy2(src, dst)
        res_p = godot._res_path(project, dst)
        ext_id = f"ext_{prop['id']}"
        ext_resources.append(f'[ext_resource type="Texture2D" path="{res_p}" id="{ext_id}"]')
        prop_entries.append({**prop, "res_path": res_p, "ext_id": ext_id})

    script_path = project / "scripts" / "player_walker.gd"
    script_path.write_text(_PLAYER_WALKER_GD, encoding="utf-8")
    script_res = godot._res_path(project, script_path)
    ext_resources.append(f'[ext_resource type="Script" path="{script_res}" id="ext_player_gd"]')

    sf_ext_id: str | None = None
    if player_sprite_frames:
        sf_ext_id = "ext_player_sf"
        ext_resources.append(f'[ext_resource type="SpriteFrames" path="{player_sprite_frames}" id="{sf_ext_id}"]')

    # Data separation in res://data/
    data_path = project / "data" / f"{scene_name}_props.json"
    data_payload = {
        "scene": scene_name,
        "world_size": [w, h],
        "props": [
            {
                "id": p["id"],
                "texture": p["res_path"],
                "bbox": p["bbox"],
                "foot_pivot": p["foot_pivot"],
                "collision_rect": p["collision_rect"],
            }
            for p in prop_entries
        ],
    }
    data_path.write_text(json.dumps(data_payload, indent=2, ensure_ascii=False), encoding="utf-8")

    # SubResources for RectangleShape2D
    sub_resources: list[str] = []
    prop_nodes: list[str] = []
    for p in prop_entries:
        x0, y0, _x1, _y1 = p["bbox"]
        fx, fy = p["foot_pivot"]
        cx0, cy0, cx1, cy1 = p["collision_rect"]
        cw = max(4.0, float(cx1 - cx0))
        ch = max(4.0, float(cy1 - cy0))
        col_center_x = (cx0 + cx1) * 0.5 - fx
        col_center_y = (cy0 + cy1) * 0.5 - fy
        shape_id = f"shape_{p['id']}"
        sub_resources.append(
            f'[sub_resource type="RectangleShape2D" id="{shape_id}"]\n'
            f"size = Vector2({cw:.1f}, {ch:.1f})\n"
        )
        node_name = p["id"].replace("-", "_")
        prop_nodes.append(
            f'[node name="{node_name}" type="StaticBody2D" parent="WorldYSort"]\n'
            f"position = Vector2({fx}, {fy})\n\n"
            f'[node name="Sprite2D" type="Sprite2D" parent="WorldYSort/{node_name}"]\n'
            f"centered = false\n"
            f"offset = Vector2({x0 - fx}, {y0 - fy})\n"
            f'texture = ExtResource("{p["ext_id"]}")\n\n'
            f'[node name="CollisionShape2D" type="CollisionShape2D" parent="WorldYSort/{node_name}"]\n'
            f"position = Vector2({col_center_x:.1f}, {col_center_y:.1f})\n"
            f'shape = SubResource("{shape_id}")\n'
        )

    sub_resources.append(
        '[sub_resource type="RectangleShape2D" id="shape_player_feet"]\n'
        "size = Vector2(22.0, 12.0)\n"
    )

    load_steps = len(ext_resources) + len(sub_resources) + 1
    player_spawn = (w // 2, min(h - 48, int(h * 0.65)))
    sf_line = f'sprite_frames = ExtResource("{sf_ext_id}")\n' if sf_ext_id else ""

    lines: list[str] = [
        f'[gd_scene load_steps={load_steps} format=3]',
        "",
        *ext_resources,
        "",
        *sub_resources,
        f'[node name="{scene_name}" type="Node2D"]',
        "",
    ]
    if ground_ext_id:
        lines += [
            '[node name="Ground" type="Sprite2D" parent="."]',
            "z_index = -10",
            "centered = false",
            f'texture = ExtResource("{ground_ext_id}")',
            "",
        ]
    lines += [
        '[node name="WorldYSort" type="Node2D" parent="."]',
        "y_sort_enabled = true",
        "",
        *prop_nodes,
        '[node name="Player" type="CharacterBody2D" parent="WorldYSort"]',
        f"position = Vector2({player_spawn[0]}, {player_spawn[1]})",
        'script = ExtResource("ext_player_gd")',
        f"world_bounds = Rect2(0, 0, {w}, {h})",
        "",
        '[node name="AnimatedSprite2D" type="AnimatedSprite2D" parent="WorldYSort/Player"]',
        f"offset = Vector2(0, {player_offset_y:.1f})",
        sf_line.rstrip("\n") if sf_line else "# sprite_frames assigned after Phase B",
        "",
        '[node name="FallbackBody" type="ColorRect" parent="WorldYSort/Player"]',
        "offset_left = -10.0",
        "offset_top = -36.0",
        "offset_right = 10.0",
        "offset_bottom = 0.0",
        "color = Color(0.25, 0.72, 0.96, 1)",
        "",
        '[node name="CollisionShape2D" type="CollisionShape2D" parent="WorldYSort/Player"]',
        "position = Vector2(0, -6)",
        'shape = SubResource("shape_player_feet")',
        "",
        '[node name="Camera2D" type="Camera2D" parent="WorldYSort/Player"]',
        "limit_left = 0",
        "limit_top = 0",
        f"limit_right = {w}",
        f"limit_bottom = {h}",
        "position_smoothing_enabled = true",
        "position_smoothing_speed = 6.0",
        "",
    ]
    # Filter out comment placeholder inside node block
    cleaned = [line for line in lines if not line.startswith("# sprite_frames")]
    tscn_path = project / "scenes" / f"{scene_name}.tscn"
    tscn_path.write_text("\n".join(cleaned), encoding="utf-8")

    return {
        "project": str(project),
        "scene": str(tscn_path),
        "data": str(data_path),
        "script": str(script_path),
        "props_exported": len(prop_entries),
    }


def render_ysort_walkthrough_qa(
    manifest_path: Path | str,
    sprite_path: Path | str | None,
    out_path: Path | str,
    foot_margin: int = 16,
) -> Path:
    """Render a 3-panel visual verification sheet proving Y-Sort occlusion and collision bounds."""
    mpath = Path(manifest_path)
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    manifest_dir = mpath.parent
    w, h = int(manifest["size"][0]), int(manifest["size"][1])

    ground_src = manifest.get("ground_source")
    base_bg = post.open_rgba(ground_src) if (ground_src and Path(ground_src).is_file()) else _draw_checkerboard((w, h))
    if base_bg.size != (w, h):
        base_bg = base_bg.resize((w, h), Image.NEAREST)

    if sprite_path and Path(sprite_path).is_file():
        hero = post.open_rgba(sprite_path)
        hero_foot_offset = max(1, hero.height - foot_margin)
    else:
        hero = Image.new("RGBA", (36, 56), (0, 0, 0, 0))
        d = ImageDraw.Draw(hero, "RGBA")
        d.rectangle([8, 18, 28, 52], fill=(60, 175, 250, 255), outline=(15, 25, 45, 255), width=2)
        d.ellipse([8, 4, 28, 22], fill=(245, 220, 195, 255), outline=(15, 25, 45, 255), width=2)
        hero_foot_offset = 54

    props = manifest.get("props", [])
    if not props:
        raise SceneError("manifest has no props to render")

    # Pick largest prop (e.g., cottage/building) for front/behind tests and a second prop for collision
    anchor = max(props, key=lambda p: p["area"])
    ax0, ay0, ax1, ay1 = anchor["bbox"]
    acx0, acy0, acx1, acy1 = anchor["collision_rect"]
    afx, afy = anchor["foot_pivot"]

    # Scenario positions: (label, px, py)
    front_pos = (afx, min(h - 12, afy + 34))
    behind_pos = (afx, max(36, ay0 + int((ay1 - ay0) * 0.45)))
    collide_pos = (min(w - 20, acx1 + 12), int((acy0 + acy1) * 0.5))

    scenarios = [
        ("1) Front (player_y > prop_y)", front_pos),
        ("2) Behind (player_y < prop_y)", behind_pos),
        ("3) Collision Edge Stop", collide_pos),
    ]

    panels: list[Image.Image] = []
    prop_images = {p["id"]: post.open_rgba(manifest_dir / p["file"]) for p in props}
    for title, (px, py) in scenarios:
        frame = base_bg.copy()
        draw_list: list[tuple[int, str, Any]] = []
        for p in props:
            draw_list.append((int(p["foot_pivot"][1]), "prop", p))
        draw_list.append((int(py), "player", (px, py)))
        draw_list.sort(key=lambda item: (item[0], 0 if item[1] == "prop" else 1))

        for _, kind, payload in draw_list:
            if kind == "prop":
                px0, py0, _px1, _py1 = payload["bbox"]
                frame.alpha_composite(prop_images[payload["id"]], dest=(px0, py0))
            else:
                hx = int(px - hero.width // 2)
                hy = int(py - hero_foot_offset)
                # Clamp composite destination cleanly
                crop_x0 = max(0, -hx)
                crop_y0 = max(0, -hy)
                if crop_x0 < hero.width and crop_y0 < hero.height:
                    part = hero.crop((crop_x0, crop_y0, hero.width, hero.height))
                    frame.alpha_composite(part, dest=(max(0, hx), max(0, hy)))

        ov = ImageDraw.Draw(frame, "RGBA")
        # Draw collision boxes on panel 3 (and light outline on all)
        for p in props:
            cx0, cy0, cx1, cy1 = p["collision_rect"]
            alpha = 180 if "Collision" in title else 80
            ov.rectangle([cx0, cy0, cx1 - 1, cy1 - 1], outline=(255, 60, 60, alpha), width=2)
        ov.ellipse([px - 4, py - 4, px + 4, py + 4], fill=(0, 255, 120, 255), outline=(0, 0, 0, 255))
        ov.rectangle([0, 0, w, 34], fill=(0, 0, 0, 185))
        ov.text((10, 10), f"{title}  foot=({px},{py})", fill=(255, 255, 255, 255))
        panels.append(frame)

    panel_w, panel_h = 420, int(round(420 * h / w))
    sheet = Image.new("RGBA", (panel_w * 3 + 24, panel_h + 16), (20, 22, 28, 255))
    for i, panel in enumerate(panels):
        thumb = panel.resize((panel_w, panel_h), Image.NEAREST)
        sheet.paste(thumb, (8 + i * (panel_w + 4), 8))

    out = Path(out_path)
    post.save_png(sheet, out)
    return out
