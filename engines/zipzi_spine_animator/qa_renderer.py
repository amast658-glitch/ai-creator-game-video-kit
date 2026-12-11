"""
Visual QA & Preview Renderer for Zipzi 0.8 (GPU Observation + Contact Sheets + GIF/MP4).

Implements the exact visual self-inspection workflow demonstrated in the Zipzi 0.8 video:
  - Rest Pose + Bone Overlay + Wireframe Topology side-by-side rig inspection sheet
  - Skin Weight Heatmap contact sheet for weighted meshes
  - Multi-frame Animation Contact Sheet (with timecodes) + looping GIF + optional MP4
"""

from __future__ import annotations

import io
import math
import shutil
import subprocess
from pathlib import Path
from typing import Any, Sequence

from PIL import Image, ImageDraw, ImageFont
import zipzi
from zipzi import values as v
from zipzi.docs.recipes import observation_packets, read_all

from runtime_bridge import list_all_meshes, list_all_motions

FFMPEG_CANDIDATES = [
    r"D:\videoout\ComfyUI_windows_portable-G313\ffmpeg-8.0.1-full_build\bin\ffmpeg.exe",
    r"C:\ffmpeg\ffmpeg.exe",
    "ffmpeg",
]


def find_ffmpeg() -> str | None:
    for cand in FFMPEG_CANDIDATES:
        if cand == "ffmpeg":
            found = shutil.which("ffmpeg")
            if found:
                return found
        elif Path(cand).is_file():
            return cand
    return None


def _load_font(size: int = 16) -> ImageFont.ImageFont:
    for p in (
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\consola.ttf",
    ):
        if Path(p).is_file():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def compute_scene_roi(
    session: zipzi.Session,
    *,
    padding_ratio: float = 0.16,
    source: v.QuerySource | None = None,
) -> tuple[float, float, float, float]:
    """Compute a padded Y-up model-space ROI (min_x, min_y, max_x, max_y) covering all enabled meshes."""
    src = source or session.source
    meshes = list_all_meshes(session, source=src)
    targets = tuple(v.ObjectTargetMesh(value=m.id) for m in meshes if m.enabled)
    if not targets:
        targets = tuple(v.ObjectTargetMesh(value=m.id) for m in meshes)
    if not targets:
        return (-256.0, -256.0, 256.0, 256.0)

    # Try exact evaluated SpatialQueryBounds first
    try:
        req = v.SampleRequest(
            input=v.SampleInputParameters(values=({},)),
            queries=(v.SpatialQueryBounds(targets=targets, include_hidden=False),),
        )
        with session.samples(req, source=src) as job:
            job.wait(timeout=30)
            with job.blob() as blob:
                import json
                data = json.loads(read_all(blob))
        bounds = data["frames"][0]["queries"][0]["value"]["model_bounds"]
        if bounds and len(bounds) == 4:
            x0, y0, x1, y1 = [float(c) for c in bounds]
            w = max(x1 - x0, 1.0)
            h = max(y1 - y0, 1.0)
            pad = max(w, h) * padding_ratio
            return (x0 - pad, y0 - pad, x1 + pad, y1 + pad)
    except Exception:
        pass

    # Fallback: base_positions envelope
    xs: list[float] = []
    ys: list[float] = []
    for m in meshes:
        for p in m.base_positions:
            xs.append(p.x)
            ys.append(p.y)
    if not xs:
        return (-256.0, -256.0, 256.0, 256.0)
    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)
    pad = max(x1 - x0, y1 - y0, 1.0) * padding_ratio
    return (x0 - pad, y0 - pad, x1 + pad, y1 + pad)


def _aspect_fit_dims(roi: tuple[float, float, float, float], max_side: int) -> tuple[int, int]:
    w = max(roi[2] - roi[0], 1.0)
    h = max(roi[3] - roi[1], 1.0)
    if w >= h:
        ow = max_side
        oh = max(64, int(round(max_side * h / w)))
    else:
        oh = max_side
        ow = max(64, int(round(max_side * w / h)))
    # Make even for H.264 compatibility
    ow += ow % 2
    oh += oh % 2
    return ow, oh


