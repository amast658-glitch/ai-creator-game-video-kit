---
name: flow-bridge
description: Smart cloud-vs-local router and local-image/script bridge for Google Labs Flow (flow.google.com) using dedicated Chrome DevTools MCP (flow-chrome) for unattended local image upload and Antigravity browser fallback. Use whenever the user wants fast cloud SFW image/video generation on Google Flow, wants to upload local/ComfyUI images into Flow, wants local scripts to queue Flow jobs, or wants automatic routing between local ComfyUI (uncensored/heavy control) and cloud Flow (speed/lightweight SFW).
---

# Google Labs Flow 智能路由与本地桥接 (`flow-bridge`)

本插件内置双 MCP 服务：
- **`flow-bridge_flow-bridge`**：智能云地路由、本地脚本队列认领、图片头校验与归档回收、Flow 积分记账；
- **`flow-bridge_flow-chrome`**：官方 `chrome-devtools-mcp`，驱动独立持久化本机 Chrome（`${PLUGIN_DATA}/chrome-profile`），授权访问 `D:\videoout`、`D:\hajimi` 与上传目录，支持 **`upload_file` 直接上传本地图片到 `https://flow.google.com`**（绕开内置浏览器沙箱禁止向 `*.google.com` 自动传文件的限制，且不干扰日常 Chrome）。

## 何时走 Flow vs 何时走本地 ComfyUI
永远先调用 `flow_route_task` 判断（遵循持久化策略与积分余额）：
- **走云端 Google Flow (`google_flow`)**：SFW 常规尺度、短视频（≤ 10 秒）或快速概念图/镜头抽卡、追求速度不想冷加载本地 35 GB 模型、或本地 ComfyUI 正在忙、且 Flow 剩余积分高于保留线。
- **走本地 ComfyUI (`comfyui_local` via `comfyui-bridge`)**：任何非 SFW / 艺术私房 / 敏感尺度、高水准二次元/动漫立绘与漫转真（MOSS-Image `OneObsession` / `Hassaku` / `real2anime`）、需要局部精确控图（AnyPaint / Identity Edit V2 / 指定 LoRA）、超过 10 秒长镜头、或 Flow 积分不足时。

## 标准全自动执行闭环（`flow-chrome` 通道，支持本地图片全自动上传）

### 第 1 步：路由判断或认领本地脚本队列
- 用户直接发起：调用 `flow_route_task(...)` 确认走 `google_flow`。
- 本地脚本投递（`scripts\flow-enqueue.cmd`）：调用 `flow_list_queue()` + `flow_claim_script_ticket()`。

### 第 2 步：建单并校验图片
- 调用 `flow_prepare_job(...)`（支持 `first_frame: "latest_comfyui"` 或任意本地绝对路径），拿到 `job.id` 和原始本地路径 `job.stagedImages[*].sourcePath`。
- 调用 `flow_update_job(job_id=..., status="running")`。

### 第 3 步：通过 `flow-bridge_flow-chrome` 驱动本机 Chrome 全自动上传与生成
1. `list_pages` 检查是否已有 `flow.google.com` 标签页；若没有，调 `new_page(url="https://flow.google.com")` 打开。
2. `take_snapshot(pageId=...)` 检查页面状态：
   - **合规红线**：若跳到 Google 登录、二次验证或出现任何 reCAPTCHA / 人机验证，立刻调用 `flow_update_job(job_id=..., status="paused_auth")` 并停下来让用户在弹出的 Chrome 窗口里亲自登录一次（该独立 profile 会持久保存登录态，之后无需再登），绝对禁止绕过验证码！
3. 新建或进入项目，通过 `click` / `take_snapshot` 选好模式（`视频 -> 帧` / `素材` / `图片`）、画幅（`16:9` / `9:16`）与模型（优先 `Veo 3.1 - Fast`，数量 `x1`）。
4. 点击首帧/参考图槽位打开上传控件，用 **`upload_file(pageId=..., uid=..., filePaths=["<本地图片绝对路径>"])`** 直接上传本机图片（如弹裁切确认框，点击确认）。
5. 用 `fill` 填入提示词，点击提交生成按钮并轮询 `take_snapshot` 等待渲染完成。
6. 渲染完成后点击下载按钮，将成品 MP4/PNG 下载到默认下载目录。

### 第 4 步：回收成品到 ComfyUI 目录 & 质检
- 调用 `flow_collect_downloads(job_id=..., include_system_downloads=true, also_to_comfy_input=..., remaining_credits=<若页面可见>)`。
- 成品自动归档到 `D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\output\from_flow\YYYYMMDD\`（附 `.meta.json`），开启 `also_to_comfy_input` 同步拷入 `ComfyUI\input\`。
- 用 `read_file` 或 `video_storyboard` 验收成品再汇报给用户。

## 本地脚本桥接用法
```powershell
C:\Users\Administrator\.gemini\config\plugins\flow-bridge\scripts\flow-enqueue.cmd `
  --mode frames_to_video `
  --image "D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\output\xxx.png" `
  --prompt "Slow cinematic dolly in, gentle sunlight" `
  --aspect 9:16 `
  --to-comfy-input
```
