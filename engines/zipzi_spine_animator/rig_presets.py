"""
AI-Driven Spine Rigging, Adaptive Single-Boundary Meshing, Gaussian Arc-Length Skinning,
and Looping Animation Presets for Zipzi 0.8.

Covers BOTH core workflows:
  - Scene A (`auto_rig_character`):
      Takes a layered PSD (from anime-part-splitter or Photoshop/CSP) ->
      creates Part -> adaptive single-boundary remesh -> anatomical skeleton ->
      Gaussian arc-length smooth skinning & cross-layer joint sync ->
      Spine slots & default skin -> looping `idle` & `walk` animations.
  - Scene B (`animate_existing_rig`):
      Takes an existing Spine 3.8 project imported into Zipzi (e.g. testing-05) ->
      inspects existing bones & world axes -> authors new smooth Bezier looping animations
      (e.g. `ai_idle`, `ai_bounce`) without breaking any existing clips!
"""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import replace
from pathlib import Path
from typing import Any, Sequence
from uuid import uuid4

import numpy as np
import zipzi
from zipzi import values as v
from zipzi.values import meshes as vmesh
from zipzi.values import rig as vrig
from zipzi.docs.recipes import psd_layer_remesh, read_all

from runtime_bridge import (
    BoneWorld,
    build_skeletal_motion_clip,
    compute_bone_worlds,
    list_all_bones,
    list_all_meshes,
    list_all_motions,
    list_all_parts,
    list_all_skins,
    list_all_slots,
    make_scalar_track,
    make_wave_keyframes,
    world_delta_to_bone_translate,
)


# ---------------- Geometry & Single-Boundary Verification ----------------

def check_single_boundary(triangles: Sequence[Sequence[int]]) -> tuple[bool, int]:
    """
    Verify that a triangle mesh has exactly ONE simple closed outer boundary loop
    (a strict prerequisite for Spine mesh hull export!).
    Returns (is_valid_single_boundary, boundary_loop_count).
    """
    if not triangles:
        return False, 0

    edge_counts: dict[tuple[int, int], int] = defaultdict(int)
    for tri in triangles:
        a, b, c = int(tri[0]), int(tri[1]), int(tri[2])
        for u, w in ((a, b), (b, c), (c, a)):
            key = (u, w) if u < w else (w, u)
            edge_counts[key] += 1

    adj: dict[int, list[int]] = defaultdict(list)
    for (u, w), cnt in edge_counts.items():
        if cnt == 1:
            adj[u].append(w)
            adj[w].append(u)

    if not adj:
        return False, 0

    # Non-manifold boundary vertex check (pinched figure-8 vertices break Spine hull)
    for deg in adj.values():
        if len(deg) != 2:
            return False, 2

    visited: set[int] = set()
    loops = 0
    for start in adj:
        if start in visited:
            continue
        loops += 1
        stack = [start]
        while stack:
            cur = stack.pop()
            if cur in visited:
                continue
            visited.add(cur)
            for nb in adj[cur]:
                if nb not in visited:
                    stack.append(nb)

    return loops == 1, loops


def _mesh_bbox(mesh: v.Mesh) -> tuple[float, float, float, float]:
    xs = [p.x for p in mesh.base_positions]
    ys = [p.y for p in mesh.base_positions]
    return (min(xs), min(ys), max(xs), max(ys))


def _build_grid_remesh(mesh: v.Mesh, nx: int = 6, ny: int = 8) -> v.CommandRemesh:
    """
    Build a guaranteed single-boundary subdivided quad grid covering the layer's original quad.
    Used as an automatic fallback when a layer has multiple disconnected islands (e.g. unsplit
    legs/boots/hair clips) that would otherwise fail Spine single-hull export!
    """
    x0, y0, x1, y1 = _mesh_bbox(mesh)
    u0 = min(uv.x for uv in mesh.uvs)
    u1 = max(uv.x for uv in mesh.uvs)
    v0 = min(uv.y for uv in mesh.uvs)
    v1 = max(uv.y for uv in mesh.uvs)

    # Check UV-Y orientation relative to world-Y on original mesh
    # In PSD imports, top-of-mesh (max y) maps to v=0 or v=1; match original mapping!
    y_by_v = sorted(zip([p.y for p in mesh.base_positions], [uv.y for uv in mesh.uvs]))
    v_at_ymin = y_by_v[0][1]
    v_at_ymax = y_by_v[-1][1]
    x_by_u = sorted(zip([p.x for p in mesh.base_positions], [uv.x for uv in mesh.uvs]))
    u_at_xmin = x_by_u[0][1]
    u_at_xmax = x_by_u[-1][1]

    start_id = max(mesh.vertex_ids, default=-1) + 1
    vertex_ids: list[int] = []
    positions: list[v.Vec2] = []
    uvs: list[v.Vec2] = []

    for j in range(ny + 1):
        fy = j / ny
        py = y0 + (y1 - y0) * fy
        pv = v_at_ymin + (v_at_ymax - v_at_ymin) * fy
        for i in range(nx + 1):
            fx = i / nx
            px = x0 + (x1 - x0) * fx
            pu = u_at_xmin + (u_at_xmax - u_at_xmin) * fx
            vid = start_id + j * (nx + 1) + i
            vertex_ids.append(vid)
            positions.append(v.Vec2(x=px, y=py))
            uvs.append(v.Vec2(x=pu, y=pv))

    triangles: list[tuple[int, int, int]] = []
    for j in range(ny):
        for i in range(nx):
            a = vertex_ids[j * (nx + 1) + i]
            b = vertex_ids[j * (nx + 1) + (i + 1)]
            c = vertex_ids[(j + 1) * (nx + 1) + (i + 1)]
            d = vertex_ids[(j + 1) * (nx + 1) + i]
            triangles.append((a, b, c))
            triangles.append((a, c, d))

    # Boundary CCW loop
    boundary: list[int] = []
    for i in range(nx):
        boundary.append(vertex_ids[i])
    for j in range(ny):
        boundary.append(vertex_ids[j * (nx + 1) + nx])
    for i in range(nx, 0, -1):
        boundary.append(vertex_ids[ny * (nx + 1) + i])
    for j in range(ny, 0, -1):
        boundary.append(vertex_ids[j * (nx + 1)])

    geom = v.MeshGeometry(
        vertex_ids=tuple(vertex_ids),
        positions=tuple(positions),
        uvs=tuple(uvs),
        triangles=tuple(triangles),
        meshing=v.MeshMeshing(boundary=tuple(boundary), constraints=()),
    )
    return v.CommandRemesh(mesh=mesh.id, geometry=geom)


