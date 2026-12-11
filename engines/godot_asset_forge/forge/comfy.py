"""Thin adapter over the video_agent ComfyUI client / environment helpers.

The forge intentionally reuses the already validated HTTP client and UI-graph
converter from ``D:\\videoout\\video_agent`` instead of duplicating them.
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from .config import Settings


class ForgeError(RuntimeError):
    pass


_va = None


def _load_video_agent(settings: Settings):
    global _va
    if _va is not None:
        return _va
    base = Path(settings.video_agent_dir)
    if not base.is_dir():
        raise ForgeError(
            f"video_agent not found at {base}; set video_agent_dir in config.json "
            "(it provides the ComfyUI client and workflow converter)"
        )
    if str(base) not in sys.path:
        sys.path.insert(0, str(base))
    try:
        from va import client, env, graph  # type: ignore
    except Exception as exc:  # pragma: no cover
        raise ForgeError(f"cannot import video_agent helpers from {base}: {exc}") from exc
    _va = {"client": client, "env": env, "graph": graph}
    return _va


def ensure_server(settings: Settings, log=print):
    va = _load_video_agent(settings)
    root = va["env"].discover_comfy_root(settings, log)
    if root is None:
        raise ForgeError("ComfyUI installation not found; set COMFYUI_ROOT")
    settings.comfy_root = str(root)
    log_path = Path(settings.out_dir) / "comfyui_server.log"
    stats = va["env"].ensure_server(settings, root, log_path, log)
    return root, stats


def _port(url: str) -> int:
    try:
        return int(url.rsplit(":", 1)[1].rstrip("/"))
    except Exception:
        return 8188


def _alive(url: str) -> bool:
    try:
        with urllib.request.urlopen(url.rstrip("/") + "/system_stats", timeout=3) as response:
            return response.status == 200
    except Exception:
        return False


def _free(url: str) -> None:
    try:
        request = urllib.request.Request(
            url.rstrip("/") + "/free",
            data=b'{"unload_models":true,"free_memory":true}',
            headers={"Content-Type": "application/json"}, method="POST",
        )
        urllib.request.urlopen(request, timeout=30)
    except Exception:
        pass


def start_qwen_server(settings: Settings, log=print) -> None:
    root = Path(settings.qwen_root)
    python = Path(settings.qwen_python)
    if not (root / "main.py").is_file():
        raise ForgeError(f"Qwen ComfyUI not found at {root}")
    if not python.is_file():
        raise ForgeError(f"Qwen ComfyUI python not found at {python}")
    log_path = Path(settings.out_dir) / "qwen_server.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env.update({"PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"})
    args = [str(python), "-s", "main.py", "--port", str(_port(settings.qwen_url)), "--disable-auto-launch"]
    log(f"starting Qwen ComfyUI on {settings.qwen_url}: {python}")
    flags = 0
    if os.name == "nt":
        flags = 0x00000008 | 0x00000200
    handle = open(log_path, "ab", buffering=0)
    try:
        subprocess.Popen(args, cwd=str(root), env=env, stdout=handle, stderr=subprocess.STDOUT,
                         stdin=subprocess.DEVNULL, creationflags=flags, close_fds=True)
    finally:
        handle.close()


def ensure_backend(settings: Settings, backend: str | None = None, log=print):
    """Return (client, schemas, root, resolved_backend)."""
    name = (backend or settings.image_backend or "qwen").lower()
    va = _load_video_agent(settings)
    if name == "krea":
        root, _stats = ensure_server(settings, log)
        if settings.qwen_url.rstrip("/") != settings.comfy_url.rstrip("/"):
            _free(settings.qwen_url)
        client = va["client"].ComfyClient(settings.comfy_url, log=log)
    elif name == "qwen":
        if not _alive(settings.qwen_url):
            if not settings.comfy_auto_start:
                raise ForgeError(f"Qwen ComfyUI is not reachable at {settings.qwen_url}")
            start_qwen_server(settings, log)
        deadline = time.time() + settings.comfy_start_timeout_s
        while time.time() < deadline and not _alive(settings.qwen_url):
            time.sleep(2)
        if not _alive(settings.qwen_url):
            raise ForgeError(f"Qwen ComfyUI did not become ready at {settings.qwen_url} "
                             f"(see {Path(settings.out_dir) / 'qwen_server.log'})")
        if settings.comfy_url.rstrip("/") != settings.qwen_url.rstrip("/"):
            _free(settings.comfy_url)
        root = Path(settings.qwen_root)
        client = va["client"].ComfyClient(settings.qwen_url, log=log)
    else:
        raise ForgeError(f"unknown image backend {name!r}; choose qwen or krea")
    schemas = client.object_info()
    log(f"backend {name}: {settings.qwen_url if name == 'qwen' else settings.comfy_url} "
        f"({len(schemas)} node classes)")
    return client, schemas, root, name


def client(settings: Settings, backend: str | None = None):
    va = _load_video_agent(settings)
    name = (backend or settings.image_backend or "krea").lower()
    url = settings.qwen_url if name == "qwen" else settings.comfy_url
    return va["client"].ComfyClient(url, log=lambda _m: None)


def client_module(settings: Settings | None = None):
    """Return video_agent's va.client module (ComfyClient, ComfyError)."""
    return _load_video_agent(settings or Settings())["client"]


def graph_helpers():
    if _va is None:
        raise ForgeError("graph helpers are not loaded yet; call ensure_backend first")
    return _va["graph"]
