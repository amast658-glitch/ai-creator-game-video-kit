"""Run orchestration: plan -> submit -> poll -> fetch -> QA -> concat (docs §3-§7).

One Runner instance owns exactly one run directory and one ComfyUI queue slot,
so the same process can never oversubscribe VRAM.
"""
from __future__ import annotations

import copy
import hashlib
import json
import random
import re
import shutil
import time
from dataclasses import dataclass, field, fields
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from . import __version__
from .client import ComfyClient, ComfyError
from .config import Settings
from .discover import run_discovery
from .env import discover_comfy_root, discover_ffmpeg, ensure_server
from .graph import (
    CapabilityError,
    ReverseTemplate,
    VideoPipeline,
    VideoTemplate,
    build_reverse_template,
    build_video_template,
    load_graph,
    materialize_reverse,
    materialize_video,
    snap_frames,
)
from .media import FFmpeg, MediaError
from .plan import Plan, Segment, Task, parse_task, plan_task
from .prompts import (
    PromptContext,
    StyleProfile,
    build_drift_correction,
    build_h3_prompt,
    build_reverse_system_prompt,
    compact_style,
)
from .qa import ssim, text_similarity

Log = Callable[[str], None]
OOM_MARKERS = ("out of memory", "cuda error", "allocation on device", "oom", "not enough memory")


def _slug(text: str, limit: int = 32) -> str:
    text = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff_-]+", "_", text or "video").strip("_")
    return (text or "video")[:limit]


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


@dataclass
class SegmentResult:
    index: int
    status: str = "pending"          # pending | completed | failed | skipped
    file: str | None = None
    tail: str | None = None
    first: str | None = None
    duration_s: float = 0.0
    actual_duration_s: float = 0.0
    attempts: int = 0
    mode: str = ""
    prompt_chars: int = 0
    drift_ssim: float | None = None
    drift_score: float | None = None
    seam_ssim: float | None = None
    seed: int | None = None
    error: str | None = None
    elapsed_s: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)


@dataclass
class RunReport:
    run_id: str
    run_dir: str
    status: str = "running"          # success | partial | aborted | failed
    task: dict[str, Any] = field(default_factory=dict)
    plan: dict[str, Any] = field(default_factory=dict)
    segments: list[SegmentResult] = field(default_factory=list)
    final_video: str | None = None
    final_duration_s: float = 0.0
    requested_duration_s: float = 0.0
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    gaps: list[str] = field(default_factory=list)
    started_at: str = field(default_factory=_now)
    finished_at: str | None = None
    elapsed_s: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        payload = {key: value for key, value in self.__dict__.items() if key != "segments"}
        payload["segments"] = [segment.to_dict() for segment in self.segments]
        return payload

    def to_markdown(self) -> str:
        lines = [
            f"# 视频任务报告 — {self.run_id}",
            "",
            f"- 状态：**{self.status}**",
            f"- 请求时长：{self.requested_duration_s:.2f}s / 实际时长：{self.final_duration_s:.2f}s",
            f"- 输出：`{self.final_video}`" if self.final_video else "- 输出：无（未完成拼接）",
            f"- 用时：{self.elapsed_s:.0f}s",
            "",
            "## 分段",
            "",
            "| # | 模式 | 计划时长 | 实际时长 | 尝试 | 语义分 | 漂移SSIM | 接缝SSIM | 状态 |",
            "|---|---|---|---|---|---|---|---|---|",
        ]
        for seg in self.segments:
            drift = f"{seg.drift_ssim:.3f}" if seg.drift_ssim is not None else "-"
            score = f"{seg.drift_score:.3f}" if seg.drift_score is not None else "-"
            seam = f"{seg.seam_ssim:.3f}" if seg.seam_ssim is not None else "-"
            lines.append(
                f"| {seg.index} | {seg.mode} | {seg.duration_s:.2f}s | {seg.actual_duration_s:.2f}s | "
                f"{seg.attempts} | {score} | {drift} | {seam} | {seg.status} |"
            )
        if self.errors:
            lines += ["", "## 错误", ""] + [f"- {item}" for item in self.errors]
        if self.warnings:
            lines += ["", "## 警告", ""] + [f"- {item}" for item in self.warnings]
        if self.gaps:
            lines += ["", "## 能力缺口", ""] + [f"- {item}" for item in self.gaps]
        return "\n".join(lines) + "\n"


