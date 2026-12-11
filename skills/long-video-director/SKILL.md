---
name: long-video-director
description: Plan and generate consistent multi-shot local long videos (>10s, 20s-60s+) purely from user text or reference images using the unified G313 ComfyUI stack (Krea2 realistic/artistic or MOSS-Image anime Hero Anchor + Krea2 Identity Edit V2 keyframe chain + MiniMax H3 Heretic NVFP4 FL2VA/I2VA/Ref2VA + ffmpeg seamless seam-deduped audio-crossfade stitch + SSIM QA). Use whenever the user asks to create a local long video from text, a multi-scene story clip, an anime/2D story video, or a consistent character video across shots.
---

# 本地长视频一致性导演技能 (`long-video-director`)

本技能用于根据用户的**纯文字创意**（或参考图），调用本机统一版 `ComfyUI_windows_portable-G313`（RTX 5060 8 GB + 32 GB RAM），通过**关键帧锚点锁定 + MiniMax H3 多模式自由混排 + 无痕音画拼接**，自动生成 15s–60s+ 角色与画风高度一致的本地长视频。

核心引擎脚本位于：`D:\videoout\long_video_director\director.cmd`（纯零依赖 Node.js 22，兼容 Antigravity 沙箱，并实时输出 `[PROG]` 日志对接 **工作进度看板 `work-progress`**）。

---

## 一、核心一致性编排策略（实机验证最优架构）

单段 MiniMax H3 上限为 `10s`（24 fps 需对齐 `17k + 5` 帧网格，常用 **`5.17s = 124 帧`** 与 **`8.00s = 192 帧`**）。为保证跨段不漂移、不崩脸、不断戏，采用 **4 阶段流水线 + 4 模式混排**：

### Phase 1：关键帧工厂（按画风自动选 Krea2 或 MOSS-Image 出 Hero，再批量衍生关键帧）
1. **Hero 角色/场景锚点 (`hero`)**：
   - **写实 / 电影 / 私房艺术（Krea2，~29s）**：
     - `style: "sfw"`：`Krea2-Kroma-fineTurboBf16And_v10_int8_convrot`（写实高清主力）
     - `style: "artistic"`：`Krea2-大师pornmasterKrea2_v4_int8_convrot`（私房/艺术写实）
   - **二次元 / 动漫 / 赛璐璐 / 2.5D 插画（MOSS-Image + `SpectrumMOSSImageManual` 1.56x 加速，25 步 `er_sde/simple`、`cfg=2.5`、含冷加载实测 **~42.6s** / 热加载 **~30s**）**：
     - `style: "anime"`（动漫首选）：`Moss-OneObsession_MOSS_BASE_v1-INT8-25步动漫★★★★`（线条锐利、眼神通透、顶级插画质感）
     - `style: "anime_cel"`：`Moss-hassakuMoss_int8_convrot-25步动漫★★★`（清爽日系轻赛璐璐）
     - `style: "anime_dirty"`：`Moss-dirtyMossV2_int8_convrot-25步★★★★`（厚涂 / 暗调 / 2.5D 写实倾向）
     - 可选叠加 `"moss_desft": true`（默认强度 `0.8`，可设 `"moss_desft_strength"`）挂载 `Moss-PornMaster_Moss_de-SFT_rank_256.safetensors` 解锁无审查动漫艺术表现；自定义负向词填 `hero.negative`。
   - **漫转真快捷转换**：可先用 `director.cmd anime2real --image <anime.png> --out <real.png> --aspect 1:1|16:9|9:16` 调用 `Moss-dirtyMossV2 + Moss-漫转真real2anime.safetensors + TextEncodeMOSSImageEdit`（1024px 实测 **45.2s**）将二次元人设无损转为电影级写实真人再拍片。
2. **目标关键帧链 (`keyframes`) — 支持 Krea2 Edit V2 与 MOSS 原生视觉参考双引擎**：
   - **动漫长视频首选 MOSS 原生角色参考**（同次加载 MOSS 不切显存、画风 100% 统一，**~36s/张**）：
     - `edit_mode: "moss_face_ref"`（`WeVisOne("脸") -> ThresholdMask(0.35) -> GH_MaskCropV2` 自动裁脸 + `TextEncodeMOSSImageEdit` **不接 VAE**，`image_strength=1.4`）：100% 锁死动漫人脸与发型，彻底消除原图道具/背景串味，自由换装、换景、换姿势；
     - `edit_mode: "moss_ref"`（整图 `0.5MP` 喂入 `TextEncodeMOSSImageEdit` 不接 VAE）：连同角色标志性服装与配饰一并带入新镜头。
   - **写实/精确局部控制用 Krea2 Identity Edit V2**（从 MOSS 切入时引擎自动 `/free` 卸载 `qwen3.5_9b`，~49s/张），**严格区分两种 `edit_mode`**：
     - **`beside`（主力推荐：`ref_position="beside"`, `ref_boost=1.0`, `identity=0.85`, `general=0.45`）**：100% 锁死人脸、发型、配饰、服装与世界观，同时**允许自由改变景别（中景→特写/背影/侧面）与肢体动作**；
     - **`aligned`（同机位微调：`ref_position="aligned"`, `ref_boost=2.0`, `identity=0.6`, `general=0.6`）**：像素级锁住背景构图，仅改表情、光影或局部物体，不移动身体姿态。

