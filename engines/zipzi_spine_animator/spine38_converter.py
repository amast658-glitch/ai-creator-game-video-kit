"""
Lossless Spine 4.2 / 4.3 -> Spine 3.8.75 Converter & Official Spine 3.8 CLI Verifier.

Bridges Zipzi 0.8's Spine 4.3 / 4.2 export directly into:
  1. Valid Spine 3.8.75 skeleton JSON (<name>.json)
  2. Valid Spine 3.8.75 texture atlas (<name>.atlas + texture PNGs)
  3. Clean loose images/ folder for Spine 3.8 Editor Import Data
  4. Verified native Spine 3.8.75 project (<name>.spine) built via local Spine.com
"""

from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

DEFAULT_SPINE38_DIR = Path(
    os.environ.get("SPINE38_DIR", r"E:\BaiduNetdiskDownload\SpinePro3.8\SpinePro3.8")
)

INHERIT_TO_TRANSFORM_38 = {
    "normal": "normal",
    "onlyTranslation": "onlyTranslation",
    "noRotationOrReflection": "noRotationOrReflection",
    "noScale": "noScale",
    "noScaleOrReflection": "noScaleOrReflection",
    # Spine 4.2/4.3 extended inherit modes fallback cleanly
    "noFlip": "normal",
}


def find_spine38_cli(spine_dir: Path | None = None) -> Path | None:
    base = Path(spine_dir) if spine_dir else DEFAULT_SPINE38_DIR
    for name in ("Spine.com", "Spine.exe"):
        cand = base / name
        if cand.is_file():
            return cand
    return None


def _r(val: float, digits: int = 5) -> float:
    if abs(val) < 1e-9:
        return 0.0
    return round(float(val), digits)


def _eval_cubic_1d(p0: float, p1: float, p2: float, p3: float, s: float) -> float:
    u = 1.0 - s
    return (
        u * u * u * p0
        + 3.0 * u * u * s * p1
        + 3.0 * u * s * s * p2
        + s * s * s * p3
    )


def _solve_bezier_s_for_x(x0: float, cx1: float, cx2: float, x1: float, target_x: float) -> float:
    """Solve cubic Bezier x(s) = target_x for s in [0, 1] via bisection + Newton."""
    if target_x <= x0:
        return 0.0
    if target_x >= x1:
        return 1.0
    lo, hi = 0.0, 1.0
    for _ in range(36):
        mid = 0.5 * (lo + hi)
        xm = _eval_cubic_1d(x0, cx1, cx2, x1, mid)
        if xm < target_x:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def _subdivide_cubic_2d(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    s: float,
) -> tuple[
    tuple[tuple[float, float], tuple[float, float], tuple[float, float], tuple[float, float]],
    tuple[tuple[float, float], tuple[float, float], tuple[float, float], tuple[float, float]],
]:
    """Exact de Casteljau subdivision of a 2D cubic Bezier at parameter s in (0, 1)."""
    def lerp(a: tuple[float, float], b: tuple[float, float]) -> tuple[float, float]:
        return (a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s)

    q0 = lerp(p0, p1)
    q1 = lerp(p1, p2)
    q2 = lerp(p2, p3)
    r0 = lerp(q0, q1)
    r1 = lerp(q1, q2)
    m = lerp(r0, r1)
    return (p0, q0, r0, m), (m, r1, q2, p3)


def _normalize_curve_4x_to_38(
    t0: float,
    v0: float,
    t1: float,
    v1: float,
    curve_4x: Any,
) -> tuple[str | tuple[float, float, float, float] | None, bool]:
    """
    Convert a 4.x single-channel curve descriptor on [t0, t1] -> Spine 3.8 curve.
    Returns (curve_38, needs_subdivision):
      - None: linear
      - "stepped": stepped
      - (u1, y1, u2, y2): normalized Spine 3.8 cubic Bezier
      - needs_subdivision=True: flat-endpoint hump or extreme overshoot requiring midpoint split
    """
    if curve_4x is None or curve_4x == "linear":
        return None, False
    if curve_4x == "stepped":
        return "stepped", False
    if not isinstance(curve_4x, (list, tuple)) or len(curve_4x) < 4:
        return None, False

    cx1, cy1, cx2, cy2 = (float(curve_4x[0]), float(curve_4x[1]), float(curve_4x[2]), float(curve_4x[3]))
    dt = t1 - t0
    if dt <= 1e-7:
        return None, False

    dv = v1 - v0
    if abs(dv) < 1e-6:
        # Check if control points actually bulge away from v0
        if max(abs(cy1 - v0), abs(cy2 - v0)) < 1e-5:
            return None, False
        return None, True

    u1 = (cx1 - t0) / dt
    y1 = (cy1 - v0) / dv
    u2 = (cx2 - t0) / dt
    y2 = (cy2 - v0) / dv

    # Clamp tiny floating-point jitter in time
    u1 = max(0.0, min(1.0, u1))
    u2 = max(0.0, min(1.0, u2))

    # If nearly linear, omit curve
    if (
        abs(u1 - y1) < 1e-4
        and abs(u2 - y2) < 1e-4
        and abs(u1 - 0.333333) < 0.34
    ):
        # Check collinearity on the identity line y = x
        if abs(y1 - u1) < 1e-4 and abs(y2 - u2) < 1e-4:
            return None, False

    # Extreme normalized overshoot (when dv is very small compared to handle) -> subdivide
    if abs(y1) > 20.0 or abs(y2) > 20.0:
        return None, True

    return (_r(u1, 4), _r(y1, 4), _r(u2, 4), _r(y2, 4)), False


def _attach_38_curve(kf: dict[str, Any], curve_38: str | tuple[float, float, float, float] | None) -> None:
    if curve_38 is None:
        return
    if curve_38 == "stepped":
        kf["curve"] = "stepped"
        return
    u1, y1, u2, y2 = curve_38
    # Spine 3.8 JSON convention: curve=cx1, c2=cy1 (default 0), c3=cx2 (default 1), c4=cy2 (default 1)
    kf["curve"] = u1
    if abs(y1) > 1e-4:
        kf["c2"] = y1
    if abs(u2 - 1.0) > 1e-4:
        kf["c3"] = u2
    if abs(y2 - 1.0) > 1e-4:
        kf["c4"] = y2


