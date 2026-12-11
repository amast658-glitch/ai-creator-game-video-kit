---
name: local-qwen-delegate
description: >-
  Delegate high-token, mechanical, fault-tolerant tasks to the local Strata Qwen4-35B-A3B-Compact
  server via the local-qwen-delegate MCP tools (qwen_status, qwen_start, qwen_stop, qwen_ask,
  qwen_summarize_files, qwen_batch_transform, qwen_vision_inspect, qwen_unload_vram). Automatically
  starts headless Strata (:18500, 32K context, Vision enabled, 5-min idle auto-unload) even when
  Strata Desktop is closed. Use whenever you want to save cloud model quota by compressing large
  logs/docs/codebases locally, batch-transforming files or items, inspecting local screenshots/OCR
  with zero cloud multimodal tokens, or unloading Qwen4 before starting ComfyUI on the 8GB RTX 5060.
---

# Local Qwen4 Delegation Workflow

Use the `local-qwen-delegate` MCP server to offload **high-token mechanical work** to your local `Qwen4-35B-A3B-Compact` model running on Strata, keeping cloud Antigravity focused on high-value planning, architecture, and precise code edits.

- **Works even without opening Strata Desktop**: If Strata Desktop (`47831`) is open and loaded, tools use it directly; if closed, `qwen_ask` / `qwen_summarize_files` / `qwen_batch_transform` / `qwen_vision_inspect` automatically spin up a headless Strata server (`18500`, 32K context, Vision enabled) in ~15–20s and **auto-unload VRAM after 5 minutes of idle time**.

## Rational 3-Tier Quota Routing

- **Delegate to Local Qwen4 (`local-qwen-delegate`) when**:
  1. **Large-input pre-compression**: Reading and summarizing long logs, sprawling documentation, or 10–30+ reference files (`qwen_summarize_files`). Local Qwen4 absorbs the 20K–150K input tokens for free and returns only a compact digest to the cloud context.
  2. **Batch mechanical transforms**: Translating localization JSON/UI text, adding comments/docstrings across many files, reformatting CSV/Markdown/data, or extracting structured fields across items (`qwen_batch_transform`).
  3. **Local image OCR / screenshot inspection**: Reading text, UI values, or reverse-engineering image prompts (`qwen_vision_inspect`) without spending cloud multimodal tokens.
  4. **Standalone mechanical drafts**: Boilerplate snippets, regexes, or copy variants (`qwen_ask`).
- **Keep inside Antigravity (Cloud) when**:
  - Complex multi-file architecture design, subtle concurrency/logic debugging, Godot/tool-loop edits, or tiny 1-line fixes (Compact is ~2.13-bit quantized with 89.3% next-token match to BF16; forcing it onto hard logic causes rework that wastes more cloud quota than doing it directly).

## Standard Operating Flow

1. **Check status first (optional)**: Call `qwen_status()` to see whether Desktop (`47831`) or Headless (`18500`) is active, and inspect RTX 5060 VRAM / system RAM.
2. **Keep `thinking: false` by default** for mechanical batch/summarization tasks so responses stay fast (`~23–28 tok/s`).
3. **Never run concurrently with ComfyUI (8 GB VRAM)**:
   - Before calling `comfyui_start()` or heavy image/video generation, call `qwen_unload_vram()` (or `qwen_stop()` for headless) if `qwen_status()` shows Qwen4 loaded.
   - Likewise, ensure ComfyUI VRAM is freed (`comfyui_free_vram()` or `comfyui_stop()`) before loading or auto-starting Qwen4.