### Phase 2：无审查分镜提示词编译（可选）
- 若分镜只写了简短 `idea` 而未手写完整 `h3_prompt`，引擎会自动在单次会话中调用本地 `Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q6_K` + `TE_H3_Prompt_Enhancer` 逐段编译标准 H3 结构化提示词（含 `subject_definitions` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`），**零拒答**，编译完自动 `/free`。

### Phase 3：MiniMax H3 四模式自由编排渲染（`qwen3vl_32b_heretic_minimax_h3_nvfp4`）
每个分镜 `shot` 按剧情需要选择最合适的模式：
1. **`fl2v`（首尾帧双锁，最稳主力）**：给 `first_frame`（Hero 或上段尾帧）+ `last_frame`（Krea2 `beside`/`aligned` 目标帧）。适合**明确动作演进、运镜推进、关键剧情节点**，完全杜绝漂移（实测 `8.00s / 192 帧` 推进精准命中尾帧）。
2. **`i2v`（尾帧无缝接力）**：设 `seamless_from_prev: true`，引擎自动用 `ffmpeg` 抽取上段最末尾清晰帧作本段 `first_frame`。适合**同镜头自然延续动作**，避免硬切。
3. **`ref2v`（多参考硬切镜）**：调用 `minimax_h3_ref2va_pruned_int8_convrot.safetensors` + `MiniMaxH3ReferenceToVideo`，通过 `ref_keyframes: ["hero", "kf_xxx"]` 喂入 `<Picture 1>` / `<Picture 2>`。适合**大跨度切镜、换场景、双人同框互动**，跨切镜仍锁死人物一致性。
4. **`t2v`（空镜建立/转场）**：无人物大景或氛围建立镜头。

### Phase 4：无痕电影级拼接 & 量化质检
- **去重衔接帧**：对 `seamless_from_prev: true` 的连续段自动执行 `trim=start_frame=1`，彻底消灭接缝 1 帧停顿；
- **音频平滑与轻度降噪**：保留 MiniMax H3 原生环境/动作/对白音轨时，相邻段自动做 **60ms 三角交叉淡化 (`acrossfade`)** 消除爆音，并默认叠加轻量滤波 `highpass=f=70,afftdn=nf=-28`（可通过 `"audio_denoise": false` 关闭）削去 Audio VAE 低频嗡声与微弱嘶嘶底噪；仅当 `silent: true` 时才去音轨（严格区分“无背景音乐 `music: false`”与“静音 `silent: true`”）；
- **自动巡检**：逐段计算首帧衔接 SSIM 与目标尾帧命中 SSIM，输出 `final.mp4`、`*_qa_storyboard.png`、`report.json` 与 `report.md`。

---

## 二、RTX 5060 8 GB + 32 GB RAM 实测铁律（已内置进引擎）

1. **禁止使用 `TESpeedMiniMaxH3`**：在当前 `ComfyUI v0.47.0` 上该 Cython 插件会报 `unsupported MiniMaxH3Model._forward version`，引擎已固定走 `MiniMaxH3MemoryEfficientSageAttentionPatch` + Turbo LoRA。
2. **质量与耗时档位（`quality`，`0.4 MP` 如 `864×480` / `480×864`）**：
   - `high`（**默认推荐**：`8` 步 + 专用 `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors` @ `0.85`）：`5.2s` 约 **2.5 分钟/段**，`8.0s` 约 **4.0 分钟/段**（音轨最干净、音频/对白指令遵循最强）
   - `balanced`（`6` 步 + `4step` LoRA @ `0.70`）：`5.2s` 约 **1.8 分钟/段**，`8.0s` 约 **3.1 分钟/段**
   - `fast`（`4` 步 + `4step` LoRA @ `0.75`）：`5.2s` 约 **1.3 分钟/段**，`8.0s` 约 **2.2 分钟/段**（仅用于快速预览/动作抽卡，音轨底噪相对偏重）
   - **音效提示词防噪建议**：如非必要少在 `overall_soundscape` 里写持续宽频白噪（大雨/蒸汽/强风），显式说明“环境干净安静，仅清晰呈现具体人声/动作声”可进一步降低底噪。
3. **32 GB 内存红线管理**：
   - 同家族连续段（如连续 3 段 `fl2v`/`i2v`）**不调 `/free`**，省下 ~35s/段重载；
   - 跨家族切换（`MOSS` → `Krea2` → `Qwen4B` → `H3 FL2VA` → `H3 Ref2VA`）**自动调 `/free`**，避免 32 GB 物理内存吃满卡死。
   - **MOSS 关键底层约束**：MOSS-Image 使用 128 通道 Flux2 VAE（`flux2-vae_small.safetensors`），空 Latent 必须用 `EmptyFlux2LatentImage`（宽高 16 的倍数），`CLIPLoader` 必须设 `type: "moss_image"`，且使用真实 `cfg: 2.5` + 负向词；`SpectrumMOSSImageManual` 搭配 `er_sde` 时设 `max_consecutive_forecasts: 1`、`cache_device: "offload_device"`（已全部内置于 `director.mjs`）。
4. **避免 MCP 3 分钟超时**：长视频编排必须用 `run_command` 后台启动 `director.cmd run`（配合 `comfyui_start` 先把 ComfyUI 拉起），由引擎直连 `127.0.0.1:8188` 并在后台执行，全程可在 **工作进度看板** 看实时进度条与 ETA。

---

## 三、标准执行流程

### 1. 确保本地 ComfyUI 在线
先调用 `comfyui_status`；若未运行，调用 `comfyui_start(wait_ready=true, sage_attention=false)`。

### 2. 将用户文字需求拆解为导演分镜 JSON
写入 `D:\videoout\long_video_director\specs\<name>.json`（UTF-8）：

```json
{
  "name": "rainy_detective_18s",
  "aspect_ratio": "16:9",
  "quality": "high",
  "style": "sfw",
  "moss_desft": false,
  "music": false,
  "silent": false,
  "audio_denoise": true,
  "seed": 2026120800,
  "hero": {
    "prompt": "详细描绘主角外貌、固定服装配饰、场景光线与镜头质感（若用户给了参考图则填 image 字段）"
  },
  "keyframes": [
    {
      "id": "kf_closeup",
      "source": "hero",
      "edit_mode": "beside",
      "prompt": "保持参考图中同一人物与服装环境，近景特写她举起发光怀表低头查看..."
    },
    {
      "id": "kf_alley_walk",
      "source": "hero",
      "edit_mode": "beside",
      "prompt": "保持参考图中同一人物与服装环境，侧背影她收起怀表大步走入霓虹小巷深处并回眸..."
    }
  ],
  "shots": [
    {
      "id": "shot_01",
      "mode": "fl2v",
      "duration_s": 8,
      "start_keyframe": "hero",
      "end_keyframe": "kf_closeup",
      "h3_prompt": "标准 H3 结构化提示词（或只写 idea 让本地 4B 自动扩写）"
    },
    {
      "id": "shot_02",
      "mode": "i2v",
      "duration_s": 5,
      "seamless_from_prev": true,
      "h3_prompt": "接续上段特写尾帧，她合上怀表抬头凝视前方..."
    },
    {
      "id": "shot_03",
      "mode": "ref2v",
      "duration_s": 5,
      "seamless_from_prev": false,
      "ref_keyframes": ["hero", "kf_alley_walk"],
      "h3_prompt": "硬切至侧背影跟拍镜头，<Subject 1> 来自 <Picture 1> 与 <Picture 2>..."
    }
  ]
}
```

### 3. 预览规划 → 后台运行 → 质检交付
```powershell
# 1) 预览帧数对齐与耗时估算
D:\videoout\long_video_director\director.cmd plan --spec D:\videoout\long_video_director\specs\my_story.json

