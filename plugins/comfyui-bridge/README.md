# ComfyUI Bridge Plugin for Antigravity

Local MCP bridge for operating `D:\videoout\ComfyUI_windows_portable-G313` directly from Antigravity without hitting terminal sandbox `python_embeded` DLL (`_ctypes` / `_ssl`) restrictions.

## Provided MCP Tools (`comfyui-bridge`)

- `comfyui_status`: Check server reachability, ComfyUI/PyTorch version, GPU VRAM, and queue counts.
- `comfyui_start`: Launch the configured local ComfyUI server (with UTF-8, `_cache` redirection, `fp16_accumulation`, and `cuda-malloc`) and wait until HTTP ready.
- `comfyui_stop`: Stop the ComfyUI server started by this bridge (or force-stop a `ComfyUI\main.py` process).
- `comfyui_logs`: Read startup/runtime logs and extract `IMPORT FAILED` / `ERROR` lines.
- `comfyui_free_vram`: Unload models and free execution cache via `POST /free`.
- `comfyui_interrupt`: Interrupt the running job and optionally clear pending queue items.
- `comfyui_list_models`: List available UNets, LoRAs, CLIPs, VAEs, LLMs, or upscalers (live `/object_info` with disk fallback).
- `comfyui_list_workflows`: List saved `.json` workflows in `user/default/workflows`.
- `comfyui_verify_workflow`: Validate any saved workflow (including subgraphs) against live `/object_info` for missing nodes or models.
- `comfyui_upload_image`: Upload a local image to ComfyUI's input folder via `POST /upload/image`.
- `comfyui_run_prompt`: Submit an API-format prompt JSON, wait for completion, optionally free VRAM, and return absolute output file paths.
- `comfyui_history`: Inspect recent completed executions and their output file paths.

## Configuration

Paths are configured via environment variables in `mcp_config.json`:

- `COMFYUI_PORTABLE_ROOT` (default: `D:\videoout\ComfyUI_windows_portable-G313`)
- `COMFYUI_URL` (default: `http://127.0.0.1:8188`)
