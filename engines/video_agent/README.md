# video_agent — 本地 ComfyUI 长视频编排子 Agent

按 `D:\videoout\video_agent_local_V1.md` 实现。父 Agent 下发结构化任务，本工具完成
**资源发现 → 分段规划 → 工作流选型 → 串行生成 → 尾帧接力 → 质量兜底 → ffmpeg 拼接**，
全程不修改 ComfyUI 安装目录与工作流原始 JSON。

- 项目目录：`D:\videoout\video_agent`
- ComfyUI：`D:\videoout\ComfyUI-Image\ComfyUI`（单服务，0.37.1；自动发现，可用 `COMFYUI_ROOT` 覆盖）
- 模型库：`D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\models`（通过
  ComfyUI-Image 的 `extra_model_paths.yaml` 共享；不再单独启动 G313 服务）
- 解释器：`D:\videoout\ComfyUI-Image\python\python.exe`
- ffmpeg：`D:\videoout\ComfyUI_windows_portable-G313\ffmpeg-8.0.1-full_build\bin`（自动发现）

---

## 1. 快速开始

```bat
cd /d D:\videoout\video_agent
va.bat probe                              :: 环境自检（root / ffmpeg / 服务 / 能力）
va.bat discover                           :: 扫描并写 runs\resource_index.json
va.bat plan  --task tasks\example_40s.json   :: 只规划，不生成
va.bat expand --prompt "一位少女在废墟中挥手，10秒，无音乐，无字幕" --duration 10
va.bat run   --task tasks\example_40s.json   :: 规划 + 生成 + 拼接
va.bat status "runs\20261104-231018_acceptance_40s"
```

`run` 的耗时（本机 RTX 5060 8GB）约为 **3.5–4 分钟 / 8 秒段**；40 秒任务实测
约 20 分钟（见 §11）。在 DSH 中请用**后台任务**执行并轮询输出，不要同步等待。

ComfyUI 未启动时 `run` 会自动拉起（`config.json: comfy_auto_start`，默认 `true`），
启动日志写到 `run_dir\comfyui_server.log`；加 `--no-start` 可禁止自动启动。

> **当前为单服务模式**：`8188` 只启动 `ComfyUI-Image`（0.37.1）；G313 目录只作为
> 模型库，通过 `extra_model_paths.yaml` 共享，**不要再把 G313 的 ComfyUI 起在 8188**。
> 这样 Qwen Image 2.1、Qwen 提示词反推、MiniMax H3 视频都在同一个服务里。
> 提示词反推的网页版工作流请用 `▶▷Qwen3.5-提示词反推(4B-Image).json`（原 9B 版仅作备份）。

主要产物：

| 文件 | 说明 |
|---|---|
| `run_dir\final.mp4` | 成片 |
| `run_dir\report.json` / `report.md` | 结构化报告（分段、时长、SSIM、错误、警告、能力缺口） |
| `run_dir\plan.json` | 分段计划与选型理由 |
| `run_dir\run_log.jsonl` | 每个事件一行，可复盘（提交、重试、OOM、漂移、拼接） |
| `run_dir\state.json` | 断点状态；`run --run-dir <dir>` 可续跑 |
| `run_dir\segments\seg_XXX.mp4` | 分段视频 |
| `run_dir\segments\seg_XXX_tail.png` / `_first.png` | 尾帧 / 首帧（接力与 QA 用） |
| `run_dir\reverse_*.txt` | 千问反推的参考图 / 尾帧描述 |
| `runs\h3_prompt_*.txt` | `va.bat expand` 生成的 MiniMax H3 专用提示词 |
| `runs\resource_index.json` | 全局资源索引（工作流分类、模型、能力缺口） |

---

## 2. 任务格式（task.json）

