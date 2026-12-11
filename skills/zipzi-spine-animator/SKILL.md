---
name: zipzi-spine-animator
description: >-
  AI-driven 2D Spine modeling, adaptive single-boundary meshing, skeletal rigging,
  smooth Gaussian arc-length skinning, looping Bezier animation authoring, GPU visual QA,
  and lossless Spine 3.8.75 export/verification powered by Zipzi 0.8 alpha (both headless
  zipzi-native and live connected Zipzi Desktop Editor) + local SpinePro 3.8.75 CLI.
  Seamlessly pairs with `anime-part-splitter` (PSD/layers -> full Spine 3.8 character)
  and also edits or adds new animations to existing Spine 3.8 projects. Use whenever the
  user wants to rig a split character into Spine, generate or refine Spine 3.8 animations
  (idle, walk, run, attack, jump, blink, hair/cloth secondary motion), inspect/fix mesh
  weights, or collaborate live in Zipzi Editor and export to Spine 3.8.
---

# AI Spine 3.8 建模与动画技能 (`zipzi-spine-animator`)

本技能为**全局技能**（跨工作区生效），将开源 AI 协同 2D 建模编辑器 **Zipzi 0.8 alpha**（`zipzi==0.8.0a2` + `zipzi-native` + 便携桌面端）与 **`anime-part-splitter` 自动拆图工作流** 及本地 **`SpinePro 3.8.75`** 完整打通。

核心闭环：**单张立绘 → `anime-part-splitter` 拆分层 PSD → Zipzi 0.8 单边界自适应网格 + 骨骼/插槽 + 高斯弧长渐变权重 + 贝塞尔循环动画 → GPU 离屏视觉自检迭代 → Spine 4.3→3.8.75 无损降级转换 → 本地 `Spine.com 3.8.75` 自动导入校验并产出 `.spine` 工程 + 3.8 `.json`/`.atlas`/散图 `images/` + 预览动图。**

---

## 一、本地部署路径与双运行模式

| 组件 | 路径 | 说明 |
|---|---|---|
| **统一 CLI 入口** | `D:\videoout\zipzi_spine_animator\zipzi-spine.cmd` | 自动加载隔离的 Python 3.14 `site-packages`（含 `zipzi`、`zipzi-native`、`Pillow`、`NumPy`），无跨盘 venv 冲突 |
| **便携版 Zipzi 桌面端** | `D:\videoout\zipzi_spine_animator\editor\app\zipzi-editor.exe` | Zipzi Editor `v0.8.0-alpha.2`（Windows x86-64），可直接打开 `.zipzi` 工程与 AI 实时联调、共享撤销历史 |
| **本地 Spine 3.8 CLI** | `E:\BaiduNetdiskDownload\SpinePro3.8\SpinePro3.8\Spine.com` | 自动将降级后的 3.8 JSON 导入生成原生 `.spine` 工程、核验骨骼/插槽/约束/动画并打包 3.8 图集 |
| **核心 Python 模块** | `D:\videoout\zipzi_spine_animator\` | `runtime_bridge.py`、`rig_presets.py`、`qa_renderer.py`、`spine38_converter.py`、`cli.py` |

### 双运行模式切换
- **`--mode local`（默认，全自动无头模式）**：通过 `zipzi.local()` 进程内执行，无需打开 GUI 即可完成建网、绑骨、蒙皮、K 帧、GPU 离屏渲染自检与导出，且自动落盘 `.zipzi` 随时可双击精修。
- **`--mode connect`（桌面编辑器实时联调模式）**：先运行 `zipzi-spine.cmd open-editor <file.zipzi>` 打开 Zipzi 0.8 桌面端，再带 `--mode connect` 调用脚本；AI 的每次修改以事务 `Draft` 实时同步到编辑器视口，用户可随时 `Ctrl+Z` 共享撤销。

---

## 二、标准执行流程

### Step 0：环境自检（首次或排错时）
```powershell
& "D:\videoout\zipzi_spine_animator\zipzi-spine.cmd" probe
```
确认 `localNativeOk: true`、`gpuObservation: true`、`meshGenerate: true`、`spine38Cli` 均就绪。

---

### 场景 A：衔接 `anime-part-splitter` 从零自动建网、绑骨、蒙皮、出动画
输入可以是 **`anime-part-splitter` 输出目录**（自动读取 `manifest.json` 里的 `.psd` 与角色名）或任意分层 `.psd`：

```powershell
& "D:\videoout\zipzi_spine_animator\zipzi-spine.cmd" auto-rig `
  --input "D:\path\to\splitter_output_dir" `
  --out "D:\path\to\rig_output_dir" `
  --name hero_girl `
  --animations "idle,walk" `
  --qa-frames 8
```

