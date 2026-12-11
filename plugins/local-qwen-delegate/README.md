# Local Qwen4 Delegate

Zero-dependency Antigravity MCP plugin bridging local Strata `Qwen4-35B-A3B-Compact` so Antigravity can offload high-token mechanical tasks locally at zero cloud quota cost — **even when Strata Desktop is closed** (auto-starts headless Strata with 32K context + Vision + 5-minute idle VRAM auto-unload).

## Included MCP Tools

| Tool | Purpose |
| --- | --- |
| `qwen_status` | Check Desktop (`47831`) & Headless (`18500`) status, model, Vision support, RTX 5060 VRAM, and RAM. |
| `qwen_start` | Manually start headless Qwen4 (`18500`, 32K context, Vision, `idle_unload_s=300`) or reuse Desktop. |
| `qwen_stop` | Unload and stop the headless Qwen4 server (`18500`) to fully free GPU VRAM & system RAM. |
| `qwen_ask` | Send a single mechanical prompt (auto-starts headless if offline). |
| `qwen_summarize_files` | Read files/directories locally and run map-reduce summarization so only a compact digest enters cloud context. |
| `qwen_batch_transform` | Sequentially transform files (writing outputs to `output_dir`) or `{id, text}` item arrays. |
| `qwen_vision_inspect` | Inspect local images (`png`/`jpg`/`webp`/`gif`) for OCR, UI reading, or prompt reverse-engineering. |
| `qwen_unload_vram` | Unload the active model from Desktop or Headless to free RTX 5060 8 GB VRAM before using ComfyUI. |
