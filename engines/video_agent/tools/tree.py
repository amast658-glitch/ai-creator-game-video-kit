#!/usr/bin/env python
"""Print the upstream tree of specific node ids in a ComfyUI UI-format workflow.

Usage:  python tree.py <workflow.json> <node_id> [node_id ...]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> int:
    graph = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    nodes = {n["id"]: n for n in graph["nodes"]}
    links = {row[0]: tuple(row[1:]) for row in graph.get("links", [])}

    def short(v):
        if isinstance(v, str) and len(v) > 90:
            return v[:90] + f"...<{len(v)}>"
        if isinstance(v, list):
            return [short(x) for x in v]
        return v

    def walk(nid, seen, depth):
        if nid in seen:
            return
        seen.add(nid)
        n = nodes[nid]
        print("  " * depth + f"[{nid}] {n['type']} mode={n.get('mode', 0)} {n.get('title', '')!r}")
        if n.get("widgets_values") is not None:
            print("  " * depth + f"    wv={short(n['widgets_values'])}")
        for inp in n.get("inputs", []):
            lid = inp.get("link")
            if lid is None:
                continue
            src, sslot, _dst, _dslot, typ = links[lid]
            print("  " * depth + f"    <- {inp.get('name')} :{typ} from [{src}] {nodes[src]['type']}#{sslot}")
            walk(src, seen, depth + 1)

    for raw in sys.argv[2:]:
        nid = int(raw)
        print("=" * 100)
        print(f"TREE [{nid}] {nodes[nid]['type']}")
        walk(nid, set(), 0)
        print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
