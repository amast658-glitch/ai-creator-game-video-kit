"""
Unified Zipzi 0.8 Python Runtime Bridge (Local Native + Connected Desktop Editor).

Handles:
  - Isolated site-packages bootstrap
  - Switching seamlessly between headless zipzi.local() and live zipzi.connect()
  - Safe paginated queries (avoiding RESOURCE_LIMIT on dense meshes)
  - Spine 3.8 import staging (.atlas.txt alias + straight-alpha PMA auto-detection)
  - World-space bone kinematics & world-to-parent-local delta projection
  - Native Spine Bezier ScalarTrack / SkeletalMotion builders with strict loop continuity
"""

from __future__ import annotations

import contextlib
import json
import math
import os
import shutil
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator, Sequence
from uuid import uuid4

# Ensure local isolated site-packages are importable even without PYTHONPATH
_THIS_DIR = Path(__file__).resolve().parent
_SITE_PKGS = _THIS_DIR / "site-packages"
if _SITE_PKGS.is_dir() and str(_SITE_PKGS) not in sys.path:
    sys.path.insert(0, str(_SITE_PKGS))

import numpy as np
from PIL import Image
import zipzi
from zipzi import values as v
from zipzi.values import rig as vrig
from zipzi.docs.recipes import observation_packets, read_all

EDITOR_EXE = _THIS_DIR / "editor" / "app" / "zipzi-editor.exe"


def _detect_straight_alpha(png_path: Path) -> bool:
    """Return True if PNG appears to use straight (non-premultiplied) alpha."""
    try:
        im = Image.open(png_path).convert("RGBA")
        arr = np.asarray(im)
        # In premultiplied alpha, R,G,B <= A (within rounding tolerance ~2).
        # If any semi-transparent pixels have max(R,G,B) > A + 6, it is straight alpha.
        semi = arr[(arr[:, :, 3] > 8) & (arr[:, :, 3] < 245)]
        if len(semi) == 0:
            return True
        max_rgb = semi[:, :3].max(axis=1).astype(np.int32)
        alpha = semi[:, 3].astype(np.int32)
        exceed_ratio = float((max_rgb > alpha + 6).mean())
        return exceed_ratio > 0.05
    except Exception:
        return True


def stage_spine_import(spine_json_path: Path, stage_dir: Path) -> Path:
    """
    Stage a Spine 3.5–4.3 JSON + Atlas/Images into stage_dir so Zipzi imports cleanly:
      - Normalizes `<stem>.atlas.txt` -> `<stem>.atlas`
      - Auto-injects `pma: false` on unmarked Spine 3.8 straight-alpha atlas pages
      - Copies sibling PNGs / images/ folder
    """
    spine_json_path = Path(spine_json_path).resolve()
    src_dir = spine_json_path.parent
    stage_dir = Path(stage_dir).resolve()
    stage_dir.mkdir(parents=True, exist_ok=True)

    dst_json = stage_dir / spine_json_path.name
    shutil.copy2(spine_json_path, dst_json)

    # Copy images/ folder if present
    src_images = src_dir / "images"
    if src_images.is_dir():
        dst_images = stage_dir / "images"
        if dst_images.exists():
            shutil.rmtree(dst_images)
        shutil.copytree(src_images, dst_images)

    # Copy sibling PNGs
    for png in src_dir.glob("*.png"):
        shutil.copy2(png, stage_dir / png.name)

    # Find matching atlas (.atlas or .atlas.txt)
    stem = spine_json_path.stem
    atlas_src = None
    for cand in (
        src_dir / f"{stem}.atlas",
        src_dir / f"{stem}.atlas.txt",
        *sorted(src_dir.glob("*.atlas")),
        *sorted(src_dir.glob("*.atlas.txt")),
    ):
        if cand.is_file():
            atlas_src = cand
            break

    if atlas_src is not None:
        raw_text = atlas_src.read_text(encoding="utf-8")
        # Inject pma: false if unmarked & texture is straight alpha
        lines = raw_text.splitlines()
        out_lines: list[str] = []
        i = 0
        while i < len(lines):
            line = lines[i]
            out_lines.append(line)
            stripped = line.strip()
            if stripped.lower().endswith(".png"):
                # Look ahead through page header lines
                header_block: list[str] = []
                j = i + 1
                has_pma = False
                while j < len(lines) and ":" in lines[j] and not lines[j].startswith(" "):
                    header_block.append(lines[j])
                    if lines[j].strip().lower().startswith("pma:"):
                        has_pma = True
                    j += 1
                out_lines.extend(header_block)
                if not has_pma:
                    png_cand = stage_dir / stripped
                    if png_cand.is_file() and _detect_straight_alpha(png_cand):
                        out_lines.append("pma: false")
                i = j
                continue
            i += 1
        dst_atlas = stage_dir / f"{stem}.atlas"
        dst_atlas.write_text("\n".join(out_lines) + "\n", encoding="utf-8")

    return dst_json


