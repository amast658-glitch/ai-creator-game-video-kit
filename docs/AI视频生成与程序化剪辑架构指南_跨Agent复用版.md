# AI 视频生成与程序化剪辑架构指南（跨 Agent 复用版）

> **文档定位**：本文档面向**其他 AI Coding Agent**（如 Antigravity、Claude Code、Cursor、Codex 等）及开发者，提供一套**可独立部署、零强耦合、云端优先（Cloud-First）**的 AI 视频生产与程序化剪辑架构。  
> **核心理念**：把「AI 画面生成」与「后期剪辑包装」彻底解耦——**AI 模型只负责拍干净底片（无字幕/无片头/无水印），Remotion 负责代码级精确剪辑、转场、动效图表与中文字幕，最后通过自动化抽帧闭环质检。**

---

## 一、架构总览与算力路由决策（Cloud-First）

如果接收本架构的 Agent 所在机器**没有本地 GPU（或未部署本地生图/视频大模型）**，**严禁**尝试自动下载几十 GB 的本地权重，应**优先引导并接入云端模型服务**产出标准底片素材，再全部汇入本地纯 CPU 的 Remotion 工作台完成剪辑成片。

```mermaid
flowchart TD
    U["用户视频创意 / 分镜需求"] --> P{"探测本地环境"}
    P -->|"无本地 GPU 或无本地生图/视频模型 (默认首选)"| C["Layer 1A: 云端生成通道"]
    P -->|"已就绪本地 ComfyUI + 8GB+ NVIDIA GPU"| L["Layer 1B: 本地 ComfyUI 通道"]

    C --> C1["Gemini API: nano-banana-2.1 生图 + omni-1.2-flash 生视频 + TTS/Lyria 音频"]
    C --> C2["Web 工作室: Google Labs Flow (Veo 3.1) 或其他云端视频 API"]

    L --> L1["MOSS-Image / Krea2 / Qwen-Image 2.1 + image-qa-repair 关键帧"]
    L1 --> L2["MiniMax H3 NVFP4 (fl2v/i2v/ref2v) 多镜头拼接"]

    C1 --> M["统一干净底片契约: 无字 MP4 / PNG / WAV / SRT"]
    C2 --> M
    L2 --> M

    M --> R["Layer 2: Remotion 程序化剪辑工作台 (纯 CPU 渲染)"]
    R --> R1["Props JSON + 内置 127.0.0.1 HTTP Range 本地媒体代理"]
    R1 --> R2["4 套通用模板 + 自定义 React 动效组件"]
    R2 --> R3["双模渲染引擎: 原生 renderMedia 或 Chrome renderFrames + 静态 FFmpeg"]

    R3 --> QA["Layer 3: 自动化视觉 QA 闭环"]
    QA --> QA1["渲染前: 关键帧 PNG 静帧抽检字体与版式"]
    QA --> QA2["渲染后: video-storyboard MCP 或 FFmpeg 接触表整片验收"]
    QA2 -->|"发现遮挡/错帧/文案微调"| R
    QA2 -->|"验收通过"| OUT["交付最终 H.264 MP4"]
```

### 路由决策表

| 场景与条件 | 推荐通道 | 原因 |
| :--- | :--- | :--- |
| **无独立显卡 / 未装本地模型 / 追求开箱即用与 1080p/4K 速度** | **云端优先**（`Gemini API` / `Google Labs Flow`） | 零本地显存压力、无需下载几十 GB 权重、分钟级出片 |
| **已有本地 ComfyUI + RTX 8GB+ 显卡，且需无审查 / 极端人物锁脸 / 零 API 边际成本** | **本地管线**（`long-video-director` + `image-qa-repair`） | 支持局部重绘与首尾帧双锁，跨家族自动 `/free` 释放显存 |
| **需要片头片尾、中文卡点字幕、UI 标注、代码演示、数据图表、多段混剪** | **必走 Layer 2 Remotion** | 100% 确定性排版、纯 CPU 渲染、改文案无需重抽 AI 视频 |

---

## 二、环境与依赖安装指南（供其他 Agent 直接执行）

Agent 在新机器上启动时，先按顺序检查并安装以下基础软件与云端依赖。

### 2.1 必装基础软件（Remotion 剪辑层与音视频合流必需）

