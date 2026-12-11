"""Configuration: project paths, tunables (doc §9 defaults), config.json overrides."""
from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import Any

PROJECT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = PROJECT_DIR / "config.json"
RUNS_DIR = PROJECT_DIR / "runs"


def _env(name: str) -> str | None:
    value = os.environ.get(name, "").strip()
    return value or None


@dataclass
class Settings:
    # --- connection ---------------------------------------------------------
    comfy_url: str = "http://127.0.0.1:8188"
    comfy_root: str | None = None          # None -> discover
    comfy_python: str | None = None        # None -> <root>/../python_embeded/python.exe
    comfy_auto_start: bool = True
    comfy_start_timeout_s: int = 420
    ffmpeg: str | None = None              # None -> find next to ComfyUI / imageio-ffmpeg
    ffprobe: str | None = None

    # --- planning (doc §9) --------------------------------------------------
    segment_target_s: float = 8.0
    segment_hard_max_s: float = 10.0
    segment_min_s: float = 4.0
    merge_tail_below_s: float = 3.0
    max_segments: int = 12
    task_timeout_s: int = 600
    drift_ssim_threshold: float = 0.75
    seam_ssim_threshold: float = 0.8
    max_retry_per_segment: int = 2
    max_segment_attempts: int = 3         # doc §7 "同一段连续失败超过 3 次"
    free_after_task: bool = True
    concat_audio_mode: str = "keep"       # keep | none | first | mix

    # --- generation ---------------------------------------------------------
    fps: int = 24
    aspect_ratio: str = "16:9 (Widescreen)"
    megapixels: float = 0.4
    bit_depth: int = 8
    default_negative: str = ""
    poll_interval_s: float = 2.0
    upload_subfolder: str = "video_agent"

    # --- prompts / QA -------------------------------------------------------
    use_prompt_reverse_style: bool = True
    use_prompt_reverse_drift: bool = True
    drift_check: bool = True
    drift_mode: str = "semantic"            # semantic | ssim | off
    drift_scope: str = "boundaries"         # boundaries | all
    drift_text_threshold: float = 0.25      # bigram overlap on reverse descriptions
    drift_anchor: str = "auto"             # auto | reference | segment_first
    free_before_reverse: bool = True
    free_after_reverse: bool = True
    shots_per_segment_max: int = 4
    style_max_chars: int = 260

    # --- runtime ------------------------------------------------------------
    runs_dir: str = str(RUNS_DIR)
    log_level: str = "INFO"
    keep_uploads: bool = False

    extra: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def load(cls, path: Path | str | None = None) -> "Settings":
        setting = cls()
        target = Path(path) if path else CONFIG_PATH
        if target.exists():
            data = json.loads(target.read_text(encoding="utf-8"))
            known = {f.name for f in fields(cls)}
            for key, value in data.items():
                if key in known:
                    setattr(setting, key, value)
                else:
                    setting.extra[key] = value
        if _env("COMFYUI_ROOT"):
            setting.comfy_root = _env("COMFYUI_ROOT")
        if _env("COMFYUI_URL"):
            setting.comfy_url = _env("COMFYUI_URL")
        return setting

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def save(self, path: Path | str | None = None) -> None:
        target = Path(path) if path else CONFIG_PATH
        payload = self.to_dict()
        payload.pop("extra", None)
        payload.update(self.extra)
        target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    def apply_overrides(self, overrides: dict[str, Any] | None) -> "Settings":
        """Return a copy with task-level overrides applied (unknown keys ignored)."""
        clone = Settings(**{f.name: getattr(self, f.name) for f in fields(self)})
        clone.extra = dict(self.extra)
        if overrides:
            known = {f.name for f in fields(self)}
            for key, value in overrides.items():
                if key in known and value is not None:
                    setattr(clone, key, value)
        return clone