```json
{
  "name": "acceptance_40s",
  "total_duration_s": 40,
  "scenes": [
    {"desc": "第一段场景的中文描述……", "duration_s": 20},
    {"desc": "第二段场景的中文描述……", "duration_s": 20}
  ],
  "consistency": "strict",
  "needs_audio": true,
  "first_frame": "D:/videoout/▷案例图素材/案例图1.jpg",
  "reference_images": ["D:/videoout/▷案例图素材/案例图1.jpg"],
  "scene_last_frames": {"1": "D:/path/to/scene2_target.png"},
  "transition_notes": "第二段人物起身转身，动作连续",
  "style_hint": "冷色调、电影感、浅景深",
  "aspect_ratio": "9:16 (Portrait Widescreen)",
  "megapixels": 0.4,
  "seed": 20261104,
  "params": {
    "segment_target_s": 8,
    "max_retry_per_segment": 1,
    "drift_mode": "semantic"
  }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | 否 | 运行目录名的一部分 |
| `total_duration_s` | 是* | 目标总时长；省略时由 `scenes[].duration_s` 求和 |
| `scenes` | 否 | `{desc, duration_s?}`；缺省为单场景 |
| `consistency` | 否 | `loose` / `strict`（默认 loose） |
| `needs_audio` | 否 | 默认 true；false 时提示词要求安静并在拼接时 `-an`，表示**整条无音轨**。只要求“无音乐”时不要设为 false。 |
| `music` | 否 | 默认 true；false 时保留音轨与环境声/对白，只去掉非画内配乐（`non_diegetic_music: N/A`）。 |
| `first_frame` | 视情况 | 无它且无参考图时，首段尝试 t2v；否则回退 |
| `last_frame` | 否 | 目标尾帧，需同时提供 `first_frame`；单段任务直接走 flf2v，多段任务把最后一段改为“上一段尾帧→目标尾帧”的 flf2v |
| `reference_images` | 否 | 角色参考图；strict + ≥2 张时首段直接 r2v |
| `scene_last_frames` | 否 | `{"场景序号(0基)": "目标尾帧图"}`，用于 flf2v 精确过渡 |
| `h3_prompts` | 否 | 每段一条已由 Qwen 扩写的完整 H3 提示词；数量必须等于规划段数，运行时原样使用，不再套自动模板 |
| `transition_notes` | 否 | 注入首段 prompt 与过渡描述 |
| `style_hint` | 否 | 与千问反推风格合并，注入每段提示词 |
| `aspect_ratio` | 否 | 默认 `9:16 (Portrait Widescreen)`，可选 `16:9 (Widescreen)` 等 |
| `megapixels` | 否 | 默认 0.4（480×864 / 864×480 级别，8GB 显存最稳） |
| `seed` | 否 | 首段种子，后续段递增；缺省随机 |
| `output` | 否 | 额外把成片复制到该路径（如 `D:/out/final.mp4`） |
| `params` | 否 | 覆盖 `config.json` 中的任意字段（见 §6） |

`scenes[].duration_s` 之和与 `total_duration_s` 不一致时会按比例缩放并写 warning。

> `h3_prompts` 是“简单提示词 → MiniMax H3 专用提示词”的落点：先用
> `va.bat plan` 看段数，再对每段运行 `va.bat expand --prompt "<该段动作>" --duration <秒数>`，
> 按顺序把输出填入数组。运行时原样使用，因此首帧/上一段尾帧连续性、无音乐、无字幕等
> 约束必须写进每条扩写结果里。

> 尾帧法的用法：先用 `python tools\qwen_tail.py --image <首帧图> --prompt "<尾帧动作描述>"
> --output D:\out\tail.png` 生成目标尾帧，再在任务里填 `"last_frame": "D:/out/tail.png"`。
> 单段 8s 会直接走 flf2v；20s 多段任务只把最后一段改成 flf2v（上一段尾帧 → 目标尾帧）。
> 默认是 Qwen Image 2.1 图生图，保持首帧构图；不带 `--image` 时退化为文生图，会生成新构图。

> 音频措辞：`无音乐` 只表示不要非画内配乐，音轨、环境声、动作声和需要的人声对白都要保留，
> 用 `needs_audio: true` + `music: false`；`无音轨` / `静音` 才用 `needs_audio: false`。
> `无字幕` 只约束字幕/说明文字，不约束音频。

---

## 3. 规划规则（doc §4）

- 单段硬上限 **10s**；目标 **8s**；最小 **4s**；末段 <3s 合并进前一段。
- 单场景按 `8 / 8 / 4` 贪心切分（20s → 8+8+4），而不是均分 6.67×3，段数更少。
- 总段数 > `max_segments`（12）时回退父级，不生成。
- 首段：strict 且参考图 ≥2 → `r2v`；否则有首图 → `i2v`；否则有 `t2v` → `t2v`。
- 同场景后续段：`i2v` 以上一段尾帧接力。
- 场景切换点：有目标尾帧 → `flf2v`；否则 strict 且有能力 → `r2v`（上一段尾帧作为 Picture 1 + 角色参考图）；否则 `i2v` 接力。
- 每段选型理由写入 `plan.json`。

时长与帧数的换算遵循工作流内的 H3 约束：`24fps`、帧数吸附到 **17k+5** 网格
（8s → 192 帧，10s → 243 帧 ≈ 10.125s）。

---

## 4. 工作流选型与提示词

启动期扫描 `ComfyUI\user\default\workflows\**\*.json`，按节点类型分类，并用
`GET /object_info` 校验节点类与模型下拉项。当前本机索引结果：

| 类别 | 工作流 | 说明 |
|---|---|---|
| `i2v` | `▶▷MiniMaxH3-加速视频流整合.json`（活动的 SaveVideo root 189） | 首帧生视频 |
| `flf2v` | 同一文件（root 258） | 首尾帧 |
| `r2v` | 同一文件（root 285，`MiniMaxH3ReferenceToVideo`） | 多图参考 |
| `t2v` | 同一文件（root 193） | 文生视频（无图降级） |
| `prompt_reverse` | `▶▷Qwen3.5-提示词反推(NSW版).json` | 简单提示词→H3 提示词（主）/ 图像反推（次） |
| `concat` | `▶▷视频合并流.json` | 未被使用；拼接走外部 ffmpeg（doc §2.2 允许） |

工作流 JSON 只读；所有参数注入都在内存副本上完成。模板从工作流子图转换而来，
因此换模型 / 换采样器 / 换分辨率后无需改代码，重跑 `discover` 即可。

提示词（doc §4.4）：

0. **主用途是提示词编译，不只是图片反推**：`va.bat expand` 以文本模式调用
   Qwen，把用户的简单提示词扩写成 `subject_definitions / summary /
   retention_analysis / detailed_description / overall_soundscape /
   non_diegetic_music` 六段式 H3 提示词；长视频按段扩写，填入 `h3_prompts`。
   图片反推只用于风格校准和语义漂移检查（次要用途）。
1. 每段用千问反推参考图，得到风格/外观描述，压缩后注入 `summary` 与风格句；
2. 场景描述按 `，。；` 拆句；同一场景被切成多段时按段数切片，每段只描述
   自己的动作片段（后续段自动加“延续上一段的动作”），避免每段重复整段剧情；
3. 每段内再按段时长分配为 1–4 个 `[Shot N] At M:SS.mmm`；
4. 输出 H3 结构化格式：`subject_definitions / summary / retention_analysis /
   detailed_description / overall_soundscape / non_diegetic_music`；
5. 接力段注入“首帧即上一段尾帧、禁止跳切”的连续性约束；r2v 段说明
   `<Picture 1>` 是首帧、其余是角色参考。

---

## 5. 质量兜底与重试

| 情况 | 行为 |
|---|---|
| 提交被拒（节点校验失败） | 记录 `node_errors`，最多重提 2 次 |
| 执行 OOM | 该段时长 −2s（最低 4s）重跑 |
| 生成超时（默认 600s） | 取消 + 中断，重试 1 次；再失败则缩短 2s |
| 漂移 | strict 任务：千问反推尾帧 → 与参考图外观描述做字符二元组 overlap；低于阈值（默认 0.25）→ 追加一致性修正并重跑（默认最多 2 次） |
| 接缝 | 记录上一段尾帧与新段首帧的 SSIM；低于 0.8 写 warning（i2v 接力天然为 1.0） |
| 单段连续失败 >3 次 | 停止整轮，保留已完成段，report 给出失败段与建议 |
| 拼接失败 | 回退：保留逐段文件，report 标记 partial |

所有动作写入 `run_log.jsonl`，每条重试都带触发原因。漂移分与 SSIM 都进 `report.md`。

> 漂移检查默认只在**场景切换 / r2v 重置**段执行（`drift_scope="boundaries"`），因为
> 千问反推需要先卸载 25GB 文本编码器与视频模型，每检查一次约多花 2–3 分钟；i2v
> 接力段本身已有首帧锚定。需要每段都检查时设 `params.drift_scope="all"`。

> 漂移口径说明见 §7 第 1 条：本机实测帧间 SSIM 在 0.13–0.20，文档的 0.75 是
> CLIP 相似度尺度，无法直接用于 SSIM；已按用户确认改为语义比对。

---

## 6. 配置

`config.json`（缺省值见 `va/config.py`）：

```json
{
  "comfy_url": "http://127.0.0.1:8188",
  "comfy_root": "D:\\videoout\\ComfyUI-Image\\ComfyUI",
  "comfy_python": "D:\\videoout\\ComfyUI-Image\\python\\python.exe",
  "comfy_auto_start": true,
  "segment_target_s": 8,
  "segment_hard_max_s": 10,
  "segment_min_s": 4,
  "merge_tail_below_s": 3,
  "max_segments": 12,
  "task_timeout_s": 600,
  "drift_mode": "semantic",
  "drift_scope": "boundaries",
  "drift_text_threshold": 0.25,
  "max_retry_per_segment": 2,
  "free_after_task": true,
  "free_before_reverse": true,
  "free_after_reverse": true,
  "concat_audio_mode": "keep",
  "fps": 24,
  "aspect_ratio": "9:16 (Portrait Widescreen)",
  "megapixels": 0.4,
  "use_prompt_reverse_style": true
}
```

任务里的 `params` 优先级最高。环境变量：`COMFYUI_ROOT`、`COMFYUI_URL`。

---

## 7. 与需求文档的差异（均已实际验证）

1. **漂移阈值**：文档要求“尾帧与参考图 SSIM < 0.75 触发重跑”。实测同一视频
   首帧 vs 尾帧 SSIM≈0.14、跨生成≈0.13–0.20，0.75 永不成立（该值是 CLIP 尺度）。
   经确认改为**语义比对**：千问反推参考图与尾帧的外观描述，字符二元组 overlap；
   实测同角色 0.43、不同角色 0.05–0.11，阈值取 **0.25**。SSIM 仍记录在报告中。
2. **显存释放**：文档“每次任务结束后 /free”。经确认改为**整轮结束释放一次**，
   避免每段重载 19GB 权重（每段省 1–2 分钟）。但千问反推前后默认会
   `free_before_reverse / free_after_reverse = true`：本机 32GB 内存要同时容纳
   25GB 文本编码器 + 19GB UNET + Qwen 4B 会触发换页，实测一次反推后若不释放，
   下一段加载会从 4 分钟退化到 15 分钟以上；释放后每段恢复到 4–5 分钟。
3. **音频**：文档默认 `concat_audio_mode="none"`（无音频工作流场景）。本机 H3
   每段自带音频，经确认默认 **keep**（顺序拼接各段音轨）；`needs_audio=false`
   时自动 `-an`。
4. **prompt_reverse 模型**：工作流引用 `Qwen3.5-9B-Uncensored-...Q8_0.gguf`，
   但本机只有 `Qwen3.5-4B-Q4_K_M.gguf`。索引会自动替换为可用的 4B 模型并写
   `notes`，不修改工作流文件。
5. **切分方式**：采用 8s 贪心填充（`8+8+4`）而不是 `ceil(total/8)` 均分，
   减少段数与显存压力；每段仍 ≤10s。
6. **r2v 场景切换**：把上一段尾帧作为 `<Picture 1>` 一并送入参考节点，
   在重置角色的同时保持画面连续（文档只要求用参考图重置）。
7. **t2v 降级**：用户未给首图且未给参考图时，首段用同文件的文生视频管线，
   避免直接失败。
8. **拼接**：采用外部 ffmpeg（优先流拷贝，失败回退重编码），未使用
   `▶▷视频合并流.json`；文档 §2.2 明确允许。

---

## 8. 目录结构

```
D:\videoout\video_agent\
  va\
    config.py       Settings / config.json
    env.py          ComfyUI/ffmpeg 发现、服务自动启动
    discover.py     资源索引
    graph.py        UI 工作流 → API prompt、分类、模板、materialize
    client.py       ComfyUI HTTP（上传/提交/轮询/取件/free）
    plan.py         任务解析与分段规划
    prompts.py      H3 结构化提示词
    qa.py           SSIM / 语义相似度
    media.py        ffmpeg（探测/抽帧/拼接/音频）
    orchestrator.py 执行、重试、漂移、拼接、报告
    cli.py          命令行
  run.py            启动器（隔离模式 Python 入口）
  va.bat            命令行包装（任意目录可用）
  config.json       本机配置
  tasks\            示例任务
  runs\             运行目录与全局 resource_index.json
  skills\video-orchestrator\SKILL.md   DSH 技能说明
  tests\test_offline.py                离线单测
  README.md
