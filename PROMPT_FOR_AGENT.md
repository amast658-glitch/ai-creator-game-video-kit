# 给其他 AI Agent 的一键接管提示词

将下面整段提示词复制发送给任意 AI Coding Agent（Claude Code、Cursor、Codex、Antigravity、Windsurf 等），即可让它自动分析本仓库并在新机器上完成部署与验证：

```text
我刚拉取了本地仓库 `<替换为你的仓库绝对路径>/ai-creator-game-video-kit`。请你阅读其中的：
1. `docs/AI视频生成与程序化剪辑架构指南_跨Agent复用版.md`
2. `docs/美术资产与游戏开发能力清单.md`

然后按以下步骤帮我完成部署与验证：
1. **探测本机环境**：检查 OS、Node.js（需 >=20，Windows 下注意 PowerShell 执行策略改用 `npm.cmd`/`npx.cmd`）、静态版 `ffmpeg`/`ffprobe`、Chrome/Chromium、中文字体，以及是否存在可用 NVIDIA GPU 与本地 ComfyUI 服务。
2. **算力路由（Cloud-First 原则）**：
   - 如果本机**没有**本地生图/视频大模型或独显，**不要尝试在本机下载几十 GB 模型权重**，优先引导我安装并接入云端通道（安装 Python `google-genai` SDK 或 `gemini-api` CLI，并提示我配置 `GEMINI_API_KEY`，使用 `gemini-nano-banana-2.1` 生图、`gemini-omni-1.2-flash` 生视频、`gemini-3.8-flash-tts` / `lyria-3.5` / `gemini-3.5-transcribe` 生成干净底片与音轨，或配合 Google Labs Flow）。
   - 如果本机已就绪本地 ComfyUI，再按需对接 `engines/` 与 `plugins/`。
3. **部署 Remotion 程序化剪辑工作台**：进入 `engines/remotion_studio/` 安装 npm 依赖，执行 `tsc --noEmit` 类型检查，确认 `render.cmd` / `scripts/render.mjs`（含 `127.0.0.1` HTTP Range 本地代理与双模渲染回退）可正常运行。
4. **按需接入 Skills 与 MCP 插件**：根据当前宿主规范，安装 `skills/` 下的技能与 `plugins/video-storyboard`（或其它需要用的 MCP 插件）。
5. **端到端冒烟验收**：对 `engines/remotion_studio/specs/smoke_explainer.json` 执行 `still` 静帧预检（查看 PNG 确认中文字体无乱码）与 `render` 导出 MP4，并生成接触表截图向我汇报安装与验收结果。
```