@contextlib.contextmanager
def open_zipzi_runtime(
    mode: str = "local",
    *,
    endpoint: str | None = None,
    texture_budget_bytes: int = 512 * 1024 * 1024,
) -> Iterator[zipzi.Runtime]:
    """Open either headless zipzi.local() or connected desktop zipzi.connect()."""
    if mode == "connect":
        kwargs: dict[str, Any] = {}
        if endpoint:
            kwargs["endpoint"] = endpoint
        with zipzi.connect(**kwargs) as rt:
            yield rt
    elif mode == "local":
        with zipzi.local(observation_texture_rgba_bytes=texture_budget_bytes) as rt:
            yield rt
    else:
        raise ValueError(f"Unsupported mode: {mode!r} (expected 'local' or 'connect')")


def attach_or_create_session(
    rt: zipzi.Runtime,
    *,
    mode: str = "local",
    project_path: Path | None = None,
    session_index: int = 0,
) -> zipzi.Session:
    """Attach to running Editor session in connect mode, or open/create session in local mode."""
    if mode == "connect":
        sessions = rt.sessions.list()
        if not sessions:
            raise RuntimeError(
                "No open document in Zipzi Desktop Editor. Open a project in Zipzi Editor first."
            )
        return rt.sessions.attach(sessions[session_index].id)

    if project_path is not None:
        p = Path(project_path).resolve()
        if p.suffix.lower() == ".zipzi":
            return rt.sessions.open(p)
        session = rt.sessions.create()
        if p.suffix.lower() == ".psd":
            with session.import_project(p, v.ImportFormat.PSD) as job:
                job.wait()
            return session
        if p.suffix.lower() in (".json", ".skel"):
            tmp_dir = Path(tempfile.mkdtemp(prefix="zipzi_spine_stage_"))
            try:
                staged = stage_spine_import(p, tmp_dir)
                with session.import_project(staged, v.ImportFormat.SPINE) as job:
                    job.wait()
            finally:
                shutil.rmtree(tmp_dir, ignore_errors=True)
            return session
        raise ValueError(f"Unsupported input file format: {p.suffix}")

    return rt.sessions.create()


# ---------------- Safe Paginated Queries (Avoiding RESOURCE_LIMIT) ----------------

