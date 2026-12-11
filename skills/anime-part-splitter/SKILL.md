---
name: anime-part-splitter
description: >-
  Decompose a single static anime or Q-version/chibi character illustration into up to 24
  fully inpainted, depth-ordered transparent body-part layers (hair, face, eyes, mouth,
  ears, clothing, limbs, boots, accessories) using local ComfyUI-See-through (NF4 4-bit
  tuned for RTX 5060 8 GB) and package them headlessly into a layered .psd file, a
  Spine 3.8/4.2 direct-import skeleton.json + images/ project, Z-ordered RGBA PNGs, an
  exploded-view QA sheet, and an optional Godot 4 layered .tscn scene. Use whenever the
  user wants to split an anime/chibi character into animation parts for Spine, Live2D,
  DragonBones, Photoshop PSD, or Godot 2D skeletal rigging.
---

# 动漫角色一键拆部件技能 (`anime-part-splitter`)

本技能为**全局技能**（跨工作区生效），底层零依赖无头引擎位于 `D:\videoout\anime_part_splitter\split.cmd`（直连统一版 `ComfyUI_windows_portable-G313` + `ComfyUI-See-through` NF4 量化管线，已在 RTX 5060 8 GB 实机调优验证）。

核心能力：**输入一张动漫 / Q 版角色立绘，一键拆成带深度 Z 序与被遮挡面自动补全的透明部件，并零手动点击直接产出 `.psd`、Spine 3.8 / 4.2 直导工程（默认 `3.8.75`，支持 `--spine-version 4.2`）、独立 PNG 部件包、爆炸图 QA 审查表与可选 Godot `.tscn` 分层场景。**

---

## 一、RTX 5060 8 GB 实机性能与默认配置

- **已部署本地 NF4 模型**（`ComfyUI\models\SeeThrough\`，约 `5.30 GB`）：
  - `24yearsold/seethroughv0.0.2_layerdiff3d_nf4`（`3.51 GB`，LayerDiff 3D v3 透明层生成）
  - `24yearsold/seethroughv0.0.1_marigold_nf4`（`1.80 GB`，Marigold 动漫深度估计）
- **显存优化补丁（已内置在 `ComfyUI-See-through\nodes.py`）**：两个 NF4 Loader 加载并缓存标签嵌入后会自动把 UNet 卸载回内存（`0.06 GB` 驻留），彻底避免双 UNet 常驻触发 Windows 共享显存降速。
- **实测基准（RTX 5060 8 GB，`quant=nf4`，`group_offload=false`）**：

| 预设场景 | 推荐参数 | 峰值显存 | 实测耗时 | 适用场景 |
|---|---|---|---|---|
| **标准 Spine 质量（默认）** | `--resolution 1024 --depth-res 720 --steps 30` | `6.2–6.8 GB`（全速 131W） | **~5.5 分钟** | 日常 Q 版小人、游戏角色立绘拆件 |
| **快速试拆 / 选种子** | `--resolution 1024 --depth-res 720 --steps 20` | `6.2–6.8 GB` | **~3.5 分钟** | 快速验证构图与部件识别度 |
| **高分辨率精细立绘** | `--resolution 1280 --depth-res 720 --steps 30 --group-offload` | `~6–7 GB` | **~10–14 分钟** | 细节密集的 2.5D 立绘（须开 `--group-offload` 防 OOM） |

---

## 二、标准执行流程（4 步闭环）

### Step 1：输入体检与环境就绪
1. **检查原图适配度**（用 `read_file` 先看输入图）：
   - 最适合：**全身/半身正面或 3/4 侧面、纯色或透明背景的动漫/Q 版角色**；
   - 已知模型边界（提前如实告知用户）：
     - 超大非标准部件（如巨型龙翼、夸张犄角、大型手持兵器/漂浮特效）有时不在模型固定 24 类标签中，可能会被漏拆或弱化，后续可在原图单独抠出补充；
     - 头发按 `front_hair` + `back_hair` 两块拆，并非 Live2D 级逐缕拆发，但做 **Spine 网格变形 + 骨骼动画** 已非常够用。
2. **确认本地 ComfyUI 在线**：
   - 先运行 `D:\videoout\anime_part_splitter\split.cmd probe` 检查服务、节点与本地模型；
   - 若 ComfyUI 离线，通过 `comfyui-bridge` 调用 `comfyui_start(wait_ready=true, sage_attention=false)` 启动。

### Step 2：运行无头拆部件（后台任务）
因单次推理需 3.5–6 分钟，**务必作为后台任务运行**（`NotificationTimeoutSeconds: 480`），不要阻塞轮询：

```powershell
# 标准 Spine 拆部件（默认产出 .psd + spine/<name>.json + spine/images/ + parts/ + qa_sheet.png）
D:\videoout\anime_part_splitter\split.cmd split `
  --image "D:\path\to\character.png" `
  --out "D:\path\to\output_dir" `
  --name hero_girl `
  --resolution 1024 `
  --depth-res 720 `
  --steps 30 `
  --quant nf4

# 若同时需要导出 Godot 4 分层场景 (.tscn) 或深度 PSD，追加 --godot / --depth-psd
D:\videoout\anime_part_splitter\split.cmd split `
  --image "D:\path\to\character.png" `
  --out "D:\path\to\output_dir" `
  --name hero_girl `
  --godot `
  --depth-psd