该命令一次性自动完成：
1. **Part 容器归集**：自动建顶层 `Part` 并将全部 PSD 图层归入（规避 Zipzi PSD 导入默认无 Part 的限制）。
2. **单边界安全自适应建网**：对头发、衣物、四肢、裙摆调用 Zipzi `generate_mesh`（`graded_poisson` / `simple_triangles`），并运行拓扑单边界校验；遇到多孤岛图层（如左右未拆开的 `legwear`/`footwear`）自动降级为单外框细分网格，**确保 Spine 导出绝不报 `SPINE_MESH_MULTIPLE_BOUNDARIES`**。
3. **语义化人体骨架**：按真实图层包围盒自动生成 `root → hip → torso → chest → neck → head`、多段发链（`back_hair_1..3`、`front_hair_1..2`）、五官骨（`eye_l/r`、`brow_l/r`、`ear_l/r`、`mouth`）、双臂链、双腿链与裙摆链。
4. **高斯弧长渐变蒙皮**：沿骨骼链弧长 `[0, 1]` 计算平滑高斯权重，头发/衣摆/四肢弯曲柔顺无硬折痕；自动建立完整 Spine 插槽（严格保持原 Z 序）与 `default` 皮肤。
5. **循环贝塞尔动画**：内置 `idle`（4s 呼吸 + 头部微摆 + 发链/裙摆相位延迟拖尾 + 自然眨眼）与 `walk`（1s 正面友好步态循环），严格首尾对齐 `t=0 == t=duration`。
6. **GPU 视觉 QA + Spine 3.8.75 交付**：输出 `qa/qa_rig.png`、`qa/qa_weights.png`、`qa/qa_<clip>_sheet.png`、`qa/qa_<clip>.gif`，以及经本地 `Spine.com 3.8.75` 实测校验通过的 `spine38/<name>.spine` + `<name>.json` + `<name>.atlas` + `<name>.png` + 散图 `images/`！

---

### 场景 B：导入已有 Spine 3.8 工程，视觉自检 + 新增/精修动画 + 导回 3.8
适用于已有手绑骨骼/IK/权重的 Spine 3.8 项目（自动处理 `.atlas.txt` 别名与未标注 `pma` 的直通 Alpha 纹理）：

```powershell
# 1. 先体检原工程骨骼、插槽、动画并出三视图 QA
& "D:\videoout\zipzi_spine_animator\zipzi-spine.cmd" inspect `
  --input "D:\path\to\existing_spine38\char.json" `
  --out "D:\path\to\inspect_out"

# 2. 在保留原工程全部骨骼/IK/权重与原有动画的前提下，新增 AI 循环动画并导回 Spine 3.8
& "D:\videoout\zipzi_spine_animator\zipzi-spine.cmd" animate-rig `
  --input "D:\path\to\existing_spine38\char.json" `
  --out "D:\path\to\new_out" `
  --name char_v2 `
  --clip-name ai_idle `
  --preset idle `
  --duration 2.4
```

---

### Step 3：强制视觉自检与 AI 迭代精修闭环（视频核心工作流）
每次生成或修改完骨骼/权重/动画后，智能体**必须**用 `read_file` 亲自审阅渲染产物，绝不能只看退出码：
1. 查看 **`qa/qa_rig.png`**（三联图：Rest Pose / 骨骼与关节标签 / 网格线框）：检查骨骼枢轴是否对准关节、头/肩/胯/脚底位置是否合理、网格是否包住柔边。
2. 查看 **`qa/qa_weights.png`**（蒙皮权重热力图拼图）：检查头发、衣摆、手臂是否呈平滑渐变、有无权重断层或跨图层穿帮。
3. 查看 **`qa/qa_<clip>_sheet.png`**（8 帧动作分解表）：检查循环首尾是否一致、眨眼/摆动节奏是否自然、未拆开的裤/靴是否有拉伸穿帮。

#### 当需要定制动作（如攻击、跳跃、挥手、待机微调、重刷后发权重）时
智能体可直接编写一次性 Python 脚本（放入本次对话 scratch 目录或项目临时脚本），复用 `D:\videoout\zipzi_spine_animator\` 里的成熟模块，**不要从零手写底层协议**：

```python
import sys
from pathlib import Path
sys.path.insert(0, r"D:\videoout\zipzi_spine_animator")
sys.path.insert(0, r"D:\videoout\zipzi_spine_animator\site-packages")

from zipzi import values as v
from runtime_bridge import (
    open_zipzi_runtime, attach_or_create_session,
    list_all_bones, list_all_meshes, compute_bone_worlds,
    world_delta_to_bone_translate, make_scalar_track,
    make_wave_keyframes, build_skeletal_motion_clip,
)
from rig_presets import build_chain_skinning, build_spatial_multi_bone_skinning
from qa_renderer import render_rig_qa_sheet, render_weights_qa_sheet, render_clip_qa
from spine38_converter import convert_zipzi_export_to_spine38

