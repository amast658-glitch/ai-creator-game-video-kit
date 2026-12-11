#!/usr/bin/env python
"""Submit a raw API prompt to local ComfyUI and save the first image output.

Usage: python tools/try_graph.py <graph.json> [out_dir]
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, r"D:\videoout\video_agent")
from va.client import ComfyClient, ComfyError  # noqa: E402

graph_path = Path(sys.argv[1])
out_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(r"D:\videoout\godot_asset_forge\out\test")
out_dir.mkdir(parents=True, exist_ok=True)
api = json.loads(graph_path.read_text(encoding="utf-8"))
client = ComfyClient("http://127.0.0.1:8188")
started = time.time()
prompt_id = client.submit(api)
print("submitted", prompt_id, flush=True)
entry = client.wait(prompt_id, timeout_s=900, interval=2)
error = ComfyClient.error_of(entry)
if error:
    print("ERROR:", error)
    raise SystemExit(2)
print(f"done in {time.time() - started:.1f}s", flush=True)
outputs = entry.get("outputs") or {}
for node_id, node_out in outputs.items():
    for value in node_out.values():
        if isinstance(value, list):
            for item in value:
                if isinstance(item, dict) and item.get("filename"):
                    dest = out_dir / item["filename"]
                    client.download(item["filename"], item.get("subfolder") or "", item.get("type") or "output", dest)
                    print("saved", dest)