| 软件 | 最低版本要求 | Windows 安装 / 注意事项 | macOS / Linux 安装 |
| :--- | :--- | :--- | :--- |
| **Node.js** | `v20+`（推荐 `v22 LTS`） | `winget install OpenJS.NodeJS.LTS`<br>⚠️ **Windows 坑点**：若 PowerShell 执行策略禁止 `.ps1`，不要直接运行 `npm`/`npx`，改用 `npm.cmd`/`npx.cmd` 或批处理调用 `node.exe` | macOS: `brew install node@22`<br>Linux: NodeSource / `nvm install 22` |
| **FFmpeg + FFprobe** | `6.0+`（**Windows 务必选静态编译版**） | `winget install Gyan.FFmpeg` 或下载 `gyan.dev` **full/essentials static build** 解压至 `C:\ffmpeg\bin` 并加入 `PATH`<br>⚠️ **Windows 沙箱坑点**：避免在受限目录运行多 DLL 动态版 FFmpeg（易触发 `0xC0000142` DLL 初始化失败），静态单文件版在受限沙箱也可稳定执行 | macOS: `brew install ffmpeg`<br>Linux: `sudo apt-get install -y ffmpeg` |
| **Google Chrome / Chromium** | 最新稳定版 | `winget install Google.Chrome`（`C:\Program Files\Google\Chrome\Application\chrome.exe`）<br>注：Remotion 自带下载的 `chrome-headless-shell` 在部分 Windows 沙箱会启动失败，优先配置指向系统 Chrome | macOS: `brew install --cask google-chrome`<br>Linux: `sudo apt-get install -y chromium` |
| **中文字体（CJK）** | 系统至少含一种无衬线中文字体 | Windows 自带 **微软雅黑 (`Microsoft YaHei`)**，建议补充开源 **Noto Sans SC** | macOS 自带 **PingFang SC**<br>Linux: `sudo apt-get install -y fonts-noto-cjk` |

### 2.2 云端模型依赖安装（无本地视频/生图模型时首选）

推荐为执行 Agent 配置 **Python `google-genai` SDK** 或 **`gemini-api` CLI**（任选其一或双装，均只需一个 `GEMINI_API_KEY` 即可打通图、视频、配音、音乐、字幕全链路）：

1. **安装 Python SDK（跨平台自动化脚本最稳）**：
   ```bash
   # 要求 Python >= 3.10
   pip install -U google-genai
   ```
   配置 API Key：
   - Linux/macOS：`export GEMINI_API_KEY="你的API_KEY"`
   - Windows PowerShell：`$env:GEMINI_API_KEY="你的API_KEY"`（或写入系统环境变量）

2. **可选安装 `gemini-api` CLI（适合 Shell 一行流）**：
   ```sh
   # macOS / Linux
   curl -fsSL https://raw.githubusercontent.com/google-gemini/gemini-api-cli/main/scripts/install.sh | bash
   ```
   ```bash
   # 验证凭证
   gemini-api whoami
   ```

3. **云端模型能力映射表（当前主力模型，勿用已废弃的 1.5/2.0/2.5 系列）**：

   | 环节 | 推荐云端模型 | 核心能力与规格 |
   | :--- | :--- | :--- |
   | **关键帧 / 概念图 / 参考图** | `gemini-nano-banana-2.1` 或 `gemini-3-pro-image` | 文生图 / 图生图编辑，支持 `512`–`4K` 分辨率与指定宽高比 |
   | **视频生成与编辑** | `gemini-omni-1.2-flash`（Interactions API + Files API） | 文生视频 (`3s–15s`)、首帧生视频 (`3s–15s`)、**首尾双帧过渡 (`3s–10s`)**、**参考图生视频 (最多 6 张参考图)**、视频续写 (累计最长 `30s`)、视频编辑 (`360p/720p/1080p/4k`) |
   | **人声旁白配音 (TTS)** | `gemini-3.8-flash-tts` | 输出 `24 kHz WAV`，支持多角色与多语言自然配音 |
   | **背景音乐 (BGM)** | `lyria-3.5` | 按情绪/风格提示词直接生成独立配乐音轨 |
   | **自动语音转字幕** | `gemini-3.5-transcribe` | 从配音/原片自动生成带时间戳的 `.srt` / `.json` 字幕 |
   | **Web 端快速可视化抽卡（可选替代）** | Google Labs Flow (`https://flow.google.com`) | 使用 `Veo 3.1` 系列在浏览器内快速生成 SFW 概念图与短镜头 |

