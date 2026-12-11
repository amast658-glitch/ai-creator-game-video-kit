"""Pixel character pipeline: proportion tiers, padded anim canvas, preserve-ends sampler."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from . import godot, post


class CharError(RuntimeError):
    pass


PROPORTION_PRESETS: dict[str, dict[str, Any]] = {
    "16x16": {
        "char_size": (16, 16),
        "canvas_size": (32, 32),
        "palette": 16,
        "foot_margin": 4,
        "label": "16x16 Micro",
        "ratio": "1.5-head chibi micro sprite, bold silhouette, minimal 1px eyes",
    },
    "16x32": {
        "char_size": (16, 32),
        "canvas_size": (48, 48),
        "palette": 20,
        "foot_margin": 6,
        "label": "16x32 Classic RPG",
        "ratio": "2-head classic top-down RPG sprite, compact torso and legs",
    },
    "32x48": {
        "char_size": (32, 48),
        "canvas_size": (64, 64),
        "palette": 24,
        "foot_margin": 8,
        "label": "32x48 Map Standard",
        "ratio": "2.2-head chibi map character, clear hair/ears/outfit blocks",
    },
    "48x64": {
        "char_size": (48, 64),
        "canvas_size": (96, 96),
        "palette": 28,
        "foot_margin": 10,
        "label": "48x64 Action Chibi",
        "ratio": "2.8-head stylized pixel hero, readable hands and footwear",
    },
    "64x96": {
        "char_size": (64, 96),
        "canvas_size": (128, 128),
        "palette": 32,
        "foot_margin": 12,
        "label": "64x96 Side-Scroller",
        "ratio": "3.5-head medium-detail pixel character, distinct fingers/folds",
    },
    "96x128": {
        "char_size": (96, 128),
        "canvas_size": (160, 160),
        "palette": 48,
        "foot_margin": 16,
        "label": "96x128 High-Detail",
        "ratio": "4.5-head high-detail action pixel sprite, crisp facial & cloth shading",
    },
}


FFMPEG_CANDIDATES = (
    os.environ.get("FFMPEG", ""),
    r"C:\ffmpeg\ffmpeg.exe",
    "ffmpeg",
    r"D:\videoout\ComfyUI_windows_portable-G313\ffmpeg-8.0.1-full_build\bin\ffmpeg.exe",
)


def _resolve_ffmpeg() -> str:
    for cand in FFMPEG_CANDIDATES:
        if not cand:
            continue
        exe = cand if Path(cand).is_file() else shutil.which(cand)
        if not exe:
            continue
        try:
            probe = subprocess.run([exe, "-hide_banner", "-version"], capture_output=True, timeout=8)
            if probe.returncode == 0:
                return exe
        except Exception:
            continue
    raise CharError("working ffmpeg binary not found")


def parse_wh(text: str) -> tuple[int, int]:
    parts = text.lower().strip().split("x")
    if len(parts) != 2:
        raise CharError(f"expected WxH, got {text!r}")
    return max(1, int(parts[0])), max(1, int(parts[1]))


def key_border_median(
    image: Image.Image,
    bg_hint: str = "auto",
    tolerance: int = 58,
    despill: float = 0.60,
) -> Image.Image:
    """Remove chroma backdrop using border-pixel median estimation + flood-fill + despill."""
    if bg_hint in ("green", "magenta", "blue", "white", "black"):
        keyed = post.key_background(
            image, color=bg_hint, tolerance=tolerance, despill=despill, border_connected=True
        )
        if bg_hint in ("green", "magenta"):
            karr = np.asarray(keyed, dtype=np.uint8).copy()
            hsv = np.asarray(keyed.convert("HSV"), dtype=np.float32) / 255.0
            center = 85.0 / 255.0 if bg_hint == "green" else 212.0 / 255.0
            hdist = np.minimum(np.abs(hsv[..., 0] - center), 1.0 - np.abs(hsv[..., 0] - center))
            pure_pocket = (hdist <= 0.05) & (hsv[..., 1] >= 0.60) & (hsv[..., 2] >= 0.25)
            karr[pure_pocket, 3] = 0
            keyed = Image.fromarray(karr, mode="RGBA")
        return keyed

    rgba = image.convert("RGBA")
    rgb = np.asarray(rgba.convert("RGB"), dtype=np.float32)
    h, w = rgb.shape[:2]
    border_pixels = np.concatenate(
        [rgb[0, :], rgb[h - 1, :], rgb[:, 0], rgb[:, w - 1]], axis=0
    )
    median_rgb = np.median(border_pixels, axis=0)

    # Detect dominant green/magenta for targeted despill
    mr, mg, mb = float(median_rgb[0]), float(median_rgb[1]), float(median_rgb[2])
    inferred_color = "none"
    if mg > max(mr, mb) + 45:
        inferred_color = "green"
    elif mr > mg + 45 and mb > mg + 45:
        inferred_color = "magenta"
    elif mb > max(mr, mg) + 45:
        inferred_color = "blue"

    if inferred_color != "none":
        keyed = post.key_background(
            rgba, color=inferred_color, tolerance=tolerance, despill=despill, border_connected=True
        )
        # Also clear enclosed pure-chroma pockets (e.g., gaps between legs or under arms)
        if inferred_color in ("green", "magenta"):
            karr = np.asarray(keyed, dtype=np.uint8).copy()
            hsv = np.asarray(keyed.convert("HSV"), dtype=np.float32) / 255.0
            center = 85.0 / 255.0 if inferred_color == "green" else 212.0 / 255.0
            hdist = np.minimum(np.abs(hsv[..., 0] - center), 1.0 - np.abs(hsv[..., 0] - center))
            pure_pocket = (hdist <= 0.05) & (hsv[..., 1] >= 0.60) & (hsv[..., 2] >= 0.25)
            karr[pure_pocket, 3] = 0
            keyed = Image.fromarray(karr, mode="RGBA")
        return keyed

    dist = np.linalg.norm(rgb - median_rgb[None, None, :], axis=2)
    bg_like = dist <= float(tolerance)
    connected = post._flood_from_border(bg_like)
    alpha = np.where(connected, 0.0, 255.0).astype(np.float32)
    alpha_img = Image.fromarray(alpha.astype(np.uint8), mode="L")
    alpha_img = alpha_img.filter(ImageFilter.MinFilter(3))
    out_arr = np.dstack([rgb.astype(np.uint8), np.asarray(alpha_img, dtype=np.uint8)])
    return Image.fromarray(out_arr, mode="RGBA")


def _snap_logical(image: Image.Image, target_wh: tuple[int, int]) -> Image.Image:
    """Crisp downscale to logical pixel grid without soft alpha halos."""
    tw, th = target_wh
    w, h = image.size
    if (w, h) == (tw, th):
        return image
    if w >= tw and h >= th and w % tw == 0 and h % th == 0 and (w // tw) == (h // th):
        step = w // tw
        arr = np.asarray(image, dtype=np.uint8)
        off = step // 2
        sampled = arr[off::step, off::step][:th, :tw]
        return Image.fromarray(sampled, mode="RGBA")
    resized = image.resize((tw, th), Image.BOX)
    arr = np.asarray(resized, dtype=np.uint8).copy()
    arr[..., 3] = np.where(arr[..., 3] >= 128, 255, 0).astype(np.uint8)
    return Image.fromarray(arr, mode="RGBA")


def build_proportion_sheet(
    tier_images: dict[str, Path | str],
    out_path: Path | str,
    display_h: int = 256,
) -> Path:
    """Create a uniform-height nearest-upscaled comparison card across pixel proportion tiers."""
    if not tier_images:
        raise CharError("no tier images provided")

    ordered_keys = [k for k in PROPORTION_PRESETS if k in tier_images] + [
        k for k in tier_images if k not in PROPORTION_PRESETS
    ]
    card_w = max(180, int(round(display_h * 0.85)))
    card_h = display_h + 64
    pad = 16
    sheet = Image.new(
        "RGBA",
        (len(ordered_keys) * (card_w + pad) + pad, card_h + pad * 2),
        (22, 24, 30, 255),
    )
    draw = ImageDraw.Draw(sheet, "RGBA")

    for idx, key in enumerate(ordered_keys):
        path = Path(tier_images[key])
        if not path.is_file():
            raise CharError(f"missing tier image for {key}: {path}")
        sprite = post.open_rgba(path)
        arr = np.asarray(sprite, dtype=np.uint8)
        if np.min(arr[..., 3]) >= 250:
            sprite = key_border_median(sprite, bg_hint="auto")
        sprite = post.trim(sprite, padding=0)
        preset = PROPORTION_PRESETS.get(key, {})
        target_wh = preset.get("char_size", sprite.size)
        scale_fit = min(target_wh[0] / max(1, sprite.width), target_wh[1] / max(1, sprite.height))
        fit_wh = (max(1, int(round(sprite.width * scale_fit))), max(1, int(round(sprite.height * scale_fit))))
        snapped = _snap_logical(sprite, fit_wh)

        # Compute integer nearest scale fitting within card preview area
        avail_w, avail_h = card_w - 24, display_h - 16
        scale = max(1, min(avail_w // max(1, snapped.width), avail_h // max(1, snapped.height)))
        up = post.upscale_nearest(snapped, scale)

        cx = pad + idx * (card_w + pad)
        cy = pad
        draw.rectangle([cx, cy, cx + card_w - 1, cy + card_h - 1], fill=(32, 36, 46, 255), outline=(90, 100, 120, 255), width=2)
        base_y = cy + display_h - 8
        draw.line([(cx + 12, base_y), (cx + card_w - 12, base_y)], fill=(235, 95, 75, 220), width=2)

        px = cx + (card_w - up.width) // 2
        py = base_y - up.height
        sheet.alpha_composite(up, dest=(px, py))

        title = preset.get("label", key)
        draw.text((cx + 12, cy + display_h + 6), title, fill=(245, 245, 250, 255))
        draw.text(
            (cx + 12, cy + display_h + 26),
            f"{snapped.width}x{snapped.height}px ({scale}x)",
            fill=(155, 205, 255, 255),
        )

    out = Path(out_path)
    post.save_png(sheet, out)
    return out


def pad_to_anim_canvas(
    sprite_path: Path | str,
    char_size: tuple[int, int] = (96, 128),
    canvas_size: tuple[int, int] = (160, 160),
    foot_margin: int = 16,
    bg_color: str = "green",
    key_bg: str = "auto",
    video_scale: int = 4,
    out_logical: Path | str = "logical_padded.png",
    out_video_first_frame: Path | str | None = None,
) -> dict[str, Any]:
    """Snap character to char_size and lock its foot pivot inside a larger padded canvas."""
    src = Path(sprite_path)
    if not src.is_file():
        raise CharError(f"sprite not found: {src}")

    img = post.open_rgba(src)
    if key_bg and key_bg != "none":
        img = key_border_median(img, bg_hint=key_bg)
    img = post.trim(img, padding=0)

    # Fit into char_size preserving aspect ratio, then snap to exact logical pixels
    tw, th = char_size
    scale = min(tw / max(1, img.width), th / max(1, img.height))
    fit_w = max(1, int(round(img.width * scale)))
    fit_h = max(1, int(round(img.height * scale)))
    snapped = _snap_logical(img, (fit_w, fit_h))

    cw, ch = canvas_size
    canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    px = (cw - snapped.width) // 2
    py = max(0, ch - foot_margin - snapped.height)
    canvas.alpha_composite(snapped, dest=(px, py))

    out_log_path = Path(out_logical)
    post.save_png(canvas, out_log_path)

    result: dict[str, Any] = {
        "logical": str(out_log_path.resolve()),
        "char_size": [snapped.width, snapped.height],
        "canvas_size": [cw, ch],
        "foot_pivot": [cw // 2, ch - foot_margin],
    }

    if out_video_first_frame is not None:
        bg_rgb = post.BG_COLORS.get(bg_color, (0, 255, 0))
        backdrop = Image.new("RGBA", (cw, ch), (*bg_rgb, 255))
        backdrop.alpha_composite(canvas)
        upscaled = post.upscale_nearest(backdrop, max(1, int(video_scale)))
        out_vid_path = Path(out_video_first_frame)
        post.save_png(upscaled.convert("RGB"), out_vid_path)
        result["video_first_frame"] = str(out_vid_path.resolve())
        result["video_size"] = [upscaled.width, upscaled.height]

    return result


def _preserve_ends_indices(total: int, target: int) -> list[int]:
    if total <= 0:
        raise CharError("no frames available to sample")
    if target <= 1 or total == 1:
        return [0]
    if target >= total:
        return list(range(total))
    indices = [int(round(i * (total - 1) / (target - 1))) for i in range(target)]
    indices[0] = 0
    indices[-1] = total - 1
    return indices


def sample_pixel_animation(
    video_or_dir: Path | str,
    out_dir: Path | str,
    target_frames: int = 12,
    canvas_size: tuple[int, int] = (160, 160),
    foot_margin: int = 16,
    bg_color: str = "auto",
    palette: int = 40,
    upscale: int = 1,
    fps: float = 6.0,
    strategy: str = "preserve_ends",
    godot_project: Path | str | None = None,
    sprite_id: str = "hero_action",
) -> dict[str, Any]:
    """Sample K frames preserving first & last frames, key backdrop, keep uniform canvas pivot."""
    src = Path(video_or_dir)
    out = Path(out_dir)
    frames_out = out / "frames"
    frames_out.mkdir(parents=True, exist_ok=True)
    for old in frames_out.glob("f*.png"):
        old.unlink()

    if src.is_file():
        raw_dir = out / "_raw_frames"
        if raw_dir.exists():
            shutil.rmtree(raw_dir)
        raw_dir.mkdir(parents=True, exist_ok=True)
        ffmpeg = _resolve_ffmpeg()
        cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", str(src), str(raw_dir / "raw_%05d.png")]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            raise CharError(f"ffmpeg extract failed: {res.stderr.strip()}")
        raw_files = sorted(raw_dir.glob("raw_*.png"))
    elif src.is_dir():
        raw_files = sorted(list(src.glob("*.png")) + list(src.glob("*.jpg")))
    else:
        raise CharError(f"input video or frame directory not found: {src}")

    if not raw_files:
        raise CharError(f"no frames found in {src}")

    if strategy != "preserve_ends":
        raise CharError(f"unsupported sampling strategy: {strategy}")
    chosen_idx = _preserve_ends_indices(len(raw_files), target_frames)

    processed: list[Image.Image] = []
    saved_paths: list[Path] = []
    for out_i, src_i in enumerate(chosen_idx):
        raw_img = post.open_rgba(raw_files[src_i])
        keyed = key_border_median(raw_img, bg_hint=bg_color, tolerance=56, despill=0.60)
        snapped = _snap_logical(keyed, canvas_size)
        if palette > 0:
            snapped = post.quantize_rgba(snapped, palette)
        if upscale > 1:
            snapped = post.upscale_nearest(snapped, upscale)
        fpath = frames_out / f"f{out_i:02d}.png"
        post.save_png(snapped, fpath)
        processed.append(snapped)
        saved_paths.append(fpath)

    # Render QA strip with red foot baseline across all frames
    disp_scale = 2 if processed[0].width <= 192 else 1
    cell_w = processed[0].width * disp_scale
    cell_h = processed[0].height * disp_scale
    foot_y_disp = (canvas_size[1] - foot_margin) * upscale * disp_scale
    cols = min(6, len(processed))
    rows = (len(processed) + cols - 1) // cols
    strip = Image.new("RGBA", (cols * cell_w, rows * (cell_h + 20)), (24, 26, 34, 255))
    draw = ImageDraw.Draw(strip, "RGBA")
    for idx, frame in enumerate(processed):
        r, c = divmod(idx, cols)
        x0 = c * cell_w
        y0 = r * (cell_h + 20)
        disp = post.upscale_nearest(frame, disp_scale)
        strip.alpha_composite(disp, dest=(x0, y0 + 18))
        draw.line([(x0, y0 + 18 + foot_y_disp), (x0 + cell_w - 1, y0 + 18 + foot_y_disp)], fill=(255, 60, 60, 210), width=1)
        draw.rectangle([x0, y0, x0 + cell_w - 1, y0 + cell_h + 19], outline=(65, 72, 88, 255), width=1)
        draw.text((x0 + 4, y0 + 2), f"f{idx:02d} (#{chosen_idx[idx]})", fill=(230, 235, 245, 255))

    qa_strip = out / "qa_strip.png"
    post.save_png(strip, qa_strip)

    # Render looping GIF preview (composite onto dark neutral slate for transparent GIF cleanliness)
    gif_frames: list[Image.Image] = []
    for frame in processed:
        bg = Image.new("RGBA", frame.size, (32, 36, 46, 255))
        bg.alpha_composite(frame)
        gif_frames.append(bg.resize((frame.width * disp_scale, frame.height * disp_scale), Image.NEAREST).convert("RGB"))
    qa_gif = out / "qa_preview.gif"
    duration_ms = max(40, int(round(1000.0 / max(1.0, fps))))
    gif_frames[0].save(
        qa_gif,
        save_all=True,
        append_images=gif_frames[1:],
        duration=duration_ms,
        loop=0,
    )

    godot_export: dict[str, Any] | None = None
    if godot_project is not None:
        proj = Path(godot_project).resolve()
        if not (proj / "project.godot").is_file():
            raise CharError(f"not a Godot project: {proj}")
        dest_dir = proj / "assets" / "sprites" / sprite_id
        dest_dir.mkdir(parents=True, exist_ok=True)
        copied: list[Path] = []
        for fp in saved_paths:
            dst = dest_dir / fp.name
            shutil.copy2(fp, dst)
            copied.append(dst)
        tres_path = dest_dir / f"{sprite_id}.tres"
        godot.write_sprite_frames(tres_path, sprite_id, copied, proj, speed=fps, loop=True)
        godot._set_project_setting(proj / "project.godot", 0)
        godot_export = {
            "frames_dir": str(dest_dir),
            "sprite_frames": godot._res_path(proj, tres_path),
            "tres_file": str(tres_path),
        }

    manifest = {
        "schema": 1,
        "source": str(src.resolve()),
        "total_raw_frames": len(raw_files),
        "sampled_indices": chosen_idx,
        "frame_count": len(processed),
        "canvas_size": list(canvas_size),
        "foot_pivot": [canvas_size[0] // 2, canvas_size[1] - foot_margin],
        "fps": fps,
        "qa_strip": str(qa_strip.resolve()),
        "qa_preview_gif": str(qa_gif.resolve()),
        "frames": [str(p.resolve()) for p in saved_paths],
        "godot": godot_export,
    }
    (out / "anim_manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest
