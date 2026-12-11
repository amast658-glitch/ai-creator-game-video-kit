# godot_asset_forge — 本地 ComfyUI 游戏素材生成 + Godot 导出

把本机 ComfyUI 的生图能力与「游戏素材大师」插件组合起来，专门为 **Godot 项目**生产游戏素材：
道具图标、角色立绘、场景背景、地块材质、UI、特效、8 方向精灵、地图、音乐与音效。
静态图片全部在**本机**生成（免费），只有「游戏素材大师」的云生图/音乐/音效模块才会计费。

- 项目目录：`D:\videoout\godot_asset_forge`
- **默认生图后端（千问）**：`D:\videoout\ComfyUI-Image`（ComfyUI 0.37.1，端口 8190）——
  Qwen-Image 2.1 int8 + Qwen3-VL 8B + Qwen-Image 2.1 VAE，8 步加速 LoRA
- **备用生图后端（Krea2）**：`D:\videoout\ComfyUI_windows_portable-G313`（0.31.0，端口 8188）——
  Krea2 Turbo + Qwen3-VL 4B，四视图与 SeedVR2 工作流也在这里
- 两个实例共用同一套模型目录（`ComfyUI-Image/extra_model_paths.yaml` 指向 G313 的 `models`）
- 复用 `D:\videoout\video_agent` 里已验证的 ComfyUI HTTP 客户端与 UI→API 工作流转换器
- 插件入口：`game_material` 工具（游戏素材大师），生图后端已接到 Qwen（8190）

---

## 1. 快速开始

```bat
cd /d D:\videoout\godot_asset_forge
forge.bat probe
forge.bat discover
forge.bat gen --prompt "一瓶圆形红色治疗药水，软木塞，玻璃高光" --type icon --style handpainted --name potion_health --pack dungeon_crawler
forge.bat gen --prompt "红色治疗药水" --type icon --style pixel --pixel 32 --palette 16 --scale 4 --pack pixel_dungeon
forge.bat pack --spec tasks\example_pack.json --godot-project "D:\path\to\godot_project"
```

单张 768px 图约 **10–20 秒**（Qwen-Image 2.1，8 步；首次加载会多花十几秒），
Krea2 备用后端约 15–40 秒；`pack` 串行生成，整包按张数累计。
在 DSH 中请用**后台任务**执行并轮询输出。

`--backend qwen`（默认，端口 8190）或 `--backend krea`（端口 8188）可随时切换；
切到另一个后端前会自动对旧后端 `POST /free`，避免 8GB 显存叠加。

## 2. 命令

| 命令 | 作用 |
|---|---|
| `forge.bat probe` | 显示当前后端、Qwen/Krea 可达性、模型、Godot 项目检测 |
| `forge.bat discover` | 扫描当前后端的已安装工作流，写 `out\workflow_index.json` |
| `forge.bat gen ...` | 生成单张素材（可像素化、抠像、导出 Godot） |
| `forge.bat pack --spec X.json` | 按 pack 规格批量生成并导出 |
| `forge.bat edit --image REF --prompt "..."` | 千问 2.1 参考图编辑：改色、换装、换风格、改画幅 |
| `forge.bat variation --image REF --variants 红,蓝 ...` | 同一参考图批量生成多个变体，不用重新抽卡 |
| `forge.bat post --image A --out B` | 只做本地后处理（抠像/像素化），不占 GPU |
| `forge.bat turnaround --image 角色图` | 用 G313 上的 Krea2 四视图工作流出角色设定图 |
| `forge.bat upscale --image A --resolution 1536` | 用 G313 上的 SeedVR2 工作流放大 |
| `forge.bat gm-workflow` | 生成「游戏素材大师」当前后端的 ComfyUI 工作流与 saveConfig 负载 |

全局参数：`--backend qwen|krea`（默认读 `config.json:image_backend`，当前为 `qwen`）。

`gen` 常用参数：

```
--type icon|item|character|portrait|background|tile|ui|vfx|concept
--style handpainted|pixel|anime|dark|chibi|flat|stylized3d
--size 768x1024        生成尺寸
--out-size 512x512     导出前缩放到的画布尺寸（可选）
--background auto|green|magenta|white|black|none
--pixel 64 --palette 24 --scale 4   像素化：64 逻辑像素、24 色、放大 4 倍导出
--name potion_health --pack dungeon_crawler
--godot-project D:\game     写入 Godot 项目（不写则落在 out\<pack>\）
```