```

- 引擎默认在执行**前与后**自动调用 `POST /free` 释放 8 GB 显存；批量连拆多张角色时可加 `--keep-vram`（最后一张去掉）。
- 引擎会自动对分离的对称部位（如互不粘连的左右靴子 `footwear`、左右腿 `legwear`、左右翅膀 `wings`）做连通域自动左右拆分（`-r` / `-l`），与 SeeThrough 内置的眼睛/耳朵/手套左右拆分规则保持一致；若不希望拆分可加 `--no-split-legs`。

### Step 3：视觉验收与零耗时重打包（强制 QA）
执行完成后，智能体**必须**检查：
1. 查看输出 JSON 中的 `qaWarnings` 与 `autoSplitNotes`；
2. 用 `read_file` 打开 **`qa_sheet.png`**（棋盘格爆炸图）与 **`preview_composite.png`** 逐层检查：
   - **常见问题 1（浅色鼻子泛溢）**：动漫极简小点鼻子容易让 `nose` 图层回填泛溢成整张脸并盖在五官上（`qaWarnings` 会自动报出）。此时**无需重跑 GPU**，直接用 `repack` 1 秒内剔除脏图层重打包：
     ```powershell
     D:\videoout\anime_part_splitter\split.cmd repack `
       --info "<manifest.sourceInfoJson>" `
       --out "<output_dir>" `
       --name hero_girl `
       --skip-layers "nose"
     ```
   - **常见问题 2（单层局部轻微瑕疵）**：若某一关键部件（如 `topwear`、`back_hair`）边缘或补全区域有局部瑕疵，可将该部件图直接交给全局技能 `image-qa-repair` 精准局部精修，再替换回 `spine/images/` 或 `.psd`；
   - **常见问题 3（特定大件饰品漏拆）**：如实指出漏掉的部件（如翅膀/角/大武器），并可建议用 `WeVisOne-VL` 语义分割（`image-qa-repair`）单独抠出该部位作为独立图层补入。

### Step 4：交付与 Spine / Godot 接入指引
输出目录标准结构：
```text
<out_dir>/
  <name>.psd                # 标准分层 PSD（Spine 4.2 PSD 导入 / Photoshop / Live2D 通用）
  preview_composite.png     # 透明底重合成预览
  qa_sheet.png              # 爆炸图视觉审查拼图（含 Z 序、图层名、像素尺寸）
  manifest.json             # 全量元数据（坐标、深度、参数、耗时、QA 告警）
  parts/                    # 按 Z-Order 编号的独立 RGBA PNG（01_xxx.png ...）
  spine/
    <name>.json             # Spine 3.8.75（默认，可 --spine-version 4.2）原生 JSON（脚底居中为原点 (0,0)，可直接 Import Data）
    images/*.png            # 对应附件透明 PNG
  godot/                    # （传 --godot 时生成）
    <name>.tscn             # Godot 4 分层 Node2D + Sprite2D 场景
    images/*.png
```

**Spine 3.8 / 4.2 接入与 AI 自动绑骨动效（推荐衔接 `zipzi-spine-animator`）**：
- **方式 A（全自动 AI 建网/绑骨/蒙皮/出动画）**：直接将本输出目录或 `<name>.psd` 交给全局技能 **`zipzi-spine-animator`**（`D:\videoout\zipzi_spine_animator\zipzi-spine.cmd auto-rig`），由 Zipzi 0.8 自动生成单边界自适应网格、人体骨骼、高斯弧长权重与 `idle`/`walk` 循环动画，并导出经本地 `SpinePro 3.8.75` 验证的 `.spine` 工程；
- **方式 B（纯手工直接导入 Spine 3.8）**：在 Spine 3.8 中点击菜单 **`导入数据 (Import Data)`** → 选择 `spine/<name>.json`（默认已是 `3.8.75` 格式）→ 自动按精确像素坐标、脚底 `(0,0)` 原点与前后顺序生成全部插槽并加载 `images/`；
- **方式 C（需先在 PS/CSP 微调图层）**：打开 `<name>.psd` 调整部件后再导入 Zipzi 或 Spine。

---

## 三、与其他本地技能的联动闭环

- **角色立绘生成 → 精修 → 拆部件全链路**：
  1. 用 `game-asset-forge` 或本地 **MOSS-Image** 生成角色立绘；
  2. 若手/眼/细节有小崩坏，先用 **`image-qa-repair`** 无痕精修；
  3. 用本技能 **`anime-part-splitter`** 一键拆成 Spine 4.2 工程与 `.psd`；
  4. 任务全部完成后若不再需要本地 ComfyUI，调用 `comfyui_stop()` 释放显存。
- **ComfyUI 网页端可视化工作流**：`ComfyUI\user\default\workflows\▶▷SeeThrough-动漫角色拆部件流(NF4-8G显存).json`（已预配 RTX 5060 8 GB NF4 参数，可在网页端直接拖图微调）。