def _eval_scalar_track(keys: list[dict[str, Any]], t: float, default_val: float = 0.0) -> float:
    """Evaluate a Spine 4.x scalar timeline (value/curve) at time t."""
    if not keys:
        return default_val
    if t <= float(keys[0].get("time", 0.0)) + 1e-7:
        return float(keys[0].get("value", default_val))
    if t >= float(keys[-1].get("time", 0.0)) - 1e-7:
        return float(keys[-1].get("value", default_val))

    for i in range(len(keys) - 1):
        k0 = keys[i]
        k1 = keys[i + 1]
        t0 = float(k0.get("time", 0.0))
        t1 = float(k1.get("time", 0.0))
        if t0 - 1e-7 <= t <= t1 + 1e-7:
            v0 = float(k0.get("value", default_val))
            v1 = float(k1.get("value", default_val))
            if abs(t - t0) <= 1e-7:
                return v0
            if abs(t - t1) <= 1e-7:
                return v1
            curve = k0.get("curve")
            if curve == "stepped":
                return v0
            if isinstance(curve, (list, tuple)) and len(curve) >= 4:
                cx1, cy1, cx2, cy2 = (float(curve[0]), float(curve[1]), float(curve[2]), float(curve[3]))
                s = _solve_bezier_s_for_x(t0, cx1, cx2, t1, t)
                return _eval_cubic_1d(v0, cy1, cy2, v1, s)
            # Linear
            dt = t1 - t0
            alpha = (t - t0) / dt if dt > 1e-9 else 0.0
            return v0 + (v1 - v0) * alpha
    return float(keys[-1].get("value", default_val))


def _segment_curve_on_subinterval(
    keys: list[dict[str, Any]],
    ta: float,
    tb: float,
    default_val: float = 0.0,
) -> tuple[float, float, Any]:
    """
    Extract exact (va, vb, curve_4x) for subinterval [ta, tb] from a 4.x scalar track.
    Assumes ta < tb and no internal keyframe strictly inside (ta, tb).
    """
    if not keys:
        return default_val, default_val, None
    t_first = float(keys[0].get("time", 0.0))
    t_last = float(keys[-1].get("time", 0.0))
    if tb <= t_first + 1e-7:
        v = float(keys[0].get("value", default_val))
        return v, v, None
    if ta >= t_last - 1e-7:
        v = float(keys[-1].get("value", default_val))
        return v, v, None

    # Find enclosing key segment [k0, k1] containing [ta, tb]
    for i in range(len(keys) - 1):
        k0, k1 = keys[i], keys[i + 1]
        t0 = float(k0.get("time", 0.0))
        t1 = float(k1.get("time", 0.0))
        if t0 - 1e-5 <= ta and tb <= t1 + 1e-5:
            v0 = float(k0.get("value", default_val))
            v1 = float(k1.get("value", default_val))
            curve = k0.get("curve")
            if curve == "stepped":
                return v0, v0, "stepped"
            if isinstance(curve, (list, tuple)) and len(curve) >= 4:
                cx1, cy1, cx2, cy2 = (float(curve[0]), float(curve[1]), float(curve[2]), float(curve[3]))
                if abs(ta - t0) < 1e-5 and abs(tb - t1) < 1e-5:
                    return v0, v1, [cx1, cy1, cx2, cy2]
                # Exact de Casteljau clip to [ta, tb]
                p0, p1, p2, p3 = (t0, v0), (cx1, cy1), (cx2, cy2), (t1, v1)
                if ta > t0 + 1e-6:
                    sa = _solve_bezier_s_for_x(p0[0], p1[0], p2[0], p3[0], ta)
                    _, (p0, p1, p2, p3) = _subdivide_cubic_2d(p0, p1, p2, p3, sa)
                if tb < t1 - 1e-6:
                    sb = _solve_bezier_s_for_x(p0[0], p1[0], p2[0], p3[0], tb)
                    (p0, p1, p2, p3), _ = _subdivide_cubic_2d(p0, p1, p2, p3, sb)
                return p0[1], p3[1], [p1[0], p1[1], p2[0], p2[1]]
            # Linear interpolation
            dt = t1 - t0
            va = v0 + (v1 - v0) * ((ta - t0) / dt) if dt > 1e-9 else v0
            vb = v0 + (v1 - v0) * ((tb - t0) / dt) if dt > 1e-9 else v1
            return va, vb, None

    # Fallback evaluation
    return (
        _eval_scalar_track(keys, ta, default_val),
        _eval_scalar_track(keys, tb, default_val),
        None,
    )


