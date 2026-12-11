"""Task parsing and segment planning (doc §4).

The planner is deliberately deterministic: the same task always produces the
same segment list, which makes re-runs and comparisons meaningful.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .config import Settings


class TaskError(ValueError):
    pass


def _as_float(value: Any, name: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise TaskError(f"{name} must be a number, got {value!r}") from None
    if number <= 0:
        raise TaskError(f"{name} must be > 0, got {number}")
    return number


def _as_path(value: Any) -> Path | None:
    if value in (None, ""):
        return None
    path = Path(str(value)).expanduser()
    if not path.is_absolute():
        path = (Path.cwd() / path).resolve()
    return path


@dataclass
class Task:
    name: str
    total_duration_s: float
    scenes: list[dict[str, Any]]
    consistency: str = "loose"
    needs_audio: bool = True
    music: bool = True
    transition_notes: str = ""
    first_frame: Path | None = None
    last_frame: Path | None = None
    reference_images: list[Path] = field(default_factory=list)
    scene_last_frames: dict[int, Path] = field(default_factory=dict)
    h3_prompts: list[str] = field(default_factory=list)
    style_hint: str = ""
    output: Path | None = None
    seed: int | None = None
    aspect_ratio: str | None = None
    megapixels: float | None = None
    params: dict[str, Any] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)
    raw: dict[str, Any] = field(default_factory=dict)

    @property
    def scene_descriptions(self) -> list[str]:
        return [str(scene.get("desc", "")).strip() for scene in self.scenes]

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "total_duration_s": self.total_duration_s,
            "scenes": self.scenes,
            "consistency": self.consistency,
            "needs_audio": self.needs_audio,
            "music": self.music,
            "transition_notes": self.transition_notes,
            "first_frame": str(self.first_frame) if self.first_frame else None,
            "last_frame": str(self.last_frame) if self.last_frame else None,
            "reference_images": [str(p) for p in self.reference_images],
            "scene_last_frames": {str(k): str(v) for k, v in self.scene_last_frames.items()},
            "h3_prompts": list(self.h3_prompts),
            "style_hint": self.style_hint,
            "output": str(self.output) if self.output else None,
            "seed": self.seed,
            "aspect_ratio": self.aspect_ratio,
            "megapixels": self.megapixels,
            "params": self.params,
            "notes": self.notes,
        }


def parse_task(payload: dict[str, Any]) -> Task:
    if not isinstance(payload, dict):
        raise TaskError("task must be a JSON object")
    raw_total = payload.get("total_duration_s", payload.get("total_duration", payload.get("duration_s")))
    scenes_raw = payload.get("scenes") or []
    notes: list[str] = []

    if raw_total is None and scenes_raw:
        total = sum(float(scene.get("duration_s") or 0) for scene in scenes_raw)
        if total <= 0:
            raise TaskError("scenes need duration_s when total_duration_s is omitted")
        notes.append(f"total_duration_s inferred from scenes: {total:.2f}s")
    elif raw_total is None:
        raise TaskError("total_duration_s is required")
    else:
        total = _as_float(raw_total, "total_duration_s")

    scenes: list[dict[str, Any]] = []
    for index, scene in enumerate(scenes_raw):
        if not isinstance(scene, dict):
            raise TaskError(f"scenes[{index}] must be an object")
        desc = str(scene.get("desc", scene.get("description", ""))).strip()
        if not desc:
            raise TaskError(f"scenes[{index}].desc is empty")
        duration = scene.get("duration_s")
        scenes.append({"desc": desc, "duration_s": float(duration) if duration else None})
    if not scenes:
        scenes = [{"desc": payload.get("prompt") or payload.get("description") or "一段连续的电影感镜头", "duration_s": total}]
        notes.append("no scenes supplied; single scene used")

    consistency = str(payload.get("consistency", "loose")).lower()
    if consistency not in ("loose", "strict"):
        raise TaskError("consistency must be 'loose' or 'strict'")
    needs_audio = payload.get("needs_audio", payload.get("audio", True))
    if isinstance(needs_audio, str):
        needs_audio = needs_audio.lower() in ("1", "true", "yes", "keep")
    # "no music" is not "no audio": keep the audio track and only drop BGM.
    music = payload.get("music", payload.get("needs_music", True))
    if isinstance(music, str):
        music = music.lower() in ("1", "true", "yes", "keep")
    first_frame = _as_path(payload.get("first_frame") or payload.get("first_image"))
    last_frame = _as_path(payload.get("last_frame") or payload.get("tail_frame"))
    refs = [_as_path(value) for value in (payload.get("reference_images") or payload.get("refs") or [])]
    refs = [path for path in refs if path is not None]
    scene_last_frames: dict[int, Path] = {}
    for key, value in (payload.get("scene_last_frames") or {}).items():
        try:
            scene_index = int(key)
        except (TypeError, ValueError):
            continue
        path = _as_path(value)
        if path:
            scene_last_frames[scene_index] = path

    h3_raw = payload.get("h3_prompts") or payload.get("segment_prompts") or []
    if isinstance(h3_raw, str):
        h3_raw = [h3_raw]
    h3_prompts = [str(item).strip() for item in h3_raw if str(item).strip()]

    task = Task(
        name=str(payload.get("name") or "video"),
        total_duration_s=total,
        scenes=scenes,
        consistency=consistency,
        needs_audio=bool(needs_audio),
        music=bool(music),
        transition_notes=str(payload.get("transition_notes") or ""),
        first_frame=first_frame,
        last_frame=last_frame,
        reference_images=refs,
        scene_last_frames=scene_last_frames,
        h3_prompts=h3_prompts,
        style_hint=str(payload.get("style_hint") or ""),
        output=_as_path(payload.get("output")),
        seed=int(payload["seed"]) if payload.get("seed") is not None else None,
        aspect_ratio=payload.get("aspect_ratio"),
        megapixels=float(payload["megapixels"]) if payload.get("megapixels") is not None else None,
        params=dict(payload.get("params") or {}),
        notes=notes,
        raw=payload,
    )
    _validate_task(task)
    return task


def _validate_task(task: Task) -> None:
    problems: list[str] = []
    for label, path in [("first_frame", task.first_frame)] + [
        (f"reference_images[{i}]", p) for i, p in enumerate(task.reference_images)
    ]:
        if path is not None and not path.is_file():
            problems.append(f"{label} does not exist: {path}")
    if task.last_frame is not None and not task.last_frame.is_file():
        problems.append(f"last_frame does not exist: {task.last_frame}")
    if task.last_frame is not None and task.first_frame is None:
        problems.append("last_frame requires first_frame")
    for scene_index, path in task.scene_last_frames.items():
        if not path.is_file():
            problems.append(f"scene_last_frames[{scene_index}] does not exist: {path}")
    if problems:
        raise TaskError("; ".join(problems))


# ---------------------------------------------------------------------------
# planning
# ---------------------------------------------------------------------------
@dataclass
class Segment:
    index: int
    scene_index: int
    scene_desc: str
    duration_s: float
    mode: str = ""
    first_source: str = "none"       # user_first | prev_tail | scene_last | none
    last_source: str | None = None
    ref_sources: list[str] = field(default_factory=list)
    continuity: str = "none"         # first_frame | previous_tail | none
    reason: str = ""
    planned_start_s: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "scene_index": self.scene_index,
            "scene_desc": self.scene_desc,
            "duration_s": round(self.duration_s, 3),
            "mode": self.mode,
            "first_source": self.first_source,
            "last_source": self.last_source,
            "ref_sources": self.ref_sources,
            "continuity": self.continuity,
            "reason": self.reason,
            "planned_start_s": round(self.planned_start_s, 3),
        }


@dataclass
class Plan:
    task: Task
    segments: list[Segment] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    capabilities: dict[str, Any] = field(default_factory=dict)

    @property
    def total_planned_s(self) -> float:
        return sum(segment.duration_s for segment in self.segments)

    def to_dict(self) -> dict[str, Any]:
        return {
            "task": self.task.to_dict(),
            "segments": [segment.to_dict() for segment in self.segments],
            "total_planned_s": round(self.total_planned_s, 3),
            "warnings": self.warnings,
            "errors": self.errors,
            "capabilities_used": {key: value for key, value in self.capabilities.items() if value},
        }


def split_duration(duration_s: float, settings: Settings) -> list[float]:
    """Greedy split: fill segments up to the 8s target but never past the 10s ceiling.

    Unlike an equal split this keeps neighbours at the model's preferred length
    (e.g. 20s -> 8 + 8 + 4 instead of 6.67 + 6.67 + 6.67) and matches the
    document's ``ceil(total / target)`` segment count for a single scene.
    """
    hard = settings.segment_hard_max_s
    target = settings.segment_target_s
    minimum = settings.segment_min_s
    if duration_s <= hard:
        return [round(duration_s, 3)]
    chunks: list[float] = []
    remaining = duration_s
    while remaining > hard:
        take = min(target, remaining - minimum)
        if take <= 0:
            break
        chunks.append(round(take, 3))
        remaining = round(remaining - take, 3)
    if remaining > 0:
        chunks.append(round(remaining, 3))
    # never allow a rounding artefact above the hard ceiling
    while chunks and chunks[-1] > hard + 1e-6:
        excess = chunks[-1] - hard
        chunks[-1] = hard
        chunks.append(round(excess, 3))
    return chunks


def plan_task(task: Task, settings: Settings, capabilities: dict[str, Any] | None = None) -> Plan:
    settings = settings.apply_overrides(task.params)
    caps = capabilities or {}
    plan = Plan(task=task, capabilities=caps)

    durations: list[tuple[int, str, float]] = []
    if all(scene.get("duration_s") for scene in task.scenes):
        given = [float(scene["duration_s"]) for scene in task.scenes]
        scale = task.total_duration_s / sum(given) if sum(given) else 1.0
        if abs(scale - 1.0) > 0.02:
            plan.warnings.append(
                f"scene durations sum to {sum(given):.2f}s, scaled to total {task.total_duration_s:.2f}s"
            )
        for index, (scene, duration) in enumerate(zip(task.scenes, given)):
            durations.append((index, scene["desc"], duration * scale))
    else:
        explicit = sum(float(scene["duration_s"]) for scene in task.scenes if scene.get("duration_s"))
        missing = [i for i, scene in enumerate(task.scenes) if not scene.get("duration_s")]
        share = max(0.0, task.total_duration_s - explicit) / len(missing) if missing else 0.0
        for index, scene in enumerate(task.scenes):
            duration = float(scene["duration_s"]) if scene.get("duration_s") else share
            durations.append((index, scene["desc"], duration))

    raw_segments: list[Segment] = []
    for scene_index, desc, duration in durations:
        for chunk in split_duration(duration, settings):
            raw_segments.append(Segment(
                index=len(raw_segments) + 1,
                scene_index=scene_index,
                scene_desc=desc,
                duration_s=chunk,
            ))

    # merge a too-short tail (doc §4.2)
    while len(raw_segments) >= 2 and raw_segments[-1].duration_s < settings.merge_tail_below_s:
        tail = raw_segments.pop()
        merged = raw_segments[-1].duration_s + tail.duration_s
        if merged > settings.segment_hard_max_s:
            raw_segments.append(tail)
            break
        raw_segments[-1].duration_s = round(merged, 3)

    for index, segment in enumerate(raw_segments):
        segment.index = index + 1
    if len(raw_segments) > settings.max_segments:
        plan.errors.append(
            f"plan needs {len(raw_segments)} segments > max_segments={settings.max_segments}; "
            "reduce total duration or raise params.max_segments"
        )
        return plan

    has_r2v = bool(caps.get("r2v"))
    has_flf2v = bool(caps.get("flf2v"))
    has_t2v = bool(caps.get("t2v"))
    has_i2v = bool(caps.get("i2v"))
    refs = list(task.reference_images)
    prev_tail_sentinel = "prev_tail"
    start = 0.0
    for position, segment in enumerate(raw_segments):
        segment.planned_start_s = start
        start += segment.duration_s
        is_first = position == 0
        boundary = not is_first and raw_segments[position - 1].scene_index != segment.scene_index
        scene_last = task.scene_last_frames.get(segment.scene_index)

        if is_first:
            if has_r2v and task.consistency == "strict" and len(refs) >= 2:
                segment.mode = "r2v"
                segment.ref_sources = [str(p) for p in refs]
                if task.first_frame:
                    segment.ref_sources.insert(0, str(task.first_frame))
                segment.ref_sources = _dedupe(segment.ref_sources)[:4]
                segment.continuity = "none"
                segment.reason = "strict consistency + >=2 reference images -> r2v"
            elif task.first_frame and has_i2v:
                segment.mode = "i2v"
                segment.first_source = "user_first"
                segment.continuity = "first_frame"
                segment.reason = "first segment anchored on the user's first frame"
            elif has_r2v and refs:
                segment.mode = "r2v"
                segment.ref_sources = [str(p) for p in refs][:4]
                segment.continuity = "none"
                segment.reason = "no first frame but reference images exist -> r2v"
            elif has_t2v:
                segment.mode = "t2v"
                segment.reason = "no image inputs -> text-to-video"
            else:
                plan.errors.append("no usable first-frame strategy (need first_frame / reference_images / t2v)")
                break
            continue

        if boundary and scene_last and has_flf2v:
            segment.mode = "flf2v"
            segment.first_source = prev_tail_sentinel
            segment.last_source = f"scene_last:{segment.scene_index}"
            segment.continuity = "previous_tail"
            segment.reason = "scene boundary with a target last frame -> flf2v"
        elif boundary and has_r2v and task.consistency == "strict" and refs:
            segment.mode = "r2v"
            segment.ref_sources = _dedupe([prev_tail_sentinel] + [str(p) for p in refs])[:4]
            segment.continuity = "none"
            segment.reason = "scene boundary, strict consistency -> r2v (previous tail as picture 1)"
        elif has_i2v:
            segment.mode = "i2v"
            segment.first_source = prev_tail_sentinel
            segment.continuity = "previous_tail"
            segment.reason = "same scene continuation from the previous tail frame"
        elif has_r2v:
            segment.mode = "r2v"
            segment.ref_sources = _dedupe([prev_tail_sentinel] + [str(p) for p in refs])[:4]
            segment.continuity = "none"
            segment.reason = "no i2v capability -> r2v continuation"
        else:
            plan.errors.append(f"segment {segment.index}: no usable generation mode")
            break

    if task.last_frame:
        if not has_flf2v:
            plan.errors.append("last_frame requires flf2v capability")
        elif raw_segments:
            last_segment = raw_segments[-1]
            last_segment.mode = "flf2v"
            last_segment.last_source = "user_last"
            if len(raw_segments) == 1:
                last_segment.first_source = "user_first"
                last_segment.continuity = "first_frame"
                last_segment.reason = "single clip anchored on user first/last frames -> flf2v"
            else:
                last_segment.first_source = "prev_tail"
                last_segment.continuity = "previous_tail"
                last_segment.reason = "final segment anchored on user last frame -> flf2v"

    if task.h3_prompts and len(task.h3_prompts) != len(raw_segments):
        plan.errors.append(
            f"h3_prompts has {len(task.h3_prompts)} entries but the plan has {len(raw_segments)} segments"
        )

    if not plan.errors:
        for segment in raw_segments:
            if segment.duration_s > settings.segment_hard_max_s + 1e-6:
                plan.errors.append(
                    f"segment {segment.index} is {segment.duration_s:.2f}s > hard max {settings.segment_hard_max_s}s"
                )
        if task.total_duration_s > settings.segment_hard_max_s and len(raw_segments) < 2:
            plan.errors.append("multi-part duration planned as a single segment")
        if task.consistency == "strict" and not task.reference_images and not task.first_frame:
            plan.errors.append("strict consistency requires at least one reference or first-frame image")

    plan.segments = raw_segments
    if plan.segments and abs(plan.total_planned_s - task.total_duration_s) > 0.8:
        plan.warnings.append(
            f"planned {plan.total_planned_s:.2f}s vs requested {task.total_duration_s:.2f}s"
        )
    return plan


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            result.append(item)
    return result
