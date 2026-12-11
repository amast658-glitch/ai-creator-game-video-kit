#!/usr/bin/env python
"""Survey ComfyUI image workflows: groups, active output roots, and key model nodes.

Read-only development helper. Reuses the UI->API graph helpers from video_agent.
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

VIDEO_AGENT = Path(r"D:\videoout\video_agent")
sys.path.insert(0, str(VIDEO_AGENT))
from va.graph import _link_map, _upstream_closure, load_graph  # noqa: E402

WF_DIR = Path(r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\user\default\workflows")
MODEL_TYPES = {
    "UNETLoader", "UnetLoaderGGUF", "CLIPLoader", "CLIPLoaderGGUF", "VAELoader",
    "LoraLoaderModelOnly", "LoraLoader", "CheckpointLoaderSimple",
}
PROMPT_TYPES = {"CLIPTextEncode", "TextEncodeQwenImage21", "TextEncodeQwenImageEdit", "PrimitiveStringMultiline"}
SIZE_TYPES = {"EmptyLatentImage", "EmptySD3LatentImage", "EmptyFluxLatentImage"}


def summarize(path: Path) -> dict:
    graph = load_graph(path)
    nodes = {n["id"]: n for n in graph["nodes"]}
    groups = graph.get("groups", [])
    active = [n for n in graph["nodes"] if n.get("mode", 0) == 0]
    roots = [n["id"] for n in active if n["type"] in ("SaveImage", "PreviewImage", "SaveImageWebsocket")]
    out = {
        "file": path.name,
        "nodes": len(nodes),
        "groups": [g["title"] for g in groups],
        "roots": [],
        "missing_models": [],
    }
    for root in roots:
        root_node = nodes[root]
        closure = _upstream_closure(graph, root)
        info = {
            "root_id": root,
            "type": root_node["type"],
            "title": root_node.get("title", ""),
            "widgets": root_node.get("widgets_values"),
            "models": {},
            "prompts": [],
            "sizes": [],
            "loras": [],
            "min_group": None,
        }
        for nid in sorted(closure):
            node = nodes[nid]
            typ = node["type"]
            wv = node.get("widgets_values")
            if typ in ("UNETLoader", "UnetLoaderGGUF", "CLIPLoader", "CLIPLoaderGGUF", "VAELoader", "CheckpointLoaderSimple"):
                info["models"].setdefault(typ, []).append(wv)
            elif typ in ("LoraLoaderModelOnly", "LoraLoader"):
                info["loras"].append(wv)
            elif typ in PROMPT_TYPES:
                if isinstance(wv, list):
                    text = wv[0] if wv else ""
                elif isinstance(wv, dict):
                    text = wv.get("text") or wv.get("prompt") or ""
                else:
                    text = str(wv)
                info["prompts"].append({"id": nid, "type": typ, "text": str(text)[:90]})
            elif typ in SIZE_TYPES:
                info["sizes"].append({"id": nid, "type": typ, "widgets": wv})
        # group membership by node centre
        for group in groups:
            bx, by, bw, bh = group["bounding"]
            if root_node["pos"][0] >= bx and root_node["pos"][1] >= by and root_node["pos"][0] <= bx + bw and root_node["pos"][1] <= by + bh:
                info["min_group"] = group["title"]
                break
        out["roots"].append(info)
    return out


def main() -> int:
    files = sorted(WF_DIR.glob("*.json"))
    wanted = sys.argv[1:] or [f.name for f in files]
    for path in files:
        if wanted and not any(token in path.name for token in wanted):
            continue
        try:
            data = summarize(path)
        except Exception as exc:
            print(f"!! {path.name}: {exc}")
            continue
        print("=" * 100)
        print(f"{data['file']} | nodes={data['nodes']} | groups={data['groups']}")
        for root in data["roots"]:
            print(f"  ROOT [{root['root_id']}] {root['type']} group={root['min_group']!r} wv={root['widgets']}")
            for key, value in root["models"].items():
                print(f"    {key}: {value}")
            for lora in root["loras"]:
                print(f"    LoRA: {lora}")
            for size in root["sizes"]:
                print(f"    {size['type']}: {size['widgets']}")
            for prompt in root["prompts"]:
                print(f"    PROMPT[{prompt['id']}] {prompt['type']}: {prompt['text']}")
        print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