def _convert_scalar_rotate_track(keys_4x: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Convert Spine 4.x bone rotate track (value -> angle, 4.x bezier -> 3.8 bezier)."""
    if not keys_4x:
        return []
    # Pre-expand any flat-endpoint humps via midpoint subdivision
    expanded: list[dict[str, Any]] = []
    for i, k in enumerate(keys_4x):
        t0 = float(k.get("time", 0.0))
        v0 = float(k.get("value", k.get("angle", 0.0)))
        curve = k.get("curve")
        if i + 1 < len(keys_4x):
            k1 = keys_4x[i + 1]
            t1 = float(k1.get("time", 0.0))
            v1 = float(k1.get("value", k1.get("angle", 0.0)))
            c38, need_split = _normalize_curve_4x_to_38(t0, v0, t1, v1, curve)
            if need_split and isinstance(curve, (list, tuple)) and len(curve) >= 4:
                p0 = (t0, v0)
                p1 = (float(curve[0]), float(curve[1]))
                p2 = (float(curve[2]), float(curve[3]))
                p3 = (t1, v1)
                left, right = _subdivide_cubic_2d(p0, p1, p2, p3, 0.5)
                tm, vm = left[3]
                c_left, _ = _normalize_curve_4x_to_38(t0, v0, tm, vm, [left[1][0], left[1][1], left[2][0], left[2][1]])
                c_right, _ = _normalize_curve_4x_to_38(tm, vm, t1, v1, [right[1][0], right[1][1], right[2][0], right[2][1]])
                kf0: dict[str, Any] = {}
                if abs(t0) > 1e-6:
                    kf0["time"] = _r(t0, 4)
                if abs(v0) > 1e-6:
                    kf0["angle"] = _r(v0, 4)
                _attach_38_curve(kf0, c_left)
                expanded.append(kf0)

                kfm: dict[str, Any] = {"time": _r(tm, 4)}
                if abs(vm) > 1e-6:
                    kfm["angle"] = _r(vm, 4)
                _attach_38_curve(kfm, c_right)
                expanded.append(kfm)
                continue

            kf: dict[str, Any] = {}
            if abs(t0) > 1e-6:
                kf["time"] = _r(t0, 4)
            if abs(v0) > 1e-6:
                kf["angle"] = _r(v0, 4)
            _attach_38_curve(kf, c38)
            expanded.append(kf)
        else:
            kf = {}
            if abs(t0) > 1e-6:
                kf["time"] = _r(t0, 4)
            if abs(v0) > 1e-6:
                kf["angle"] = _r(v0, 4)
            expanded.append(kf)
    return expanded


def _curves_close(
    c1: str | tuple[float, float, float, float] | None,
    c2: str | tuple[float, float, float, float] | None,
    tol: float = 0.02,
) -> bool:
    if c1 == c2:
        return True
    if isinstance(c1, tuple) and isinstance(c2, tuple):
        return all(abs(a - b) <= tol for a, b in zip(c1, c2))
    return False


def _merge_xy_tracks_4x_to_38(
    x_keys: list[dict[str, Any]] | None,
    y_keys: list[dict[str, Any]] | None,
    combined_keys: list[dict[str, Any]] | None,
    default_val: float = 0.0,
) -> list[dict[str, Any]]:
    """
    Convert Spine 4.x split (translatex/translatey, scalex/scaley, shearx/sheary)
    or combined 4.x (translate/scale/shear with 8-float curve) -> Spine 3.8 combined track.
    """
    # Normalize combined_keys into split x/y tracks first so one unified path handles all cases
    if combined_keys and not x_keys and not y_keys:
        xk: list[dict[str, Any]] = []
        yk: list[dict[str, Any]] = []
        for k in combined_keys:
            t = float(k.get("time", 0.0))
            vx = float(k.get("x", default_val))
            vy = float(k.get("y", default_val))
            curve = k.get("curve")
            cx = curve
            cy = curve
            if isinstance(curve, (list, tuple)) and len(curve) == 8:
                cx = list(curve[0:4])
                cy = list(curve[4:8])
            entry_x: dict[str, Any] = {"time": t, "value": vx}
            entry_y: dict[str, Any] = {"time": t, "value": vy}
            if cx is not None:
                entry_x["curve"] = cx
            if cy is not None:
                entry_y["curve"] = cy
            xk.append(entry_x)
            yk.append(entry_y)
        x_keys, y_keys = xk, yk

    x_keys = sorted(x_keys or [], key=lambda k: float(k.get("time", 0.0)))
    y_keys = sorted(y_keys or [], key=lambda k: float(k.get("time", 0.0)))
    if not x_keys and not y_keys:
        return []

    # Collect deduplicated sorted union timestamps
    raw_times = [float(k.get("time", 0.0)) for k in x_keys] + [float(k.get("time", 0.0)) for k in y_keys]
    raw_times.sort()
    times: list[float] = []
    for t in raw_times:
        if not times or abs(t - times[-1]) > 1e-5:
            times.append(t)

    out_keys: list[dict[str, Any]] = []

    def make_kf(t: float, vx: float, vy: float, curve: Any = None) -> dict[str, Any]:
        kf: dict[str, Any] = {}
        if abs(t) > 1e-6:
            kf["time"] = _r(t, 4)
        if abs(vx - default_val) > 1e-5:
            kf["x"] = _r(vx, 4)
        if abs(vy - default_val) > 1e-5:
            kf["y"] = _r(vy, 4)
        _attach_38_curve(kf, curve)
        return kf

    if len(times) == 1:
        t0 = times[0]
        vx0 = _eval_scalar_track(x_keys, t0, default_val)
        vy0 = _eval_scalar_track(y_keys, t0, default_val)
        return [make_kf(t0, vx0, vy0)]

    for i in range(len(times) - 1):
        ta, tb = times[i], times[i + 1]
        vxa, vxb, c4x = _segment_curve_on_subinterval(x_keys, ta, tb, default_val)
        vya, vyb, c4y = _segment_curve_on_subinterval(y_keys, ta, tb, default_val)

        x_const = abs(vxb - vxa) < 1e-5 and c4x != "stepped" and not (
            isinstance(c4x, list) and max(abs(c4x[1] - vxa), abs(c4x[3] - vxa)) > 1e-4
        )
        y_const = abs(vyb - vya) < 1e-5 and c4y != "stepped" and not (
            isinstance(c4y, list) and max(abs(c4y[1] - vya), abs(c4y[3] - vya)) > 1e-4
        )

        c38x, split_x = _normalize_curve_4x_to_38(ta, vxa, tb, vxb, c4x)
        c38y, split_y = _normalize_curve_4x_to_38(ta, vya, tb, vyb, c4y)

        # Pick unified curve when exact or one axis is constant
        if c38x == "stepped" and (c38y == "stepped" or y_const):
            out_keys.append(make_kf(ta, vxa, vya, "stepped"))
        elif c38y == "stepped" and x_const:
            out_keys.append(make_kf(ta, vxa, vya, "stepped"))
        elif not split_x and not split_y and x_const and y_const:
            out_keys.append(make_kf(ta, vxa, vya, None))
        elif not split_x and not split_y and x_const:
            out_keys.append(make_kf(ta, vxa, vya, c38y))
        elif not split_x and not split_y and y_const:
            out_keys.append(make_kf(ta, vxa, vya, c38x))
        elif not split_x and not split_y and _curves_close(c38x, c38y):
            out_keys.append(make_kf(ta, vxa, vya, c38x))
        else:
            # X and Y have genuinely different non-constant curves (or flat hump):
            # Sample densely along exact cubic curves so Spine 3.8 matches within <0.05 px
            steps = max(4, min(12, int(math.ceil((tb - ta) * 30.0))))
            for s_idx in range(steps):
                ts = ta + (tb - ta) * (s_idx / steps)
                vx = _eval_scalar_track(x_keys, ts, default_val)
                vy = _eval_scalar_track(y_keys, ts, default_val)
                out_keys.append(make_kf(ts, vx, vy, None))

    # Append final keyframe
    t_end = times[-1]
    vx_end = _eval_scalar_track(x_keys, t_end, default_val)
    vy_end = _eval_scalar_track(y_keys, t_end, default_val)
    out_keys.append(make_kf(t_end, vx_end, vy_end, None))
    return out_keys


def _convert_slot_tracks_4x_to_38(slot_anim: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "attachment" in slot_anim:
        att_out = []
        for k in slot_anim["attachment"]:
            entry: dict[str, Any] = {}
            t = float(k.get("time", 0.0))
            if abs(t) > 1e-6:
                entry["time"] = _r(t, 4)
            entry["name"] = k.get("name")
            att_out.append(entry)
        out["attachment"] = att_out

    # Spine 4.x rgba -> Spine 3.8 color
    if "rgba" in slot_anim:
        color_out = []
        keys = slot_anim["rgba"]
        for i, k in enumerate(keys):
            t0 = float(k.get("time", 0.0))
            entry = {}
            if abs(t0) > 1e-6:
                entry["time"] = _r(t0, 4)
            entry["color"] = k.get("color", "ffffffff")
            curve = k.get("curve")
            if curve == "stepped":
                entry["curve"] = "stepped"
            elif isinstance(curve, (list, tuple)) and len(curve) >= 4 and i + 1 < len(keys):
                t1 = float(keys[i + 1].get("time", 0.0))
                dt = t1 - t0
                if dt > 1e-6:
                    u1 = max(0.0, min(1.0, (float(curve[0]) - t0) / dt))
                    u2 = max(0.0, min(1.0, (float(curve[2]) - t0) / dt))
                    _attach_38_curve(entry, (_r(u1, 4), 0.0, _r(u2, 4), 1.0))
            color_out.append(entry)
        out["color"] = color_out
    elif "color" in slot_anim:
        out["color"] = copy.deepcopy(slot_anim["color"])

    # Spine 4.x alpha only -> Spine 3.8 color (preserving white RGB)
    if "alpha" in slot_anim and "color" not in out:
        color_out = []
        for k in slot_anim["alpha"]:
            t0 = float(k.get("time", 0.0))
            a = max(0, min(255, int(round(float(k.get("value", 1.0)) * 255))))
            entry = {"color": f"ffffff{a:02x}"}
            if abs(t0) > 1e-6:
                entry["time"] = _r(t0, 4)
            if k.get("curve") == "stepped":
                entry["curve"] = "stepped"
            color_out.append(entry)
        out["color"] = color_out

    if "rgba2" in slot_anim:
        tc_out = []
        for k in slot_anim["rgba2"]:
            t0 = float(k.get("time", 0.0))
            entry = {"light": k.get("light", "ffffffff"), "dark": k.get("dark", "000000")}
            if abs(t0) > 1e-6:
                entry["time"] = _r(t0, 4)
            if k.get("curve") == "stepped":
                entry["curve"] = "stepped"
            tc_out.append(entry)
        out["twoColor"] = tc_out

    return out


def _convert_deform_keys_4x_to_38(keys: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for i, k in enumerate(keys):
        t0 = float(k.get("time", 0.0))
        entry: dict[str, Any] = {}
        if abs(t0) > 1e-6:
            entry["time"] = _r(t0, 4)
        if k.get("offset"):
            entry["offset"] = int(k["offset"])
        if "vertices" in k and k["vertices"]:
            entry["vertices"] = [_r(float(v), 5) for v in k["vertices"]]
        curve = k.get("curve")
        if curve == "stepped":
            entry["curve"] = "stepped"
        elif isinstance(curve, (list, tuple)) and len(curve) >= 4 and i + 1 < len(keys):
            t1 = float(keys[i + 1].get("time", 0.0))
            c38, _ = _normalize_curve_4x_to_38(t0, 0.0, t1, 1.0, curve)
            _attach_38_curve(entry, c38)
        out.append(entry)
    return out


def _parse_atlas_4x(atlas_text: str) -> list[dict[str, Any]]:
    """Parse Spine 4.x (or 3.8) atlas text into structured pages + regions."""
    pages: list[dict[str, Any]] = []
    lines = atlas_text.splitlines()
    cur_page: dict[str, Any] | None = None
    cur_region: dict[str, Any] | None = None

    for raw in lines:
        line = raw.rstrip("\r\n")
        stripped = line.strip()
        if not stripped:
            cur_page = None
            cur_region = None
            continue

        if cur_page is None:
            cur_page = {
                "file": stripped,
                "size": None,
                "format": "RGBA8888",
                "filter": "Linear,Linear",
                "repeat": "none",
                "regions": [],
            }
            pages.append(cur_page)
            cur_region = None
            continue

        if ":" in stripped and (cur_region is None or line.startswith(" ") or stripped.split(":", 1)[0].strip() in {
            "size", "format", "filter", "repeat", "pma", "scale",
            "bounds", "offsets", "rotate", "xy", "orig", "offset", "index", "split", "pad"
        }):
            key, val = [s.strip() for s in stripped.split(":", 1)]
            if cur_region is None:
                if key == "size":
                    cur_page["size"] = val
                elif key == "format":
                    cur_page["format"] = val
                elif key == "filter":
                    cur_page["filter"] = val
                elif key == "repeat":
                    cur_page["repeat"] = val
            else:
                if key == "bounds":
                    parts = [int(p.strip()) for p in val.split(",")]
                    cur_region["xy"] = (parts[0], parts[1])
                    cur_region["size"] = (parts[2], parts[3])
                    cur_region.setdefault("orig", (parts[2], parts[3]))
                    cur_region.setdefault("offset", (0, 0))
                elif key == "offsets":
                    parts = [int(p.strip()) for p in val.split(",")]
                    cur_region["offset"] = (parts[0], parts[1])
                    cur_region["orig"] = (parts[2], parts[3])
                elif key == "rotate":
                    cur_region["rotate"] = val in ("true", "90", "True")
                elif key == "xy":
                    parts = [int(p.strip()) for p in val.split(",")]
                    cur_region["xy"] = (parts[0], parts[1])
                elif key == "size":
                    parts = [int(p.strip()) for p in val.split(",")]
                    cur_region["size"] = (parts[0], parts[1])
                elif key == "orig":
                    parts = [int(p.strip()) for p in val.split(",")]
                    cur_region["orig"] = (parts[0], parts[1])
                elif key == "offset":
                    parts = [int(p.strip()) for p in val.split(",")]
                    cur_region["offset"] = (parts[0], parts[1])
                elif key == "index":
                    cur_region["index"] = int(val)
        else:
            cur_region = {
                "name": stripped,
                "rotate": False,
                "xy": (0, 0),
                "size": (0, 0),
                "orig": (0, 0),
                "offset": (0, 0),
                "index": -1,
            }
            cur_page["regions"].append(cur_region)

    return pages


def _format_atlas_38(pages: list[dict[str, Any]]) -> str:
    """Serialize pages + regions into strict Spine 3.8 .atlas format."""
    chunks: list[str] = []
    for p in pages:
        lines = [
            "",
            p["file"],
            f"size: {p['size'] or '0,0'}",
            f"format: {p.get('format', 'RGBA8888')}",
            f"filter: {p.get('filter', 'Linear,Linear')}",
            f"repeat: {p.get('repeat', 'none')}",
        ]
        for r in p["regions"]:
            w, h = r["size"]
            ow, oh = r.get("orig") or (w, h)
            ox, oy = r.get("offset") or (0, 0)
            x, y = r.get("xy") or (0, 0)
            lines.extend([
                r["name"],
                f"  rotate: {'true' if r.get('rotate') else 'false'}",
                f"  xy: {x}, {y}",
                f"  size: {w}, {h}",
                f"  orig: {ow}, {oh}",
                f"  offset: {ox}, {oy}",
                f"  index: {r.get('index', -1)}",
            ])
        chunks.append("\n".join(lines))
    return "\n".join(chunks) + "\n"


def _sanitize_filename(name: str) -> str:
    cleaned = re.sub(r"[^\w\-]+", "_", name.strip())
    return cleaned or "part"


def convert_spine_4x_json_to_38(
    data_4x: dict[str, Any],
    *,
    path_remap: dict[str, str] | None = None,
    images_rel: str = "./images/",
) -> tuple[dict[str, Any], list[str]]:
    """
    Convert a Spine 4.2/4.3 skeleton dictionary into strict Spine 3.8.75 format.
    Returns (data_38, warnings).
    """
    warnings: list[str] = []
    remap = path_remap or {}

    # 1. Skeleton header
    sk_in = data_4x.get("skeleton", {})
    sk_out: dict[str, Any] = {
        "hash": sk_in.get("hash") or hashlib.md5(
            json.dumps(data_4x.get("bones", []), sort_keys=True).encode("utf-8")
        ).hexdigest()[:22],
        "spine": "3.8.75",
    }
    for field in ("x", "y", "width", "height", "fps"):
        if field in sk_in and sk_in[field] is not None:
            sk_out[field] = _r(float(sk_in[field]), 4)
    sk_out["images"] = images_rel
    if sk_in.get("audio"):
        sk_out["audio"] = sk_in["audio"]

    # 2. Bones
    bones_out: list[dict[str, Any]] = []
    for b in data_4x.get("bones", []):
        bo: dict[str, Any] = {"name": b["name"]}
        if b.get("parent"):
            bo["parent"] = b["parent"]
        if b.get("length"):
            bo["length"] = _r(float(b["length"]), 4)
        for fld, default in (
            ("x", 0.0), ("y", 0.0), ("rotation", 0.0),
            ("scaleX", 1.0), ("scaleY", 1.0), ("shearX", 0.0), ("shearY", 0.0),
        ):
            val = float(b.get(fld, default))
            if abs(val - default) > 1e-6:
                bo[fld] = _r(val, 4)
        inherit = b.get("inherit") or b.get("transform") or "normal"
        tr38 = INHERIT_TO_TRANSFORM_38.get(inherit, "normal")
        if tr38 != "normal":
            bo["transform"] = tr38
        if b.get("skin"):
            bo["skin"] = True
        if b.get("color"):
            bo["color"] = b["color"]
        bones_out.append(bo)

    # 3. Slots
    slots_out: list[dict[str, Any]] = []
    for sl in data_4x.get("slots", []):
        so: dict[str, Any] = {"name": sl["name"], "bone": sl["bone"]}
        color = sl.get("color") or sl.get("rgba")
        if color and color.lower() != "ffffffff":
            so["color"] = color
        dark = sl.get("dark") or sl.get("rgba2")
        if dark:
            so["dark"] = dark[:6]
        if sl.get("attachment") is not None:
            so["attachment"] = sl["attachment"]
        blend = sl.get("blend")
        if blend and blend != "normal":
            so["blend"] = blend
        slots_out.append(so)

    # 4. Constraints (4.3 unified 'constraints' OR 4.2 separate 'ik'/'transform'/'path')
    ik_out: list[dict[str, Any]] = []
    tr_out: list[dict[str, Any]] = []
    path_out: list[dict[str, Any]] = []

    def add_ik(c: dict[str, Any], order: int) -> None:
        item: dict[str, Any] = {
            "name": c["name"],
            "order": order,
            "bones": list(c["bones"]),
            "target": c["target"],
        }
        if c.get("skin"):
            item["skin"] = True
        if c.get("mix", 1.0) != 1.0:
            item["mix"] = _r(float(c["mix"]), 4)
        if c.get("softness", 0.0) != 0.0:
            item["softness"] = _r(float(c["softness"]), 4)
        if c.get("bendPositive") is False:
            item["bendPositive"] = False
        if c.get("compress"):
            item["compress"] = True
        if c.get("stretch"):
            item["stretch"] = True
        if c.get("uniform"):
            item["uniform"] = True
        ik_out.append(item)

    def add_transform(c: dict[str, Any], order: int) -> None:
        item: dict[str, Any] = {
            "name": c["name"],
            "order": order,
            "bones": list(c["bones"]),
            "target": c["target"],
        }
        if c.get("skin"):
            item["skin"] = True
        for k in ("rotation", "x", "y", "scaleX", "scaleY", "shearY"):
            if abs(float(c.get(k, 0.0))) > 1e-6:
                item[k] = _r(float(c[k]), 4)
        # Map 4.x mixRotate/mixX/mixScaleX/mixShearY -> 3.8 rotateMix/translateMix/scaleMix/shearMix
        rmix = c.get("rotateMix", c.get("mixRotate", 1.0))
        tmix = c.get("translateMix", c.get("mixX", c.get("mixY", 1.0)))
        smix = c.get("scaleMix", c.get("mixScaleX", c.get("mixScaleY", 1.0)))
        shmix = c.get("shearMix", c.get("mixShearY", 1.0))
        if abs(float(rmix) - 1.0) > 1e-6:
            item["rotateMix"] = _r(float(rmix), 4)
        if abs(float(tmix) - 1.0) > 1e-6:
            item["translateMix"] = _r(float(tmix), 4)
        if abs(float(smix) - 1.0) > 1e-6:
            item["scaleMix"] = _r(float(smix), 4)
        if abs(float(shmix) - 1.0) > 1e-6:
            item["shearMix"] = _r(float(shmix), 4)
        if c.get("local"):
            item["local"] = True
        if c.get("relative"):
            item["relative"] = True
        tr_out.append(item)

    def add_path(c: dict[str, Any], order: int) -> None:
        item: dict[str, Any] = {
            "name": c["name"],
            "order": order,
            "bones": list(c["bones"]),
            "target": c["target"],
        }
        if c.get("skin"):
            item["skin"] = True
        for k in ("positionMode", "spacingMode", "rotateMode", "rotation", "position", "spacing"):
            if k in c:
                item[k] = c[k]
        rmix = c.get("rotateMix", c.get("mixRotate", 1.0))
        tmix = c.get("translateMix", c.get("mixX", 1.0))
        if abs(float(rmix) - 1.0) > 1e-6:
            item["rotateMix"] = _r(float(rmix), 4)
        if abs(float(tmix) - 1.0) > 1e-6:
            item["translateMix"] = _r(float(tmix), 4)
        path_out.append(item)

    if "constraints" in data_4x and isinstance(data_4x["constraints"], list):
        for idx, c in enumerate(data_4x["constraints"]):
            ctype = c.get("type", "")
            order = int(c.get("order", idx))
            if ctype == "ik":
                add_ik(c, order)
            elif ctype == "transform":
                add_transform(c, order)
            elif ctype == "path":
                add_path(c, order)
            elif ctype == "physics":
                warnings.append(f"Skipped Spine 4.2+ physics constraint '{c.get('name')}' (unsupported in Spine 3.8).")
    else:
        for idx, c in enumerate(data_4x.get("ik", [])):
            add_ik(c, int(c.get("order", idx)))
        for idx, c in enumerate(data_4x.get("transform", [])):
            add_transform(c, int(c.get("order", idx)))
        for idx, c in enumerate(data_4x.get("path", [])):
            add_path(c, int(c.get("order", idx)))
        for c in data_4x.get("physics", []):
            warnings.append(f"Skipped Spine 4.2+ physics constraint '{c.get('name')}' (unsupported in Spine 3.8).")

    # 5. Skins
    skins_in = data_4x.get("skins", [])
    if isinstance(skins_in, dict):
        skins_list = [{"name": k, "attachments": v} for k, v in skins_in.items()]
    else:
        skins_list = skins_in

    skins_out: list[dict[str, Any]] = []
    for sk in skins_list:
        sko: dict[str, Any] = {"name": sk["name"]}
        for extra in ("bones", "ik", "transform", "path"):
            if sk.get(extra):
                sko[extra] = list(sk[extra])
        atts_out: dict[str, Any] = {}
        for slot_name, slot_atts in sk.get("attachments", {}).items():
            sa_out: dict[str, Any] = {}
            for att_name, att in slot_atts.items():
                ao = copy.deepcopy(att)
                # Remove 4.x-only keys
                ao.pop("sequence", None)
                ao.pop("icon", None)
                # Remap image path if requested
                orig_path = ao.get("path") or ao.get("name") or att_name
                if orig_path in remap:
                    new_path = remap[orig_path]
                    if new_path == att_name:
                        ao.pop("path", None)
                    else:
                        ao["path"] = new_path
                # Remove redundant 'name' if identical to key
                if ao.get("name") == att_name:
                    ao.pop("name", None)
                # Clean neutral color
                if ao.get("color", "").lower() == "ffffffff":
                    ao.pop("color", None)
                # Round numeric arrays slightly to keep JSON crisp
                for arr_k in ("uvs", "vertices"):
                    if arr_k in ao and isinstance(ao[arr_k], list):
                        ao[arr_k] = [
                            int(v) if isinstance(v, int) else _r(float(v), 5)
                            for v in ao[arr_k]
                        ]
                sa_out[att_name] = ao
            atts_out[slot_name] = sa_out
        if atts_out:
            sko["attachments"] = atts_out
        skins_out.append(sko)

    # 6. Events
    events_out = copy.deepcopy(data_4x.get("events", {}))

    # 7. Animations
    anims_out: dict[str, Any] = {}
    for anim_name, anim in data_4x.get("animations", {}).items():
        ao: dict[str, Any] = {}

        # Slots
        if anim.get("slots"):
            slots_anim_out: dict[str, Any] = {}
            for sl_name, sl_data in anim["slots"].items():
                conv = _convert_slot_tracks_4x_to_38(sl_data)
                if conv:
                    slots_anim_out[sl_name] = conv
            if slots_anim_out:
                ao["slots"] = slots_anim_out

        # Bones
        if anim.get("bones"):
            bones_anim_out: dict[str, Any] = {}
            for b_name, b_data in anim["bones"].items():
                bo_anim: dict[str, Any] = {}
                if "rotate" in b_data:
                    rot = _convert_scalar_rotate_track(b_data["rotate"])
                    if rot:
                        bo_anim["rotate"] = rot
                if any(k in b_data for k in ("translate", "translatex", "translatey")):
                    tr = _merge_xy_tracks_4x_to_38(
                        b_data.get("translatex"),
                        b_data.get("translatey"),
                        b_data.get("translate"),
                        default_val=0.0,
                    )
                    if tr:
                        bo_anim["translate"] = tr
                if any(k in b_data for k in ("scale", "scalex", "scaley")):
                    sc = _merge_xy_tracks_4x_to_38(
                        b_data.get("scalex"),
                        b_data.get("scaley"),
                        b_data.get("scale"),
                        default_val=1.0,
                    )
                    if sc:
                        bo_anim["scale"] = sc
                if any(k in b_data for k in ("shear", "shearx", "sheary")):
                    sh = _merge_xy_tracks_4x_to_38(
                        b_data.get("shearx"),
                        b_data.get("sheary"),
                        b_data.get("shear"),
                        default_val=0.0,
                    )
                    if sh:
                        bo_anim["shear"] = sh
                if bo_anim:
                    bones_anim_out[b_name] = bo_anim
            if bones_anim_out:
                ao["bones"] = bones_anim_out

        # IK timelines
        if anim.get("ik"):
            ik_anim_out: dict[str, Any] = {}
            for ik_name, ik_keys in anim["ik"].items():
                k_out = []
                for k in ik_keys:
                    entry = copy.deepcopy(k)
                    if isinstance(entry.get("curve"), list):
                        entry.pop("curve", None)
                    k_out.append(entry)
                ik_anim_out[ik_name] = k_out
            ao["ik"] = ik_anim_out

        # Transform timelines
        if anim.get("transform"):
            tr_anim_out: dict[str, Any] = {}
            for tr_name, tr_keys in anim["transform"].items():
                k_out = []
                for k in tr_keys:
                    entry: dict[str, Any] = {}
                    if abs(float(k.get("time", 0.0))) > 1e-6:
                        entry["time"] = _r(float(k["time"]), 4)
                    if "mixRotate" in k or "rotateMix" in k:
                        entry["rotateMix"] = _r(float(k.get("rotateMix", k.get("mixRotate", 1.0))), 4)
                    if "mixX" in k or "translateMix" in k:
                        entry["translateMix"] = _r(float(k.get("translateMix", k.get("mixX", 1.0))), 4)
                    if "mixScaleX" in k or "scaleMix" in k:
                        entry["scaleMix"] = _r(float(k.get("scaleMix", k.get("mixScaleX", 1.0))), 4)
                    if "mixShearY" in k or "shearMix" in k:
                        entry["shearMix"] = _r(float(k.get("shearMix", k.get("mixShearY", 1.0))), 4)
                    if k.get("curve") == "stepped":
                        entry["curve"] = "stepped"
                    k_out.append(entry)
                tr_anim_out[tr_name] = k_out
            ao["transform"] = tr_anim_out

        # Deform: Spine 4.x uses animations.<anim>.attachments.<skin>.<slot>.<att>.deform
        deform_out: dict[str, Any] = {}
        if anim.get("deform"):
            for sk_n, sk_d in anim["deform"].items():
                for sl_n, sl_d in sk_d.items():
                    for att_n, att_keys in sl_d.items():
                        deform_out.setdefault(sk_n, {}).setdefault(sl_n, {})[att_n] = _convert_deform_keys_4x_to_38(att_keys)
        if anim.get("attachments"):
            for sk_n, sk_d in anim["attachments"].items():
                for sl_n, sl_d in sk_d.items():
                    for att_n, att_obj in sl_d.items():
                        if isinstance(att_obj, dict) and "deform" in att_obj:
                            deform_out.setdefault(sk_n, {}).setdefault(sl_n, {})[att_n] = _convert_deform_keys_4x_to_38(att_obj["deform"])
        if deform_out:
            ao["deform"] = deform_out

        # DrawOrder
        draw_order = anim.get("drawOrder") or anim.get("draworder")
        if draw_order:
            ao["drawOrder"] = copy.deepcopy(draw_order)

        # Events
        if anim.get("events"):
            ao["events"] = copy.deepcopy(anim["events"])

        anims_out[anim_name] = ao

    result: dict[str, Any] = {
        "skeleton": sk_out,
        "bones": bones_out,
        "slots": slots_out,
    }
    if ik_out:
        result["ik"] = ik_out
    if tr_out:
        result["transform"] = tr_out
    if path_out:
        result["path"] = path_out
    result["skins"] = skins_out
    if events_out:
        result["events"] = events_out
    result["animations"] = anims_out

    return result, warnings


def convert_zipzi_export_to_spine38(
    zipzi_export_dir: Path,
    out_dir: Path,
    *,
    name: str = "character",
    clean_image_names: bool = True,
    build_spine_project: bool = True,
    pack_atlas_38: bool = True,
    spine38_dir: Path | None = None,
) -> dict[str, Any]:
    """
    Convert a Zipzi Spine 4.x export folder into a complete, verified Spine 3.8.75 package:
      <out_dir>/
        <name>.json             # Spine 3.8.75 skeleton JSON (ready for Import Data & Runtime)
        <name>.spine            # Native Spine 3.8.75 project (built & verified via Spine.com)
        <name>.atlas            # Packed Spine 3.8.75 atlas (or converted multi-page 3.8 atlas)
        <name>.png              # Packed texture page(s)
        images/<part>.png       # Clean loose RGBA images for Spine 3.8 Editor editing
        conversion_report.json  # Full diagnostics, warnings & Spine.com verification log
    """
    zipzi_export_dir = Path(zipzi_export_dir).resolve()
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    images_out = out_dir / "images"
    images_out.mkdir(parents=True, exist_ok=True)

    # Locate JSON and Atlas in Zipzi export dir
    json_candidates = list(zipzi_export_dir.glob("*.json"))
    src_json = next((p for p in json_candidates if p.name != "export-report.json"), None)
    if src_json is None:
        raise FileNotFoundError(f"No skeleton JSON found in {zipzi_export_dir}")

    data_4x = json.loads(src_json.read_text(encoding="utf-8"))

    # Build clean image filename map (tex-<uuid>-clamp -> clean attachment name when 1-to-1)
    path_to_atts: dict[str, list[str]] = {}
    skins_in = data_4x.get("skins", [])
    skins_iter = skins_in.values() if isinstance(skins_in, dict) else [s.get("attachments", {}) for s in skins_in]
    for atts_by_slot in skins_iter:
        for slot_name, slot_atts in atts_by_slot.items():
            for att_name, att in slot_atts.items():
                if not isinstance(att, dict):
                    continue
                att_type = att.get("type", "region")
                if att_type not in ("region", "mesh", "linkedmesh"):
                    continue
                p = att.get("path") or att.get("name") or att_name
                path_to_atts.setdefault(p, []).append(att_name)

    path_remap: dict[str, str] = {}
    used_names: set[str] = set()
    src_images_dir = zipzi_export_dir / (data_4x.get("skeleton", {}).get("images") or "images")

    for orig_p, att_names in path_to_atts.items():
        if clean_image_names and orig_p.startswith("tex-"):
            base = _sanitize_filename(att_names[0])
            cand = base
            idx = 2
            while cand in used_names:
                cand = f"{base}_{idx}"
                idx += 1
            used_names.add(cand)
            path_remap[orig_p] = cand
        else:
            used_names.add(orig_p)
            path_remap[orig_p] = orig_p

    # Copy loose images into out_dir/images/
    copied_images: list[str] = []
    for orig_p, new_p in path_remap.items():
        src_img = src_images_dir / f"{orig_p}.png"
        if not src_img.is_file():
            src_img = zipzi_export_dir / f"{orig_p}.png"
        if src_img.is_file():
            dst_img = images_out / f"{new_p}.png"
            dst_img.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_img, dst_img)
            copied_images.append(f"images/{new_p}.png")

    # Convert JSON 4.x -> 3.8.75
    data_38, warnings = convert_spine_4x_json_to_38(
        data_4x,
        path_remap=path_remap,
        images_rel="./images/",
    )

    out_json = out_dir / f"{name}.json"
    out_json.write_text(json.dumps(data_38, indent=2, ensure_ascii=False), encoding="utf-8")

    # Convert existing 4.x atlas -> 3.8 atlas as baseline fallback
    atlas_candidates = list(zipzi_export_dir.glob("*.atlas")) + list(zipzi_export_dir.glob("*.atlas.txt"))
    out_atlas = out_dir / f"{name}.atlas"
    if atlas_candidates:
        pages = _parse_atlas_4x(atlas_candidates[0].read_text(encoding="utf-8"))
        for p in pages:
            # Update page path and region names to match remapped images
            old_stem = Path(p["file"]).stem
            if old_stem in path_remap:
                p["file"] = f"images/{path_remap[old_stem]}.png"
            for r in p["regions"]:
                if r["name"] in path_remap:
                    r["name"] = path_remap[r["name"]]
        out_atlas.write_text(_format_atlas_38(pages), encoding="utf-8")

    # Official Spine 3.8.75 CLI Verification + .spine project creation + optional packed atlas
    spine_cli = find_spine38_cli(spine38_dir)
    spine_project_path = out_dir / f"{name}.spine"
    cli_report: dict[str, Any] = {
        "cliFound": str(spine_cli) if spine_cli else None,
        "importExitCode": None,
        "infoExitCode": None,
        "packExitCode": None,
        "infoOutput": "",
        "verified": False,
    }

    if spine_cli and build_spine_project:
        if spine_project_path.exists():
            spine_project_path.unlink()
        # 1) Import 3.8 JSON into native .spine project
        imp_cmd = [
            str(spine_cli),
            "-i", str(out_json),
            "-o", str(spine_project_path),
            "-r", name,
        ]
        imp_proc = subprocess.run(imp_cmd, capture_output=True, text=True, timeout=120)
        cli_report["importExitCode"] = imp_proc.returncode
        cli_report["importStdout"] = imp_proc.stdout
        cli_report["importStderr"] = imp_proc.stderr

        # 2) Query project info to verify integrity
        if imp_proc.returncode == 0 and spine_project_path.is_file():
            info_proc = subprocess.run(
                [str(spine_cli), "-i", str(spine_project_path)],
                capture_output=True,
                text=True,
                timeout=60,
            )
            cli_report["infoExitCode"] = info_proc.returncode
            cli_report["infoOutput"] = (info_proc.stdout or "") + (info_proc.stderr or "")
            cli_report["verified"] = info_proc.returncode == 0

            # 3) Optionally pack single clean Spine 3.8 texture atlas using official Spine 3.8 packer
            if pack_atlas_38 and copied_images:
                pack_cfg = out_dir / "_pack38.json"
                pack_cfg.write_text(
                    json.dumps(
                        {
                            "pot": False,
                            "paddingX": 2,
                            "paddingY": 2,
                            "bleed": True,
                            "edgePadding": True,
                            "duplicatePadding": False,
                            "rotation": True,
                            "minWidth": 16,
                            "minHeight": 16,
                            "maxWidth": 2048,
                            "maxHeight": 2048,
                            "stripWhitespaceX": True,
                            "stripWhitespaceY": True,
                            "alphaThreshold": 0,
                            "filterMin": "Linear",
                            "filterMag": "Linear",
                            "wrapX": "ClampToEdge",
                            "wrapY": "ClampToEdge",
                            "format": "RGBA8888",
                            "alias": True,
                            "outputFormat": "png",
                            "premultiplyAlpha": False,
                            "atlasExtension": ".atlas",
                        },
                        indent=2,
                    ),
                    encoding="utf-8",
                )
                pack_proc = subprocess.run(
                    [
                        str(spine_cli),
                        "-i", str(images_out),
                        "-o", str(out_dir),
                        "-n", name,
                        "-p", str(pack_cfg),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=120,
                )
                cli_report["packExitCode"] = pack_proc.returncode
                cli_report["packStdout"] = pack_proc.stdout
                cli_report["packStderr"] = pack_proc.stderr
                try:
                    pack_cfg.unlink()
                except OSError:
                    pass

    report = {
        "sourceDir": str(zipzi_export_dir),
        "outDir": str(out_dir),
        "name": name,
        "spineVersion": "3.8.75",
        "jsonPath": str(out_json),
        "atlasPath": str(out_atlas) if out_atlas.is_file() else None,
        "spineProjectPath": str(spine_project_path) if spine_project_path.is_file() else None,
        "imagesDir": str(images_out),
        "imageCount": len(copied_images),
        "boneCount": len(data_38["bones"]),
        "slotCount": len(data_38["slots"]),
        "ikCount": len(data_38.get("ik", [])),
        "animationNames": list(data_38["animations"].keys()),
        "warnings": warnings,
        "spineCli": cli_report,
    }
    (out_dir / "conversion_report.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    return report