# 支持 mode="local" 打开 .zipzi，或 mode="connect" 直连正在运行的 Zipzi 桌面端！
with open_zipzi_runtime("local") as rt:
    session = attach_or_create_session(rt, mode="local", project_path=Path(r"D:\...\hero.zipzi"))
    bones = list_all_bones(session)
    worlds = compute_bone_worlds(bones)
    by_name = {b.bone.name: b.bone for b in bones}

    # 用 world_delta_to_bone_translate 将世界位移换算到父骨局部坐标，彻底杜绝 90° 竖骨横移 Bug！
    dx, dy = world_delta_to_bone_translate(by_name["chest"].id, 0.0, 6.0, worlds)
    ...
    # 写入完整 SkeletalMotion（带原生 spine_bezier 曲线）
    clip = build_skeletal_motion_clip("attack", 0.8, tracks, fps=30.0, looping=False)
    with session.draft("Author custom attack clip") as draft:
        draft.apply(v.CommandCreateMotion(value=clip))
    # 立刻渲染 QA 审片 -> 满意后导出 Spine 3.8！
    render_clip_qa(session, "attack", Path(r"D:\...\qa"), prefix="qa_attack")
```

精修满意后，一行命令导出校验过的 Spine 3.8 成品包（也支持 `--mode connect` 直接从桌面端当前文档导出）：
```powershell
& "D:\videoout\zipzi_spine_animator\zipzi-spine.cmd" export-38 `
  --input "D:\path\to\hero.zipzi" `
  --out "D:\path\to\final_spine38" `
  --name hero
```

---

## 三、已踩坑规避清单（必读红线）

1. **永远通过 `spine38_converter.py` / `export-38` 交付 Spine 3.8**：Zipzi 0.8 原生只导出 Spine 4.3/4.2 JSON（含统一 `constraints`、拆分 `translatex`/`translatey`、绝对坐标贝塞尔与 `attachments.*.deform`）；`spine38_converter.py` 会将其无损降级为 Spine 3.8.75 格式（`ik`/`transform`/`path`、合并 `translate`/`scale`/`shear`、归一化 `curve/c2/c3/c4`、顶层 `deform` 与 3.8 图集）并用 `Spine.com -r` 实测校验。
2. **禁止在骨骼轨道上做增量贝塞尔修改**：Zipzi 0.8 对骨骼 `ScalarTrack` 增量 `MotionCurveEditInterpolation` 会报 `UNSUPPORTED_BONE_INTERPOLATION`；一律用 `build_skeletal_motion_clip` + `CommandCreateMotion` / `CommandPutMotion` 整包提交 `spine_bezier`。
3. **禁止大分页直拉 Mesh**：密集网格直接 `QueryCollection(MESH, limit=64)` 会触发 `RESOURCE_LIMIT`；务必使用 `runtime_bridge.list_all_meshes()`（默认小分页并自动退避）。
4. **世界位移必须做父骨局部投影**：Spine 竖直骨骼 `rotation ≈ 90°` 时局部 `X` 指向上方而非右侧；所有上下呼吸/跳跃位移必须经 `world_delta_to_bone_translate()` 换算。
5. **多孤岛图层单边界保护**：若图层含两个分离部件（如未拆开的左右鞋/左右腿/左右发饰），切勿强行用带多连通边界的网格导出 Spine；使用 `rig_presets.adaptive_remesh_safe()` 或在 `anime-part-splitter` 阶段拆分为 `-l` / `-r` 独立图层。
6. **切勿直接覆盖用户原始测试目录**：测试或实验前务必复制到独立工作目录，再运行 `auto-rig` / `animate-rig`。

---

## 四、标准输出目录结构

```text
<out_dir>/
  <name>.zipzi                  # Zipzi 0.8 原生工程（可用 zipzi-spine.cmd open-editor 打开继续编辑）
  pipeline_summary.json         # 全流程摘要与校验结果
  qa/
    qa_rig.png                  # Rest Pose + 骨骼标签 + 网格拓扑三联 QA 图
    qa_weights.png              # 关键变形部件权重热力图拼图
    qa_<clip>_sheet.png         # 动画 8 帧分解审查表（含时间码）
    qa_<clip>.gif               # 无缝循环预览动图
  spine38/                      # 最终 Spine 3.8.75 成品交付包（已过 Spine.com 校验）
    <name>.spine                # 官方 SpinePro 3.8.75 可直接双击打开的原生工程！
    <name>.json                 # Spine 3.8.75 骨架与动画 JSON（Godot/Unity 3.8 Runtime 通用）
    <name>.atlas                # 官方 Spine 3.8 打包图集描述
    <name>.png                  # 打包纹理页
    images/*.png                # 清晰命名的散图部件（供 Spine 3.8 编辑器无红框编辑）
    conversion_report.json      # 降级转换与 Spine.com 校验日志
```