# 2) （可选）先只跑关键帧给用户确认画风与锁脸效果（约 1~2 分钟）；若发现手指/五官/局部崩坏，直接用全局技能 `image-qa-repair` (`D:\videoout\image_qa_repair\repair.cmd`) 精准局部修复后再 `--resume` 跑视频，避免把崩坏带入整段 MiniMax H3 渲染
D:\videoout\long_video_director\director.cmd run --spec D:\videoout\long_video_director\specs\my_story.json --keyframes-only

# 3) 后台运行完整渲染与无痕拼接（支持 --resume <run_dir> 断点续跑）
D:\videoout\long_video_director\director.cmd run --spec D:\videoout\long_video_director\specs\my_story.json

# 4) （可选）MOSS 动漫角色一致性跨场景出图（默认自动裁脸防串味，--full-ref 则连服装一起参考）
D:\videoout\long_video_director\director.cmd moss-ref --ref D:\path\char.png --prompt "新场景与服装描述" --out D:\path\new_scene.png --aspect 3:4 --face-crop --strength 1.4

# 5) （可选）二次元人设无损漫转真（MOSS real2anime LoRA，~45s）
D:\videoout\long_video_director\director.cmd anime2real --image D:\path\anime_hero.png --out D:\path\real_hero.png --aspect 1:1
```

### 4. 验收与汇报
完成后：
1. 读取 `run_dir/report.json` 与 `run_dir/*_qa_storyboard.png`（必要时调用 `video_storyboard` 检查成片）；
2. 调用 `comfyui_free_vram` 或 `comfyui_stop` 释放显存；
3. 向用户提供成片 `.mp4` 路径、实际总时长、分段模式与 SSIM 一致性表、以及质检分镜图。