> **其他云端服务兼容契约**：若用户使用的是可灵 (Kling)、Runway、即梦/Seedance、Sora、ElevenLabs 或 OpenAI Whisper，只要将输出保存为标准的本地 `.mp4` / `.png` / `.wav` / `.srt` 文件，Layer 2 Remotion 工作台均可**零代码改动直接复用**。

### 2.3 可选：本地 GPU 模型栈（仅当机器具备 ≥ 8 GB NVIDIA GPU 且用户明确要本地运行）
- **核心底座**：ComfyUI（推荐单实例统一管理模型）
- **推荐模型组合**：`Qwen-Image 2.1 INT8` / `Krea2` / `MOSS-Image`（出图与局部精修） + `MiniMax H3 NVFP4`（`fl2v`/`i2v`/`ref2v` 本地视频生成）
- **显存红线**：8 GB 显卡严禁同时常驻多家族大模型，跨家族切换（生图模型 → 视频模型）必须先调用 ComfyUI `/free` 释放显存，避免 Windows 共享显存卡死。

---

## 三、Layer 1：干净底片与音画素材生产规范（云端实操）

### 3.1 黄金原则：AI 只出「干净底片」
给生图 / 生视频模型的提示词中**不要**要求渲染大段中文标题或底部字幕——将 **“画面生成”** 与 **“文字/UI/转场包装”** 分离：
- 提示词专注：主体外貌、动作演进、镜头运动（推/拉/摇/移）、光线氛围、画幅比例；
- 如需后期自由叠加自己的 BGM 和旁白，可提示静音或仅保留环境动作声，再在 Remotion 层统一混音与做淡入淡出。

### 3.2 云端一键生成素材示例（`gemini-api` CLI / Python `google-genai`）

1. **生成首尾关键帧（CLI 示例）**：
   ```bash
   # 生成起始关键帧（16:9，无文字干净构图）
   gemini-api image "cyberpunk rain-soaked alley, lone female detective holding a glowing pocket watch, cinematic lighting, no text, no watermark" -m gemini-nano-banana-2.1 --aspect-ratio 16:9 --out assets/shot1_start.png

   # 基于首帧编辑出结束关键帧（保持人物服装与场景一致）
   gemini-api image "Keep the same character and coat, close-up shot of her opening the glowing pocket watch and looking surprised, no text" -m gemini-nano-banana-2.1 -i assets/shot1_start.png --aspect-ratio 16:9 --out assets/shot1_end.png
   ```

2. **首尾双帧过渡生视频（Python `google-genai` Interactions API 思路）**：
   - 使用 `client.files.upload(file=...)` 上传 `shot1_start.png` 与 `shot1_end.png` 并轮询至 `ACTIVE`；
   - 调用 `client.interactions.create(model="gemini-omni-1.2-flash", input=[...], generation_config=...)` 生成 `720p`/`1080p`、`5s–10s` 首尾锁 MP4 落盘到 `assets/shot1.mp4`。

3. **生成旁白配音、BGM 与时间戳字幕（CLI 示例）**：
   ```bash
   # 1) 生成中文旁白 WAV
   gemini-api tts "在霓虹雨夜的深巷里，一块停止走动的怀表悄然亮起。" -m gemini-3.8-flash-tts --language zh-CN --out assets/voice.wav

   # 2) 生成配乐
   gemini-api music "minimalist noir synthwave underscore, atmospheric, 90 bpm, no vocals" -m lyria-3.5 --out assets/bgm.mp3

   # 3) 自动转录为 SRT 时间轴（可直接转成 Remotion captions JSON）
   gemini-api transcribe -m gemini-3.5-transcribe -i assets/voice.wav --format srt --out assets/voice.srt
   ```

---

## 四、Layer 2：Remotion 程序化剪辑与动效包装工作台（完整可移植架构）

任何 Agent 均可按以下规范在目标机器（例如 `./remotion_studio/`）从零搭建一套纯 CPU、可复用的程序化剪辑引擎。