def _checkerboard(w: int, h: int, cell: int = 16) -> Image.Image:
    bg = Image.new("RGBA", (w, h), (34, 37, 46, 255))
    draw = ImageDraw.Draw(bg)
    c2 = (44, 48, 58, 255)
    for y in range(0, h, cell):
        for x in range(0, w, cell):
            if ((x // cell) + (y // cell)) % 2 == 1:
                draw.rectangle([x, y, x + cell - 1, y + cell - 1], fill=c2)
    return bg


def _composite_on_bg(png_bytes: bytes, bg_mode: str = "checker") -> Image.Image:
    fg = Image.open(io.BytesIO(png_bytes)).convert("RGBA")
    if bg_mode == "checker":
        bg = _checkerboard(fg.width, fg.height)
    else:
        bg = Image.new("RGBA", fg.size, (26, 29, 36, 255))
    return Image.alpha_composite(bg, fg)


def _observe_one(
    session: zipzi.Session,
    sample_input: v.SampleInput,
    view: v.ObservationView,
    *,
    source: v.QuerySource | None = None,
) -> list[bytes]:
    with session.observe(sample_input, view, source=source) as job:
        job.wait(timeout=120)
        with job.blob() as blob:
            packets = observation_packets(read_all(blob))
    return [png for _, png in packets]


def render_rig_qa_sheet(
    session: zipzi.Session,
    out_path: Path,
    *,
    roi: tuple[float, float, float, float] | None = None,
    panel_max_side: int = 640,
    source: v.QuerySource | None = None,
) -> Path:
    """
    Render a 3-panel Rig QA sheet:
      Panel 1: Clean Rest Pose
      Panel 2: Skeleton Bones + Joints + Labels Overlay
      Panel 3: Mesh Wireframe Topology Overlay
    """
    src = source or session.source
    roi = roi or compute_scene_roi(session, source=src)
    pw, ph = _aspect_fit_dims(roi, panel_max_side)
    rest_input = v.SampleInputParameters(values=({},))
    meshes = list_all_meshes(session, source=src)
    mesh_targets = tuple(v.ObjectTargetMesh(value=m.id) for m in meshes if m.enabled)

    views = [
        ("1. Rest Pose", v.ObservationView(width=pw, height=ph, roi=roi)),
        (
            "2. Bones & Joints",
            v.ObservationView(
                width=pw,
                height=ph,
                roi=roi,
                bones=v.BoneOverlay(selection=v.BoneSelection(ids=None), labels=True, axes=False),
            ),
        ),
        (
            "3. Mesh Topology",
            v.ObservationView(
                width=pw,
                height=ph,
                roi=roi,
                topology=v.TopologyOverlay(targets=mesh_targets, wireframe=True),
            ),
        ),
    ]

    header_h = 34
    pad = 10
    canvas_w = len(views) * pw + (len(views) + 1) * pad
    canvas_h = ph + header_h + pad * 2
    sheet = Image.new("RGBA", (canvas_w, canvas_h), (18, 20, 26, 255))
    draw = ImageDraw.Draw(sheet)
    font = _load_font(16)

    for idx, (label, view) in enumerate(views):
        pngs = _observe_one(session, rest_input, view, source=src)
        panel = _composite_on_bg(pngs[0], "checker")
        ox = pad + idx * (pw + pad)
        oy = pad + header_h
        sheet.paste(panel, (ox, oy))
        draw.text((ox + 6, pad + 6), label, fill=(235, 240, 250, 255), font=font)

    out_path = Path(out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(out_path, "PNG")
    return out_path


def render_weights_qa_sheet(
    session: zipzi.Session,
    out_path: Path,
    *,
    mesh_names: Sequence[str] | None = None,
    max_meshes: int = 8,
    cell_side: int = 384,
    source: v.QuerySource | None = None,
) -> Path | None:
    """Render whole-mesh bone weight heatmap contact sheet for weighted meshes."""
    src = source or session.source
    meshes = list_all_meshes(session, source=src)
    weighted = [m for m in meshes if m.skinning is not None and len(m.skinning.vertices) > 0]
    if mesh_names:
        name_set = set(mesh_names)
        weighted = [m for m in weighted if m.name in name_set]
    weighted = weighted[:max_meshes]
    if not weighted:
        return None

    rest_input = v.SampleInputParameters(values=({},))
    cols = min(4, len(weighted))
    rows = math.ceil(len(weighted) / cols)
    header_h = 28
    pad = 8
    sheet = Image.new(
        "RGBA",
        (cols * cell_side + (cols + 1) * pad, rows * (cell_side + header_h) + (rows + 1) * pad),
        (18, 20, 26, 255),
    )
    draw = ImageDraw.Draw(sheet)
    font = _load_font(14)

    for idx, m in enumerate(weighted):
        xs = [p.x for p in m.base_positions]
        ys = [p.y for p in m.base_positions]
        if not xs:
            continue
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        span = max(x1 - x0, y1 - y0, 20.0)
        cx, cy = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
        half = span * 0.62
        m_roi = (cx - half, cy - half, cx + half, cy + half)

        view = v.ObservationView(
            width=cell_side,
            height=cell_side,
            roi=m_roi,
            skin_weights=v.ObservationSkinWeights(mesh_id=m.id),
            bones=v.BoneOverlay(selection=v.BoneSelection(ids=None), labels=False),
        )
        pngs = _observe_one(session, rest_input, view, source=src)
        panel = _composite_on_bg(pngs[0], "dark")
        r = idx // cols
        c = idx % cols
        ox = pad + c * (cell_side + pad)
        oy = pad + r * (cell_side + header_h + pad)
        draw.text((ox + 4, oy + 4), f"{m.name} ({len(m.vertex_ids)}v)", fill=(235, 240, 250, 255), font=font)
        sheet.paste(panel, (ox, oy + header_h))

    out_path = Path(out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(out_path, "PNG")
    return out_path


def render_clip_qa(
    session: zipzi.Session,
    clip_name_or_id: str,
    out_dir: Path,
    *,
    prefix: str | None = None,
    sheet_frames: int = 8,
    gif_fps: int = 15,
    max_side: int = 480,
    make_mp4: bool = False,
    roi: tuple[float, float, float, float] | None = None,
    source: v.QuerySource | None = None,
) -> dict[str, Any]:
    """
    Render:
      1. Multi-frame animation contact sheet (<prefix>_sheet.png)
      2. Smooth looping preview GIF (<prefix>.gif)
      3. Optional H.264 MP4 (<prefix>.mp4) via ffmpeg
    Uses stateless SampleInputClip so frame 0 == t=0.000s exactly.
    """
    src = source or session.source
    motions = list_all_motions(session, source=src)
    clip = next((m for m in motions if m.id == clip_name_or_id or m.name == clip_name_or_id), None)
    if clip is None:
        avail = [m.name for m in motions]
        raise ValueError(f"Clip {clip_name_or_id!r} not found. Available: {avail}")

    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    tag = prefix or clip.name

    roi = roi or compute_scene_roi(session, padding_ratio=0.22, source=src)
    w, h = _aspect_fit_dims(roi, max_side)
    duration = max(float(clip.duration), 0.1)

    # 1. Render GIF frames evenly over [0, duration) for strict seamless loop
    n_gif = max(8, min(60, int(round(duration * gif_fps))))
    gif_times = tuple(round(duration * i / n_gif, 5) for i in range(n_gif))
    gif_input = v.SampleInputClip(clip=clip.id, unit=v.MotionTimeUnit.SECONDS, times=gif_times)
    view = v.ObservationView(width=w, height=h, roi=roi)
    raw_pngs = _observe_one(session, gif_input, view, source=src)

    frames_rgba = [_composite_on_bg(b, "dark") for b in raw_pngs]

    gif_path = out_dir / f"{tag}.gif"
    frame_ms = max(20, int(round(1000.0 * duration / n_gif)))
    pal_frames = [f.convert("RGB").quantize(colors=256, method=Image.Quantize.MEDIANCUT) for f in frames_rgba]
    pal_frames[0].save(
        gif_path,
        save_all=True,
        append_images=pal_frames[1:],
        duration=frame_ms,
        loop=0,
        optimize=True,
    )

    # 2. Build contact sheet by picking evenly spaced frames from rendered sequence
    n_sheet = min(sheet_frames, len(frames_rgba))
    cols = min(4, n_sheet)
    rows = math.ceil(n_sheet / cols)
    pad = 8
    header_h = 26
    sheet = Image.new(
        "RGB",
        (cols * w + (cols + 1) * pad, rows * (h + header_h) + (rows + 1) * pad),
        (18, 20, 26),
    )
    draw = ImageDraw.Draw(sheet)
    font = _load_font(14)

    for s_idx in range(n_sheet):
        f_idx = int(round(s_idx * (len(frames_rgba) - 1) / max(1, n_sheet - 1)))
        t_sec = gif_times[f_idx]
        r = s_idx // cols
        c = s_idx % cols
        ox = pad + c * (w + pad)
        oy = pad + r * (h + header_h + pad)
        draw.text((ox + 4, oy + 4), f"#{s_idx+1}  t={t_sec:.2f}s / {duration:.2f}s", fill=(235, 240, 250), font=font)
        sheet.paste(frames_rgba[f_idx].convert("RGB"), (ox, oy + header_h))

    sheet_path = out_dir / f"{tag}_sheet.png"
    sheet.save(sheet_path, "PNG")

    # 3. Optional MP4 via ffmpeg
    mp4_path = None
    if make_mp4:
        ffmpeg = find_ffmpeg()
        if ffmpeg:
            tmp_frames = out_dir / f"_tmp_{tag}_frames"
            tmp_frames.mkdir(exist_ok=True)
            try:
                for idx, im in enumerate(frames_rgba):
                    im.convert("RGB").save(tmp_frames / f"f_{idx:04d}.png", "PNG")
                mp4_cand = out_dir / f"{tag}.mp4"
                actual_fps = round(n_gif / duration, 3)
                for codec_args in (
                    ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18"],
                    ["-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-q:v", "3"],
                ):
                    cmd = [
                        ffmpeg, "-y",
                        "-framerate", str(actual_fps),
                        "-i", str(tmp_frames / "f_%04d.png"),
                        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                        *codec_args,
                        "-movflags", "+faststart",
                        str(mp4_cand),
                    ]
                    res = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
                    if res.returncode == 0 and mp4_cand.is_file():
                        mp4_path = mp4_cand
                        break
            finally:
                shutil.rmtree(tmp_frames, ignore_errors=True)

    return {
        "clip": clip.name,
        "duration": duration,
        "fps": clip.fps,
        "frameCount": len(frames_rgba),
        "sheetPath": str(sheet_path),
        "gifPath": str(gif_path),
        "mp4Path": str(mp4_path) if mp4_path else None,
    }