### 参考图编辑与变体（千问 2.1）

```bat
forge.bat edit --image out\qwen_demo\potion_qwen.png --prompt "保持构图与光影，把药水改成深蓝色并加入蓝色符文" --background green --name potion_blue --pack qwen_edits
forge.bat variation --image out\qwen_demo\potion_qwen.png --prompt-template "保持瓶子造型，把药水改成{variant}色" --variants 红,蓝,紫 --background green --name potion --pack qwen_variants
forge.bat edit --image out\qwen_edit\potion_blue.png --prompt "保持药水瓶，扩展为宽幅横幅，左右补全背景" --reframe 1280x720 --background green --name potion_wide
```

- 编辑走 `LoadImage → ImageScaleToTotalPixels → TextEncodeQwenImage21(images.image_1) → KSampler(latent=reference latent)`，默认 1MP、8 步；换装/改色时提示词要明确“保持脸部、发型、姿态、背景不变”。
- 参考图优先用**原始绿幕图**（`out\_raw\<pack>\<id>.png`）；已抠像的透明 PNG 被 ComfyUI 读入时可能合成白底，导致边缘出现白边。只能用透明图时，把编辑提示词写成换成品红/白背景，并用对应的 `--background` 抠像。
- `--reframe WxH` 用目标尺寸空 latent 重构图，可做改画幅/扩图式扩展，但不是带蒙版的像素级 outpainting。
- 绿色主体 + 绿色背景会互相干扰：把背景改成品红（提示词里写“纯品红背景”，命令加 `--background magenta`），或先换透明背景再编辑。
- 编辑结果默认不抠像（`--background none`）；需要透明图标时显式传 `--background green`（或品红/白）。
- pack 规格里也可以直接写 `"edit_from": "参考图路径"` 和可选 `"edit_size": [1280,720]`，批量做换皮/变体。

---

## 3. Pack 规格

`tasks\example_pack.json` 是完整示例。字段：

| 字段 | 说明 |
|---|---|
| `pack` | 包名，同时是 Godot 资产目录名 |
| `style` | 默认风格预设 |
| `style_bible` | 整套美术基准，追加到每张提示词 |
| `palette` | 配色倾向文字（如「暗红、锈金、冷灰蓝」），用于提示词 |
| `seed` | 基础种子；第 i 张用 `seed + i` |
| `assets[].id` | 素材 id（snake_case），文件名与 manifest 键 |
| `assets[].type` | 见上表；决定构图模板、默认尺寸与轴心 |
| `assets[].prompt` | 主体描述（中文，Krea2 用 Qwen3-VL 编码） |
| `assets[].size/out_size` | 生成 / 导出尺寸 |
| `assets[].background` | 覆盖默认背景（图标默认绿幕，背景图 none） |
| `assets[].pixel_size/palette/pixel_scale` | 像素化参数 |
| `assets[].edit_from` | 参考图路径：走千问编辑而不是文生图 |
| `assets[].edit_size` | 编辑时的目标画布（改画幅），如 `[1280, 720]` |
| `assets[].tile` | 平铺尺寸标记，写入 manifest |
| `assets[].tags/notes/seed/steps` | 元数据与单张覆盖 |

`--only id` 可只重跑指定素材；已存在的结果默认跳过，`--force` 强制重跑。
失败只影响该张，不会清空整包。

---

## 4. 生图链路与提示词

- **Qwen-Image 2.1（默认）**：`UNETLoader(qwen_image_2.1_int8_convrot)` → 8 步 LoRA →
  `CLIPLoader(qwen3vl_8b_int8_convrot, type=qwen_image)` → `TextEncodeQwenImage21`
  （prompt / negative_prompt / resolution / images）→ `EmptyLatentImage` →
  `KSampler(euler/simple, 8 步, cfg 1)` → `VAEDecode(qwen_image_2.1_vae_bf16)` → `SaveImage`。
- **Krea2（备用）**：`UNETLoader(krea2_turbo_fp8_scaled)` → `CLIPLoader(qwen3vl_4b, type=krea2)`
  → 正/负 `CLIPTextEncode` → `EmptyLatentImage` → `KSampler` → `VAEDecode(qwen_image_vae)`。
