# AI Creator Game & Video Kit

> **全栈 AI 游戏开发、美术资产生产、2D Spine 自动拆件绑骨、云端/本地视频生成与 Remotion 程序化剪辑工具集（跨 Agent 可复用套件）**  
> 适用于 **Antigravity、Claude Code、Cursor、Codex、Windsurf、Cline** 等任意 AI Coding Agent，支持**云端优先（Cloud-First）**与**本地 ComfyUI GPU 管线**双路由。

---

## 仓库地址（GitHub & 国内 Gitee 镜像）

```bash
# GitHub 主仓
git clone https://github.com/amast658-glitch/ai-creator-game-video-kit.git

# 国内镜像（Gitee）
git clone https://gitee.com/amast_yuan/ai-creator-game-video-kit.git
```

---

## 全链路架构总览

```mermaid
flowchart LR
    U["策划 / 分镜需求 (game-dev-taste)"] --> R{"本地是否有 GPU 与大模型?"}
    R -->|"无本地模型 (默认云端优先)"| C["Gemini API / Google Labs Flow 生成干净底片与音频"]
    R -->|"有本地 ComfyUI (8GB+ GPU)"| L["game-asset-forge / MOSS-Image / MiniMax H3"]
    C --> Q["视觉审查与局部精修 (image-qa-repair)"]
    L --> Q
    Q --> S["单图拆 24 部件 -> Spine 3.8 (anime-part-splitter + zipzi-spine-animator)"]
    Q --> G["Godot 4 工程与 2.5D/像素管线 (godot-4-development + pixel-game-development)"]
    C --> RM["Remotion 程序化剪辑与 PV 包装 (engines/remotion_studio)"]
    L --> RM
    G -.->|"实机录像 / 资产"| RM
    RM --> QA["多模态视觉审片闭环 (video-storyboard / ffmpeg 接触表)"]
```

---

## 仓库目录清单

| 目录 | 包含内容 | 核心作用 |
| :--- | :--- | :--- |
| **`docs/`** | [美术资产与游戏开发能力清单.md](./docs/美术资产与游戏开发能力清单.md)<br>[AI视频生成与程序化剪辑架构指南_跨Agent复用版.md](./docs/AI视频生成与程序化剪辑架构指南_跨Agent复用版.md) | 能力总览、美术资产管理规范、**云端优先的跨 Agent 视频生成+剪辑落地方案** |
| **`plugins/`** | `comfyui-bridge`、`flow-bridge`、`local-qwen-delegate`、`video-storyboard`、`work-progress` | 5 套 MCP 插件（ComfyUI 桥接、Google Flow 路由、本地 Qwen 委托、省 Token 视频分镜、工作进度看板） |
| **`skills/`** | `anime-part-splitter`、`game-asset-forge`、`game-dev-taste`、`godot-4-development`、`image-qa-repair`、`long-video-director`、`pixel-game-development`、`remotion-video-studio`、`video-orchestrator`、`zipzi-spine-animator` | 10 套全局 Agent Skills（可直接装入 `~/.gemini/config/skills/` 或 `.agents/skills/`） |
| **`engines/`** | `remotion_studio`、`long_video_director`、`image_qa_repair`、`anime_part_splitter`、`zipzi_spine_animator`、`godot_asset_forge`、`video_agent` | 7 套纯源码无头 CLI 引擎（零大文件/零模型权重，按需配置运行环境） |
| **`PROMPT_FOR_AGENT.md`** | [PROMPT_FOR_AGENT.md](./PROMPT_FOR_AGENT.md) | **复制即用的跨 Agent 接管提示词**（自动探测环境、无本地模型默认走云端、安装必要依赖并验证） |

---

## 快速上手（推荐交给你的 AI Agent 自动部署）

1. **克隆本仓库**（GitHub 或 Gitee 镜像二选一）；
2. **如果没有本地 GPU / 本地视频生图模型**：无需下载几十 GB 权重，只需准备一个 `GEMINI_API_KEY`（或使用 Google Labs Flow）；
3. **打开 [PROMPT_FOR_AGENT.md](./PROMPT_FOR_AGENT.md)**，把里面的提示词发给任意 AI Agent，它会自动阅读架构文档、安装 `Node.js 22+` / 静态 `ffmpeg` / `google-genai` 等必要软件，并跑通 `engines/remotion_studio` 的静帧与 MP4 冒烟验收。

---

## 许可说明

- 本仓库原创脚本、插件、技能编排与文档基于 [MIT License](./LICENSE) 开源。
- 第三方组件按各自原许可生效：其中 `engines/remotion_studio` 依赖的 **Remotion** 采用 Source-Available 双轨许可——个人、非营利组织或不超过 3 人的营利团队可免费商用，4 人及以上营利机构需官方 Company License。