def adaptive_remesh_safe(
    session: zipzi.Session,
    mesh: v.Mesh,
    *,
    edge_spacing: int = 16,
    interior_spacing: int = 22,
    fallback_grid: tuple[int, int] = (6, 8),
) -> tuple[v.CommandRemesh, str]:
    """
    Generate an adaptive contour-clipped mesh via Zipzi's native generator, verifying strict
    single-boundary topology for Spine export. Automatically retries with wider wrap or
    falls back to a clean subdivided grid if the layer has holes/multiple islands.
    """
    source = session.source
    attempts = [
        {"fill_algorithm": "graded_poisson", "edge_spacing": edge_spacing, "interior_spacing": interior_spacing, "outer_margin": 4},
        {"fill_algorithm": "simple_triangles", "edge_spacing": edge_spacing + 4, "interior_spacing": interior_spacing + 6, "outer_margin": 8, "wrap": 20},
    ]
    for idx, cfg in enumerate(attempts):
        try:
            cmd = psd_layer_remesh(session, mesh.id, source=source, settings=cfg, stage="full")
            ok, loops = check_single_boundary(cmd.geometry.triangles)
            if ok and 4 <= len(cmd.geometry.vertex_ids) <= 900:
                return cmd, f"adaptive_{cfg['fill_algorithm']}_v{len(cmd.geometry.vertex_ids)}"
        except Exception:
            continue

    cmd = _build_grid_remesh(mesh, nx=fallback_grid[0], ny=fallback_grid[1])
    return cmd, f"grid_{fallback_grid[0]}x{fallback_grid[1]}_v{len(cmd.geometry.vertex_ids)}"


# ---------------- Smooth Gaussian Arc-Length & Multi-Bone Skinning ----------------

def _point_to_segment_projection(
    px: float, py: float, x0: float, y0: float, x1: float, y1: float
) -> tuple[float, float]:
    """Return (dist, t_clamped in [0, 1]) from point (px, py) to segment (x0, y0)-(x1, y1)."""
    dx, dy = x1 - x0, y1 - y0
    seg_sq = dx * dx + dy * dy
    if seg_sq < 1e-8:
        return math.hypot(px - x0, py - y0), 0.0
    t = ((px - x0) * dx + (py - y0) * dy) / seg_sq
    t_clamped = max(0.0, min(1.0, t))
    proj_x = x0 + t_clamped * dx
    proj_y = y0 + t_clamped * dy
    return math.hypot(px - proj_x, py - proj_y), t_clamped


def build_chain_skinning(
    mesh: v.Mesh,
    bone_ids: Sequence[str],
    worlds: dict[str, BoneWorld],
    *,
    sigma_ratio: float = 0.42,
    max_influences: int = 4,
) -> vmesh.MeshSkinning:
    """
    Compute smooth Gaussian arc-length weights along a bone chain `[b0, b1, ..., bk-1]`.
    Projects each vertex onto the chain polyline, assigns smooth overlapping Gaussian
    weights centered at each bone's midpoint along the chain, and stores exact bone-local
    bind positions so setup pose distortion is strictly zero.
    """
    n_bones = len(bone_ids)
    assert n_bones >= 1
    segs = []
    cum_lengths = [0.0]
    for bid in bone_ids:
        bw = worlds[bid]
        tx, ty = bw.tip
        seg_len = max(math.hypot(tx - bw.x, ty - bw.y), 1.0)
        segs.append((bw.x, bw.y, tx, ty, seg_len))
        cum_lengths.append(cum_lengths[-1] + seg_len)
    total_len = max(cum_lengths[-1], 1.0)
    # Bone centers along normalized arc length [0, 1]
    centers = [
        (cum_lengths[i] + 0.5 * segs[i][4]) / total_len for i in range(n_bones)
    ]
    sigma = max(sigma_ratio / max(n_bones - 1, 1), 0.14) if n_bones > 1 else 1.0

    skin_verts: list[vmesh.MeshSkinVertex] = []
    for vid, pos in zip(mesh.vertex_ids, mesh.base_positions):
        px, py = pos.x, pos.y
        if n_bones == 1:
            bw = worlds[bone_ids[0]]
            lx, ly = bw.world_to_local(px, py)
            skin_verts.append(
                vmesh.MeshSkinVertex(
                    vertex_id=vid,
                    influences=(
                        vmesh.MeshSkinInfluence(
                            id=0,
                            bind=vmesh.BoneInfluence(
                                bone_id=bone_ids[0],
                                local=v.Vec2(x=lx, y=ly),
                                weight=1.0,
                            ),
                        ),
                    ),
                )
            )
            continue

        # Find nearest segment along chain to determine arc-length parameter s in [0, 1]
        best_dist = float("inf")
        best_s = 0.0
        for i, (x0, y0, x1, y1, slen) in enumerate(segs):
            d, t = _point_to_segment_projection(px, py, x0, y0, x1, y1)
            if d < best_dist:
                best_dist = d
                best_s = (cum_lengths[i] + t * slen) / total_len

        raw_w = [
            (bone_ids[i], math.exp(-0.5 * ((best_s - centers[i]) / sigma) ** 2))
            for i in range(n_bones)
        ]
        raw_w.sort(key=lambda item: item[1], reverse=True)
        raw_w = [(bid, w) for bid, w in raw_w[:max_influences] if w >= 0.015]
        if not raw_w:
            raw_w = [(bone_ids[0], 1.0)]
        w_sum = sum(w for _, w in raw_w)
        infs = []
        for idx, (bid, w) in enumerate(raw_w):
            bw = worlds[bid]
            lx, ly = bw.world_to_local(px, py)
            infs.append(
                vmesh.MeshSkinInfluence(
                    id=idx,
                    bind=vmesh.BoneInfluence(
                        bone_id=bid,
                        local=v.Vec2(x=lx, y=ly),
                        weight=round(w / w_sum, 6),
                    ),
                )
            )
        skin_verts.append(vmesh.MeshSkinVertex(vertex_id=vid, influences=tuple(infs)))

    return vmesh.MeshSkinning(vertices=tuple(skin_verts))


def build_spatial_multi_bone_skinning(
    mesh: v.Mesh,
    bone_ids: Sequence[str],
    worlds: dict[str, BoneWorld],
    *,
    falloff: float = 48.0,
    max_influences: int = 3,
    split_x: float | None = None,
    left_bones: Sequence[str] | None = None,
    right_bones: Sequence[str] | None = None,
) -> vmesh.MeshSkinning:
    """
    Compute smooth distance-based Gaussian weights across an arbitrary set of bones.
    Supports optional L/R side separation (`split_x`) for unsplit symmetric layers
    like combined `legwear`, `footwear`, or `bottomwear` skirts!
    """
    skin_verts: list[vmesh.MeshSkinVertex] = []
    for vid, pos in zip(mesh.vertex_ids, mesh.base_positions):
        px, py = pos.x, pos.y
        cand = list(bone_ids)
        if split_x is not None and left_bones and right_bones:
            # Viewer right (x > split_x) = character left (-l), viewer left (x <= split_x) = character right (-r)
            if px > split_x + 8.0:
                cand = list(left_bones)
            elif px < split_x - 8.0:
                cand = list(right_bones)

        scores: list[tuple[str, float]] = []
        for bid in cand:
            bw = worlds[bid]
            tx, ty = bw.tip
            d, _ = _point_to_segment_projection(px, py, bw.x, bw.y, tx, ty)
            w = math.exp(-0.5 * (d / max(falloff, 6.0)) ** 2)
            scores.append((bid, w))

        scores.sort(key=lambda item: item[1], reverse=True)
        top = [(bid, w) for bid, w in scores[:max_influences] if w > 1e-4]
        if not top:
            top = [(scores[0][0], 1.0)]
        w_sum = sum(w for _, w in top)
        infs = []
        for idx, (bid, w) in enumerate(top):
            bw = worlds[bid]
            lx, ly = bw.world_to_local(px, py)
            infs.append(
                vmesh.MeshSkinInfluence(
                    id=idx,
                    bind=vmesh.BoneInfluence(
                        bone_id=bid,
                        local=v.Vec2(x=lx, y=ly),
                        weight=round(w / w_sum, 6),
                    ),
                )
            )
        skin_verts.append(vmesh.MeshSkinVertex(vertex_id=vid, influences=tuple(infs)))

    return vmesh.MeshSkinning(vertices=tuple(skin_verts))