- 提示词模板把 **主体 + 类型构图 + 风格 + 背景 + 美术基准 + 配色** 拼接；负向默认排除文字/水印/多主体/畸形。
- 中文提示词直接可用（两个后端都用 Qwen 系文本编码器）。
- 透明背景：生成时要求纯绿幕，再用 HSV 色度抠像 + 边界连通洪泛 + 去绿边；绿色主体（史莱姆、绿衣服）会自动改用
  品红背景，避免把主体抠掉。
- 像素风：先按逻辑像素尺寸降采样，按调色板量化，再最近邻放大；比直接让模型画像素更干净。

---

## 5. Godot 导出

有 `project.godot` 时写入：

```
assets/generated/<pack>/
  <id>.png
  manifest.json      # id/type/size/pivot/tags/prompt/seed/logical_size/tile
  README.md
```

- `manifest.json` 是唯一数据源：轴心、尺寸、逻辑像素、平铺尺寸、种子都在里面；
  角色默认 `pivot=(0.5,1.0)`（脚底），图标/道具 `(0.5,0.5)`。
- 逐帧动画不在 forge 生成：用「游戏素材大师」的 `sequence` / `rig` 模块产出帧序列，
  再导入 Godot 建 `SpriteFrames`（Godot Creator 模式有对应技能）。
- 像素包会把项目设置 `rendering/textures/canvas_textures/default_texture_filter`
  设为 `0`（Nearest），修改前备份 `project.godot.forge.bak`。
- 没有 Godot 项目时输出到 `out\<pack>\assets\generated\<pack>\`，可整目录拷入项目。
- Godot 重新导入后再在编辑器里挂场景；本工具不生成 `.tscn`，也不覆盖已有素材。

---

## 6. 与「游戏素材大师」的整合

### 6.1 把插件的生图后端接到本地 ComfyUI

当前已接到 **Qwen 后端**（`http://127.0.0.1:8190`，Qwen-Image 2.1）。切换/重生成：

```bat
forge.bat gm-workflow                  :: 默认 qwen
forge.bat --backend krea gm-workflow   :: 切回 Krea2（8188）
```

生成 `out\game_material_qwen_workflow.json`（或 `game_material_comfy_workflow.json`）与
`out\game_material_save_config.json`，工作流带占位符
`{{prompt}} {{negative_prompt}} {{width}} {{height}} {{seed}}`（插件按 JSON 树替换，数值保持 int）。
然后由 Agent 调用：

```
game_material({action:"call", method:"saveConfig", payload:<save_config.json>})
game_material({action:"call", method:"testCustomImage"})
```

这会把插件级 `imageProvider` 切成 `custom` + `comfyui`，八方向图/图片生成/骨骼动画的逐方向生图
都走本机（免费）。工作流只支持文生图，不消费参考图；要参考图请用插件的转圈视频模式或本地视频。

> Qwen 后端必须先启动（forge 会自动拉起，约 1–2 分钟）。插件单独跑任务前可先
> `forge.bat probe` 确保 8190 在线；否则插件会报连接失败。

### 6.2 模块分工

| 需求 | 工具 | 流程 |
|---|---|---|
| 8 方向行走图 | `game_material` sprite | `intake` → `createProject` → `runTurnVideo`/`runImages` → `wait` → `review` → `approve` → `compose` → `exportImages` |
| 俯视/45° 地图 | `game_material` map/iso | `intake` → 建项目 → 导入地块 → 绘制 → `mapRender`/`isoRender` 检查 → 导出 |
| 音乐 | `game_material` music | `intake` → `createMusicJob` → `runMusicGeneration`（计费）→ `wait` → `renderMusicEdit` → `exportMusic` |
| 音效 | `game_material` sfx | `intake` → `createSfxJob` → `runSfxGeneration`（计费）→ `wait` → `exportSfx` |
| 静态图片/地块材质 | **forge** | `gen` / `pack` → `manifest.json` |

插件模块的固定规则（先 `guide`、每步 `wait`、manual 模式贴 `openUrl` 等）以插件手册为准；
任何计费步骤必须先得到用户确认。

---

## 7. 已确认的能力缺口（本机实测）

