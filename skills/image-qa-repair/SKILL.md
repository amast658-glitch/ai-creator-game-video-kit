---
name: image-qa-repair
description: Visually inspect locally generated images for AI defects (deformed hands/fingers, distorted face/eyes, stray artifacts, watermarks, garbled text, anatomy errors, edge clipping) and surgically repair only the broken regions using local ComfyUI inpainting/editing workflows (WeVisOne-VL semantic segmentation + 0-1000 coordinate grid/bbox masks + Krea2 AnyPaint / Qwen-Image 2.1 Consistency Inpaint / Krea2 Identity Edit V2 aligned / Watermark Remover / Outpaint) with automatic before/after visual QA and outside-mask pixel-preservation SSIM checks. Use automatically after any local image generation (MOSS-Image, Krea2, Qwen-Image 2.1, video keyframes, game art) whenever defects are detected, or whenever the user asks to inspect, retouch, inpaint, or fix an image.
---

# 本地生图审查与精准修复技能 (`image-qa-repair`)

本技能为**全局技能**（跨工作区、跨对话生效），配套零依赖引擎位于 `D:\videoout\image_qa_repair\repair.cmd`（直连统一版 `ComfyUI_windows_portable-G313` v0.47+，RTX 5060 8 GB 实机验证）。

核心原则：**发现崩坏绝不盲目重抽毁掉好构图，而是「视觉审查 → 坐标/语义精准定位 → 局部无痕精修 → 放大复查闭环」，确保未崩坏区域像素级原样锁定（`outsideMaskSsim > 0.985`）。**

---

## 一、标准审查与精准修图闭环（4 步铁律）

### Step 1：视觉初审（7 项崩坏检查表）
每次本地模型（MOSS-Image / Krea2 / Qwen-Image 2.1 / 视频关键帧 / 游戏立绘）输出图片后，先用 `read_file` 审阅原图，逐项核查：
1. **手部与肢体**：多指、少指、粘连手指、手腕反折、多出多余手臂/腿部；
2. **五官与表情**：斗鸡眼、瞳孔模糊/不对称、双嘴/怪齿、融化鼻耳；
3. **杂物 / 水印 / 乱码**：悬浮碎块、角落水印/签名、招牌或衣服上的畸形文字；
4. **服饰与道具**：不可能闭合的肩带/领口、断裂武器/杯子/饰品、头发与衣物粘连穿模；
5. **结构与光影**：躯干扭曲、背景建筑弯折、局部色块/光影断层；
6. **画幅裁切**：头顶、手脚或关键道具在画布边缘被硬切；
7. **风格一致性**：局部写实/二次元风格割裂或局部涂抹糊块。

- **全部干净**：直接放行交付，**严禁对无瑕成图过度修图**。
- **发现崩坏**：先确保本地 ComfyUI 在线（`comfyui_status` → 若离线调用 `comfyui_start(wait_ready=true, sage_attention=false)`），再进入 Step 2。

### Step 2：精准定位崩坏区（坐标标尺 + 局部放大 + 三模遮罩）
1. **叠加 0–1000 归一化坐标标尺网格**（将定位误差压至 ±1%）：
   ```powershell
   D:\videoout\image_qa_repair\repair.cmd grid --image "D:\path\img.png" --out "D:\path\grid.png"
   ```
   用 `read_file` 查看 `grid.png`，直接读出崩坏区的 `x1,y1,x2,y2`（0–1000 范围）；细微瑕疵（瞳孔、指尖、小字）可再用 `zoom` 放大复核：
   ```powershell
   D:\videoout\image_qa_repair\repair.cmd zoom --image "D:\path\img.png" --box 420,580,520,690 --out "D:\path\zoom.png"
   ```
2. **三模遮罩选择策略**（均自动生成半透明红膜预览图 `mask_preview.png`，复杂部位先 `read_file` 确认再开修）：
   - **坐标框/椭圆遮罩（`--boxes`，零显存 `<50ms`，首选主力）**：
     - 有机部位（手、眼、脸、发丝、皮肤）用默认 `--shape ellipse`；
     - 规则区域（文字、水印、方框杂物、建筑边缘）用 `--shape rect`；
     - 支持多区域分号串联：`--boxes "95,325,245,450;695,905,980,985"`（但若两处崩坏语义完全不同，**强烈建议分两轮串行精修**，每轮专注单一目标，局部裁切分辨率最高！）。
   - **WeVisOne-VL 语义自动分割（`--segment "蝴蝶结"` / `"左手"` / `"眼睛"`，实测 ~6s 自动卸载显存）**：
     - 适合轮廓复杂、紧贴衣物或器官边界的精准抠选。
   - **语义轮廓 ∩ 区域框混合模式（杀手锏）**：
     - 当画面中有两只手但只有左手崩坏时，传 `--segment "手" --boxes "0,400,500,900" --mask-op intersect`，既拿像素级手部轮廓，又 100% 排除健康的右手！

### Step 3：按崩坏类型路由至最优本地修复引擎