# ---------------- Scene A: Auto-Rigging from anime-part-splitter PSD ----------------

class _SkeletonBuilder:
    """Helper to define bones in world coordinates and convert cleanly to parent-local BoneLocal."""

    def __init__(self, part_id: str) -> None:
        self.part_id = part_id
        self.bones: list[vrig.Bone] = []
        self.by_name: dict[str, vrig.Bone] = {}
        self.worlds: dict[str, BoneWorld] = {}

    def add(
        self,
        name: str,
        parent_name: str | None,
        x0: float,
        y0: float,
        x1: float,
        y1: float,
        *,
        min_len: float = 12.0,
    ) -> str:
        bid = str(uuid4())
        dx, dy = x1 - x0, y1 - y0
        length = math.hypot(dx, dy)
        wrot = math.degrees(math.atan2(dy, dx)) if length >= 1e-3 else 90.0
        length = max(length, min_len) if parent_name is not None else 0.0

        if parent_name is not None:
            pb = self.by_name[parent_name]
            pw = self.worlds[pb.id]
            lx, ly = pw.world_to_local(x0, y0)
            lrot = wrot - pw.rotation_deg
            # Normalize lrot to [-180, 180]
            while lrot > 180.0:
                lrot -= 360.0
            while lrot < -180.0:
                lrot += 360.0
            parent_id = pb.id
        else:
            lx, ly, lrot = x0, y0, 0.0
            parent_id = None

        bone = vrig.Bone(
            id=bid,
            parent_id=parent_id,
            name=name,
            length=round(length, 3),
            inherit=vrig.Inherit.NORMAL,
            setup=vrig.BoneLocal(
                x=round(lx, 3),
                y=round(ly, 3),
                rotation=round(lrot, 3),
                scale_x=1.0,
                scale_y=1.0,
                shear_x=0.0,
                shear_y=0.0,
            ),
        )
        self.bones.append(bone)
        self.by_name[name] = bone
        # Update world cache
        self.worlds = compute_bone_worlds(self.bones)
        return bid


def _match_layer(meshes_by_name: dict[str, v.Mesh], *patterns: str) -> v.Mesh | None:
    for pat in patterns:
        if pat in meshes_by_name:
            return meshes_by_name[pat]
    for pat in patterns:
        for k, m in meshes_by_name.items():
            if pat in k:
                return m
    return None


def _bbox_center(bb: tuple[float, float, float, float]) -> tuple[float, float]:
    return (0.5 * (bb[0] + bb[2]), 0.5 * (bb[1] + bb[3]))