- **Qwen-Image 2.1**：只在 `D:\videoout\ComfyUI-Image`（0.37.1）可用；G313 的 0.31.0 缺
  `TextEncodeQwenImage21` / `QwenImage21Cache`，且无法识别 2.1 的 UNET。两套实例共用 G313 的模型目录。
- 已安装工作流引用的其他模型仍缺：Qwen-2512 / Z-image / ERNIE / Flux2 / XL 都没有 checkpoint；
  Krea2 主工作流引用 `v15Turbo`（本机是 `v30Turbo` / `krea2_turbo`）与缺失风格 LoRA。
- 因此 forge 只使用两套**已验证的最小图**：Qwen-Image 2.1（默认，10–20 秒/768px）与 Krea2 Turbo
  （备用）；已安装工作流的分类与缺口仍写进 `workflow_index.json`。
- SeedVR2（3B fp8 + VAE）与四视图工作流（Krea2 + QuadView LoRA）在 G313 上验证可用；
  Qwen 的多图编辑工作流（`Qwen image 2.1 多合一图像编辑`）尚未端到端验证。
- 没有安装 Godot，也没有 `project.godot` 实际项目；Godot 导出用 `test_project/` 假项目验证了路径、
  `manifest.json` 与 `project.godot` 的 Nearest 设置写入。

---

## 8. 目录结构

```
D:\videoout\godot_asset_forge\
  forge\
    config.py       配置
    comfy.py        复用 video_agent 的客户端/环境
    workflows.py    模型发现、内置 Krea2 图、工作流转换、四视图/SeedVR2、插件工作流
    prompts.py      类型/风格/背景提示词模板
    post.py         色度抠像、裁剪、像素化、量化、拼图
    godot.py        project.godot 检测、导出、SpriteFrames、manifest
    assets.py       pack 编排
    cli.py          命令行
  skills\game-asset-forge\SKILL.md   DSH 技能（项目内为源文件）
  tools\install_skill.ps1            同步技能到全局与 Godot 项目
  tasks\example_pack.json           批量示例
  tasks\example_edits.json          编辑/变体示例
  tests\test_forge.py               离线单测
  test_project\     假 Godot 项目（导出测试）
  out\              生成物、工作流索引、插件工作流、qwen_server.log
  run.py / forge.bat
  README.md
```

技能安装：源文件在 `D:\videoout\godot_asset_forge\skills\game-asset-forge`。
为了让「设置 → 技能与命令」能列出它，并让 Godot 项目自带技能，已复制到：

| 作用域 | 路径 |
|---|---|
| 用户（全局） | `%USERPROFILE%\.dsh\skills\game-asset-forge` |
| E:\godot 工作区 | `E:\godot\.dsh\skills\game-asset-forge` |
| cat 项目 | `E:\godot\project\cat\.dsh\skills\game-asset-forge` |
| godot-ai-starter 项目 | `E:\godot\godot-ai-starter\.dsh\skills\game-asset-forge` |

注意：管理器/技能提供者只把**真实目录**当技能，目录联接（junction）不会出现在「技能与命令」列表里，
所以这里用复制而不是联接。改完源文件后同步一次：

```powershell
powershell -ExecutionPolicy Bypass -File D:\videoout\godot_asset_forge\tools\install_skill.ps1
```

然后在 DSH「设置 → 技能与命令」点右上角刷新，全局即可看到 `game-asset-forge`；
把会话工作区切到 `E:\godot\project\cat` 后，项目标签页也会看到它。

新建会话时把工作目录选到 `E:\godot\project\cat`（或 `E:\godot\godot-ai-starter`），
直接说「给 cat 项目生成一套地牢素材：药水、宝箱、石墙、UI 按钮」即可；技能会按描述加载
`game-asset-forge`。如果新会话不在项目目录，也可以说「用 game-asset-forge 给
`E:\godot\project\cat` 生成素材」，或显式传 `--godot-project E:\godot\project\cat`。

## 9. 故障排查

- **找不到 ComfyUI**：设 `COMFYUI_ROOT` 或写 `config.json:comfy_root`；服务未启动会自动拉起。
- **模型下标越界/找不到**：`forge.bat discover` 看 `workflow_index.json`，确认模型是否在
  `UNETLoader/CLIPLoader/VAELoader` 的 `/object_info` 选项里。