### 4.1 目录结构
```text
remotion_studio/
├── package.json                  # 锁定所有 @remotion/* 同版本 + 匹配的 zod
├── tsconfig.json
├── remotion.config.ts
├── render.cmd / render.sh        # 统一 CLI 入口（list / still / render / studio）
├── scripts/
│   ├── render.mjs                # 核心渲染器：HTTP Range 媒体代理 + 双模渲染 + [PROG] 进度
│   └── srt_to_captions.mjs       # （可选）SRT 转 Remotion captions JSON 工具
├── src/
│   ├── index.ts                  # registerRoot(RemotionRoot)
│   ├── Root.tsx                  # 注册所有 Composition 与 calculateMetadata
│   ├── components/
│   │   ├── theme.ts              # 显式 CJK 字体栈、aspectToDimensions()、secToFrames()
│   │   ├── CaptionOverlay.tsx    # 关键词变色高亮动效字幕组件
│   │   └── StudioVideo.tsx       # 沙箱安全视频组件（默认 Html5Video，可选 OffthreadVideo）
│   └── compositions/
│       ├── AigcPackager.tsx      # 模板 1：AI 视频片头/转场/字幕/BGM/片尾精装
│       ├── GameShowcase.tsx      # 模板 2：游戏 PV / 实机录屏 / 属性条展示
│       ├── MotionExplainer.tsx   # 模板 3：技术科普 / 代码高亮 / 指标卡片
│       └── ShortCaption.tsx      # 模板 4：9:16 竖屏口播 / 爆款动效字幕
├── specs/                        # 输入参数 JSON（如 task_01.json）
└── out/                          # 输出 PNG 预检静帧与成片 MP4
```

### 4.2 `package.json` 版本锁定原则（极其重要）
Remotion 严格要求所有 `remotion` 与 `@remotion/*` 包**版本完全一致**（不要带 `^`），且 `zod` 版本必须匹配当前 Remotion 主包要求（以 `4.0.549` 为例需锁定 `zod@4.6.7`）：
```json
{
  "name": "remotion-video-studio",
  "private": true,
  "dependencies": {
    "@remotion/bundler": "4.0.549",
    "@remotion/captions": "4.0.549",
    "@remotion/cli": "4.0.549",
    "@remotion/media-utils": "4.0.549",
    "@remotion/renderer": "4.0.549",
    "@remotion/transitions": "4.0.549",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "remotion": "4.0.549",
    "zod": "4.6.7"
  },
  "devDependencies": {
    "@types/node": "^22.10.0",
    "@types/react": "^18.3.12",
    "typescript": "^5.7.2"
  }
}
```
> 安装完成后，在新机器上先运行 `npx.cmd tsc --noEmit`（Windows）或 `npx tsc --noEmit` 验证类型无误；如使用 Remotion 自带无头浏览器，可执行 `npx remotion browser ensure`。

### 4.3 三大核心工程设计（建议直接照此实现）

1. **内置 `127.0.0.1` HTTP Range 本地媒体代理（免拷文件、免 CORS）**
   - 渲染脚本 `render.mjs` 读取 `--props <file.json>` 后，递归扫描所有字符串字段：只要命中磁盘上存在的媒体扩展名（`.mp4/.mov/.webm/.mp3/.wav/.png/.jpg/.webp` 等），就在 `127.0.0.1:0` 启动一个轻量 Node HTTP 服务，支持 `Accept-Ranges: bytes` 与 `206 Partial Content` 分片响应；
   - 运行时自动把 JSON 里的本地绝对路径改写为 `http://127.0.0.1:<port>/asset/<idx>/<filename>` 传给 Remotion，渲染结束的 `finally` 块自动关闭端口。
   - **收益**：外部任何文件夹产出的 AI 视频和音频都可以直接在 JSON 里填绝对路径使用，无需搬运进 `public/`。