def auto_rig_character(
    session: zipzi.Session,
    *,
    char_name: str = "character",
    animations: Sequence[str] = ("idle", "walk"),
    remesh_deformables: bool = True,
) -> dict[str, Any]:
    """
    Full Scene A pipeline on an already-imported PSD session:
      1. Ensure a single top-level Part owns all meshes
      2. Adaptive single-boundary remesh for deformable layers
      3. Build anatomical Spine skeleton from actual layer bounding boxes
      4. Bind all meshes with smooth Gaussian arc-length weights (and rigid face/accessory binds)
      5. Create Spine Slots (preserving exact Z draw order) + default Skin
      6. Author smooth looping Spine Bezier animations (`idle`, `walk`)
    """
    orig_meshes = list_all_meshes(session)
    if not orig_meshes:
        raise RuntimeError("Session contains no meshes. Import a layered PSD first.")

    # 1. Ensure top-level Part exists and all meshes belong to it
    existing_parts = list_all_parts(session)
    if existing_parts:
        part_id = existing_parts[0].id
    else:
        part_id = str(uuid4())
        with session.draft("Create character Part") as draft:
            draft.apply(
                v.CommandCreatePart(
                    value=v.Part(
                        id=part_id,
                        runtime_id=char_name,
                        name=char_name,
                        parent_id="",
                        enabled=True,
                        draw_order=0.0,
                    )
                )
            )

    with session.draft("Assign meshes to character Part") as draft:
        edits = [
            v.CommandPutMesh(value=replace(m, part_id=part_id))
            for m in orig_meshes
            if m.part_id != part_id
        ]
        if edits:
            draft.apply(*edits)

    # Refresh meshes sorted back-to-front by draw_order
    meshes = list_all_meshes(session)
    meshes.sort(key=lambda m: (m.draw_order if m.draw_order is not None else 0.0))

    # 2. Adaptive remesh deformable parts (guaranteed single boundary!)
    deform_keywords = (
        "hair", "topwear", "bottomwear", "skirt", "leg", "foot", "shoe", "boot",
        "handwear", "arm", "sleeve", "coat", "dress", "cape", "cloak", "tail", "wing", "body", "torso",
    )
    remesh_log: dict[str, str] = {}
    if remesh_deformables:
        for m in meshes:
            lname = m.name.lower()
            if any(k in lname for k in deform_keywords):
                is_multi_island_likely = any(k in lname for k in ("legwear", "footwear", "headwear")) and not (
                    lname.endswith("-l") or lname.endswith("-r") or lname.endswith("_l") or lname.endswith("_r")
                )
                if is_multi_island_likely:
                    cmd = _build_grid_remesh(m, nx=8, ny=10)
                    tag = f"grid_8x10_v{len(cmd.geometry.vertex_ids)}"
                else:
                    cmd, tag = adaptive_remesh_safe(session, m, edge_spacing=18, interior_spacing=24)
                with session.draft(f"Remesh {m.name}") as draft:
                    draft.apply(cmd)
                remesh_log[m.name] = tag

    meshes = list_all_meshes(session)
    meshes.sort(key=lambda m: (m.draw_order if m.draw_order is not None else 0.0))
    by_name = {m.name.lower(): m for m in meshes}
    bboxes = {m.name.lower(): _mesh_bbox(m) for m in meshes}

    # Global character envelope
    all_x0 = min(bb[0] for bb in bboxes.values())
    all_y0 = min(bb[1] for bb in bboxes.values())
    all_x1 = max(bb[2] for bb in bboxes.values())
    all_y1 = max(bb[3] for bb in bboxes.values())
    char_h = max(all_y1 - all_y0, 100.0)
    mid_x = 0.5 * (all_x0 + all_x1)

    # Derive exact anatomical landmarks from semantic layers
    m_face = _match_layer(by_name, "face", "head")
    m_neck = _match_layer(by_name, "neck")
    m_top = _match_layer(by_name, "topwear", "body", "torso")
    m_bot = _match_layer(by_name, "bottomwear", "skirt")
    m_leg = _match_layer(by_name, "legwear")
    m_leg_l = _match_layer(by_name, "legwear-l", "leg_l", "lleg")
    m_leg_r = _match_layer(by_name, "legwear-r", "leg_r", "rleg")
    m_foot = _match_layer(by_name, "footwear")
    m_foot_l = _match_layer(by_name, "footwear-l", "foot_l", "lfoot")
    m_foot_r = _match_layer(by_name, "footwear-r", "foot_r", "rfoot")
    m_arm_l = _match_layer(by_name, "handwear-l", "arm-l", "arm_l", "larm")
    m_arm_r = _match_layer(by_name, "handwear-r", "arm-r", "arm_r", "rarm")
    m_bhair = _match_layer(by_name, "back_hair", "back hair")
    m_fhair = _match_layer(by_name, "front_hair", "front hair")

    if m_face:
        fb = bboxes[m_face.name.lower()]
        mid_x = 0.5 * (fb[0] + fb[2])
        neck_top_y = fb[1] + 0.08 * (fb[3] - fb[1])
        head_top_y = fb[3]
    else:
        neck_top_y = all_y0 + 0.80 * char_h
        head_top_y = all_y1

    if m_neck:
        nb = bboxes[m_neck.name.lower()]
        neck_base_y = nb[1] + 0.15 * (nb[3] - nb[1])
        neck_top_y = max(neck_top_y, nb[3] - 0.15 * (nb[3] - nb[1]))
    elif m_top:
        tb = bboxes[m_top.name.lower()]
        neck_base_y = tb[3] - 0.10 * (tb[3] - tb[1])
    else:
        neck_base_y = all_y0 + 0.74 * char_h

    if m_top:
        tb = bboxes[m_top.name.lower()]
        waist_y = tb[1] + 0.08 * (tb[3] - tb[1])
        chest_y = tb[1] + 0.56 * (tb[3] - tb[1])
        shoulder_y = tb[1] + 0.82 * (tb[3] - tb[1])
        shoulder_half_w = 0.28 * (tb[2] - tb[0])
    else:
        waist_y = all_y0 + 0.54 * char_h
        chest_y = all_y0 + 0.65 * char_h
        shoulder_y = all_y0 + 0.72 * char_h
        shoulder_half_w = 0.12 * char_h

    if m_bot:
        bb = bboxes[m_bot.name.lower()]
        hip_y = bb[1] + 0.68 * (bb[3] - bb[1])
    else:
        hip_y = waist_y - 0.04 * char_h

    feet_y = all_y0
    knee_y = feet_y + 0.52 * (hip_y - feet_y)
    ankle_y = feet_y + 0.12 * (hip_y - feet_y)
    leg_span = 0.055 * char_h
    if m_leg:
        lb = bboxes[m_leg.name.lower()]
        leg_span = 0.24 * (lb[2] - lb[0])
    elif m_leg_l and m_leg_r:
        leg_span = 0.5 * abs(_bbox_center(bboxes[m_leg_l.name.lower()])[0] - _bbox_center(bboxes[m_leg_r.name.lower()])[0])

    # 3. Build Anatomical Spine Skeleton
    sk = _SkeletonBuilder(part_id)
    sk.add("root", None, mid_x, feet_y, mid_x, feet_y + 20.0)
    sk.add("hip", "root", mid_x, hip_y, mid_x, waist_y)
    sk.add("torso", "hip", mid_x, waist_y, mid_x, chest_y)
    sk.add("chest", "torso", mid_x, chest_y, mid_x, neck_base_y)
    sk.add("neck", "chest", mid_x, neck_base_y, mid_x, neck_top_y)
    sk.add("head", "neck", mid_x, neck_top_y, mid_x, head_top_y)

    # Hair chains (3-bone back hair + 2-bone front hair for silky secondary wave!)
    if m_bhair:
        bh = bboxes[m_bhair.name.lower()]
        bh_cx = 0.5 * (bh[0] + bh[2])
        bh_top = bh[3] - 0.12 * (bh[3] - bh[1])
        bh_bot = bh[1] + 0.04 * (bh[3] - bh[1])
        y1 = bh_top + (bh_bot - bh_top) * 0.35
        y2 = bh_top + (bh_bot - bh_top) * 0.70
        sk.add("back_hair_1", "head", bh_cx, bh_top, bh_cx, y1)
        sk.add("back_hair_2", "back_hair_1", bh_cx, y1, bh_cx, y2)
        sk.add("back_hair_3", "back_hair_2", bh_cx, y2, bh_cx, bh_bot)

    if m_fhair:
        fh = bboxes[m_fhair.name.lower()]
        fh_cx = 0.5 * (fh[0] + fh[2])
        fh_top = fh[3] - 0.10 * (fh[3] - fh[1])
        fh_mid = fh[1] + 0.45 * (fh[3] - fh[1])
        fh_bot = fh[1] + 0.05 * (fh[3] - fh[1])
        sk.add("front_hair_1", "head", fh_cx, fh_top, fh_cx, fh_mid)
        sk.add("front_hair_2", "front_hair_1", fh_cx, fh_mid, fh_cx, fh_bot)

    # Facial bones (eyes/eyelashes/brows/mouth/ears/headwear)
    for side, s_tag in (("l", "l"), ("r", "r")):
        m_el = _match_layer(by_name, f"eyelash-{s_tag}", f"eyelash_{s_tag}")
        m_ew = _match_layer(by_name, f"eyewhite-{s_tag}", f"eyewhite_{s_tag}")
        m_ir = _match_layer(by_name, f"irides-{s_tag}", f"irides_{s_tag}", f"eye-{s_tag}")
        ref_eye = m_el or m_ew or m_ir
        if ref_eye:
            eb = bboxes[ref_eye.name.lower()]
            ecx, ecy = _bbox_center(eb)
            sk.add(f"eye_{s_tag}", "head", ecx, ecy, ecx, ecy + max(eb[3] - eb[1], 10.0), min_len=10.0)
        m_br = _match_layer(by_name, f"eyebrow-{s_tag}", f"eyebrow_{s_tag}")
        if m_br:
            bb = bboxes[m_br.name.lower()]
            bcx, bcy = _bbox_center(bb)
            sk.add(f"brow_{s_tag}", "head", bcx, bcy, bcx, bcy + 10.0, min_len=10.0)
        m_ear = _match_layer(by_name, f"ears-{s_tag}", f"ear-{s_tag}", f"ear_{s_tag}")
        if m_ear:
            eab = bboxes[m_ear.name.lower()]
            if s_tag == "l":
                sk.add("ear_l", "head", eab[0], 0.5 * (eab[1] + eab[3]), eab[2], 0.5 * (eab[1] + eab[3]))
            else:
                sk.add("ear_r", "head", eab[2], 0.5 * (eab[1] + eab[3]), eab[0], 0.5 * (eab[1] + eab[3]))

    m_mouth = _match_layer(by_name, "mouth")
    if m_mouth:
        mb = bboxes[m_mouth.name.lower()]
        mcx, mcy = _bbox_center(mb)
        sk.add("mouth", "head", mcx, mcy, mcx, mcy + 8.0, min_len=8.0)

    # Arms (Left = viewer right, Right = viewer left)
    for s_tag, m_arm, sign in (("l", m_arm_l, 1.0), ("r", m_arm_r, -1.0)):
        if m_arm:
            ab = bboxes[m_arm.name.lower()]
            sx = mid_x + sign * min(shoulder_half_w, max(16.0, abs((ab[0] if sign > 0 else ab[2]) - mid_x) + 12.0))
            sy = min(ab[3] - 0.10 * (ab[3] - ab[1]), shoulder_y)
            wx = ab[2] - 0.08 * (ab[2] - ab[0]) if sign > 0 else ab[0] + 0.08 * (ab[2] - ab[0])
            wy = ab[1] + 0.12 * (ab[3] - ab[1])
            ex, ey = 0.52 * sx + 0.48 * wx, 0.52 * sy + 0.48 * wy
            sk.add(f"arm_upper_{s_tag}", "chest", sx, sy, ex, ey)
            sk.add(f"arm_lower_{s_tag}", f"arm_upper_{s_tag}", ex, ey, wx, wy)

    # Legs (Left = viewer right +x, Right = viewer left -x)
    for s_tag, sign in (("l", 1.0), ("r", -1.0)):
        lx = mid_x + sign * leg_span
        sk.add(f"thigh_{s_tag}", "hip", lx, hip_y, lx, knee_y)
        sk.add(f"shin_{s_tag}", f"thigh_{s_tag}", lx, knee_y, lx, ankle_y)
        sk.add(f"foot_{s_tag}", f"shin_{s_tag}", lx, ankle_y, lx + sign * 12.0, feet_y)

    # Skirt / Bottomwear chains
    if m_bot:
        bb = bboxes[m_bot.name.lower()]
        by_top = bb[3] - 0.12 * (bb[3] - bb[1])
        by_bot = bb[1] + 0.05 * (bb[3] - bb[1])
        bw_span = 0.30 * (bb[2] - bb[0])
        sk.add("skirt_mid", "hip", mid_x, by_top, mid_x, by_bot)
        sk.add("skirt_l", "hip", mid_x + bw_span, by_top, mid_x + bw_span * 1.15, by_bot)
        sk.add("skirt_r", "hip", mid_x - bw_span, by_top, mid_x - bw_span * 1.15, by_bot)

    # Commit all bones in one atomic Draft
    with session.draft("Create Spine skeleton") as draft:
        draft.apply(*(v.CommandCreateBone(part_id=v.PartId(value=part_id), bone=b) for b in sk.bones))

    worlds = sk.worlds
    b_id = {name: b.id for name, b in sk.by_name.items()}

    # 4. Bind Meshes (Gaussian Arc-Length Skinning + Cross-Layer Sync + Rigid Face/Accessories)
    # Also determine the primary slot owner bone for each mesh!
    slot_owner_bone: dict[str, str] = {}
    skinning_cmds: list[Any] = []
    reparent_cmds: list[Any] = []

    for m in meshes:
        lname = m.name.lower()
        skin_obj: vmesh.MeshSkinning | None = None
        rigid_bone: str | None = None

        if "back_hair" in lname or "back hair" in lname:
            chain = [b_id[k] for k in ("back_hair_1", "back_hair_2", "back_hair_3") if k in b_id]
            skin_obj = build_chain_skinning(m, chain, worlds, sigma_ratio=0.48)
            slot_owner_bone[m.id] = b_id.get("back_hair_1", b_id["head"])
        elif "front_hair" in lname or "front hair" in lname:
            chain = [b_id[k] for k in ("front_hair_1", "front_hair_2") if k in b_id]
            skin_obj = build_chain_skinning(m, chain, worlds, sigma_ratio=0.52)
            slot_owner_bone[m.id] = b_id.get("front_hair_1", b_id["head"])
        elif "handwear-l" in lname or "arm_l" in lname or "arm-l" in lname:
            chain = [b_id[k] for k in ("arm_upper_l", "arm_lower_l") if k in b_id]
            skin_obj = build_chain_skinning(m, chain, worlds, sigma_ratio=0.40)
            slot_owner_bone[m.id] = b_id.get("arm_upper_l", b_id["chest"])
        elif "handwear-r" in lname or "arm_r" in lname or "arm-r" in lname:
            chain = [b_id[k] for k in ("arm_upper_r", "arm_lower_r") if k in b_id]
            skin_obj = build_chain_skinning(m, chain, worlds, sigma_ratio=0.40)
            slot_owner_bone[m.id] = b_id.get("arm_upper_r", b_id["chest"])
        elif "topwear" in lname or lname in ("body", "torso"):
            # Cross-layer sync: blend torso + chest + slight shoulder transition
            bones_top = [b_id[k] for k in ("hip", "torso", "chest") if k in b_id]
            skin_obj = build_chain_skinning(m, bones_top, worlds, sigma_ratio=0.45)
            slot_owner_bone[m.id] = b_id["torso"]
        elif "bottomwear" in lname or "skirt" in lname:
            skirt_bones = [b_id[k] for k in ("hip", "skirt_l", "skirt_mid", "skirt_r") if k in b_id]
            skin_obj = build_spatial_multi_bone_skinning(m, skirt_bones, worlds, falloff=max(32.0, 0.06 * char_h))
            slot_owner_bone[m.id] = b_id["hip"]
        elif "legwear-l" in lname or "footwear-l" in lname:
            chain = [b_id[k] for k in ("thigh_l", "shin_l", "foot_l") if k in b_id]
            skin_obj = build_chain_skinning(m, chain, worlds, sigma_ratio=0.38)
            slot_owner_bone[m.id] = b_id["thigh_l"]
        elif "legwear-r" in lname or "footwear-r" in lname:
            chain = [b_id[k] for k in ("thigh_r", "shin_r", "foot_r") if k in b_id]
            skin_obj = build_chain_skinning(m, chain, worlds, sigma_ratio=0.38)
            slot_owner_bone[m.id] = b_id["thigh_r"]
        elif "legwear" in lname or "footwear" in lname:
            l_chain = [b_id["thigh_l"], b_id["shin_l"], b_id["foot_l"]]
            r_chain = [b_id["thigh_r"], b_id["shin_r"], b_id["foot_r"]]
            skin_obj = build_spatial_multi_bone_skinning(
                m,
                l_chain + r_chain,
                worlds,
                falloff=max(36.0, 0.055 * char_h),
                split_x=mid_x,
                left_bones=l_chain,
                right_bones=r_chain,
            )
            slot_owner_bone[m.id] = b_id["hip"]
        elif "neck" in lname:
            skin_obj = build_chain_skinning(m, [b_id["chest"], b_id["neck"]], worlds, sigma_ratio=0.50)
            slot_owner_bone[m.id] = b_id["neck"]
        elif "eyelash-l" in lname or "eyewhite-l" in lname or "irides-l" in lname:
            rigid_bone = b_id.get("eye_l", b_id["head"])
        elif "eyelash-r" in lname or "eyewhite-r" in lname or "irides-r" in lname:
            rigid_bone = b_id.get("eye_r", b_id["head"])
        elif "eyebrow-l" in lname:
            rigid_bone = b_id.get("brow_l", b_id["head"])
        elif "eyebrow-r" in lname:
            rigid_bone = b_id.get("brow_r", b_id["head"])
        elif "ears-l" in lname or "ear-l" in lname:
            rigid_bone = b_id.get("ear_l", b_id["head"])
        elif "ears-r" in lname or "ear-r" in lname:
            rigid_bone = b_id.get("ear_r", b_id["head"])
        elif "mouth" in lname:
            rigid_bone = b_id.get("mouth", b_id["head"])
        elif "face" in lname or "headwear" in lname or "nose" in lname:
            rigid_bone = b_id["head"]
        else:
            rigid_bone = b_id["torso"]

        if skin_obj is not None:
            reparent_cmds.append(v.CommandPutMesh(value=replace(m, parent_id=None)))
            skinning_cmds.append(v.CommandSetMeshSkinning(mesh=m.id, binding=skin_obj))
        elif rigid_bone is not None:
            slot_owner_bone[m.id] = rigid_bone
            # Bind single-bone mesh cleanly via single-bone 1.0 skinning (always preserves exact setup coords!)
            single_skin = build_chain_skinning(m, [rigid_bone], worlds)
            reparent_cmds.append(v.CommandPutMesh(value=replace(m, parent_id=None)))
            skinning_cmds.append(v.CommandSetMeshSkinning(mesh=m.id, binding=single_skin))

    with session.draft("Apply Gaussian arc-length skinning") as draft:
        if reparent_cmds:
            draft.apply(*reparent_cmds)
        if skinning_cmds:
            draft.apply(*skinning_cmds)

    # 5. Create Spine Slots (in exact back-to-front draw order) & Default Skin
    default_skin_id = str(uuid4())
    rig_cmds: list[Any] = [
        v.CommandRig(edit=vrig.RigEditCreateSkin(id=default_skin_id, name="default"))
    ]
    slot_ids: list[str] = []
    for idx, m in enumerate(meshes):
        slot_id = str(uuid4())
        ph_id = str(uuid4())
        slot_ids.append(slot_id)
        owner = slot_owner_bone.get(m.id, b_id["root"])
        rig_cmds.append(
            v.CommandRig(
                edit=vrig.RigEditCreateSlot(
                    id=slot_id,
                    bone=owner,
                    name=m.name,
                    placeholder=ph_id,
                )
            )
        )
        rig_cmds.append(
            v.CommandRig(
                edit=vrig.RigEditSetSkinMapping(
                    skin=default_skin_id,
                    slot=slot_id,
                    placeholder=ph_id,
                    target=vrig.SkinMappingTargetMesh(value=m.id),
                )
            )
        )
        rig_cmds.append(
            v.CommandRig(
                edit=vrig.RigEditSetSlotDrawOrder(
                    slot=slot_id,
                    value=idx * 10,
                )
            )
        )

    rig_cmds.append(v.CommandRig(edit=vrig.RigEditSetDefaultSkin(skin=default_skin_id)))

    with session.draft("Create Spine slots and default skin") as draft:
        draft.apply(*rig_cmds)

    # 6. Author Looping Skeletal Animations
    created_clips: list[str] = []
    for anim_name in animations:
        if anim_name == "idle":
            clip = _build_humanoid_idle_clip(b_id, worlds, char_h)
        elif anim_name == "walk":
            clip = _build_humanoid_walk_clip(b_id, worlds, char_h)
        else:
            continue
        with session.draft(f"Create {anim_name} animation") as draft:
            draft.apply(v.CommandCreateMotion(value=clip))
        created_clips.append(clip.name)

    return {
        "partId": part_id,
        "meshCount": len(meshes),
        "boneCount": len(sk.bones),
        "slotCount": len(slot_ids),
        "remeshed": remesh_log,
        "animations": created_clips,
    }


