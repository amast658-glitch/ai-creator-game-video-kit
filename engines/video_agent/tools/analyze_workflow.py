#!/usr/bin/env python
"""Dump a ComfyUI *UI-format* workflow graph: node classes, widgets, and upstream trees.

Usage:
    python analyze_workflow.py <workflow.json> [output_node_type ...]

With no output node types it prints a class summary + every SaveVideo/SaveText/output
node tree.  Read-only helper for development; it never writes to the workflow file.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

VIRTUAL = {
    "Note", "MarkdownNote", "Label (rgthree)", "Fast Groups Bypasser (rgthree)",
    "Reroute", "PrimitiveNode", "Seed (rgthree)", "Bookmark (rgthree)",
    "Anything Everywhere", "Anything Everywhere3", "SetNode", "GetNode",
}
OUTPUT_TYPES = {"SaveVideo", "SaveImage", "VHS_VideoCombine", "SaveAudio", "SaveText", "PreviewImage"}


def main() -> int:
    path = Path(sys.argv[1])
    wanted = set(sys.argv[2:]) or OUTPUT_TYPES
    graph = json.loads(path.read_text(encoding="utf-8"))
    nodes = {n["id"]: n for n in graph["nodes"]}
    links = {}
    for row in graph.get("links", []):
        lid, src, sslot, dst, dslot, typ = row
        links[lid] = (src, sslot, dst, dslot, typ)

    print(f"file: {path.name}")
    print(f"nodes={len(nodes)} links={len(links)}")
    print("groups:", [g["title"] for g in graph.get("groups", [])])
    print()

    def short(value):
        if isinstance(value, str) and len(value) > 100:
            return value[:100] + f"...<{len(value)} chars>"
        if isinstance(value, list):
            return [short(v) for v in value]
        return value

    def walk(node_id, seen, depth):
        if node_id in seen:
            return
        seen.add(node_id)
        n = nodes[node_id]
        pad = "  " * depth
        print(f"{pad}[{n['id']}] {n['type']} mode={n.get('mode', 0)} title={n.get('title', '')!r}")
        if n.get("widgets_values") is not None:
            print(f"{pad}    widgets={short(n['widgets_values'])}")
        for inp in n.get("inputs", []):
            lid = inp.get("link")
            if lid is None:
                continue
            if lid not in links:
                print(f"{pad}    !! dangling link {lid} at input {inp.get('name')}")
                continue
            src, sslot, _, _, typ = links[lid]
            print(f"{pad}    <- {inp.get('name')} : link {lid} type={typ} from [{src}] {nodes[src]['type']}#{sslot}")
            walk(src, seen, depth + 1)

    roots = [n["id"] for n in graph["nodes"] if n["type"] in wanted and n.get("mode", 0) == 0]
    for rid in roots:
        print("=" * 100)
        print(f"TREE root [{rid}] {nodes[rid]['type']}")
        walk(rid, set(), 0)
        print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
