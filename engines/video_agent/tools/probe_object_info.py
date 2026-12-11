#!/usr/bin/env python
"""Query ComfyUI /object_info and print selected node definitions.

Usage: python probe_object_info.py [Class ...] [--all]
"""
from __future__ import annotations

import json
import sys
import urllib.request

BASE = "http://127.0.0.1:8188"


def main() -> int:
    info = json.loads(urllib.request.urlopen(BASE + "/object_info", timeout=120).read())
    wanted = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not wanted:
        wanted = [
            "MiniMaxH3ImageToVideo", "MiniMaxH3ReferenceToVideo", "SaveVideo", "CreateVideo",
            "LoadImage", "ImageResizeKJv2", "ResolutionSelector", "PrimitiveFloat",
            "ComfyMathExpression", "CLIPLoader", "UNETLoader", "VAELoader", "LoraLoaderModelOnly",
            "MiniMaxH3MemoryEfficientSageAttentionPatch", "BasicScheduler", "KSamplerSelect",
            "RandomNoise", "BasicGuider", "SamplerCustomAdvanced", "VAEDecode", "VAEDecodeAudio",
            "QwenTE_ImageInfer", "easy showAnything", "QwenTE_ModelLoader",
        ]
    for name in wanted:
        d = info.get(name)
        print("=" * 110)
        if d is None:
            print("MISSING:", name)
            continue
        print(name, "| category:", d.get("category"), "| output:", d.get("output"), "->", d.get("output_name"))
        print("  python_module:", d.get("python_module") or d.get("module"))
        for group in ("required", "optional", "hidden"):
            inputs = d.get("input", {}).get(group) or {}
            if not inputs:
                continue
            print(f"  [{group}]")
            for key, spec in inputs.items():
                typ = spec[0] if isinstance(spec, list) and spec else spec
                opts = spec[1] if isinstance(spec, list) and len(spec) > 1 else {}
                if isinstance(typ, list):
                    typ = f"COMBO({len(typ)} opts)"
                print(f"    {key}: {typ}  {json.dumps(opts, ensure_ascii=False)[:160]}")
        if d.get("input_order"):
            print("  input_order:", d["input_order"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