def _add_world_translate_tracks(
    tracks: list[v.ScalarTrack],
    bone_id: str,
    worlds: dict[str, BoneWorld],
    world_keyframes: Sequence[tuple[float, float, float]],
    *,
    ease: str = "sine",
) -> None:
    """Author X & Y bone tracks from world-space (t, dwx, dwy) offsets (never rotated wrong!)."""
    kx: list[tuple[float, float]] = []
    ky: list[tuple[float, float]] = []
    for t, dwx, dwy in world_keyframes:
        lx, ly = world_delta_to_bone_translate(bone_id, dwx, dwy, worlds)
        kx.append((t, round(lx, 4)))
        ky.append((t, round(ly, 4)))
    if any(abs(v) > 1e-4 for _, v in kx):
        tracks.append(make_scalar_track(bone_id, v.BoneChannel.X, kx, ease=ease))
    if any(abs(v) > 1e-4 for _, v in ky):
        tracks.append(make_scalar_track(bone_id, v.BoneChannel.Y, ky, ease=ease))


def _build_humanoid_idle_clip(
    b_id: dict[str, str],
    worlds: dict[str, BoneWorld],
    char_h: float,
    duration: float = 4.0,
) -> v.MotionClip:
    """
    Rich 4-second looping anime Idle animation:
      - Organic breathing on hip/torso/chest (world-up Y lift + subtle chest expansion)
      - Gentle head sway & bob with phase lag
      - Relaxed arm pendulum sway
      - Phase-lagged silky wave down back_hair_1..3, front_hair_1..2, and skirt_l/mid/r
      - Natural blink on eye_l & eye_r around t=1.8s
    """
    tracks: list[v.ScalarTrack] = []
    breath_amp = max(2.2, 0.0042 * char_h)

    # Hip subtle settle (1 breath cycle per 4s)
    if "hip" in b_id:
        pts = [(t, 0.0, y) for t, y in make_wave_keyframes(duration, -breath_amp * 0.45, cycles=1, samples_per_cycle=4)]
        _add_world_translate_tracks(tracks, b_id["hip"], worlds, pts, ease="sine")

    # Torso & Chest breathing lift + micro scale
    if "torso" in b_id:
        pts = [(t, 0.0, y) for t, y in make_wave_keyframes(duration, breath_amp * 0.9, cycles=1, phase=-0.2, samples_per_cycle=4)]
        _add_world_translate_tracks(tracks, b_id["torso"], worlds, pts, ease="sine")
        tracks.append(
            make_scalar_track(
                b_id["torso"],
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 0.9, cycles=1, phase=0.0, samples_per_cycle=4),
                ease="sine",
            )
        )

    if "chest" in b_id:
        pts = [(t, 0.0, y) for t, y in make_wave_keyframes(duration, breath_amp * 1.15, cycles=1, phase=-0.35, samples_per_cycle=4)]
        _add_world_translate_tracks(tracks, b_id["chest"], worlds, pts, ease="sine")
        tracks.append(
            make_scalar_track(
                b_id["chest"],
                v.BoneChannel.SCALE_X,
                make_wave_keyframes(duration, 0.014, cycles=1, phase=-0.35, offset=1.0, samples_per_cycle=4),
                ease="sine",
            )
        )
        tracks.append(
            make_scalar_track(
                b_id["chest"],
                v.BoneChannel.SCALE_Y,
                make_wave_keyframes(duration, 0.012, cycles=1, phase=-0.35, offset=1.0, samples_per_cycle=4),
                ease="sine",
            )
        )

    # Head gentle tilt & bob (lagged behind chest)
    if "head" in b_id:
        tracks.append(
            make_scalar_track(
                b_id["head"],
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 2.2, cycles=1, phase=-0.6, samples_per_cycle=4),
                ease="sine",
            )
        )

    # Arms relaxed breathing sway (slightly lowered from A-pose/T-pose for natural idle)
    for s_tag, sign in (("l", 1.0), ("r", -1.0)):
        if f"arm_upper_{s_tag}" in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[f"arm_upper_{s_tag}"],
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, 4.2 * sign, cycles=1, phase=-0.5, offset=-10.0 * sign, samples_per_cycle=4),
                    ease="sine",
                )
            )
        if f"arm_lower_{s_tag}" in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[f"arm_lower_{s_tag}"],
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, 5.0 * sign, cycles=1, phase=-1.05, offset=6.0 * sign, samples_per_cycle=4),
                    ease="sine",
                )
            )

    # Hair follow-through chains (progressive phase lag & growing tip amplitude!)
    for chain_spec in (
        (("back_hair_1", 3.0, -0.4), ("back_hair_2", 5.2, -1.05), ("back_hair_3", 7.8, -1.7)),
        (("front_hair_1", 2.4, -0.3), ("front_hair_2", 4.6, -0.95)),
    ):
        for bname, amp, ph in chain_spec:
            if bname in b_id:
                tracks.append(
                    make_scalar_track(
                        b_id[bname],
                        v.BoneChannel.ROTATION,
                        make_wave_keyframes(duration, amp, cycles=2, phase=ph, samples_per_cycle=4),
                        ease="sine",
                    )
                )

    # Skirt gentle breeze
    for bname, amp, ph in (("skirt_l", 2.6, -0.3), ("skirt_mid", 2.0, -0.6), ("skirt_r", 2.6, -0.9)):
        if bname in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[bname],
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, amp, cycles=2, phase=ph, samples_per_cycle=4),
                    ease="sine",
                )
            )

    # Ears subtle twitch
    for bname, sign in (("ear_l", 1.0), ("ear_r", -1.0)):
        if bname in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[bname],
                    v.BoneChannel.ROTATION,
                    [(0.0, 0.0), (2.4, 0.0), (2.55, 4.5 * sign), (2.75, -1.5 * sign), (2.95, 0.0), (duration, 0.0)],
                    ease="smooth",
                )
            )

    # Natural eye blink (scale along vertical eye bone X-axis since eye bone points up!)
    for ename in ("eye_l", "eye_r"):
        if ename in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[ename],
                    v.BoneChannel.SCALE_X,
                    [
                        (0.0, 1.0),
                        (1.75, 1.0),
                        (1.86, 0.12),
                        (1.94, 0.12),
                        (2.08, 1.0),
                        (duration, 1.0),
                    ],
                    ease="smooth",
                )
            )

    return build_skeletal_motion_clip("idle", duration, tracks, fps=30.0, looping=True)


