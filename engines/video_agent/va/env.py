"""Environment discovery helpers: ComfyUI installation, Python, ffmpeg, server start.

Nothing here writes into the ComfyUI installation.  Starting the server is
optional and done from the outside with the portable launcher's own interpreter.
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

from .config import Settings

MARKER = Path("main.py")
LOG_CB = Callable[[str], None]


def _say(log: LOG_CB | None, message: str) -> None:
    if log:
        log(message)


def _is_comfy_dir(path: Path) -> bool:
    return (path / "main.py").is_file() and (path / "comfy").is_dir()


def _portable_root(comfy_dir: Path) -> Path | None:
    """Return the portable root when <root>/python_embeded/python.exe exists."""
    for candidate in (comfy_dir.parent, comfy_dir.parent.parent):
        if (candidate / "python_embeded" / "python.exe").is_file():
            return candidate
    return None


def _from_launcher_config(config_path: Path) -> Path | None:
    try:
        data = json.loads(config_path.read_text(encoding="utf-8"))
    except Exception:
        return None
    for entry in data.get("path_configs") or []:
        raw = (entry or {}).get("comfyui_path")
        if not raw:
            continue
        candidate = Path(raw)
        if _is_comfy_dir(candidate):
            return candidate
    return None


def _drive_bases() -> list[Path]:
    bases: list[Path] = []
    if os.name == "nt":
        for letter in "CDEFGH":
            drive = Path(f"{letter}:\\")
            if drive.exists():
                bases.append(drive)
    else:
        bases.extend([Path("/opt"), Path.home()])
    return bases


def discover_comfy_root(settings: Settings, log: LOG_CB | None = None) -> Path | None:
    """Find the ComfyUI directory (the one containing main.py and comfy/)."""
    started = time.time()
    candidates: list[Path] = []

    for raw in (settings.comfy_root, os.environ.get("COMFYUI_ROOT")):
        if raw:
            candidates.append(Path(raw))

    # A sibling launcher config (portable launcher) is the most reliable hint.
    project_dir = Path(__file__).resolve().parent.parent
    hint_dirs = [project_dir, project_dir.parent]
    if settings.comfy_root:
        hint_dirs.append(Path(settings.comfy_root))
    for hint in list(hint_dirs):
        for cfg in [hint / "launcher_config.json", *hint.glob("*/launcher_config.json")]:
            found = _from_launcher_config(cfg)
            if found:
                candidates.append(found)

    home = Path.home()
    candidates.extend([
        home / "ComfyUI", home / "comfyui", home / "ComfyUI_windows_portable" / "ComfyUI",
        Path("/opt/ComfyUI"), Path("C:/ComfyUI"), Path("D:/ComfyUI"),
    ])

    for base in _drive_bases():
        for pattern in ("*ComfyUI*portable*/ComfyUI", "*/ComfyUI", "*ComfyUI", "ComfyUI"):
            try:
                candidates.extend(sorted(base.glob(pattern), key=lambda p: len(str(p))))
            except OSError:
                continue
            if time.time() - started > 12:
                break

    seen: set[str] = set()
    for candidate in candidates:
        key = str(candidate).lower()
        if key in seen:
            continue
        seen.add(key)
        if _is_comfy_dir(candidate):
            _say(log, f"ComfyUI root: {candidate}")
            return candidate
    _say(log, "ComfyUI root not found; set COMFYUI_ROOT or config.json:comfy_root")
    return None


def find_python(settings: Settings, comfy_root: Path | None) -> Path | None:
    if settings.comfy_python:
        candidate = Path(settings.comfy_python)
        if candidate.is_file():
            return candidate
    if comfy_root:
        portable = _portable_root(comfy_root)
        if portable:
            candidate = portable / "python_embeded" / "python.exe"
            if candidate.is_file():
                return candidate
    candidate = Path(sys.executable)
    return candidate if candidate.is_file() else None


def discover_ffmpeg(settings: Settings, comfy_root: Path | None) -> tuple[Path, Path | None] | None:
    """Return (ffmpeg, ffprobe-or-None) paths."""
    candidates: list[Path] = []
    if settings.ffmpeg:
        candidates.append(Path(settings.ffmpeg))
    root = comfy_root or Path(".")
    for base in (root.parent, root.parent.parent):
        candidates.extend(sorted(base.glob("ffmpeg*/bin/ffmpeg.exe")))
        candidates.append(base / "ffmpeg" / "bin" / "ffmpeg.exe")
    for base in _drive_bases():
        candidates.extend(sorted(base.glob("ffmpeg*/bin/ffmpeg.exe")))
    for candidate in candidates:
        if candidate.is_file():
            probe = candidate.with_name(candidate.stem.replace("ffmpeg", "ffprobe") + candidate.suffix)
            return candidate, (probe if probe.is_file() else None)
    # imageio-ffmpeg ships a static build inside the embedded environment.
    try:
        import imageio_ffmpeg  # type: ignore

        ffmpeg = Path(imageio_ffmpeg.get_ffmpeg_exe())
        if ffmpeg.is_file():
            probe = ffmpeg.with_name("ffprobe.exe")
            return ffmpeg, (probe if probe.is_file() else None)
    except Exception:
        pass
    from shutil import which

    found = which("ffmpeg")
    if found:
        probe = which("ffprobe")
        return Path(found), (Path(probe) if probe else None)
    return None


def _port(url: str) -> int:
    try:
        return int(url.rsplit(":", 1)[1].rstrip("/"))
    except Exception:
        return 8188


def server_alive(url: str, timeout: float = 2.0) -> dict | None:
    try:
        with urllib.request.urlopen(url.rstrip("/") + "/system_stats", timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except Exception:
        return None


def _port_open(url: str) -> bool:
    host = url.split("//", 1)[-1].split("/")[0].split(":")[0]
    port = _port(url)
    try:
        with socket.create_connection((host, port), timeout=1.0):
            return True
    except OSError:
        return False


def start_server(settings: Settings, comfy_root: Path, log_path: Path, log: LOG_CB | None = None) -> subprocess.Popen | None:
    python = find_python(settings, comfy_root)
    if not python:
        _say(log, "cannot start ComfyUI: embedded Python not found")
        return None
    portable = _portable_root(comfy_root)
    cwd = portable or comfy_root
    log_path.parent.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    # ComfyUI-Image logs emoji through a GBK console logger.  When stdout/stderr
    # are redirected to a file, force UTF-8 or startup dies with UnicodeEncodeError.
    env.setdefault("PYTHONIOENCODING", "utf-8")
    env.setdefault("PYTHONUTF8", "1")
    if portable:
        env.update({
            "CUPY_CACHE_DIR": str(portable / "_cache" / "cupy"),
            "MPLCONFIGDIR": str(portable / "_cache" / "matplotlib"),
            "YOLO_CONFIG_DIR": str(portable / "_cache" / "ultralytics"),
            "HF_HOME": str(portable / "_cache" / "huggingface"),
        })
        ff = discover_ffmpeg(settings, comfy_root)
        if ff:
            env["PATH"] = str(ff[0].parent) + os.pathsep + env.get("PATH", "")
    args = [str(python), "-s", str(comfy_root / "main.py"), "--port", str(_port(settings.comfy_url))]
    if portable:
        args.append("--windows-standalone-build")
    flags = 0
    if os.name == "nt":
        flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    _say(log, f"starting ComfyUI: {args[0]} {args[2]}")
    log_handle = open(log_path, "ab", buffering=0)
    try:
        process = subprocess.Popen(
            args, cwd=str(cwd), env=env, stdout=log_handle,
            stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
            creationflags=flags, close_fds=True,
        )
    finally:
        log_handle.close()
    return process


def ensure_server(settings: Settings, comfy_root: Path | None, log_path: Path, log: LOG_CB | None = None) -> dict:
    """Return system_stats, starting ComfyUI when allowed and necessary."""
    stats = server_alive(settings.comfy_url)
    if stats:
        return stats
    if not settings.comfy_auto_start:
        raise RuntimeError(f"ComfyUI is not reachable at {settings.comfy_url} (auto-start disabled)")
    if not comfy_root:
        raise RuntimeError("ComfyUI is not reachable and its installation directory was not found")
    if _port_open(settings.comfy_url):
        # Something else holds the port; wait for it to answer.
        _say(log, f"port {_port(settings.comfy_url)} is open, waiting for ComfyUI...")
    else:
        if not start_server(settings, comfy_root, log_path, log):
            raise RuntimeError("failed to start ComfyUI")
    deadline = time.time() + settings.comfy_start_timeout_s
    while time.time() < deadline:
        stats = server_alive(settings.comfy_url)
        if stats:
            _say(log, "ComfyUI is up")
            return stats
        time.sleep(2.0)
    tail = ""
    if log_path.exists():
        try:
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-2000:]
        except Exception:
            pass
    raise RuntimeError(f"ComfyUI did not become ready in {settings.comfy_start_timeout_s}s\n{tail}")
