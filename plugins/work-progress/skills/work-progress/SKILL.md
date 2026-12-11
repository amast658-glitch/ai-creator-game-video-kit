---
name: work-progress
description: Open and monitor the live Work Progress Dashboard (工作进度看板) MCP App showing Antigravity step checklists, background task logs/ETA, model downloads, local ComfyUI GPU/queue progress, and disk space. Use whenever the user wants a visual progress monitor for ongoing foreground or background work.
---

# 工作进度看板 (`work-progress`)

调用 `open_progress_dashboard` 打开实时可视化进度看板（支持对话内嵌、右侧辅助栏 `aux_pane` 固定监控，以及左侧边栏 `global` 全屏打开）。

## 功能概览
1. **当前对话步骤进度**：实时读取最新 `update_steps` 清单与 `update_focus` 状态，支持多对话切换。
2. **后台任务实时监控**：自动识别 `.system_generated/tasks/task-*.log` 中的运行中 / 已完成 / 失败任务，自动解析百分比、速度（MB/s）、ETA、tqdm 步进进度，并支持一键展开实时日志尾或直接在侧栏打开日志文件。
3. **断点下载 & 本地千问 4 / ComfyUI 显存监控**：实时扫描 `.part.state.json` 分片下载进度，同时无阻塞轮询本地千问 4（Strata 桌面端 `47831` / 无界面 `18500`）与 ComfyUI (`8188`) 的 RTX 5060 显存、32 GB 内存占用、队列与日志，并支持在看板内一键卸载千问 4 释放显存。
4. **磁盘容量与自定义待办**：实时显示 E/D/C 盘可用空间，并支持在看板内增删勾选个人临时里程碑（持久化到插件数据目录）。