| 崩坏类型 | 推荐引擎 (`--engine`) | 底层工作流 | RTX 5060 实测耗时 | 特点与关键参数 |
|---|---|---|---|---|
| **手指/五官/局部杂物/发丝/服饰细节崩坏** *(默认首选)* | **`anypaint`** | `Krea2-Kroma`（艺术/私房加 `--style artistic` 用 `Krea2-大师 V4`）+ `krea2_anypaint_rank32` + `GH_MaskCropV2(1.4×高分局部裁切)` + `GH_CropRestore(色温还原无痕回贴)` | **~20–26s** (8 步) | 局部裁切放至 768–1280px 精修再无痕回贴，写实与二次元画风衔接极自然，`outsideMaskSsim ≈ 0.99` |
| **文字/招牌重绘、水印块精除、复杂语义替换、精细动漫局部修补** | **`qwen_inpaint`** | `Qwen-Image 2.1 INT8` + `8step` + `无位移一致性 consistency LoRA` + `InpaintCropImproved/Stitch` + `SplitImageWithAlpha` | **~17–28s** (8 步) | 语义与文字理解最强，支持 `--style artistic` 挂载 `NSW Image Edit` LoRA，`outsideMaskSsim ≈ 0.993` |
| **大面积肢体扭曲/透视结构/表情重塑/光影修复** | **`krea_edit`** | `Krea2 Identity Edit V2`（`aligned`，`ref_boost=2.0`，`general=0.6` + `identity=0.6`） | **~28–40s** (8 步) | 全局结构重推理不卡框；若同时传入 `--boxes`/`--segment`/`--mask`，引擎会**自动仅在羽化遮罩内融合回贴**，外围 100% 原图锁死（加 `--no-mask-blend` 则保留整图编辑） |
| **整图角落水印 / Logo / 签名一键消除** | **`watermark`** | `Qwen-Image 2.1` + `8step` + `Qwen21-水印移除watermark_remover_v2` | **~22–30s** (8 步) | 专模消除水印；可配合 `--boxes` 只融合水印区防全图微漂 |
| **头顶 / 手脚 / 道具在画幅边缘被裁切** | **`outpaint`** | `Qwen-Image 2.1` + `8step` + `Qwen21-图像扩展outpaint-v2` + `ImagePadForOutpaint` | **~25–35s** (8 步) | 传 `--pad-left/top/right/bottom <像素>` 无痕向外补全 |

**典型执行命令**：
```powershell
# 1) Krea2 AnyPaint 局部精修（推荐默认）
D:\videoout\image_qa_repair\repair.cmd fix `
  --image "D:\path\in.png" `
  --engine anypaint `
  --boxes "410,560,540,680" `
  --shape ellipse `
  --prompt "natural five-fingered delicate anime hand resting gently on the desk, matching warm lighting and clean lineart" `
  --out "D:\path\fixed.png" `
  --compare "D:\path\compare.png"

# 2) Qwen-Image 2.1 局部文字/水印/高语义修复
D:\videoout\image_qa_repair\repair.cmd fix `
  --image "D:\path\in.png" `
  --engine qwen_inpaint `
  --boxes "695,905,980,985" `
  --shape rect `
  --prompt "Remove the black text box completely, seamlessly continuing the dark navy jacket sleeve and sunlit ground shadow" `
  --out "D:\path\fixed.png"

# 3) WeVisOne-VL 语义遮罩 ∩ 区域框精准锁定单侧部位
D:\videoout\image_qa_repair\repair.cmd fix `
  --image "D:\path\in.png" `
  --engine anypaint `
  --segment "手" `
  --boxes "0,400,500,900" `
  --mask-op intersect `
  --prompt "anatomically accurate left hand with five slender fingers holding the teacup naturally" `
  --out "D:\path\fixed.png"
```

### Step 4：自动对比复查与止损上限（最多 3 轮）
1. 每次 `fix` 完成后，引擎自动产出 **四格对比图 `compare.png`**（上排：全图修复前后 + 标框；下排：崩坏区高倍放大修复前后）以及 `metrics.outsideMaskSsim`。
2. 智能体**必须**用 `read_file` 查看 `compare.png` 做二次视觉验收：
   - **通过标准**：原崩坏已彻底消除、接缝无色差/糊边、未引入新畸形、且 `outsideMaskSsim >= 0.97`（非 `outpaint` / 非整图 `krea_edit`）。
   - **未完全通过时的调优顺序（最多 3 轮，严禁无限重试）**：
     - 第 2 轮：适当把 `--boxes` 扩大 10%–15%（或调 `--expand 1.6` 给模型更多周围上下文）、换用更聚焦的修复描述与新 `--seed`；
     - 第 3 轮：跨引擎切换（如 `anypaint` ↔ `qwen_inpaint` ↔ `krea_edit` + 遮罩回贴）；
     - 3 轮后交付视觉质量最优的一版，如仍有轻微瑕疵须如实说明。
3. **显存清理**：`repair.cmd fix` 默认执行完自动调用 `POST /free` 释放显存（同一引擎连修多张时可加 `--keep-vram`，最后一张去掉）；全部任务结束若不再需要本地 ComfyUI，调用 `comfyui_stop()` 彻底清空 8 GB 显存。

---

## 二、实机验证过的关键避坑要点（已内置于引擎）
1. **ComfyUI v0.47 PyAV 灰度掩膜量化坑**：`LoadImage` 解码 8-bit 灰度 PNG 时纯白易变为 `< 1.0`，导致 `GH_MaskCropV2` 误判全白整图重绘。引擎已强制写出 **RGB24 PNG** 并在 `ImageToMask` 后串联 `ThresholdMask(0.45)`，100% 锁死精确局部裁切。
2. **Qwen-Image 2.1 四通道 VAE 拼接坑**：`qwen_image_2.1_vae_bf16` 原生解码为 4 通道 RGBA，直接进 `InpaintStitchImproved` 会报 `tensor a (4) vs b (3)` 错。引擎已在 `VAEDecode` 后自动串联原生 `SplitImageWithAlpha` 剥离 Alpha，彻底根除报错。
3. **多缺陷分步精修优于一锅炖**：若画布左右两处同时有崩坏，先修 A 处（`out1.png`）再基于 `out1.png` 修 B 处（`out2.png`），每次局部裁切都能把高分辨率预算 100% 集中在单一故障区。