def _build_humanoid_walk_clip(
    b_id: dict[str, str],
    worlds: dict[str, BoneWorld],
    char_h: float,
    duration: float = 1.0,
) -> v.MotionClip:
    """1-second looping bipedal walk cycle."""
    tracks: list[v.ScalarTrack] = []
    bob_amp = max(4.0, 0.011 * char_h)

    if "hip" in b_id:
        pts = [(t, 0.0, y) for t, y in make_wave_keyframes(duration, bob_amp, cycles=2, phase=0.0, samples_per_cycle=4)]
        _add_world_translate_tracks(tracks, b_id["hip"], worlds, pts, ease="sine")
        tracks.append(
            make_scalar_track(
                b_id["hip"],
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 2.5, cycles=1, phase=0.0, samples_per_cycle=4),
                ease="sine",
            )
        )

    if "torso" in b_id:
        tracks.append(
            make_scalar_track(
                b_id["torso"],
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, -3.0, cycles=1, phase=0.2, samples_per_cycle=4),
                ease="sine",
            )
        )

    if "head" in b_id:
        tracks.append(
            make_scalar_track(
                b_id["head"],
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 2.5, cycles=1, phase=-0.4, samples_per_cycle=4),
                ease="sine",
            )
        )

    # Front-view friendly bipedal step (vertical knee lift + subtle hip sway, avoiding scissor stretch!)
    step_lift = max(8.0, 0.018 * char_h)
    for s_tag, sign, ph in (("l", 1.0, 0.0), ("r", -1.0, math.pi)):
        if f"thigh_{s_tag}" in b_id:
            pts = [
                (t, 0.0, max(0.0, step_lift * math.sin(2.0 * math.pi * (t / duration) + ph)))
                for t in [duration * i / 4.0 for i in range(5)]
            ]
            pts[-1] = (duration, pts[0][1], pts[0][2])
            _add_world_translate_tracks(tracks, b_id[f"thigh_{s_tag}"], worlds, pts, ease="sine")
            tracks.append(
                make_scalar_track(
                    b_id[f"thigh_{s_tag}"],
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, 3.2 * sign, cycles=1, phase=ph, samples_per_cycle=4),
                    ease="sine",
                )
            )
        if f"shin_{s_tag}" in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[f"shin_{s_tag}"],
                    v.BoneChannel.SCALE_X,
                    [
                        (t, round(1.0 - 0.06 * max(0.0, math.sin(2.0 * math.pi * (t / duration) + ph)), 4))
                        for t in [duration * i / 4.0 for i in range(5)]
                    ],
                    ease="sine",
                )
            )
        if f"arm_upper_{s_tag}" in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[f"arm_upper_{s_tag}"],
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, 9.0 * sign, cycles=1, phase=ph + math.pi, offset=-14.0 * sign, samples_per_cycle=4),
                    ease="sine",
                )
            )
        if f"arm_lower_{s_tag}" in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[f"arm_lower_{s_tag}"],
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, 7.5 * sign, cycles=1, phase=ph + math.pi - 0.7, offset=8.0 * sign, samples_per_cycle=4),
                    ease="sine",
                )
            )

    # Hair & skirt double-frequency bounce
    for bname, amp, ph in (
        ("back_hair_1", 3.5, -0.5),
        ("back_hair_2", 6.0, -1.1),
        ("back_hair_3", 8.5, -1.7),
        ("front_hair_1", 2.5, -0.4),
        ("front_hair_2", 4.5, -1.0),
        ("skirt_l", 6.0, 0.0),
        ("skirt_mid", 4.5, -0.5),
        ("skirt_r", 6.0, math.pi),
    ):
        if bname in b_id:
            tracks.append(
                make_scalar_track(
                    b_id[bname],
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, amp, cycles=2, phase=ph, samples_per_cycle=4),
                    ease="sine",
                )
            )

    return build_skeletal_motion_clip("walk", duration, tracks, fps=30.0, looping=True)


