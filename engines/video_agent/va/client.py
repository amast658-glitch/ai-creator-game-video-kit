"""Minimal ComfyUI HTTP client (stdlib only).

Contract used by the orchestrator (doc §3):
  submit  -> POST /prompt            (API-format graph, client_id)
  poll    -> GET  /history/{id}      every poll_interval_s, timeout
  fetch   -> GET  /view              (output files copied into the run folder)
  upload  -> POST /upload/image      (first/last/ref frames)
  free    -> POST /free              (release VRAM between long tasks)
"""
from __future__ import annotations

import json
import mimetypes
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable

Log = Callable[[str], None]


class ComfyError(RuntimeError):
    def __init__(self, message: str, node_errors: dict | None = None, http_status: int | None = None):
        super().__init__(message)
        self.node_errors = node_errors or {}
        self.http_status = http_status

    def summary(self) -> str:
        if not self.node_errors:
            return str(self)
        parts = []
        for node_id, info in self.node_errors.items():
            for err in (info or {}).get("errors", []):
                detail = err.get("details") or err.get("message") or ""
                parts.append(f"node {node_id} ({info.get('class_type', '?')}): {detail}")
        return "; ".join(parts) or str(self)


class ComfyClient:
    def __init__(self, url: str, timeout: float = 30.0, log: Log | None = None):
        self.url = url.rstrip("/")
        self.timeout = timeout
        self.log = log or (lambda _m: None)
        self.client_id = str(uuid.uuid4())

    # ------------------------------------------------------------------ core
    def _request(self, method: str, path: str, body: bytes | None = None,
                 headers: dict[str, str] | None = None, timeout: float | None = None) -> bytes:
        request = urllib.request.Request(self.url + path, data=body, method=method)
        for key, value in (headers or {}).items():
            request.add_header(key, value)
        try:
            with urllib.request.urlopen(request, timeout=timeout or self.timeout) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            payload: dict[str, Any] = {}
            text = raw.decode("utf-8", errors="replace") if raw else ""
            try:
                payload = json.loads(text)
            except Exception:
                pass
            message = payload.get("error") or text[:800] or f"HTTP {exc.code}"
            raise ComfyError(str(message), payload.get("node_errors") or {}, exc.code) from None
        except urllib.error.URLError as exc:
            raise ComfyError(f"cannot reach ComfyUI at {self.url}: {exc.reason}") from None

    def get_json(self, path: str) -> Any:
        return json.loads(self._request("GET", path).decode("utf-8"))

    def post_json(self, path: str, payload: dict[str, Any], timeout: float | None = None) -> Any:
        data = json.dumps(payload).encode("utf-8")
        raw = self._request("POST", path, data, {"Content-Type": "application/json"}, timeout)
        return json.loads(raw.decode("utf-8")) if raw else None

    # --------------------------------------------------------------- queries
    def system_stats(self) -> dict[str, Any]:
        return self.get_json("/system_stats")

    def object_info(self) -> dict[str, Any]:
        return self.get_json("/object_info")

    def queue_state(self) -> dict[str, Any]:
        return self.get_json("/queue")

    # ---------------------------------------------------------------- upload
    def upload_image(self, path: Path, subfolder: str = "") -> str:
        boundary = "----va" + uuid.uuid4().hex
        mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        chunks: list[bytes] = []

        def field(name: str, value: str) -> None:
            chunks.append(
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
            )

        chunks.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{path.name}\"\r\n"
            f"Content-Type: {mime}\r\n\r\n".encode()
        )
        chunks.append(path.read_bytes())
        chunks.append(b"\r\n")
        field("type", "input")
        field("overwrite", "true")
        if subfolder:
            field("subfolder", subfolder)
        chunks.append(f"--{boundary}--\r\n".encode())
        raw = self._request(
            "POST", "/upload/image", b"".join(chunks),
            {"Content-Type": f"multipart/form-data; boundary={boundary}"}, timeout=120,
        )
        info = json.loads(raw.decode("utf-8"))
        name = info.get("name") or path.name
        sub = info.get("subfolder") or subfolder
        return f"{sub}/{name}" if sub else name

    # ----------------------------------------------------------------- queue
    def submit(self, prompt: dict[str, Any], extra_data: dict[str, Any] | None = None) -> str:
        payload: dict[str, Any] = {"prompt": prompt, "client_id": self.client_id}
        if extra_data:
            payload["extra_data"] = extra_data
        result = self.post_json("/prompt", payload, timeout=120)
        prompt_id = (result or {}).get("prompt_id")
        if not prompt_id:
            raise ComfyError(f"ComfyUI did not return a prompt_id: {result}")
        return prompt_id

    def history(self, prompt_id: str) -> dict[str, Any]:
        return self.get_json(f"/history/{urllib.parse.quote(prompt_id)}")

    def wait_idle(self, timeout: float = 60.0, interval: float = 2.0) -> None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            state = self.queue_state()
            if not state.get("queue_running") and not state.get("queue_pending"):
                return
            time.sleep(interval)

    def wait(self, prompt_id: str, timeout_s: float, interval: float = 2.0,
             on_tick: Callable[[float], None] | None = None) -> dict[str, Any]:
        """Block until the prompt leaves the queue; return its history entry."""
        started = time.time()
        while True:
            entry = self.history(prompt_id).get(prompt_id)
            if entry:
                status = entry.get("status") or {}
                if status.get("completed") or status.get("status_str") in ("success", "error"):
                    return entry
            elapsed = time.time() - started
            if elapsed > timeout_s:
                raise TimeoutError(f"task {prompt_id} exceeded {timeout_s:.0f}s")
            if on_tick:
                on_tick(elapsed)
            time.sleep(interval)

    def interrupt(self) -> None:
        try:
            self.post_json("/interrupt", {})
        except Exception:
            pass

    def cancel(self, prompt_id: str) -> None:
        try:
            self.post_json("/queue", {"delete": [prompt_id]})
        except Exception:
            self.interrupt()

    def free(self, unload_models: bool = True, free_memory: bool = True) -> None:
        try:
            self.post_json("/free", {"unload_models": unload_models, "free_memory": free_memory}, timeout=60)
        except Exception as exc:  # freeing is best-effort
            self.log(f"free() failed: {exc}")

    # ----------------------------------------------------------------- files
    def view(self, filename: str, subfolder: str = "", folder_type: str = "output") -> bytes:
        query = urllib.parse.urlencode({"filename": filename, "subfolder": subfolder, "type": folder_type})
        return self._request("GET", f"/view?{query}", timeout=180)

    def download(self, filename: str, subfolder: str, folder_type: str, dest: Path) -> Path:
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(self.view(filename, subfolder, folder_type))
        return dest

    # -------------------------------------------------------------- helpers
    @staticmethod
    def error_of(entry: dict[str, Any]) -> str | None:
        """Return a human-readable error string when the history entry failed."""
        status = entry.get("status") or {}
        messages = status.get("messages") or []
        for item in messages:
            if not isinstance(item, (list, tuple)) or len(item) != 2:
                continue
            event, data = item
            if event == "execution_error":
                data = data or {}
                node = data.get("node_type") or data.get("node_id") or "?"
                exc = data.get("exception_message") or data.get("exception_type") or "execution error"
                return f"{node}: {exc}"
            if event == "execution_interrupted":
                return "interrupted"
        if status.get("status_str") == "error":
            return "execution failed"
        return None