- **抠像残留**：把 `config.json:key_tolerance` 调大（如 70）或换背景色（品红/白），
  用 `forge.bat post` 本地重试，不用重生成。
- **像素风太糊**：降低 `--pixel`（如 32）或提高 `--palette`（如 32），导出用最近邻。
- **插件生图失败**：`testCustomImage` 会报节点/模型错误；确认 ComfyUI 在线、工作流里的模型名与
  本机 `/object_info` 一致；工作流只支持文生图。

---

## 10. 实测记录（本机，2026-11-06）

| 项目 | 命令 / 调用 | 结果 |
|---|---|---|
| 环境自检 | `forge.bat probe` | 默认 Qwen-Image 2.1；Krea2/8188 同时在线 |
| 单图（Qwen） | `forge.bat gen --prompt "红色治疗药水" --type icon` | 768²，12.1 s；抠像透明；写入 `test_project` |
| 像素（Qwen） | `forge.bat gen ... --style pixel --pixel 32 --palette 16 --scale 4` | 32 逻辑像素 → 128² 导出，绿色主体自动换品红背景 |
| 批量（Qwen） | `forge.bat pack --spec tasks\example_pack.json --only wall_stone --only ui_button` | 2 张 512²，18.7 s；石墙可平铺、UI 按钮透明 |
| 单图（Krea2，对照） | `forge.bat --backend krea gen ...` | 768²，12–24 s，画风偏厚涂 |
| 图标/地块/UI 批量（Krea） | `forge.bat pack --spec tasks\example_pack.json --only ...` | 3 张：potion 485²、wall 512²、ui 512² |
| 角色设定图 | `forge.bat turnaround --image 案例图1.jpg` | 1536×1024，脸/正/侧/背四视图，约 90 s |
| 放大 | `forge.bat upscale --image ... --resolution 512` | SeedVR2 512²，约 30 s |
| 插件生图后端 | `saveConfig`（Qwen/8190）+ `testCustomImage` | `ok: true`，689 KB PNG，Qwen-Image 2.1 |
| 插件图片任务 | `createImageJob` → `saveImageJob` → `runImageJob` | 768²，10.6 s，产物在插件 `image-jobs\<id>\out\img-00.png` |
| 参考图改色（edit） | `forge.bat edit --image potion_qwen.png --prompt "改成深蓝+蓝色符文"` | 1024²，26–28 s；抠像后 711×1009 透明 |
| 换装（edit） | `forge.bat edit --image 案例图1.jpg --prompt "换成白衬衫黑长裤"` | 768×1344，28 s；脸部/姿态/办公室背景保持 |
| 改画幅（reframe） | `forge.bat edit ... --reframe 1280x720` | 1280×720，28 s；药水保留、左右补全绿幕 |
| 变体（variation） | `forge.bat variation --variants 红,绿` | 2 张约 50 s，同一瓶型、不同液体颜色 |
| Godot 导出 | `test_project`（假项目） | `assets/generated/<pack>/`、`manifest.json`、`project.godot` 写入 Nearest 并留 `project.godot.forge.bak` |
| 离线单测 | `tests\test_forge.py` | 13 项通过（提示词/抠像/像素化/导出/Qwen 文生图与编辑图/规格校验） |

### 回退/切换插件生图后端

- 切回 Krea2：`forge.bat --backend krea gm-workflow`，再 `saveConfig` 该 `save_config.json`
  （`customBaseUrl=http://127.0.0.1:8188`）。
- 切回火山方舟：`game_material({action:"call", method:"saveConfig", payload:{"imageProvider":"ark"}})`，
  或在设置页改回。本地工作流与项目文件都不受影响。

### 已知限制

- 生成式模型不保证地块严格无缝，导入地图编辑器后要用 `mapRender` / `isoRender` 检查接缝；
- 像素风是“降采样 + 量化”得到的，不是原生像素模型；需要更强的像素感可把 `--pixel` 调到 24–32；
- 角色四视图是**参考图转设定图**，不会自动切成 8 方向行走帧；行走图仍走 `game_material` sprite；
- 本机没有 Godot，`test_project` 仅验证了文件布局与项目设置写入，未做真实编辑器导入。