def query_all_collection(
    session: zipzi.Session,
    kind: v.ObjectKind,
    record_cls: type,
    *,
    page_size: int = 32,
    source: v.QuerySource | None = None,
) -> list[Any]:
    """Paginate any ObjectKind safely, auto-shrinking page_size on RESOURCE_LIMIT."""
    src = source or session.source
    items: list[Any] = []
    offset = 0
    limit = page_size
    while True:
        try:
            page = session.query(
                v.QueryCollection(kind=kind, offset=offset, limit=limit),
                source=src,
            )
        except Exception as exc:
            if "RESOURCE_LIMIT" in str(exc) and limit > 1:
                limit = max(1, limit // 2)
                continue
            raise
        items.extend(page.records(record_cls))
        next_offset = page.value["next_offset"]
        if next_offset is None:
            break
        offset = next_offset
    return items


def list_all_parts(session: zipzi.Session, source: v.QuerySource | None = None) -> list[v.Part]:
    return query_all_collection(session, v.ObjectKind.PART, v.Part, page_size=64, source=source)


def list_all_meshes(session: zipzi.Session, source: v.QuerySource | None = None) -> list[v.Mesh]:
    return query_all_collection(session, v.ObjectKind.MESH, v.Mesh, page_size=8, source=source)


def list_all_bones(session: zipzi.Session, source: v.QuerySource | None = None) -> list[vrig.BoneRecord]:
    return query_all_collection(session, v.ObjectKind.BONE, vrig.BoneRecord, page_size=64, source=source)


def list_all_slots(session: zipzi.Session, source: v.QuerySource | None = None) -> list[vrig.Slot]:
    return query_all_collection(session, v.ObjectKind.SLOT, vrig.Slot, page_size=64, source=source)


def list_all_skins(session: zipzi.Session, source: v.QuerySource | None = None) -> list[vrig.SkinRecord]:
    return query_all_collection(session, v.ObjectKind.SKIN, vrig.SkinRecord, page_size=32, source=source)


def list_all_motions(session: zipzi.Session, source: v.QuerySource | None = None) -> list[v.MotionSummary]:
    src = source or session.source
    out: list[v.MotionSummary] = []
    offset = 0
    while True:
        page = session.query(v.QueryMotionSummaries(offset=offset, limit=64), source=src)
        out.extend(page.records(v.MotionSummary))
        next_offset = page.value["next_offset"]
        if next_offset is None:
            break
        offset = next_offset
    return out


# ---------------- World-Space Bone Kinematics Helpers (Solving P2-1) ----------------

@dataclass
class BoneWorld:
    id: str
    name: str
    parent_id: str | None
    x: float
    y: float
    rotation_deg: float
    length: float
    # 2x2 linear matrix columns (a,c) = x-axis, (b,d) = y-axis
    a: float
    b: float
    c: float
    d: float

    @property
    def tip(self) -> tuple[float, float]:
        return (self.x + self.a * self.length, self.y + self.c * self.length)

    def world_to_local(self, wx: float, wy: float) -> tuple[float, float]:
        dx = wx - self.x
        dy = wy - self.y
        det = self.a * self.d - self.b * self.c
        if abs(det) < 1e-9:
            return (0.0, 0.0)
        inv = 1.0 / det
        lx = (dx * self.d - dy * self.b) * inv
        ly = (dy * self.a - dx * self.c) * inv
        return (lx, ly)

    def world_vec_to_local(self, dwx: float, dwy: float) -> tuple[float, float]:
        det = self.a * self.d - self.b * self.c
        if abs(det) < 1e-9:
            return (0.0, 0.0)
        inv = 1.0 / det
        lx = (dwx * self.d - dwy * self.b) * inv
        ly = (dwy * self.a - dwx * self.c) * inv
        return (lx, ly)


def compute_bone_worlds(bones: Sequence[vrig.BoneRecord | vrig.Bone]) -> dict[str, BoneWorld]:
    """Compute setup-pose world transforms for all bones in hierarchy order."""
    by_id: dict[str, vrig.Bone] = {}
    for item in bones:
        b = item.bone if isinstance(item, vrig.BoneRecord) else item
        by_id[b.id] = b

    solved: dict[str, BoneWorld] = {}

    def solve(bid: str) -> BoneWorld:
        if bid in solved:
            return solved[bid]
        b = by_id[bid]
        s = b.setup
        rad = math.radians(s.rotation)
        rad_y = math.radians(s.rotation + 90.0 + s.shear_y)
        rad_x = math.radians(s.rotation + s.shear_x)
        la = math.cos(rad_x) * s.scale_x
        lc = math.sin(rad_x) * s.scale_x
        lb = math.cos(rad_y) * s.scale_y
        ld = math.sin(rad_y) * s.scale_y

        if b.parent_id and b.parent_id in by_id:
            p = solve(b.parent_id)
            wx = p.x + p.a * s.x + p.b * s.y
            wy = p.y + p.c * s.x + p.d * s.y
            wa = p.a * la + p.b * lc
            wb = p.a * lb + p.b * ld
            wc = p.c * la + p.d * lc
            wd = p.c * lb + p.d * ld
            wrot = p.rotation_deg + s.rotation
        else:
            wx, wy = s.x, s.y
            wa, wb, wc, wd = la, lb, lc, ld
            wrot = s.rotation

        bw = BoneWorld(
            id=b.id,
            name=b.name,
            parent_id=b.parent_id,
            x=wx,
            y=wy,
            rotation_deg=wrot,
            length=b.length,
            a=wa,
            b=wb,
            c=wc,
            d=wd,
        )
        solved[bid] = bw
        return bw

    for bid in by_id:
        solve(bid)
    return solved


def world_delta_to_bone_translate(
    bone_id: str,
    dwx: float,
    dwy: float,
    worlds: dict[str, BoneWorld],
) -> tuple[float, float]:
    """
    Convert a desired world-space translation offset (dwx, dwy) for `bone_id`
    into its parent bone's local (tx, ty) channel offsets (solving Zipzi P2-1!).
    """
    bw = worlds[bone_id]
    if bw.parent_id and bw.parent_id in worlds:
        parent = worlds[bw.parent_id]
        return parent.world_vec_to_local(dwx, dwy)
    return (dwx, dwy)


# ---------------- Native Spine Bezier Track Builders ----------------

def make_scalar_track(
    bone_id: str,
    channel: v.BoneChannel,
    keyframes: Sequence[tuple[float, float]],
    *,
    ease: str = "smooth",
) -> v.ScalarTrack:
    """
    Build a Zipzi ScalarTrack with native spine_bezier cubic handles.
    `keyframes`: sorted sequence of (time_sec, value).
    `ease`:
      - "smooth": symmetric ease-in-out (flat tangents at extrema, C1 continuous)
      - "sine":   sine-like cubic handles (0.36, 0.64)
      - "linear": straight linear interpolation
      - "stepped": stepped hold
    """
    assert len(keyframes) >= 1, "At least one keyframe required"
    pts = [(float(t), float(val)) for t, val in keyframes]
    t0, v0 = pts[0]
    segments: list[v.ScalarSegment] = []

    for i in range(len(pts) - 1):
        ta, va = pts[i]
        tb, vb = pts[i + 1]
        dt = tb - ta
        if ease == "stepped":
            segments.append(
                v.ScalarSegment(
                    key_id=str(uuid4()),
                    end=v.MotionPoint(time=tb, value=vb),
                    stepped=True,
                )
            )
        elif ease == "linear" or dt <= 1e-6:
            segments.append(
                v.ScalarSegment(
                    key_id=str(uuid4()),
                    end=v.MotionPoint(time=tb, value=vb),
                    stepped=False,
                )
            )
        else:
            # Smooth ease-in-out: control points horizontal at endpoints
            h = 0.364 if ease == "sine" else 0.333
            c1 = v.MotionPoint(time=ta + dt * h, value=va)
            c2 = v.MotionPoint(time=tb - dt * h, value=vb)
            segments.append(
                v.ScalarSegment(
                    key_id=str(uuid4()),
                    end=v.MotionPoint(time=tb, value=vb),
                    stepped=False,
                    spine_bezier=(c1, c2),
                )
            )

    return v.ScalarTrack(
        id=str(uuid4()),
        initial_key_id=str(uuid4()),
        target=bone_id,
        channel=v.ChannelBone(value=channel),
        curve=v.ScalarCurve(
            initial=v.MotionPoint(time=t0, value=v0),
            segments=tuple(segments),
        ),
    )


def make_wave_keyframes(
    duration: float,
    amplitude: float,
    *,
    cycles: int = 1,
    phase: float = 0.0,
    offset: float = 0.0,
    samples_per_cycle: int = 4,
) -> list[tuple[float, float]]:
    """
    Generate strictly loop-aligned sinusoidal keyframes over [0, duration]
    so value(0) == value(duration) to float precision.
    """
    n = max(4, cycles * samples_per_cycle)
    out: list[tuple[float, float]] = []
    for i in range(n + 1):
        frac = i / n
        t = duration * frac
        angle = 2.0 * math.pi * (cycles * frac) + phase
        val = offset + amplitude * math.sin(angle)
        if i == n:
            val = out[0][1]
        out.append((round(t, 5), round(val, 5)))
    return out


def build_skeletal_motion_clip(
    name: str,
    duration: float,
    scalar_tracks: Sequence[v.ScalarTrack],
    *,
    fps: float = 30.0,
    looping: bool = True,
    clip_id: str | None = None,
) -> v.MotionClip:
    """Create a complete Zipzi MotionClip with SkeletalMotion channels."""
    return v.MotionClip(
        id=clip_id or str(uuid4()),
        name=name,
        duration=float(duration),
        fps=float(fps),
        looping=bool(looping),
        restricted_beziers=False,
        fade_in=0.0,
        fade_out=0.0,
        track_order=(),
        tracks=(),
        events=(),
        extensions={},
        meta_extensions={},
        skeletal=v.SkeletalMotion(
            binding_name=name,
            channels=v.SkeletalChannels(
                scalars=tuple(scalar_tracks),
                attachments=(),
            ),
        ),
    )