```

---

## 9. 开发与测试

```bat
va.bat probe
va.bat discover
va.bat plan --task tasks\smoke_8s.json
va.bat run  --task tasks\smoke_8s.json          :: 单段 8s 冒烟（约 4 分钟）
va.bat run  --task tasks\smoke_8s.json --limit 1 --force
va.bat run  --task tasks\example_40s.json       :: 40s 验收（6 段）
python "D:\videoout\ComfyUI_windows_portable-G313\python_embeded\python.exe" tests\test_offline.py
```

离线单测不需要服务在线；涉及 `object_info` 的用例在服务离线时自动跳过。
`tools\` 下是只读调试脚本：`analyze_workflow.py`（工作流图摘要）、`tree.py`
（指定节点上游树）、`probe_object_info.py`（节点 schema）、`summarize_run.py`
（运行目录摘要）。`tools\qwen_tail.py` 是唯一会生成图片的辅助脚本：默认用
Qwen-Image 2.1 图生图（`--image`）修改首帧生成 flf2v 的目标尾帧；不带
`--image` 时用文生图。

---

## 10. 故障排查

- **两个 ComfyUI 抢 8188**：现在只允许 `ComfyUI-Image` 使用 8188，G313 只作模型库。
  如果 `probe` 显示 root 与 8188 实际服务不一致，先停掉多余服务；`config.json` 已指向
  ComfyUI-Image。
- **网页版千问反推**：用 `▶▷Qwen3.5-提示词反推(4B-Image).json`；原 9B 版在
  ComfyUI-Image 中模型名不可用。`va.bat reverse/expand` 会自动选 4B 版。
- **提示词增强组报缺 `tl2012tl/TE_MAN`**：ComfyUI-Image 的
  `custom_nodes\TE_MAN` 已从 G313 复制并加载（`TE_H3_Prompt_Enhancer`、
  `TE_prompt_text`、`TE_text_display`）。重启后按 `Ctrl+F5` 刷新页面；
  这是 MiniMax 工作流的提示词增强组，不是千问反推工作流本身。
- **看不到显存/内存/GPU 温度**：这不是 ComfyUI 0.37 移除了功能，而是资源监控来自
  `ComfyUI-Crystools`。Image 已安装 Crystools 1.27.4 及 `pynvml`/`py-cpuinfo`/
  `deepdiff`；刷新页面即可。仍不显示时检查 Crystools 设置里的
  `Refresh rate`，不要设为 0。
- **没有“卸载模型 / 清理缓存”按钮**：313 的两个按钮来自 ComfyUI-Manager。
  新版 Vue 顶栏没有稳定的 `app.menu.settingsGroup` 挂载点，Image 改用轻量扩展
  `comfyui-memory-buttons`：页面**右下角浮动** `Unload` / `Free cache` 两个按钮，
  分别调用 `/free` 的 `unload_models` 与 `unload_models + free_memory`。
  不需要安装完整 Manager，刷新页面即可。
- **Qwen Image 2.1 只能在 ComfyUI-Image 跑**：G313 的 ComfyUI 0.31 没有
  `QwenImage21Cache` / `TextEncodeQwenImage21` 等节点；不要切回 G313 做生图。
- **找不到 ComfyUI**：`set COMFYUI_ROOT=D:\...\ComfyUI` 或写 `config.json:comfy_root`。
- **ComfyUI 启动慢/失败**：看 `run_dir\comfyui_server.log`；也可手动用启动器打开。
- **OOM**：降低 `megapixels`（0.3 或 0.2）或 `segment_target_s`（6）；确认没有其他任务占卡。
- **Qwen 反推报“找不到模型文件”**：`prompt_reverse` 节点用运行中 ComfyUI 的
  `models/LLM` 直接拼路径；仅写 `extra_model_paths.yaml` 可能只影响下拉列表。
  把 4B 的 `Qwen3.5-4B-Q4_K_M.gguf` 与 `Qwen3.5-4B-mmproj-BF16.gguf` 复制或
  目录链接到该实例的 `models\LLM` 后重试。
- **提示词被拒**：`run_log.jsonl` 的 `submit_error` 带节点级 `node_errors`；
  重跑 `discover` 检查节点类是否齐全。
- **单段失败 3 次**：报告里会给出失败段与原因；不要修改工作流，先确认模型文件与显存。
- **续跑**：`va.bat run --task <task.json> --run-dir "runs\<已有运行>"`，已完成的段会跳过。

---

## 11. 验收记录（本机实测）

### 11.1 单段冒烟（`tasks/smoke_8s.json`）

- 1 段 8s，状态 success，成片 8.03s，480×864 + AAC；
- 千问风格反推 6s；视频生成 217s；总耗时 230s。

### 11.2 40s 混合模式（`tasks/example_40s.json`）

场景 1（20s，i2v 接力 ×3）+ 场景 2（20s，r2v 重置 + i2v 接力 ×2），共 6 段。

| # | 模式 | 计划 | 实际 | 尝试 | 语义分 | 接缝 SSIM | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | i2v | 8.00s | 8.00s | 1 | - | - | completed |
| 2 | i2v | 8.00s | 8.00s | 1 | - | 0.954 | completed |
| 3 | i2v | 4.00s | 4.46s | 1 | - | 0.963 | completed |
| 4 | r2v | 8.00s | 8.00s | 1 | 0.267 | 0.105 | completed |
| 5 | i2v | 8.00s | 8.00s | 1 | - | 0.968 | completed |
| 6 | i2v | 4.00s | 4.46s | 1 | - | 0.976 | completed |

- 成片 40.95s，982 帧 @24fps，480×864，h264 + AAC 32kHz 立体声；
- 整轮 1190s（≈20 分钟），无 OOM、无重试；
- 场景 2 是**刻意设计的场景切换**（坐下 → 起身转身），r2v 重置后接缝 SSIM
  0.105 是预期画面跳变，报告写入 warning；i2v 接力接缝 0.95–0.98。
- 成片：`runs\20261104-231916_acceptance_40s\final.mp4`。

### 11.3 40s 连续长镜头（`tasks/acceptance_40s_continuous.json`）

单场景 40s 拆 5×8s，全部 i2v 接力，验证“一条长镜头内完成起身转身”。

| # | 模式 | 计划 | 实际 | 尝试 | 漂移 SSIM | 接缝 SSIM | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | i2v | 8.00s | 8.00s | 1 | 0.164 | - | completed |
| 2 | i2v | 8.00s | 8.00s | 1 | 0.168 | 0.955 | completed |
| 3 | i2v | 8.00s | 8.00s | 1 | 0.152 | 0.964 | completed |
| 4 | i2v | 8.00s | 8.00s | 1 | 0.092 | 0.961 | completed |
| 5 | i2v | 8.00s | 8.00s | 1 | 0.093 | 0.976 | completed |

- 成片 40.03s，960 帧 @24fps，480×864，h264 + AAC；
- 整轮 1126s（≈18.8 分钟），无重试、无 error、无 warning；
- 所有接缝 0.955–0.976（≥0.8），角色外观、服装、眼镜链与色调全程一致，
  动作按 5 段切片推进（坐姿抬头 → 前倾 → 起身 → 转身 → 扶眼镜/后拉）；
- 成片：`runs\20261104-233946_acceptance_40s_continuous\final.mp4`；
- 断点续跑实测：对已完成运行加 `--run-dir` 重跑，22 秒内跳过 5 段并重新拼接成功。

### 11.4 对照文档验收标准

| 标准 | 结果 |
|---|---|
| 40s、≥5 段、成片 ≥38s | 6 段 / 40.95s（混合）；5 段 / 40s（连续） |
| 30s 内完成资源发现 | 2.9–3.4s，覆盖 i2v/flf2v/r2v/t2v/prompt_reverse/concat |
| 单段 ≤10s、无 OOM | 全部 ≤8s（帧网格 243 帧上限 10.125s），无 OOM |
| 接缝 SSIM ≥0.8 | i2v 接力 0.95–0.98；r2v 场景重置为刻意跳变（见 11.2） |
| 失败恢复可追溯 | `run_log.jsonl` 事件齐全；漂移检查、OOM/超时重试路径均实现并可在 `drift_scope=all` 下逐段触发 |
