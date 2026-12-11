#!/usr/bin/env python
"""Try the Qwen-Image 2.1 edit graph on ComfyUI-Image (port 8190).

Usage: python tools/qwen_edit_try.py <ref.png> <prompt> <out.png> [edit|reframe] [WxH]
"""
from __future__ import annotations

import json
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, r"D:\videoout\video_agent")
from va.client import ComfyClient, ComfyError  # noqa: E402

ref = Path(sys.argv[1])
prompt = sys.argv[2]
out = Path(sys.argv[3])
mode = sys.argv[4] if len(sys.argv) > 4 else "edit"
size = sys.argv[5] if len(sys.argv) > 5 else "1024x1024"
width, height = (int(v) for v in size.lower().split("x"))

info = json.load(urllib.request.urlopen("http://127.0.0.1:8190/object_info", timeout=240))


def pick(node, field, needle):
    options = info[node]["input"]["required"][field][0]
    return next(o for o in options if needle in o)


unet = pick("UNETLoader", "unet_name", "qwen_image_2.1_int8_convrot")
clip = pick("CLIPLoader", "clip_name", "qwen3vl_8b_int8_convrot")
vae = pick("VAELoader", "vae_name", "qwen_image_2.1_vae_bf16")
lora = pick("LoraLoaderModelOnly", "lora_name", "LR-8step-lora-r128")

client = ComfyClient("http://127.0.0.1:8190")
name = client.upload_image(ref)
api = {
    "1": {"class_type": "UNETLoader", "inputs": {"unet_name": unet, "weight_dtype": "default"}},
    "2": {"class_type": "LoraLoaderModelOnly", "inputs": {
        "model": ["1", 0], "lora_name": lora, "strength_model": 1.0}},
    "3": {"class_type": "CLIPLoader", "inputs": {"clip_name": clip, "type": "qwen_image"}},
    "4": {"class_type": "VAELoader", "inputs": {"vae_name": vae}},
    "5": {"class_type": "LoadImage", "inputs": {"image": name}},
    "6": {"class_type": "ImageScaleToTotalPixels", "inputs": {
        "image": ["5", 0], "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 32}},
    "7": {"class_type": "TextEncodeQwenImage21", "inputs": {
        "clip": ["3", 0], "prompt": prompt,
        "negative_prompt": "文字, 水印, 低画质, 模糊, 变形",
        "resolution": 1024, "images.image_1": ["6", 0], "vae": ["4", 0]}},
    "8": {"class_type": "KSampler", "inputs": {
        "model": ["2", 0], "seed": 20261106, "steps": 8, "cfg": 1.0,
        "sampler_name": "euler", "scheduler": "simple",
        "positive": ["7", 0], "negative": ["7", 1], "latent_image": ["7", 2], "denoise": 1.0}},
    "9": {"class_type": "VAEDecode", "inputs": {"samples": ["8", 0], "vae": ["4", 0]}},
    "10": {"class_type": "SaveImage", "inputs": {"images": ["9", 0], "filename_prefix": "forge/qwen_edit"}},
}
if mode == "reframe":
    api["7"]["inputs"].pop("images.image_1", None)
    api["7"]["inputs"]["images.image_1"] = ["6", 0]
    api["11"] = {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}}
    api["8"]["inputs"]["latent_image"] = ["11", 0]

started = time.time()
prompt_id = client.submit(api)
print("submitted", prompt_id, flush=True)
entry = client.wait(prompt_id, timeout_s=900, interval=2)
error = ComfyClient.error_of(entry)
print(f"done in {time.time() - started:.1f}s error={error}")
if error:
    raise SystemExit(2)
for node_out in (entry.get("outputs") or {}).values():
    for value in node_out.values():
        if isinstance(value, list):
            for item in value:
                if isinstance(item, dict) and item.get("filename"):
                    out.parent.mkdir(parents=True, exist_ok=True)
                    client.download(item["filename"], item.get("subfolder") or "", "output", out)
                    print("saved", out)
