---
name: remotion-video-studio
description: Programmatic React video creation, motion graphics, kinetic Chinese/English captions, intro/outro/transitions packaging for AI-generated clips, game PV trailers, and code/data explainer videos using the local Remotion workbench (D:\videoout\remotion_studio). Use whenever the user asks to create motion graphics, add animated subtitles/titles/intros/outros/transitions to existing videos, produce a game showcase/PV trailer, build code/data explainer videos, or render parameterized video templates with Remotion.
---

# 程序化视频精装与动效工作台 (`remotion-video-studio`)

本技能基于本地持久化 Remotion 工作台 `D:\videoout\remotion_studio\`（Remotion 4.0.549 + Node.js v22 + 无头浏览器 + 中文系统字体），用于**用 React/TypeScript 代码生成确定性、帧精确的高清视频**。

> **定位与协同分工**：
> - **拍写实/动漫电影底片** → 优先走 `long-video-director`（本地 ComfyUI）或 `flow-bridge` / `gemini-omni-flash-api`；
> - **做片头片尾、转场合辑、中文动效字幕、游戏 PV 数值/UI 包装、科普信息图/代码演示、批量数据视频** → 使用本技能（`remotion-video-studio`）；
> - **成片视觉抽帧质检** → 使用 `video-storyboard`（`video_probe` / `video_storyboard`）。
> - 本工作台渲染主要消耗 CPU 与无头浏览器内存，**不抢占 RTX 5060 8 GB 的 ComfyUI 显存**。

---

## 一、内置 4 大模板（开箱即用）

| Composition ID | 适用场景 | 核心能力 | 详细 Schema |
| :--- | :--- | :--- | :--- |
| `AigcPackager` | AI 视频后期精装、多片段混剪 | 片头/片尾卡、淡入/滑入转场、本地视频 `<OffthreadVideo>`、BGM 渐弱、中文高亮字幕、水印 | [templates-schema.md](references/templates-schema.md) |
| `GameShowcase` | 游戏 PV、Godot 录屏包装、角色/系统展示 | 竖屏/横屏双布局、斜纹开场、实机视频/立绘框、弹性标签、动态属性进度条 | [templates-schema.md](references/templates-schema.md) |
| `MotionExplainer` | 技术科普、产品演示、代码教学、数据汇报 | 标题卡、序号卡片列表、行号高亮代码窗、数字跳动指标卡、网格光晕背景 | [templates-schema.md](references/templates-schema.md) |
| `ShortCaption` | 9:16 竖屏口播/解说爆款字幕视频 | 顶部 Hook 标题、底片暗化护眼层、关键词变色动效字幕 | [templates-schema.md](references/templates-schema.md) |

若上述 4 套模板无法满足独特视觉需求，可直接在 `D:\videoout\remotion_studio\src\compositions\` 新增定制组件并在 `src\Root.tsx` 注册。

---

## 二、标准 4 步执行流

### Step 1：确定模板与准备 Props JSON
- 若是接力 `long-video-director` 产出的成片（`report.json`），可直接用桥接脚本一键生成 `AigcPackager` 配置：
  ```bat
  "C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2\node.exe" D:\videoout\remotion_studio\scripts\pack_from_director.mjs --report <run_dir>\report.json --out D:\videoout\remotion_studio\specs\<name>.json --title "片名" --subtitle "副标题"
  ```
- 若是手动编排或全新视频，将 JSON Props 写入 `D:\videoout\remotion_studio\specs\<name>.json`（UTF-8）。
- 任意 Windows 本地绝对路径的媒体文件（`.mp4/.mp3/.wav/.png/.jpg`）都可以直接写进 JSON Props——`render.cmd` 内置了本地 HTTP Range 媒体服务器，会自动将其代理为 Chromium 可解码且支持 Seek 的本地流地址。

### Step 2：关键帧静帧预检（必做，节省 90% 返工时间）
全量渲染前，先输出 3–4 张关键帧 PNG 检查中文渲染、字幕遮挡、边距溢出：
```bat
D:\videoout\remotion_studio\render.cmd still --comp MotionExplainer --props D:\videoout\remotion_studio\specs\<name>.json --auto-frames 4 --out D:\videoout\remotion_studio\out\<name>_stills
```
然后用 `read_file` 直接查看生成的 PNG，确认无误后再渲染整片。

### Step 3：后台渲染导出 MP4
对于时长 > 10s 或含多段高清视频的渲染，在后台执行 `render.cmd render`（自动输出 `[PROG]` 进度行对接 **工作进度看板 `work-progress`**）：
```bat
D:\videoout\remotion_studio\render.cmd render --comp MotionExplainer --props D:\videoout\remotion_studio\specs\<name>.json --out D:\videoout\remotion_studio\out\<name>.mp4 --job <name>
```
常用可选参数：`--crf 18`（画质，越小越清晰）、`--concurrency 4`（并发线程数）。

### Step 4：成片抽帧交付验收
调用 `video-storyboard` MCP 工具 `video_probe` 与 `video_storyboard` 检查成片总览、时长与音画完整性，确认无异常后将 `.mp4` 路径报告给用户。

---

## 三、开发与渲染硬红线（避坑铁律）

1. **禁止 CSS 动画与定时器**：**严禁**使用 CSS `transition`、`@keyframes`、`requestAnimationFrame` 或 `setTimeout`/`setInterval`！Remotion 是无头浏览器逐帧截图，非帧驱动动画会导致画面静止或错帧。所有动效必须由 `useCurrentFrame()` + `interpolate(..., { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })` / `spring()` 计算得出（详见 [animation-rules.md](references/animation-rules.md)）。
2. **外部视频使用 `<StudioVideo>`（内置 `<Html5Video>` 封装）**：内置模板已统一封装 `src/components/StudioVideo.tsx`，通过 Chrome 原生解码本地 HTTP Range 流，避免 Windows 沙箱中 `@remotion/compositor` (`remotion.exe`/`ffprobe.exe`) 因 `0xC0000142` 无法启动的问题；在沙箱外需要帧级重采样时也可传 `offthread` 切换 `<OffthreadVideo>`（详见 [media-and-captions.md](references/media-and-captions.md)）。
3. **显式指定中文字体栈**：所有含中文的文本样式必须使用 `FONT_SANS`（`'Noto Sans SC', 'Microsoft YaHei', 'PingFang SC', sans-serif`）或 `FONT_MONO`，严禁依赖系统默认衬线/无字体回退导致豆腐块。
4. **Windows PowerShell 与双模渲染规范**：本机 PowerShell 执行策略禁止直接运行 `.ps1` 包装脚本（如直接敲 `npm` / `npx` 会报错）；必须使用 `render.cmd`，或显式调用 `C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2\npm.cmd` / `npx.cmd` / `node.exe`。`render.cmd` 会优先调用系统 Chrome (`chrome.exe`)，并在内置 Remotion compositor 不可用时自动切换为「Chrome `renderFrames` + 静态 `C:\ffmpeg\ffmpeg.exe` 音画合流」模式，在沙箱内外均可稳定出片。
5. **修改源码后先做类型检查**：若新建或修改了 `.ts/.tsx` 组件，渲染前务必先在 `D:\videoout\remotion_studio` 运行 `npx.cmd tsc --noEmit`。
6. **授权边界提示**：Remotion 采用 Source-Available 双轨许可——个人、非营利组织、或不超过 3 人的营利团队可免费商用；4 人及以上营利机构需官方 Company License。

---

## 四、参考手册导航

- 帧驱动动画规范与新增自定义 Composition 方法：[references/animation-rules.md](references/animation-rules.md)
- 音视频合成、本地 Range 媒体代理与字幕格式：[references/media-and-captions.md](references/media-and-captions.md)
- 4 套内置模板完整 Props 与复制即用 JSON 示例：[references/templates-schema.md](references/templates-schema.md)