class Runner:
    def __init__(self, task: Task, settings: Settings | None = None, log: Log | None = None,
                 run_dir: Path | None = None, force: bool = False, limit: int | None = None):
        self.task = task
        self.base_settings = settings or Settings.load()
        self.settings = self.base_settings.apply_overrides(task.params)
        self.log = log or (lambda _m: None)
        self.force = force
        self.limit = limit
        self.started = time.time()

        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        self.run_id = f"{stamp}_{_slug(task.name)}"
        self.run_dir = (Path(run_dir) if run_dir else Path(self.settings.runs_dir) / self.run_id).resolve()
        self.segments_dir = self.run_dir / "segments"
        self.uploads_dir = self.run_dir / "uploads"
        self.segments_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)

        self.client: ComfyClient | None = None
        self.ffmpeg: FFmpeg | None = None
        self.index: dict[str, Any] = {}
        self.schemas: dict[str, Any] = {}
        self.plan: Plan | None = None
        self.report = RunReport(run_id=self.run_id, run_dir=str(self.run_dir), requested_duration_s=task.total_duration_s)
        self.state: dict[str, Any] = {"run_id": self.run_id, "segments": {}, "status": "running"}
        self._video_templates: dict[str, VideoTemplate] = {}
        self._reverse: ReverseTemplate | None = None
        self._upload_cache: dict[str, str] = {}
        self._style = StyleProfile()
        self._reference_identity: str = ""
        self._prev_tail: Path | None = None

        state_path = self.run_dir / "state.json"
        report_path = self.run_dir / "report.json"
        if state_path.exists():
            self.run_id = self.run_dir.name
            self.report.run_id = self.run_id
            try:
                self.state = json.loads(state_path.read_text(encoding="utf-8"))
            except Exception:
                pass
            for key in sorted(self.state.get("segments", {}), key=lambda value: int(value)):
                record = self.state["segments"][key]
                if record.get("status") == "completed" and record.get("tail") and Path(record["tail"]).is_file():
                    self._prev_tail = Path(record["tail"])
            if report_path.exists():
                try:
                    data = json.loads(report_path.read_text(encoding="utf-8"))
                    report_fields = {item.name for item in fields(RunReport)} - {"segments"}
                    segment_fields = {item.name for item in fields(SegmentResult)}
                    self.report = RunReport(**{key: value for key, value in data.items() if key in report_fields})
                    self.report.run_id = self.run_id
                    self.report.run_dir = str(self.run_dir)
                    self.report.segments = [
                        SegmentResult(**{key: value for key, value in item.items() if key in segment_fields})
                        for item in data.get("segments") or []
                    ]
                    if self.report.started_at:
                        try:
                            self.started = datetime.fromisoformat(self.report.started_at).timestamp()
                        except Exception:
                            pass
                except Exception:
                    pass

    # ------------------------------------------------------------------ utils
    def _event(self, event: str, **payload: Any) -> None:
        record = {"ts": _now(), "run": self.run_id, "event": event, **payload}
        with (self.run_dir / "run_log.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
        detail = payload.get("detail") or payload.get("message")
        if detail:
            self.log(f"[{event}] {detail}")
        elif event in ("segment_start", "segment_done", "run_end"):
            self.log(f"[{event}] {json.dumps(payload, ensure_ascii=False)}")

    def _save_state(self) -> None:
        (self.run_dir / "state.json").write_text(
            json.dumps(self.state, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    def _save_report(self) -> None:
        self.report.finished_at = self.report.finished_at or _now()
        self.report.elapsed_s = round(time.time() - self.started, 1)
        (self.run_dir / "report.json").write_text(
            json.dumps(self.report.to_dict(), indent=2, ensure_ascii=False), encoding="utf-8"
        )
        (self.run_dir / "report.md").write_text(self.report.to_markdown(), encoding="utf-8")

    # ------------------------------------------------------------------- setup
    def prepare(self) -> None:
        settings = self.settings
        root = discover_comfy_root(settings, self.log)
        if root is None:
            raise CapabilityError("ComfyUI installation not found; set COMFYUI_ROOT")
        self.root = root
        tools = discover_ffmpeg(settings, root)
        if not tools:
            raise CapabilityError("ffmpeg/ffprobe not found; set ffmpeg in config.json")
        self.ffmpeg = FFmpeg(tools[0], tools[1])
        ensure_server(settings, root, self.run_dir / "comfyui_server.log", self.log)
        self.client = ComfyClient(settings.comfy_url, log=self.log)
        stats = self.client.system_stats()
        self.schemas = self.client.object_info()
        device = ((stats.get("devices") or [{}])[0]).get("name", "?")
        self.log(f"ComfyUI ready: {device} | {len(self.schemas)} node classes")
        self.index = run_discovery(settings, self.client, self.log, write=True)
        (self.run_dir / "resource_index.json").write_text(
            json.dumps(self.index, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        self.report.gaps = list(self.index.get("gaps") or [])
        self._build_plan()
        self._save_task_snapshot()
        self._apply_overrides_to_report()
        for name, capability in (self.index.get("capabilities") or {}).items():
            if capability and capability.get("missing_models"):
                self.report.warnings.append(f"{name}: missing model files {capability['missing_models']}")

    def _save_task_snapshot(self) -> None:
        (self.run_dir / "task.json").write_text(
            json.dumps(self.task.to_dict(), indent=2, ensure_ascii=False), encoding="utf-8"
        )
        (self.run_dir / "plan.json").write_text(
            json.dumps(self.plan.to_dict(), indent=2, ensure_ascii=False), encoding="utf-8"
        )

    def _apply_overrides_to_report(self) -> None:
        self.report.task = self.task.to_dict()
        self.report.plan = self.plan.to_dict() if self.plan else {}
        self.report.warnings = list(self.plan.warnings) if self.plan else []

    def _build_plan(self) -> None:
        self.plan = plan_task(self.task, self.base_settings, self.index.get("capabilities"))
        self._apply_overrides_to_report()
        self._event("plan", detail=f"{len(self.plan.segments)} segments, {self.plan.total_planned_s:.2f}s",
                    segments=[seg.to_dict() for seg in self.plan.segments], warnings=self.plan.warnings)
        if self.plan.errors:
            raise CapabilityError("; ".join(self.plan.errors))

    # -------------------------------------------------------------- templates
    def _capability(self, mode: str) -> dict[str, Any]:
        capability = (self.index.get("capabilities") or {}).get(mode)
        if not capability:
            raise CapabilityError(f"capability '{mode}' is not available")
        return capability

    def _video_template(self, mode: str) -> VideoTemplate:
        if mode in self._video_templates:
            return self._video_templates[mode]
        capability = self._capability(mode)
        path = Path(capability["workflow_path"])
        graph = load_graph(path)
        pipeline = VideoPipeline(
            workflow=path,
            root_id=int(capability["root_id"]),
            video_id=int(capability["video_node_id"]),
            video_type=capability.get("video_type", ""),
            category=capability["category"],
            active=bool(capability.get("active")),
            has_first=bool(capability["inputs"].get("first_frame")),
            has_last=bool(capability["inputs"].get("last_frame")),
            ref_slots=len(capability["inputs"].get("ref_slots") or []),
        )
        template = build_video_template(graph, pipeline, self.schemas)
        self._video_templates[mode] = template
        self._event("template", detail=f"{mode}: {path.name} root={pipeline.root_id} video={pipeline.video_id}")
        return template

    def _reverse_template(self) -> ReverseTemplate | None:
        if self._reverse is not None:
            return self._reverse
        capability = (self.index.get("capabilities") or {}).get("prompt_reverse")
        if not capability:
            return None
        path = Path(capability["workflow_path"])
        template = build_reverse_template(load_graph(path), path, self.schemas)
        self._reverse = template
        if template.notes:
            self._event("template", detail="prompt_reverse: " + "; ".join(template.notes))
        return template

    # ------------------------------------------------------------------ images
    def _upload(self, path: Path) -> str:
        key = str(path.resolve())
        if key in self._upload_cache:
            return self._upload_cache[key]
        digest = hashlib.sha1(path.read_bytes()).hexdigest()[:10]
        safe_name = f"va_{digest}_{re.sub(r'[^0-9A-Za-z._-]+', '_', path.name)}"
        temp = self.uploads_dir / safe_name
        if not temp.exists():
            shutil.copy2(path, temp)
        name = self.client.upload_image(temp, subfolder=self.settings.upload_subfolder)
        self._upload_cache[key] = name
        self._event("upload", detail=f"{path.name} -> {name}")
        return name

    def _resolve_input(self, source: str | None, segment: Segment) -> Path | None:
        if not source:
            return None
        if source == "user_first":
            return self.task.first_frame
        if source == "user_last":
            return self.task.last_frame
        if source == "prev_tail":
            return self._prev_tail
        if source.startswith("scene_last:"):
            index = int(source.split(":", 1)[1])
            return self.task.scene_last_frames.get(index)
        path = Path(source)
        return path if path.is_file() else None

    # --------------------------------------------------------------- reverse
    def prompt_reverse(self, image: Path, kind: str = "style", tag: str = "reverse") -> str:
        if self.settings.free_before_reverse and self.client is not None:
            # The 25 GB text encoder and the 19 GB UNET cannot share 32 GB of RAM
            # with the Qwen model; release them first on memory-tight machines.
            self.client.free(unload_models=True, free_memory=True)
        try:
            return self._prompt_reverse_once(image, kind, tag)
        except ComfyError as exc:
            if not any(marker in str(exc).lower() for marker in OOM_MARKERS):
                raise
            self._event("reverse_oom", detail=f"{tag}: {exc}; freeing VRAM and retrying")
            assert self.client is not None
            self.client.free(unload_models=True, free_memory=True)
            time.sleep(2)
            return self._prompt_reverse_once(image, kind, tag)

    def _prompt_reverse_once(self, image: Path, kind: str, tag: str) -> str:
        template = self._reverse_template()
        if template is None:
            raise CapabilityError("prompt_reverse workflow unavailable")
        assert self.client is not None
        name = self._upload(image)
        prompt = materialize_reverse(
            template,
            image=name,
            system_prompt=build_reverse_system_prompt(kind),
            max_tokens=400,
            seed=random.randint(0, 2**31 - 1),
            save_prefix=f"video_agent/{self.run_id}/reverse_{tag}",
        )
        prompt_id = self.client.submit(prompt)
        entry = self.client.wait(prompt_id, timeout_s=min(360, self.settings.task_timeout_s), interval=1.5)
        error = ComfyClient.error_of(entry)
        if error:
            raise ComfyError(f"prompt_reverse failed: {error}")
        outputs = entry.get("outputs") or {}
        node_out = outputs.get(template.save_node) or {}
        text = ""
        values = node_out.get("text")
        if isinstance(values, list) and values:
            text = str(values[0])
        elif isinstance(values, str):
            text = values
        if not text:
            files = node_out.get("files") or []
            if files and isinstance(files[0], dict):
                raw = self.client.view(files[0].get("filename"), files[0].get("subfolder") or "", files[0].get("type") or "output")
                text = raw.decode("utf-8", errors="replace")
        (self.run_dir / f"reverse_{tag}.txt").write_text(text, encoding="utf-8")
        if self.settings.free_after_reverse:
            self.client.free(unload_models=True, free_memory=True)
        self._event("prompt_reverse", detail=f"{tag}: {len(text)} chars")
        return text

    # ------------------------------------------------------------------- run
    def run(self) -> RunReport:
        self.report.status = "running"
        try:
            self.prepare()
        except Exception as exc:
            self.report.status = "aborted"
            self.report.errors.append(str(exc))
            self._event("error", detail=str(exc))
            self._save_state()
            self._save_report()
            return self.report

        assert self.client is not None and self.ffmpeg is not None and self.plan is not None
        self.state["status"] = "running"
        self.state["plan"] = self.plan.to_dict()
        self._save_state()

        segments = self.plan.segments
        if self.limit:
            segments = segments[: self.limit]
            self.report.warnings.append(f"--limit {self.limit}: only the first {self.limit} segments are generated")

        # style calibration from the first available reference image
        style_image = self.task.reference_images[0] if self.task.reference_images else self.task.first_frame
        if self.settings.use_prompt_reverse_style and style_image and (self._reverse_template() is not None):
            try:
                raw = self.prompt_reverse(style_image, kind="style", tag="style")
                compact = compact_style(raw, self.settings.style_max_chars)
                self._style = StyleProfile(raw=raw, compact=compact, source=style_image.name)
                self._event("style", detail=f"style calibrated from {style_image.name}: {compact[:80]}...")
            except Exception as exc:
                detail = exc.summary() if isinstance(exc, ComfyError) else str(exc)
                self.report.warnings.append(f"style calibration skipped: {detail}")
                self._event("style_skip", detail=detail)

        # appearance-only anchor used by the semantic drift check
        if (self.settings.drift_check and self.settings.drift_mode == "semantic"
                and self.task.consistency == "strict" and style_image
                and self._reverse_template() is not None):
            try:
                self._reference_identity = self.prompt_reverse(style_image, kind="drift", tag="identity")
                self._event("identity", detail=f"drift anchor from {style_image.name}: "
                                               f"{self._reference_identity[:80]}...")
            except Exception as exc:
                detail = exc.summary() if isinstance(exc, ComfyError) else str(exc)
                self.report.warnings.append(f"drift anchor skipped: {detail}")
                self._event("identity_skip", detail=detail)

        results: list[SegmentResult] = []
        for segment in segments:
            if self.limit and segment.index > self.limit:
                break
            result = self._run_segment(segment)
            results.append(result)
            self.report.segments = results
            self.state["segments"][str(segment.index)] = result.to_dict()
            self._save_state()
            if result.status == "failed":
                break

        completed = [item for item in results if item.status == "completed" and item.file]
        self.report.segments = results
        if completed:
            try:
                self._concat(completed)
            except Exception as exc:
                self.report.status = "partial"
                self.report.errors.append(f"concat failed: {exc}")
                self._event("concat_error", detail=str(exc))
        else:
            self.report.status = "failed"
            self.report.errors.append("no segment completed")

        ok = self.report.status == "running"
        if ok:
            failed = [item for item in results if item.status == "failed"]
            if failed or len(completed) < len(segments):
                self.report.status = "partial"
                if failed:
                    self.report.errors.append(
                        f"{len(failed)} segment(s) failed: " + ", ".join(str(item.index) for item in failed)
                    )
            else:
                self.report.status = "success"
        if self.report.final_duration_s and self.task.total_duration_s:
            if self.report.final_duration_s < self.task.total_duration_s * 0.95:
                self.report.warnings.append(
                    f"final video {self.report.final_duration_s:.2f}s is shorter than requested "
                    f"{self.task.total_duration_s:.2f}s"
                )
        self.state["status"] = self.report.status
        self._save_state()
        if self.settings.free_after_task:
            self.client.free(unload_models=True, free_memory=True)
        self._event("run_end", detail=f"{self.report.status} | final={self.report.final_video}")
        self._save_report()
        return self.report

    # --------------------------------------------------------------- segment
    def _run_segment(self, segment: Segment) -> SegmentResult:
        assert self.client is not None and self.ffmpeg is not None
        result = SegmentResult(index=segment.index, mode=segment.mode)
        started = time.time()
        path = self.segments_dir / f"seg_{segment.index:03d}.mp4"
        if path.exists() and not self.force:
            previous = self.state.get("segments", {}).get(str(segment.index), {})
            if previous.get("status") == "completed":
                known = {item.name for item in fields(SegmentResult)}
                result = SegmentResult(**{key: value for key, value in previous.items() if key in known})
                result.file = str(path)
                if result.tail and Path(result.tail).is_file():
                    self._prev_tail = Path(result.tail)
                self.log(f"segment {segment.index}: already completed, skipping")
                return result

        self._event("segment_start", segment=segment.index,
                    detail=f"seg {segment.index}/{len(self.plan.segments)} mode={segment.mode} "
                           f"duration={segment.duration_s:.2f}s scene={segment.scene_index + 1}",
                    plan=segment.to_dict())

        first_path = self._resolve_input(segment.first_source, segment)
        last_path = self._resolve_input(segment.last_source, segment) if segment.last_source else None
        ref_paths = [self._resolve_input(source, segment) for source in segment.ref_sources]
        ref_paths = [path for path in ref_paths if path is not None]

        seed = self._seed_for(segment.index)
        duration = segment.duration_s
        attempts = 0
        drift_retries = 0
        correction = ""
        prompt_text = ""
        anchor = self._drift_anchor(first_path, ref_paths)
        attempt_budget = self.settings.max_segment_attempts + self.settings.max_retry_per_segment

        while attempts < attempt_budget:
            attempts += 1
            result.attempts = attempts
            prompt_text = self._prompt_for(segment, duration, ref_paths, correction)
            result.prompt_chars = len(prompt_text)
            (self.run_dir / f"segment_{segment.index:03d}_prompt.txt").write_text(prompt_text, encoding="utf-8")
            try:
                entry = self._execute(segment, prompt_text, duration, seed, first_path, last_path, ref_paths)
            except _RetryableError as exc:
                message = str(exc)
                result.error = message
                self._event("segment_error", segment=segment.index, detail=message, attempt=attempts)
                if exc.oom:
                    new_duration = max(self.settings.segment_min_s, duration - 2.0)
                    if new_duration < duration:
                        self._event("oom_shrink", segment=segment.index,
                                    detail=f"OOM: {duration:.2f}s -> {new_duration:.2f}s")
                        duration = new_duration
                        continue
                if exc.timeout and attempts == 1:
                    self._event("timeout_retry", segment=segment.index, detail=message)
                    continue
                if attempts < self.settings.max_segment_attempts:
                    self._event("retry", segment=segment.index, detail=message, attempt=attempts)
                    self.client.wait_idle(timeout=120)
                    continue
                result.status = "failed"
                result.elapsed_s = round(time.time() - started, 1)
                self._event("segment_failed", segment=segment.index, detail=message)
                return result
            except ComfyError as exc:
                result.error = exc.summary()
                self._event("submit_error", segment=segment.index, detail=exc.summary(), attempt=attempts)
                if attempts >= min(2, self.settings.max_segment_attempts):
                    result.status = "failed"
                    return result
                continue

            # download and validate
            try:
                self._download(entry, path)
                info = self.ffmpeg.probe(path)
            except (MediaError, ComfyError) as exc:
                result.error = str(exc)
                self._event("download_error", segment=segment.index, detail=str(exc))
                if attempts < self.settings.max_segment_attempts:
                    continue
                result.status = "failed"
                return result

            tail_path = self.ffmpeg.last_frame(path, self.segments_dir / f"seg_{segment.index:03d}_tail.png")
            first_probe = self.ffmpeg.first_frame(path, self.segments_dir / f"seg_{segment.index:03d}_first.png")
            seam = None
            if self._prev_tail is not None:
                seam = ssim(self._prev_tail, first_probe)
                if seam < self.settings.seam_ssim_threshold:
                    self.report.warnings.append(
                        f"segment {segment.index}: seam SSIM {seam:.3f} < {self.settings.seam_ssim_threshold}"
                    )
                self._event("seam", segment=segment.index, detail=f"SSIM={seam:.3f}")

            drift_ssim_value = ssim(anchor, tail_path) if anchor is not None else None
            drift_score = None
            tail_description = ""
            triggered = False
            mode = self.settings.drift_mode if self._should_drift_check(segment) else "off"
            if mode == "semantic" and self._reference_identity:
                try:
                    tail_description = self.prompt_reverse(
                        tail_path, kind="drift", tag=f"drift_check_{segment.index}"
                    )
                    similarity = text_similarity(self._reference_identity, tail_description)
                    drift_score = similarity["overlap"]
                    triggered = drift_score < self.settings.drift_text_threshold
                    self._event(
                        "drift", segment=segment.index,
                        detail=f"overlap={drift_score:.3f} jaccard={similarity['jaccard']:.3f} "
                               f"ssim={drift_ssim_value if drift_ssim_value is None else round(drift_ssim_value, 3)}",
                    )
                except Exception as exc:
                    self.report.warnings.append(f"segment {segment.index}: drift check failed: {exc}")
                    self._event("drift_skip", segment=segment.index, detail=str(exc))
            elif mode == "ssim" and drift_ssim_value is not None:
                triggered = drift_ssim_value < self.settings.drift_ssim_threshold
                self._event("drift", segment=segment.index, detail=f"SSIM={drift_ssim_value:.3f}")

            if (triggered and drift_retries < self.settings.max_retry_per_segment
                    and self.settings.use_prompt_reverse_drift
                    and self._reverse_template() is not None):
                drift_retries += 1
                try:
                    if not tail_description:
                        tail_description = self.prompt_reverse(
                            tail_path, kind="drift", tag=f"drift_{segment.index}_{drift_retries}"
                        )
                    correction = build_drift_correction(tail_description, self._style.compact)
                    self._event(
                        "drift_recovery", segment=segment.index,
                        detail=f"score={drift_score} ssim={drift_ssim_value}; "
                               f"rerun {drift_retries}/{self.settings.max_retry_per_segment}",
                    )
                    continue
                except Exception as exc:
                    self.report.warnings.append(f"drift recovery failed: {exc}")
                    self._event("drift_recovery_failed", segment=segment.index, detail=str(exc))

            result.status = "completed"
            result.file = str(path)
            result.tail = str(tail_path)
            result.first = str(first_probe)
            result.duration_s = segment.duration_s
            result.actual_duration_s = round(info.duration, 3)
            result.drift_ssim = drift_ssim_value
            result.drift_score = drift_score
            result.seam_ssim = seam
            result.seed = seed
            result.error = None
            result.elapsed_s = round(time.time() - started, 1)
            self._prev_tail = tail_path
            self._event("segment_done", segment=segment.index,
                        detail=f"{info.duration:.2f}s {info.width}x{info.height} "
                               f"drift_score={drift_score} drift_ssim={drift_ssim_value} seam={seam}")
            return result

        result.status = "failed"
        return result

    def _seed_for(self, index: int) -> int:
        if self.task.seed is not None:
            return int(self.task.seed) + index - 1
        return random.randint(1, 2**48)

    def _should_drift_check(self, segment: Segment) -> bool:
        """Semantic checks are expensive; by default only where identity can reset."""
        if not self.settings.drift_check or self.settings.drift_mode != "semantic":
            return False
        if not self._reference_identity:
            return False
        if self.settings.drift_scope == "all":
            return True
        if segment.mode == "r2v":
            return True
        if self.plan is None:
            return False
        position = segment.index - 1
        if position <= 0:
            return False  # the first segment is already anchored on the user's image
        return self.plan.segments[position - 1].scene_index != segment.scene_index

    def _drift_anchor(self, first_path: Path | None, ref_paths: list[Path]) -> Path | None:
        if self.task.consistency != "strict" or not self.settings.drift_check:
            return None
        reference = self.task.reference_images[0] if self.task.reference_images else self.task.first_frame
        mode = self.settings.drift_anchor
        if mode == "segment_first":
            return first_path
        if mode == "reference":
            return reference
        return reference or first_path

    def _prompt_for(self, segment: Segment, duration: float, ref_paths: list[Path], correction: str) -> str:
        if self.task.h3_prompts and 0 < segment.index <= len(self.task.h3_prompts):
            # Pre-expanded by `va expand`: use the user's full H3 prompt verbatim.
            return self.task.h3_prompts[segment.index - 1]
        siblings = [item for item in (self.plan.segments if self.plan else []) if item.scene_index == segment.scene_index]
        part_index = next((i for i, item in enumerate(siblings) if item.index == segment.index), 0)
        context = PromptContext(
            scene_desc=segment.scene_desc,
            duration_s=duration,
            index=segment.index,
            total=len(self.plan.segments) if self.plan else segment.index,
            style_text=self._style.merged(self.task.style_hint, self.settings.style_max_chars),
            continuity=segment.continuity,
            transition_notes=self.task.transition_notes if segment.index == 1 else "",
            needs_audio=self.task.needs_audio,
            music=self.task.music,
            consistency=self.task.consistency,
            ref_count=len(ref_paths) if segment.mode == "r2v" else 0,
            first_ref_is_frame=bool(segment.ref_sources and segment.ref_sources[0] == "prev_tail"),
            part_index=part_index,
            part_count=max(1, len(siblings)),
            shot_count_max=int(self.settings.shots_per_segment_max),
            correction=correction,
        )
        return build_h3_prompt(context)

    def _execute(self, segment: Segment, prompt_text: str, duration: float, seed: int,
                 first_path: Path | None, last_path: Path | None,
                 ref_paths: list[Path]) -> dict[str, Any]:
        assert self.client is not None
        template = self._video_template(segment.mode)
        images: dict[str, str] = {}
        if first_path is not None and "first_frame" in template.image_nodes:
            images["first_frame"] = self._upload(first_path)
        if last_path is not None and "last_frame" in template.image_nodes:
            images["last_frame"] = self._upload(last_path)

        extra_refs: list[str] = []
        if segment.mode == "r2v" and ref_paths:
            # The workflow's own ref slots are filled first, the remainder is appended as
            # fresh LoadImage nodes in memory (the file on disk is never touched).
            own_slots = list(template.image_nodes)
            for index, path in enumerate(ref_paths):
                if index < len(own_slots):
                    images[own_slots[index]] = self._upload(path)
                else:
                    extra_refs.append(self._upload(path))

        api = materialize_video(
            template,
            prompt_text=prompt_text,
            duration_s=duration,
            seed=seed,
            images=images,
            save_prefix=f"video_agent/{self.run_id}/seg_{segment.index:03d}",
            fps=self.settings.fps,
            aspect_ratio=self.task.aspect_ratio or self.settings.aspect_ratio,
            megapixels=self.task.megapixels if self.task.megapixels is not None else self.settings.megapixels,
            bit_depth=self.settings.bit_depth,
            extra_refs=extra_refs or None,
        )
        self.client.wait_idle(timeout=900)
        prompt_id = self.client.submit(api)
        self._event("submit", segment=segment.index,
                    detail=f"prompt {prompt_id} frames={snap_frames(duration, self.settings.fps)} "
                           f"duration={duration:.2f}s seed={seed}")
        try:
            entry = self.client.wait(prompt_id, timeout_s=self.settings.task_timeout_s,
                                    interval=self.settings.poll_interval_s)
        except TimeoutError as exc:
            self.client.cancel(prompt_id)
            self.client.interrupt()
            raise _RetryableError(str(exc), timeout=True) from None
        error = ComfyClient.error_of(entry)
        if error:
            lowered = error.lower()
            raise _RetryableError(error, oom=any(marker in lowered for marker in OOM_MARKERS))
        return entry

    def _download(self, entry: dict[str, Any], dest: Path) -> Path:
        assert self.client is not None
        outputs = entry.get("outputs") or {}
        candidates: list[dict[str, Any]] = []
        for node_out in outputs.values():
            if not isinstance(node_out, dict):
                continue
            for value in node_out.values():
                if isinstance(value, list):
                    for item in value:
                        if isinstance(item, dict) and item.get("filename"):
                            candidates.append(item)
        if not candidates:
            raise ComfyError("ComfyUI returned no output files")
        videos = [item for item in candidates if str(item["filename"]).lower().endswith((".mp4", ".webm", ".mov"))]
        chosen = (videos or candidates)[0]
        return self.client.download(
            chosen["filename"], chosen.get("subfolder") or "", chosen.get("type") or "output", dest
        )

    # ---------------------------------------------------------------- concat
    def _concat(self, completed: list[SegmentResult]) -> None:
        assert self.ffmpeg is not None
        paths = [Path(item.file) for item in completed if item.file]
        audio_mode = self.settings.concat_audio_mode if self.task.needs_audio else "none"
        final = self.run_dir / "final.mp4"
        self._event("concat_start", detail=f"{len(paths)} segments audio={audio_mode}")
        self.ffmpeg.concat(paths, final, audio_mode=audio_mode, fps=self.settings.fps)
        info = self.ffmpeg.probe(final)
        if self.task.output:
            self.task.output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(final, self.task.output)
            self.report.final_video = str(self.task.output)
        else:
            self.report.final_video = str(final)
        self.report.final_duration_s = round(info.duration, 3)
        self.state["final"] = str(final)
        self.state["final_duration_s"] = self.report.final_duration_s
        self._event("concat_done", detail=f"{info.duration:.2f}s {info.width}x{info.height} audio={info.has_audio}")


class _RetryableError(RuntimeError):
    def __init__(self, message: str, oom: bool = False, timeout: bool = False):
        super().__init__(message)
        self.oom = oom
        self.timeout = timeout