# ---------------- Scene B: Animate Existing Spine 3.8 Rig ----------------

def animate_existing_rig(
    session: zipzi.Session,
    *,
    clip_name: str = "ai_idle",
    preset: str = "idle",
    duration: float = 2.4,
) -> dict[str, Any]:
    """
    Inspect an existing Spine rig imported into Zipzi (like testing-05!) and add a brand-new
    smooth looping Spine Bezier animation while preserving ALL existing animations!
    """
    bones = list_all_bones(session)
    if not bones:
        raise RuntimeError("No bones found in session.")
    worlds = compute_bone_worlds(bones)
    by_lower = {rec.bone.name.lower(): rec.bone for rec in bones}

    # Estimate character height from bones
    ys = [bw.y for bw in worlds.values()] + [bw.tip[1] for bw in worlds.values()]
    char_h = max(max(ys) - min(ys), 100.0) if ys else 500.0

    def find_bone(*cands: str) -> vrig.Bone | None:
        for c in cands:
            if c in by_lower:
                return by_lower[c]
        for c in cands:
            for k, b in by_lower.items():
                if c in k:
                    return b
        return None

    tracks: list[v.ScalarTrack] = []
    animated_bones: list[str] = []

    b_hip = find_bone("butt", "hip", "pelvis", "hips")
    b_body = find_bone("body", "torso", "spine")
    b_chest = find_bone("body2", "chest", "spine2")
    b_head = find_bone("head")

    amp_scale = 1.0 if preset == "idle" else 2.2
    cycles = 1 if preset == "idle" else 2

    if b_hip:
        pts = [(t, 0.0, y) for t, y in make_wave_keyframes(duration, -0.012 * char_h * amp_scale, cycles=cycles, samples_per_cycle=4)]
        _add_world_translate_tracks(tracks, b_hip.id, worlds, pts, ease="sine")
        tracks.append(
            make_scalar_track(
                b_hip.id,
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 1.8 * amp_scale, cycles=1, phase=0.0, samples_per_cycle=4),
                ease="sine",
            )
        )
        animated_bones.append(b_hip.name)

    if b_body:
        tracks.append(
            make_scalar_track(
                b_body.id,
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 2.4 * amp_scale, cycles=1, phase=-0.35, samples_per_cycle=4),
                ease="sine",
            )
        )
        animated_bones.append(b_body.name)

    if b_chest:
        pts = [(t, 0.0, y) for t, y in make_wave_keyframes(duration, 0.010 * char_h * amp_scale, cycles=cycles, phase=-0.25, samples_per_cycle=4)]
        _add_world_translate_tracks(tracks, b_chest.id, worlds, pts, ease="sine")
        tracks.append(
            make_scalar_track(
                b_chest.id,
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 2.2 * amp_scale, cycles=1, phase=-0.5, samples_per_cycle=4),
                ease="sine",
            )
        )
        animated_bones.append(b_chest.name)

    if b_head:
        tracks.append(
            make_scalar_track(
                b_head.id,
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, 3.8 * amp_scale, cycles=1, phase=-0.8, samples_per_cycle=4),
                ease="sine",
            )
        )
        animated_bones.append(b_head.name)

    # Animate ears / secondary head children (e.g. head2, head3 in testing-05!)
    if b_head:
        head_children = [rec.bone for rec in bones if rec.bone.parent_id == b_head.id]
        for idx, eb in enumerate(head_children):
            sign = 1.0 if idx % 2 == 0 else -1.0
            tracks.append(
                make_scalar_track(
                    eb.id,
                    v.BoneChannel.ROTATION,
                    make_wave_keyframes(duration, 8.5 * sign * amp_scale, cycles=cycles, phase=-1.1 - 0.3 * idx, samples_per_cycle=4),
                    ease="sine",
                )
            )
            animated_bones.append(eb.name)

    # Animate tail chain smoothly with progressive phase lag (e.g. tail..tail9 in testing-05!)
    tail_bones = sorted(
        [rec.bone for rec in bones if "tail" in rec.bone.name.lower()],
        key=lambda b: (len(b.name), b.name),
    )
    for idx, tb in enumerate(tail_bones):
        # Smooth whip wave down tail chain
        amp = (12.0 if idx == 0 else 4.5) * amp_scale
        tracks.append(
            make_scalar_track(
                tb.id,
                v.BoneChannel.ROTATION,
                make_wave_keyframes(duration, amp, cycles=1, phase=-0.45 * idx, samples_per_cycle=4),
                ease="sine",
            )
        )
        animated_bones.append(tb.name)

    # Subtle arm IK target breathing if IK targets exist (e.g. target4 / target5 in testing-05)
    for tname, sign in (("target4", 1.0), ("target5", -1.0)):
        bt = by_lower.get(tname)
        if bt:
            pts = [
                (t, sign * 0.008 * char_h * math.sin(2 * math.pi * t / duration), 0.015 * char_h * amp_scale * math.sin(2 * math.pi * cycles * t / duration - 0.4))
                for t in [duration * i / 4.0 for i in range(5)]
            ]
            # Strictly close loop
            pts[-1] = (duration, pts[0][1], pts[0][2])
            _add_world_translate_tracks(tracks, bt.id, worlds, pts, ease="sine")
            animated_bones.append(bt.name)

    # If a clip with the same name already exists, replace it via CommandPutMotion; else CommandCreateMotion
    existing = next((m for m in list_all_motions(session) if m.name == clip_name), None)
    clip = build_skeletal_motion_clip(
        clip_name,
        duration,
        tracks,
        fps=30.0,
        looping=True,
        clip_id=existing.id if existing else None,
    )
    with session.draft(f"Author {clip_name} animation") as draft:
        if existing:
            draft.apply(v.CommandPutMotion(value=clip))
        else:
            draft.apply(v.CommandCreateMotion(value=clip))

    return {
        "clipName": clip_name,
        "clipId": clip.id,
        "duration": duration,
        "trackCount": len(tracks),
        "animatedBones": animated_bones,
    }
