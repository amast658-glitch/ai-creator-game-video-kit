---
name: comfyui-bridge
description: >-
  Control, verify, and run the local ComfyUI server (D:\videoout\ComfyUI_windows_portable-G313)
  via the comfyui-bridge MCP tools (comfyui_status, comfyui_start, comfyui_stop, comfyui_logs,
  comfyui_free_vram, comfyui_list_models, comfyui_list_workflows, comfyui_verify_workflow,
  comfyui_upload_image, comfyui_run_prompt, comfyui_history, comfyui_interrupt). Use whenever
  the user wants to start/debug/verify local ComfyUI, inspect models/workflows, free VRAM, or
  run local image/mask/edit generations without hitting terminal sandbox python_embeded limits.
---

# Local ComfyUI MCP Bridge Workflow

Always use the `comfyui-bridge` MCP server tools instead of invoking `python_embeded\python.exe` directly from `run_command` (the terminal sandbox triggers `_ctypes` / `_ssl` DLL init failures on embedded Python, while the MCP server runs cleanly on the host).

## Standard Operating Flow

1. **Check status first**: call `comfyui_status()` to see if `http://127.0.0.1:8188` is online, how much GPU VRAM is free, and whether the queue is busy.
2. **Start if offline**: call `comfyui_start(wait_ready=true)` to boot `D:\videoout\ComfyUI_windows_portable-G313` in headless mode (`--disable-auto-launch`). If startup fails or plugins report issues, call `comfyui_logs(errors_only=true)` immediately to inspect `IMPORT FAILED` or `Traceback` details.
3. **Verify workflows against live `/object_info`**: call `comfyui_verify_workflow(workflow="<filename.json>")` to confirm zero missing node classes and zero missing model files before running.
4. **Respect 8 GB VRAM (RTX 5060)**:
   - Call `comfyui_free_vram()` when switching between heavy model families (e.g., **MOSS-Image** <-> Krea2 Kroma <-> Qwen-Image 2.1 <-> MiniMax H3 <-> Qwen3.5-4B LLM).
   - Pass `free_after=true` to `comfyui_run_prompt()` when running one-off jobs so VRAM is reclaimed right away.
5. **Running generations via API**:
   - Upload any input reference image with `comfyui_upload_image(file_path=...)` first.
   - Always write complex API graphs to a JSON file and pass `prompt_file` to `comfyui_run_prompt(prompt_file=..., wait=true)` (avoids inline JSON escaping quirks); inspect returned output PNG/MP4 paths with `read_file` before reporting completion.
   - **Post-generation QA & Surgical Repair**: whenever `read_file` reveals local defects (deformed hands/fingers, crooked eyes, watermarks, garbled text, artifacts, edge clipping) on a locally generated image, follow the global `image-qa-repair` skill (`D:\videoout\image_qa_repair\repair.cmd`) to localize (`grid`/`mask`) and surgically fix only the broken region (`anypaint` / `qwen_inpaint` / `krea_edit` / `watermark` / `outpaint`) instead of discarding a great composition.
   - For long video runs (>180s), launch `D:\videoout\long_video_director\director.cmd` in the background (avoids the 3-minute MCP tool timeout).
6. **Shut down when done (if requested)**: call `comfyui_stop()` to fully release GPU memory when the user no longer needs ComfyUI running.

## Installed Local Model Stack & Verified Workflows (`G313 v0.47.0`)

| Family | Best For | Key Installed Models | Verified Visual Workflows | Key API / Node Rules |
|---|---|---|---|---|
| **MOSS-Image** *(Anime, Char-Ref & Anime2Real)* | 2D anime illustrations, cel shading, character-consistent multi-scene portraits/CGs, poster typography, anime-to-real conversion | `Moss_image\Moss-OneObsession_MOSS_BASE_v1-INT8-25步动漫★★★★.safetensors` (top anime), `Moss-hassakuMoss_int8_convrot-25步动漫★★★.safetensors` (clean cel), `Moss-dirtyMossV2_int8_convrot-25步★★★★.safetensors` (cosplay/2.5D/anime2real); CLIP `qwen3.5_9b_int8_convrot.safetensors`; VAE `flux2-vae_small.safetensors`; LoRAs `Moss-PornMaster_Moss_de-SFT_rank_256.safetensors`, `Moss-漫转真real2anime.safetensors` | `▶▷MOSS-Image-动漫双采高清流.json`, `▶▷MOSS-Image-角色一致性参考生图流.json`, `▶▷MOSS-Image-漫转真流.json` | **Must use `EmptyFlux2LatentImage` (128-ch, mult of 16)**, `CLIPLoader(type="moss_image")`, real `cfg=2.5` + negative prompt, `25 steps er_sde/simple`; `SpectrumMOSSImageManual` (`max_consecutive_forecasts=1`, `cache_device="offload_device"`) gives **1.56x speedup (~28–43s)**. **Character consistency (0 extra LoRA)**: use `TextEncodeMOSSImageEdit` **WITHOUT connecting `vae`** (connecting `vae` without an edit LoRA causes spatial ghosting!), `image_strength=1.2–1.6`; prepend `WeVisOneDetect("脸") -> ThresholdMask(0.35) -> GH_MaskCropV2` to strip old props/background when swapping outfits/scenes (~36–42s one-click). Anime2Real connects `vae` + `Moss-漫转真real2anime.safetensors` (~45s). |
| **Krea2** *(Photoreal / Edit V2 / QuadView)* | Photorealistic images, artistic portraits, identity-locked pose/angle edits, 4-view sheets | `Krea2-Kroma-fineTurboBf16And_v10_int8_convrot-★★★真实高清.safetensors`, `Krea2-大师pornmasterKrea2_v4_int8_convrot.safetensors`; CLIP `qwen3vl_4b_fp8_scaled.safetensors`; VAE `qwen_image_vae.safetensors`; Edit V2 (`general` + `identity`) & QuadView LoRAs | `▶▷Krea2-双采极清生图流-高级采样器版.json`, `▶▷K2-图像编辑-V2.json`, `▶▷MiniMaxH3辅助四视图生成流-k2.json` | `cfg=1.0` + `ConditioningZeroOut`, `8 steps euler/simple` (~29s); Edit V2 uses `Krea2EditModelPatch` (`beside` for pose/angle changes, `aligned` for in-place edits). |
| **MiniMax H3** *(Uncensored Video+Audio)* | 4s–10s native audio+video clips & multi-shot long videos (via `long-video-director`) | `minimax_h3_fl2va_pruned_int8_convrot.safetensors`, `minimax_h3_ref2va_pruned_int8_convrot.safetensors`; CLIP `qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors`; `8step` & `4step` Turbo LoRAs | `▶▷MiniMaxH3-加速视频流整合.json` | Avoid `TESpeedMiniMaxH3` (broken on v0.47.0); use `MiniMaxH3MemoryEfficientSageAttentionPatch` + `8step` Turbo LoRA (`0.85`). |
| **Qwen-Image 2.1 & Qwen3.5-4B LLM** | Game icons/props/pixel/edits; uncensored prompt expansion & reverse | `qwen_image_2.1_int8_convrot`, `Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q6_K.gguf` | `Qwen image 2.1 多合一图像编辑 加速工作流.json`, `▶▷Qwen3.5-提示词反推(4B-Image).json` | Unload 4B LLM (`生成后自动卸载模型: true`) before image/video renders. |
