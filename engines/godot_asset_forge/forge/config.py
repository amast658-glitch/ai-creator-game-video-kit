"""Configuration for the Godot game-asset forge."""
from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import Any

PROJECT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = PROJECT_DIR / "config.json"
OUT_DIR = PROJECT_DIR / "out"


@dataclass
class Settings:
    # ComfyUI connection (same install as video_agent)
    comfy_url: str = "http://127.0.0.1:8188"
    comfy_root: str | None = None
    comfy_python: str | None = None
    comfy_auto_start: bool = True
    comfy_start_timeout_s: int = 420

    # Unified single ComfyUI instance (G313 upgraded to 0.47.0+, runs Qwen-Image 2.1 + Krea2 + MiniMax H3)
    qwen_url: str = "http://127.0.0.1:8188"
    qwen_root: str = r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI"
    qwen_python: str = r"D:\videoout\ComfyUI_windows_portable-G313\python_embeded\python.exe"
    image_backend: str = "qwen"          # qwen | krea

    # Local helper project (reused client + UI->API converter)
    video_agent_dir: str = r"D:\videoout\video_agent"

    # Generation defaults
    width: int = 768
    height: int = 768
    steps: int = 8
    cfg: float = 1.0
    sampler: str = "euler"
    scheduler: str = "simple"
    seed: int = 0
    timeout_s: int = 900
    poll_interval_s: float = 2.0
    negative: str = (
        "文字, 水印, 签名, 边框, 低分辨率, 模糊, 噪点, 畸形, 多余肢体, 背景杂物, "
        "复杂投影, 多主体, 裁切, 过曝"
    )
    # Background keying
    background: str = "green"          # green | white | magenta | none
    key_tolerance: int = 46
    despill: float = 0.55
    trim: bool = True
    trim_padding: int = 4

    # Pixel-art post-processing
    pixel_size: int = 0                # 0 = off, else snap to this logical pixel size
    palette: int = 0                   # 0 = keep colors, else quantize to N colors
    pixel_scale: int = 4               # upscale factor after pixelation

    # Godot export
    godot_project: str | None = None
    godot_asset_dir: str = "assets/generated"
    nearest_filter: bool = True        # 2D pixel-art friendly project default

    # Runtime
    out_dir: str = str(OUT_DIR)
    log_level: str = "INFO"
    extra: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def load(cls, path: Path | str | None = None) -> "Settings":
        settings = cls()
        target = Path(path) if path else CONFIG_PATH
        if target.exists():
            data = json.loads(target.read_text(encoding="utf-8"))
            known = {f.name for f in fields(cls)}
            for key, value in data.items():
                if key in known:
                    setattr(settings, key, value)
                else:
                    settings.extra[key] = value
        for env_name, attr in (
            ("COMFYUI_ROOT", "comfy_root"),
            ("COMFYUI_URL", "comfy_url"),
            ("GODOT_PROJECT", "godot_project"),
        ):
            value = os.environ.get(env_name)
            if value:
                setattr(settings, attr, value)
        return settings

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def save(self, path: Path | str | None = None) -> None:
        target = Path(path) if path else CONFIG_PATH
        payload = self.to_dict()
        payload.pop("extra", None)
        payload.update(self.extra)
        target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    def apply_overrides(self, overrides: dict[str, Any] | None) -> "Settings":
        clone = Settings(**{f.name: getattr(self, f.name) for f in fields(self)})
        clone.extra = dict(self.extra)
        if overrides:
            known = {f.name for f in fields(self)}
            for key, value in overrides.items():
                if key in known and value is not None:
                    setattr(clone, key, value)
        return clone