2. **沙箱容错双模渲染引擎（解决 Windows 受限环境 `0xC0000142` 崩溃）**
   - **Browser 探测优先级**：`--browser` 显式参数 → `REMOTION_BROWSER_EXECUTABLE` → 系统已安装的 Chrome (`chrome.exe`) / Edge → Remotion 下载的 `chrome-headless-shell`。
   - **双模渲染逻辑**：
     - 先探针检查 Remotion 自带 `@remotion/compositor-*` 里的 `ffmpeg.exe` 能否正常退出（`status === 0`）；
     - **通道 A（原生模式）**：若可执行，直接调用 `@remotion/renderer` 的 `renderMedia({ codec: 'h264', pixelFormat: 'yuv420p', crf, ... })`；
     - **通道 B（跨平台/沙箱兜底模式）**：若内置 compositor 启动失败（常见于 Windows 沙箱报错 `3221225794 / 0xC0000142`），自动调用 `renderFrames({ imageFormat: 'jpeg', muted: true, ... })` 让 Chrome 输出序列帧到临时目录，再由宿主**静态版 `ffmpeg`** 按时间轴算好各段剪辑的 `atrim` / `adelay` / `volume` / `afade`（BGM 淡出），通过 `amix` 混音后一次压制 `libx264 + yuv420p + aac + faststart` 成片，并在 `finally` 删除临时帧目录。
   - 两种模式均实时节流输出统一进度日志：`[PROG] <job> <pct>% (<done>/<total>) | ... | ETA <m>m`。

3. **`<StudioVideo>` 视频封装组件**
   - 默认封装 Remotion `<Html5Video src={...} trimBefore={startFrom} volume={volume} />`，直接利用系统 Chrome 的原生 H.264/AAC 解码器读取本地 HTTP Range 流，无需依赖外部 `remotion.exe` / `ffprobe.exe` 提取视频帧，在受限沙箱的静帧抽检（`renderStill`）和全片渲染（`renderFrames`）中均稳定无黑帧；仅在非沙箱高并发场景按需切换 `<OffthreadVideo>`。

### 4.4 4 套通用模板 Props 契约

| Composition ID | 关键输入 Props | 适用场景 |
| :--- | :--- | :--- |
| **`AigcPackager`** | `aspect`, `resolution`, `title`, `subtitle`, `introDurationSec`, `clips[{src, durationSec, startFromSec, volume, label, transition, transitionSec}]`, `captions[{startSec, endSec, text, emphasis}]`, `bgm{src, volume, fadeOutSec}`, `outroText`, `watermark` | 把云端/本地生成的 1–N 段干净 MP4 包装成带片头、平滑转场、配乐、高亮字幕的成片 |
| **`GameShowcase`** | `aspect`, `resolution`, `gameTitle`, `tagline`, `accentColor`, `slides[{title, subtitle, mediaSrc, mediaType, badges, stats[{label, value, max}], durationSec}]`, `ctaText`, `bgm` | 游戏 PV、玩法切片、角色能力条展示、实机录屏包装 |
| **`MotionExplainer`** | `aspect`, `resolution`, `theme`, `scenes[{type: 'title'\|'bullets'\|'code'\|'metrics', heading, subheading, items, code, highlightLines, metrics, durationSec, transition}]`, `captions`, `bgm` | 知识科普、代码讲解、版本更新汇报、数据总结视频 |
| **`ShortCaption`** | `aspect: '9:16'`, `durationSec`, `hookTitle`, `bgMedia{src, type, volume, dimOpacity}`, `captions`, `bgm` | 竖屏口播、信息流短视频、AI 配音配图快剪 |

### 4.5 编写 Remotion 组件的硬性红线
1. **绝对禁止 CSS 动画与 JS 定时器**：禁止使用 CSS `transition`、`@keyframes`、`animate-*`、`setTimeout`、`setInterval` 或原生 `Math.random()`。所有位移、透明度、缩放、计数器必须通过 `useCurrentFrame()`、`useVideoConfig()`、`interpolate(..., { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })`、`spring()`、`random(seed)` 帧确定性计算。
2. **显式锁定中文字体栈**：文本样式必须声明 `fontFamily: "'Noto Sans SC', 'Microsoft YaHei', 'PingFang SC', sans-serif"`，杜绝无头浏览器渲染中文出现方框/豆腐块。
3. **`TransitionSeries` 时长扣减公式**：总帧数 = `Σ(各 Sequence 帧数) - Σ(各 Transition 重叠帧数)`，必须在 `calculateMetadata` 中精确计算，避免片尾提前截断或黑屏。
4. **授权说明**：Remotion 采用 Source-Available 双轨许可——个人、非营利组织、或不超过 3 人的营利团队可免费商用；4 人及以上营利机构需购买官方 Company License。

---

## 五、Layer 3：自动化审片与视觉 QA 闭环

Agent 完成代码编写或 Props 组装后，必须执行**“先静帧、后全片、再抽检”**闭环，严禁盲渲染直接交差：

1. **渲染前：关键帧静帧预检（10 秒级排错）**
   ```bat
   render.cmd still --comp MotionExplainer --props specs/demo.json --auto-frames 4 --out out/demo_stills
   ```
   用多模态视觉能力（`read_file`）逐张查看生成的 PNG：确认中文字体无乱码、标题/卡片无裁切溢出、底部字幕未遮挡视频关键主体。

2. **渲染后：全片抽帧交付验收**
   - **若环境已装 `video-storyboard` MCP**：先调 `video_probe` 检查时长/分辨率/音轨，再调 `video_storyboard` 生成带格号与时间码的接触表 PNG 并视觉核查，必要时用 `video_zoom` / `video_frame` 放大局部细节。
   - **零 MCP 通用兜底方案（任何机器只要装了 `ffmpeg` 都能用）**：
     ```bash
     # 1) 查看成片规格与音轨
     ffprobe -v error -show_entries format=duration,size -show_entries stream=codec_type,codec_name,width,height,r_frame_rate -of default=nw=1 out/final.mp4

     # 2) 生成 3x3 均分缩略图接触表（9 张代表帧拼成一张图供 Agent 视觉审查）
     ffmpeg -y -i out/final.mp4 -vf "fps=9/DURATION_SEC,scale=426:-1,tile=3x3" -frames:v 1 out/qa_grid.png
     ```
   - 发现排版或字幕时机问题时，**仅修改 JSON Props 或 React 组件代码重跑 Layer 2（通常仅需几秒到几十秒）**，绝对不需要重新消耗云端/GPU 算力重生成 Layer 1 底片。

---

## 六、给其他 Agent 的一键接管 Prompt（可直接复制使用）

将下方提示词发给任意新环境中的 Coding Agent，即可让它自动探测环境、优先启用云端生成能力，并搭起整套剪辑管线：

> **复制以下提示词给目标 Agent：**
> ```text
> 请阅读 `AI视频生成与程序化剪辑架构指南_跨Agent复用版.md`，按以下步骤在本机建立完整的 AI 视频生成与程序化剪辑工作流：
> 1. 先探测本机环境：检查 Node.js (>=20)、静态版 ffmpeg/ffprobe、Chrome/Chromium、中文字体，以及是否存在本地 GPU / ComfyUI 视频与生图模型。
> 2. 算力路由原则：如果本机没有可用的本地生图/视频模型或独立显卡，**优先引导并配置云端通道**（安装 Python `google-genai` SDK 或 `gemini-api` CLI，并提示我配置 `GEMINI_API_KEY`，使用 `gemini-nano-banana-2.1` + `gemini-omni-1.2-flash` + `gemini-3.8-flash-tts` / `lyria-3.5` / `gemini-3.5-transcribe` 生成干净底片与音轨），不要尝试在本机强行下载大模型权重。
> 3. 按文档第 4 节搭建持久化 Remotion 剪辑工作台 `remotion_studio/`（包含精确锁定的 Remotion 依赖、127.0.0.1 HTTP Range 本地媒体代理、双模 renderFrames + 静态 ffmpeg 兜底渲染器、`<StudioVideo>` 以及 `AigcPackager`/`GameShowcase`/`MotionExplainer`/`ShortCaption` 四套模板）。
> 4. 搭建完成后执行第 5 节的 4 项冒烟验收：TypeScript 检查通过、静帧 PNG 中文无乱码、端到端渲染出带画面/字幕的 MP4、生成接触表截图并汇报验收结果。
> ```

### 验收清单（Agent 交付自检）
- [ ] `npx tsc --noEmit`（Windows 下 `npx.cmd tsc --noEmit`）零报错通过
- [ ] `still` 命令可输出清晰的中文 PNG 关键帧（无方框字、无布局溢出）
- [ ] `render` 命令可成功导出 `yuv420p` H.264 MP4（含本地/云端底片合成测试）
- [ ] 本地或云端底片已与文字包装层分离，修改字幕/片头无需重新生成底片
- [ ] 已验证最终 MP4 的时长、分辨率、音轨与多格抽帧接触表
