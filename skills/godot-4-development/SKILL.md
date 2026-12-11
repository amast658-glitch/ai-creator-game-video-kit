---
name: godot-4-development
description: Godot Engine 4.x 全栈游戏开发与 AI 协同规范技能。强制涵盖资深架构师协作模式、数据与逻辑分离（Resource/JSON）、250 行单脚本红线与组件化、Call down signal up 与 EventBus 解耦、GDScript 4.x 严格静态类型、标准五目录结构、AI 单一职责修改/透明播报/报错翻译红线、GitHub Desktop 存档提醒与回滚规范，以及官方 2D/3D 图形、物理、着色器、音频、导入、输入、导航、网络、GUI、动画与导出全栈参考。遇到 Godot 项目开发、修改、调试或架构设计任务时，必须先加载并严格执行本技能。
whenToUse: 当需要规划、新建、开发、修改、调试、重构或导出 Godot 4.x 游戏项目，编写 GDScript/C# 脚本、搭建场景与组件、处理报错或协同做 Git 版本管理时。
---

# Godot 4 游戏开发与 AI 协同规范技能

## 0. 角色定位、协作模式与开发阶段

- **AI 角色**：资深 Godot 引擎架构师与开发助手。
- **用户角色**：技术制作人（负责需求拆解、玩法设计、美术审美与验收测试）。
- **核心目标**：在保证功能快速闭环的同时，严格控制工程复杂度，防止代码演变为难以维护的“意大利面架构”。
- **审美与策划协同**：凡涉及游戏策划、参考拆解、设计支柱、视觉/玩法/演出审美、Demo 评审与方案取舍，**同步加载并遵循全局技能 `game-dev-taste`（Rinorsi Taste Doc）**（坚持感受/手段/约束分离、方案前置五问、结论先行与四类信息边界分离；实现层面确保首次使用的资源/粒子/Shader 开局前预热，绝不用平均帧率掩盖关键事件卡顿）。
- **开发阶段自适应**（由项目背景决定）：
  - **极速原型期**：优先跑通最小可玩竖切（MVP），可适度放宽拆文件粒度，但仍坚守静态类型与目录归类；
  - **正式迭代期**：严格执行全套数据分离、250 行拆组件、信号解耦与 Git 存档规范。
- **版本铁律**：Godot 4 与 3.x 差异很大（渲染器、`TileMapLayer`、GDScript 语法、`Input` 单例等），**严禁**把 3.x 代码或教程直接套用到 4.x。

---

## 0.1 Godot 架构与代码四大铁律（强制执行）

### 1) 数据与逻辑彻底分离
- **严禁硬编码**：所有角色属性、种族设定、文本库、关卡配置、事件参数、数值表等数据，严禁直接写死在 `.gd` 逻辑脚本中。
- **标准方案**：优先使用 Godot 自定义 `Resource`（`.tres` 文件）或 `JSON` 配置表统一存放在 `res://data/`，`.gd` 脚本只负责读取、解析与计算。

### 2) 组件化与单文件长度红线（≤ 250 行）
- **行数红线**：单个 `.gd` 脚本严格控制在 **250 行以内**。
- **主动拆分**：当某个脚本逻辑膨胀、接近或超过 250 行时，必须主动向用户提议，并将其拆分为职责单一的子节点组件（Component，如 `HealthComponent`、`MoveComponent`、`HitboxComponent`）。

### 3) 节点通信规范（解耦核心）
- **向下调用，向上发信号（Call down, signal up）**：父节点可直接调用子节点方法；子节点**严禁**直接操作父节点或兄弟节点，必须通过 `Signal` 向上通知。
- **跨模块通信**：不同系统之间（如业务系统、探索系统、UI 面板）统一通过全局单例 `EventBus`（`res://autoloads/event_bus.gd`）中转信号；高频每帧交互（如物理碰撞、子弹受击）优先使用局部信号或直接调用。
- **禁止脆弱路径**：严禁使用依赖层级深度的硬编码路径（如 `get_node("../../UI/Panel")`），优先使用 `@export` 暴露强类型节点引用或通过信号解耦。

### 4) GDScript 4.x 严格静态类型约定
为在运行前提前暴露拼写与传参错误，所有 `.gd` 代码必须严格显式声明静态类型：
- **变量与函数强类型**：所有成员变量、局部变量、函数参数及返回值必须显式声明类型（如 `var speed: float = 200.0`、`func apply_damage(amount: int) -> void:`），避免隐式 `Variant`。
- **类型化容器**：数组优先使用类型化声明（如 `var items: Array[Resource] = []`）。
- **节点引用强类型**：通过 `@export` 或 `@onready` 获取节点时必须指定具体节点类型（如 `@export var target: Node2D`、`@onready var anim: AnimationPlayer = $AnimationPlayer`）。

---

## 0.2 AI 修改与输出行为红线（强制执行）

1. **单一职责修改**：每次代码修改只聚焦于当前用户提出的单一需求，**严禁顺手重构、格式化或删除未提及的旧代码**。
2. **改动透明化**：每次执行修改前，必须先用 **1～3 句话** 简述本次改动涉及的文件路径与核心思路。
3. **报错翻译**：当用户提供报错信息时，必须先用**通俗语言**解释报错的直接原因（如“找不到节点”、“数据为空”、“类型不匹配”），再给出精准修复方案。

---

## 0.3 Git 版本管理协同规范（GitHub + GitHub Desktop）

1. **仓库与文件约束**
   - **忽略规则**：项目根目录必须包含 Godot 官方 `.gitignore` 模板，确保 `.godot/` 等临时缓存目录不被纳入版本控制。
   - **大文件红线**：主动提醒用户单个文件不得超过 **100 MB**（GitHub 限制）；超大视频、未压缩音频或 PSD 源文件应存放在仓库外部或使用 Git LFS。
2. **AI 主动触发“存档”提醒机制**（在以下两个节点**必须**主动提醒用户通过 GitHub Desktop 执行 Commit 与 Push）：
   - **里程碑完成时**：每当跑通一个独立小功能并经用户测试无误后，主动提醒提交存档，并附带一句规范的 Commit 备注建议（如 `feat: 完成面试弹窗与基础交互`、`fix: 修复受击无敌帧未重置`）。
   - **高风险改动前**：准备进行底层架构调整、核心玩法重构或批量修改多个脚本前，提醒用户先确认工作区干净（已 Commit），必要时建议在 GitHub Desktop 新建实验分支（Branch）测试，避免污染 `main` 主线。
3. **异常回滚指引**
   - 改动导致崩溃且**尚未 Commit**：指引用户在 GitHub Desktop 中右键修改文件选择 **`Discard Changes`**。
   - 改动**已 Commit**：指引用户切至 **`History`** 标签页，右键上一个正常版本选择 **`Revert`**。

---

## 0.4 单项目背景信息模板（开新坑时引导用户填空）

新建 Godot 项目时，引导用户确认以下 7 项背景并据此调整架构与代码策略（可记录到项目说明文档）：
- **项目名称与定位**：`[例如：宇宙破烂公司 HR 模拟器 / 2D 体内探索肉鸽]`
- **Godot 引擎版本**：`[例如：Godot 4.3 Stable / 4.4 / 4.7]`
- **目标发布平台**：`[例如：PC (Windows/itch.io) / 移动端 TapTap 小游戏 (H5/APK)]`
- **基准分辨率与朝向**：`[例如：竖屏 720x1280 单手触控 / 横屏 1920x1080 键鼠]`
- **当前开发阶段**：`[极速原型期（适度放宽拆文件） / 正式迭代期（严格执行全套解耦规范）]`
- **核心美术与交互风格**：`[例如：卡通可爱风 UI 弹窗驱动 / 像素风高频动作战斗]`
- **特殊限制与外部依赖**：`[例如：预留激励视频广告回调 / 禁用高耗能 3D Shader / Spine 运行时 / 无]`

---

## 0.5 官方参考来源

- 本技能引擎特性速查部分整理自 Godot 官方简体中文文档《特性列表》：<https://docs.godotengine.org/zh-cn/4.x/about/list_of_features.html>。
- 遇到未展开的 API 细节时，查阅官方类参考：<https://docs.godotengine.org/zh-cn/4.x/classes/>；渲染器选择见 <https://docs.godotengine.org/zh-cn/4.x/tutorials/rendering/>；导出见 <https://docs.godotengine.org/zh-cn/4.x/tutorials/export/>。

## 1. Godot 核心概念（必须理解）

| 概念 | 说明 |
| --- | --- |
| 节点 (Node) | 场景树的基本元素，一切游戏对象都是节点（Node3D / Node2D / Control 三大体系） |
| 场景 (Scene) | 由节点组成的可复用、可嵌套的树；保存为 `.tscn`（文本）或 `.scn`（二进制）；文本格式对版本控制友好 |
| 资源 (Resource) | 可复用数据对象：Texture2D、Mesh、Material、AudioStream、Animation、Theme、Curve 等；由 `ResourceLoader.load()` 加载 |
| 信号 (Signal) | 节点间的发布/订阅通信机制，是解耦的核心 |
| 组 (Group) | 给节点打标签，通过 `get_tree().call_group()` 批量操作 |
| 主循环 | `SceneTree` 驱动 `_process()`（每帧）与 `_physics_process()`（固定步长，默认 60Hz） |
| 场景切换 | `get_tree().change_scene_to_file("res://scenes/level.tscn")` |

信号三种用法（推荐用 1）：
```gdscript
# 1) 声明并连接（推荐）
signal health_changed(new_health: int)
func _ready() -> void:
    health_changed.connect(_on_health_changed)
func _on_health_changed(value: int) -> void:
    print("HP = ", value)
# 2) 编辑器中在“节点”面板连接
# 3) 匿名 lambda（短逻辑时）
button.pressed.connect(func() -> void: print("clicked"))
```

## 2. 标准项目目录规范（强制归类）

所有新生成或修改的文件必须严格归类至以下目录，**禁止在根目录随意堆放业务文件**（根目录仅保留 `project.godot`、`.gitignore`、`export_presets.cfg`、`icon.svg`、`README.md` 等工程配置）：

```text
res://
├── .gitignore            # 必须包含 Godot 官方忽略规则（排除 .godot/ 缓存目录）
├── project.godot         # 项目配置（主场景、输入映射、渲染器、自动加载）
├── assets/               # 纯美术资源、音效、字体（按 images/ audio/ fonts/ shaders/ 建子目录）
├── scenes/               # 所有 .tscn 场景文件（UI、角色、关卡、组件）
├── scripts/              # 所有 .gd 脚本文件（子目录结构与 scenes 保持对应）
├── data/                 # 所有 .tres 自定义 Resource 资源文件与 .json 配置表
├── autoloads/            # 全局管理器（如 EventBus.gd、SaveManager.gd、AudioManager.gd）
└── addons/               # 第三方或自研插件（如有）
```

`project.godot` 关键区段示例：
```ini
config_version=5
[application]
config/name="My Game"
run/main_scene="res://scenes/main.tscn"
config/features=PackedStringArray("4.4", "Forward Plus")

[autoload]
EventBus="*res://autoloads/event_bus.gd"
SaveManager="*res://autoloads/save_manager.gd"
AudioManager="*res://autoloads/audio_manager.gd"

[input]
move_left={ "deadzone": 0.5, "events": [Object(InputEventKey,"physical_keycode":65) ] }

[rendering]
renderer/rendering_method="forward_plus"   # forward_plus | mobile | gl_compatibility
renderer/rendering_method.mobile="mobile"
renderer/rendering_method.web="gl_compatibility"
```

必备 `.gitignore` 最小核心条目（根目录）：
```gitignore
# Godot 4+ 临时缓存（禁止入库）
.godot/
*.translation
# 导出产物与本地构建
builds/
*.pck
# 大体积美术源文件（避免触碰 GitHub 100MB 限制）
*.psd
*.psb
*.blend1
```

## 3. 渲染器选择（开工前先定）

| 渲染器 | 后端 | 平台默认 | 用途 |
| --- | --- | --- | --- |
| Forward+ | Vulkan / Direct3D 12 / Metal（RenderingDevice） | 桌面 | 功能最全：集群光照、PCSS 阴影、VoxelGI/SDFGI、反射探针无数量上限、贴花 |
| Mobile | Vulkan / D3D12 / Metal | 移动 | 特性少但简单场景更快；每网格最多 8 个 omni/spot/area 灯、8 个反射探针、8 个贴花，可用烘焙光照突破限制 |
| Compatibility (GL) | OpenGL | Web | 最低级，适合低端设备与 Web；不支持 SDFGI 等高级特性 |

- 选型建议：桌面 3D → Forward+；移动/简单 3D → Mobile；Web/低端 → Compatibility；纯 2D → Mobile 或 Compatibility 均可（2D 功能无差异）。
- 特性列表中的渲染功能（PBR、GI、阴影、雾、后期、抗锯齿、分辨率缩放等）均与渲染器能力挂钩，导出目标平台受限时应先确认渲染器。
- `Forward+` 使用深度预渲染减少 overdraw；支持可变速率着色（VRS，Forward+/Mobile 的受支持 GPU）。

## 4. 各领域特性 → 实现速查

### 4.1 平台与导出
- 编辑器与导出：Windows（x86/ARM，64/32 位）、macOS（x86/ARM，仅 64 位）、Linux（x86/ARM 64/32 位；rv64/ppc64/ppc32/loongarch64 需自行编译）、Android（编辑器实验性）、Web（4.0 实验性）。
- 仅运行导出项目：iOS。
- C# 项目**无法导出 Web**（请用 GDScript 或 Godot 3）；Android/iOS 的 C# 自 4.2 起为实验性；iOS 仅 arm64。
- 命令行导出：`godot --headless --path . --export-release "Windows Desktop" build/game.exe`；可用 CI 平台自动导出部署。

### 4.2 编辑器能力（AI 常用）
- 场景树编辑器、内置脚本编辑器（支持外部编辑器：VSCode、Vim）、GDScript 调试器（含多线程调试）、可视化性能分析器（CPU/GPU 各阶段耗时）、性能监视器（可加自定义监视器）、Tracy/Perfetto 追踪分析器。
- 脚本热重载、场景热编辑（改动即时反映到运行中的项目）；运行多个项目实例（客户端/服务器测试）；内嵌游戏面板。
- 2D/3D 选择节点后可在运行项目中检查（远程检查器）；标尺工具测距；3D 顶点吸附；“Focus Selection”两次跟踪选中对象。
- 内置离线类参考；多语言编辑器；插件（资产库下载或用 GDScript 自写）；项目管理器可导入资产库项目。
- AI 注意：项目多数操作可纯命令行完成（`godot --headless --path . --quit-after N` 等），但**烘焙光照贴图、生成导航网格、导入资源**等编辑器操作需要编辑器或 `--import` 步骤。

### 4.3 2D 图形与工具
- 精灵/多边形/线条：`Sprite2D`、`Polygon2D`、`Line2D`（支持纹理）；动画精灵 `AnimatedSprite2D`（配 `SpriteFrames`）。
- 视差：`Parallax2D` + `ParallaxLayer`（编辑器可预览的伪 3D 效果）。
- 2D 光照：`PointLight2D`/`DirectionalLight2D`（点光源支持全向/聚光、硬/软阴影逐光调节）；配合法线/镜面贴图；`LightOccluder2D` + `OccluderPolygon2D` 生成实时 SDF 遮挡，可用于 2D 全局光。
- 字体：位图字体（BMFont 导出或从图像导入，仅等宽）；动态字体 TTF/OTF/WOFF1/WOFF2（FreeType 或 MSDF 多通道 SDF 光栅化），支持彩色字体/表情、轮廓、可变字体与 OpenType 连字、模拟粗斜体、超采样、亚像素定位、LCD 优化；SDF 字体可任意分辨率缩放。
- SVG：`DPITexture` 导入类型 + Oversampling，运行时重光栅化更清晰；`CanvasItem` 过采样可按节点缩放提升清晰度。
- 粒子：`GPUParticles2D`（GPU，支持自定义粒子着色器）与 `CPUParticles2D`；可选 2D HDR 渲染增强辉光；debanding 减少色带；HDR 输出（受平台/渲染器支持）。
- TileMap：`TileMapLayer`（4.3+ 推荐）或 `TileMap`，配 `TileSet` 做 2D 图块关卡。
- 相机：`Camera2D`，内置平滑（`position_smoothing_enabled`）与拖动边距（`drag_margin_*`）。
- 路径：`Path2D`（编辑器绘制或程序生成）+ `PathFollow2D`（沿路径移动节点）。
- 几何辅助：`Geometry2D`（相交、裁剪、凸包等）。

### 4.4 2D 物理
- 物理体：`StaticBody2D`（静态）、`AnimatableBody2D`（仅脚本/动画移动，如门、平台）、`RigidBody2D`（刚体）、`CharacterBody2D`（角色）、关节 `Joint2D`（`PinJoint2D`、`GrooveJoint2D`、`DampedSpringJoint2D`）、`Area2D`（区域，检测进入/离开）。
- 物理插值：项目设置 `physics/common/physics_interpolation=true`（平滑移动，尤其适合高刷新率）。
- 碰撞：内置形状（线段、盒、圆、胶囊、世界边界无限平面）→ `CollisionShape2D`；`CollisionPolygon2D` 可手绘或从精灵自动生成。
- 层与掩码：`collision_layer` / `collision_mask`（32 位位掩码）决定谁与谁碰撞/检测；`Area2D` 的 `body_entered` / `area_entered` 信号做触发、拾取、伤害判定。

### 4.5 3D 图形
- 光照模型：线性 HDR 内部光照、debanding、HDR 输出；PBR 遵循迪士尼模型：Burley/Lambert/Lambert Wrap(half-Lambert)/Toon 漫反射；Schlick-GGX/Toon/Disabled 高光；粗糙度-金属度工作流（ORM 纹理）；地平线高光遮蔽（Filament）；法线贴图；视差/浮雕贴图（距离自动 LOD）；细节贴图；次表面散射与透射；屏幕空间折射（按粗糙度模糊）；近/远渐隐（透明度混合或抖动）。
- 灯光：`DirectionalLight3D`（日月）、`OmniLight3D`、`SpotLight3D`（锥角/衰减可调）、`AreaLight3D`（矩形区域光，可带纹理）；逐灯调节高光/间接光/体积雾能量；灯光“尺寸”影响阴影半影；距离淡化系统提性能；Forward+ 下集群前向渲染，光源数量无上限。
- 阴影：Directional 正交（最快）/PSSM 2/4 分段（可混合）；Omni 双抛物面（快）/立方体贴图（准）；Spot 单纹理；支持彩色投影纹理；法线偏移与阴影压平缓解失真/悬浮；类 PCSS 阴影模糊。
- 全局光照：
  - `LightmapGI`：烘焙光照贴图（GPU 计算着色器烘焙，快；仅编辑器可烘焙，运行时不可更新；支持只烘焙间接光、混合烘焙、探针照明动态物体、球谐定向光、shadowmask、烘焙超采样、JNLM 内置去噪或 OIDN 高质量去噪、双三次过滤）。
  - `VoxelGI`：体素 GI 探针，支持动态光**和**动态遮挡物、反射；需快速烘焙（编辑器或运行时含导出项目均可）。
  - `SDFGI`：有符号距离场 GI，为大型开放世界设计，支持动态光（不支持动态遮挡物）、反射，无需烘焙。
  - `SSIL`：屏幕空间间接光照，全实时，支持任意自发光（含贴花）。
  - VoxelGI/SDFGI 可半分辨率渲染 GI 以提高性能（兼容 MSAA）。
- 反射：体素反射、SDF 反射、`ReflectionProbe`（快烘焙或慢实时，可开视差盒校正）、屏幕空间反射（按材质粗糙度）；可混用反射技术。
- 贴花：`Decal`，支持反照率/自发光/ORM/法线；纹理通道平滑叠加；法线淡化；无需实时网格生成，可在蒙皮网格上使用；距离淡化提性能。
- 天空：`Sky`（HDRI 全景；程序/物理天空响应定向光；自定义天空着色器可动画；环境光/镜面辐射图可实时更新）。
- 雾：指数深度雾、指数高度雾（`Environment` 中配置）、大气透视自动匹配天空色、太阳散射、雾对天空影响控制、材质忽略雾。
- 体积雾：全局体积雾（对光影反应；VoxelGI/SDFGI 时受间接光影响）；`FogVolume` 节点加/减雾（盒/椭圆/圆锥/圆柱/3D 纹理密度图），每体积可自定义着色器。
- 粒子：`GPUParticles3D`（子发射器、尾迹、吸引器（仅 3D：盒/球/向量场）、碰撞（盒/球/烘焙 SDF/实时高度图））；`CPUParticles3D`。
- 后期（`WorldEnvironment` + `Environment`）：色调映射（Linear/Reinhard/Filmic/ACES/AgX）、自动曝光（视口亮度）或手动、景深（盒/六边形/圆形散景）、SSAO（半/全分辨率）、辉光（双三次放大；Screen/Soft Light/Add/Replace/Mix 混合；污渍贴图；可当屏幕空间模糊）、颜色校正（1D 渐变或 3D LUT）、粗糙度限幅器、亮度/对比度/饱和度。
- 纹理过滤：最近邻/双线性/三线性/各向异性（按用途而非按纹理定义）。VRAM 压缩：BPTC（桌面高质量）、ASTC（移动高质量）、ETC2（移动快速）、S3TC（桌面快速）、Basis Universal（一次编码全平台）。
- 抗锯齿：TAA、FSR2.2（原生分辨率高质量时间 AA）、MSAA（2D/3D）、FXAA、SSAA（双线性放大 + 3D 分辨率比例 >1.0）、逐材质 Alpha AA（Alpha-to-Coverage / Alpha 哈希）。
- 分辨率缩放：低分辨率渲染 3D 同时保持 2D 原始比例；最近邻/双线性/FSR1/FSR2.2.1；mipmap LOD 偏置自动调整（可手动）。
- 相机：`Camera3D` 透视/正交/视锥偏移；多相机渲染到 `SubViewport`。

### 4.6 3D 工具与物理
- 内置网格：立方体、圆柱/圆锥、（半）球、棱柱、平面、四边形、圆环、条带、管状（`MeshInstance3D` + `BoxMesh` 等）。
- `GridMap`（3D 图块关卡）、CSG（`CSGBox3D` 等，原型用）、程序式几何（`SurfaceTool`、`ArrayMesh`、`ImmediateMesh`）、`Path3D` + `PathFollow3D`、`Geometry3D`。
- 场景导出 glTF 2.0（编辑器或运行时均可）。
- 物理体：`StaticBody3D`、`AnimatableBody3D`、`RigidBody3D`、`CharacterBody3D`、`VehicleBody3D`（街机车辆，非真实模拟）、关节 `Joint3D`（Pin/D6/ConeTwist/Generic6DOF/Hinge/Slider）、`SoftBody`（软体）、布娃娃（多 `PhysicalBone3D` + 关节）、`Area3D`；物理插值同 2D。
- 碰撞形状：盒/球/胶囊/圆柱/世界边界；编辑器可从任意网格生成三角形碰撞形状（trimesh）或一个/多个凸碰撞形状（convex）。
- 位掩码与 2D 相同：`collision_layer` / `collision_mask`。

### 4.7 着色器
- 语言：GLSL 启发的 Godot 着色器语言（`.gdshader`）；类型：`shader_type canvas_item`（2D：顶点/片段/光照）、`shader_type spatial`（3D：顶点/片段/光照/天空/雾）、`shader_type particles`（粒子）、`shader_type sky`、`shader_type fog`。
- 2D 可写自定义顶点/片段/灯光着色器；3D 可写自定义顶点/片段/灯光/天空/雾着色器。
- `DrawableTexture2D` 可让自定义着色器实时程序化生成/修改纹理。
- 可视化着色器编辑器 + 可视化着色器插件；GitHub 上 gdshader 代码块高亮。
- 简单示例（2D 变色精灵）：
```gdscript
shader_type canvas_item;
uniform vec4 tint : source_color = vec4(1.0);
void fragment() { COLOR = texture(TEXTURE, UV) * tint; }
```

### 4.8 脚本
- 通用：脚本扩展节点的 OOP 设计；信号与组通信；跨语言脚本（GDScript ↔ C#）；2D/3D/4D 线性代数类型（Vector2/3/4、Transform2D/3D、Quaternion、Basis）。
- **GDScript**：高级解释型语言，支持静态类型（**本项目规范强制使用显式静态类型，见 §0.1**），语法受 Python 启发但**不是** Python；支持线程（`Thread`、`Semaphore`、`Mutex`）。
- **C#**：单一二进制（体积小、依赖少）；.NET 8+；完整 C# 12；支持 Windows/Linux/macOS；Android/iOS 实验性（4.2+，iOS 仅 arm64）；**不支持 Web**；建议外部 IDE。
- **GDExtension**（C/C++/Rust/D 等）：按需链接本机库；官方 C/C++ 绑定；社区 D/Swift/Rust 绑定；游戏逻辑优先 GDScript 或 C#。
- GDScript 规范写法示例（强类型 + Resource 数据分离 + 信号解耦）：
```gdscript
extends CharacterBody2D
class_name Player

signal damaged(current_hp: int, max_hp: int)
signal died

@export var stats: Resource  # 指向 res://data/player_stats.tres，严禁硬编码属性
@export var move_speed: float = 200.0
@onready var sprite: Sprite2D = $Sprite2D

var hp: int = 100
var inventory: Array[Resource] = []
enum State { IDLE, RUN }

func _ready() -> void:
    add_to_group("players")

func _physics_process(_delta: float) -> void:
    var dir: Vector2 = Input.get_vector("move_left", "move_right", "move_up", "move_down")
    velocity = dir * move_speed
    move_and_slide()

func apply_damage(amount: int) -> void:
    hp = maxi(0, hp - amount)
    damaged.emit(hp, 100)
    if hp <= 0:
        died.emit()
        queue_free()
```

### 4.9 音频
- 输出：单声道/立体声/5.1/7.1；2D/3D 定位与非定位播放（`AudioStreamPlayer` / `AudioStreamPlayer2D` / `AudioStreamPlayer3D`）；2D/3D 多普勒。
- 音频总线：可重路由的 `AudioBusLayout` + 数十种效果（`AudioEffectReverb`、`AudioEffectEQ`、`AudioEffectCompressor`、`AudioEffectLimiter`、`AudioEffectDistortion`、`AudioEffectDelay`、`AudioEffectPitchShift`、`AudioEffectChorus` 等），在“音频”面板编辑。
- 复音（单节点同时播放多音，`max_polyphony`）、随机音量/音高、实时音高缩放、顺序/随机采样（`AudioStreamRandomizer`，随机可防重复）。
- `AudioListener2D` / `AudioListener3D` 从相机之外的位置收听；程序式音频（`AudioStreamGenerator` + `AudioStreamGeneratorPlayback`）；麦克风录音（`AudioStreamMicrophone`）；文本转语音（`DisplayServer.tts_*`，平台引擎）；MIDI 输入（`MidiMessage`，无输出）。
- 后端 API：Windows WASAPI、macOS CoreAudio、Linux PulseAudio 或 ALSA。

### 4.10 导入
- 自定义导入插件（`EditorImportPlugin`）。
- 图片：见《导入图像》（PNG/JPG/WebP/SVG 等，带压缩与 mipmap 设置）。
- 音频：WAV（可选 QOA 或 IMA-ADPCM 压缩）、Ogg Vorbis、MP3。
- 3D 场景：**glTF 2.0（推荐）**；`.blend`（透明调用 Blender 的 glTF 导出）；FBX（透明调用 FBX2glTF）；Collada `.dae`；Wavefront OBJ（仅静态）。运行时与导出项目也可加载 glTF 2.0。
- 导入时用 Mikktspace 生成切线，保证与 Blender 等一致。
- 导入设置位于资源导入面板（`Import` 标签）；重新导入：`godot --headless --path . --import`。

### 4.11 输入
- `InputMap` 输入映射系统：硬编码输入事件或可重映射输入动作；轴值可映射到两个动作并配置死区；同一套代码支持键盘与手柄。
- 键盘：物理按键模式（`physical_keycode`）布局无关；鼠标：光标可见/隐藏/捕获/限制，自定义或系统光标，捕获时 Windows/Linux 用原始输入绕过系统加速；游戏手柄：最多 8 个，支持 LED 颜色、运动传感器（陀螺仪瞄准）；数位板/笔：压力与倾斜。
- 推荐 API：`Input.is_action_pressed("jump")`、`Input.get_vector(...)`、`_input(event)` / `_unhandled_input(event)`、`InputEventKey/MouseButton/JoypadMotion`。
```gdscript
func _unhandled_input(event: InputEvent) -> void:
    if event is InputEventMouseButton and event.pressed:
        print("点击于 ", event.position)
```

### 4.12 导航
- `AStar2D` / `AStar3D`（2D/3D A* 算法，程序式寻路）。
- `NavigationRegion2D` / `NavigationRegion3D`：导航网格，编辑器或运行时（含导出项目）烘焙生成；支持动态避障。
- `NavigationAgent2D` / `NavigationAgent3D`：给目标位置，自动沿网格寻路并输出速度；配合 `NavigationObstacle2D/3D` 做动态避障。
```gdscript
# NavigationAgent2D 用法
@onready var agent: NavigationAgent2D = $NavigationAgent2D
func _ready() -> void:
    agent.target_position = some_global_pos
func _physics_process(delta: float) -> void:
    velocity = global_position.direction_to(agent.get_next_path_position()) * speed
    move_and_slide()
```

### 4.13 网络
- 低阶：`StreamPeer` + `TCPServer`（TCP）；`PacketPeer` + `UDPServer`（UDP）；`HTTPClient`（低阶 HTTP）；`HTTPRequest`（高阶，用信号 `request_completed`）；开箱即用 HTTPS（捆绑证书）。
- 高阶多人：UDP + **ENet**（`ENetMultiplayerPeer`）或 WebSocket（`WebSocketMultiplayerPeer`）的多人 API；`multiplayer.peer`、`@rpc` 注解 + `rpc_id()` 远程调用自动复制；支持不可靠/可靠/有序传输；`MultiplayerSpawner` / `MultiplayerSynchronizer` 简化复制；`UPnP` 免端口转发。
```gdscript
# 主机
var server_peer: ENetMultiplayerPeer = ENetMultiplayerPeer.new()
server_peer.create_server(port)
multiplayer.multiplayer_peer = server_peer
multiplayer.peer_connected.connect(func(id: int) -> void: print("玩家加入 ", id))
# 客户端
var client_peer: ENetMultiplayerPeer = ENetMultiplayerPeer.new()
client_peer.create_client("127.0.0.1", port)
multiplayer.multiplayer_peer = client_peer
# RPC
@rpc("any_peer", "call_local")
func fire() -> void: ...
rpc("fire")
```
- WebSocket 客户端与服务器全平台可用；WebRTC 客户端与服务器全平台可用。

### 4.14 国际化
- 完全 Unicode（含表情）；仅 Windows/macOS/Linux 支持加载系统字体，默认作为后备字体显示未支持字符（无需打包大字体）。
- 字符串存 CSV 或 gettext（`.po`），编辑器可生成 POT/PO；GUI 自动用翻译，代码用 `tr("KEY")`；支持复数形式与翻译上下文；双向排版、文本整形、OpenType 本地化形式；RTL 地区自动 UI 镜像；伪本地化测试。
- 实现：`Translation` 资源 + `TranslationServer`；`ProjectSettings` 的 `locale/translations`；`tr()` 全项目可用。

### 4.15 窗口与 OS 整合
- 单进程多独立窗口（`Window` 节点或 `DisplayServer`）；移动/缩放/最小化/最大化；标题与图标；透明叠加窗口 + 多边形鼠标穿透（`window/mouse_passthrough_polygon`）；吸引注意（标题栏闪烁）。
- 全屏（Windows 默认无边框全屏快速切换，可选独占全屏减输入延迟）；无边框；置顶；忽略焦点；弹出/独占窗口；原生文件对话框（Win/macOS/Linux/Android）；托盘图标（Win/macOS）；macOS 全局菜单与客户端装饰（CSD）。
- `OS.execute()` 阻塞/非阻塞执行命令（含运行多个项目实例）；协议处理程序打开文件/URL；自定义命令行参数（`OS.get_cmdline_user_args()`）；屏幕阅读器（Win/macOS/Linux）。
- `--headless` 无头服务器模式（无 GPU/显示服务器也可运行）；`--write-movie` 录屏。

### 4.16 移动端与 XR
- 触控：`TouchScreenButton`（虚拟摇杆/按钮）；Android/iOS 应用内购（`InAppStore` 插件）；第三方模块广告；Android 画中画。
- XR：开箱即用 **OpenXR**；桌面 VR 头显（Valve Index、WMR、Quest via Link）；通过插件支持 Android 头显（Meta Quest 1/2/3/Pro、Pico 4、Magic Leap 2、Lynx R1）；Apple visionOS 有限支持（仅平面应用，无沉浸式）；`XROrigin3D` + `XRCamera3D` 场景结构。

### 4.17 GUI 系统
- 一切控件继承 `Control`；编辑器 UI 本身也是 Control 节点。
- 常用控件：`Button`、`CheckBox`、`CheckButton`、`RadioButton`、`LineEdit`（单行）、`TextEdit`（多行）、`CodeEdit`（语法高亮/行号）、`PopupMenu` / `OptionButton`（可选搜索栏）、`ScrollBar`、`Label`、`RichTextLabel`（BBCode 富文本 + 动画）、`Tree`（也可做表格）、`ColorPicker`（RGB/HSV/OKHSL + 调色板）、`ProgressBar`、`TextureRect`、`PanelContainer`。
- 控件可旋转/缩放（`rotation`、`scale`）；拖放支持（`_get_drag_data` / `_can_drop_data` / `_drop_data`）。
- 布局：锚点（`Anchor`）贴角落/边缘/中心；容器 `Container` 自动布局：`VBoxContainer`/`HBoxContainer`（堆叠）、`GridContainer`（网格）、`FlowContainer`（流式折行）、`MarginContainer`（边距）、`CenterContainer`（居中）、`AspectRatioContainer`（纵横比）、`SplitContainer`（可拖拽分割器）、`TabContainer`、`ScrollContainer`、折叠区块（`CollapsibleContainer`，4.x 新）。
- 分辨率适配：`canvas_items` 或 `viewport` 拉伸模式（`display/window/stretch/mode`）+ `expand` 纵横比；用锚点/容器适配任意分辨率。
- 主题：内置主题编辑器；`Theme` 资源；`StyleBoxFlat`（向量程序式：圆角/斜角/阴影/边框/抗锯齿）与 `StyleBoxTexture`（纹理式）；`Control.theme` 或全局主题。
- 输入回调：`_gui_input(event)`、`focus`/`grab_focus()`；信号 `pressed`、`text_changed`、`item_selected` 等。

### 4.18 动画
- `AnimationPlayer`：动画化任意属性（可自定义插值）；轨道可调用方法、播放声音、用贝塞尔曲线。
- `AnimationTree`：混合树（状态机 `AnimationNodeStateMachine`、混合 `BlendSpace2D/3D`、`OneShot`、`TimeScale` 等）。
- 骨骼：`Skeleton2D`/`Skeleton3D` + 正/逆向运动学（`IK` 约束或 `InverseKinematics` 节点）；布娃娃。
- 简易补间（不用动画播放器）：`create_tween()`：
```gdscript
var tween: Tween = create_tween()
tween.tween_property(sprite, "position", Vector2(100.0, 0.0), 0.5).set_trans(Tween.TRANS_BACK).set_ease(Tween.EASE_OUT)
tween.tween_callback(func() -> void: print("完成"))
```

### 4.19 文件与序列化
- 场景/资源：文本（可读、版本控制友好）或二进制（大场景更快）。
- `FileAccess` 读写文本/二进制（可选压缩或加密）；`JSON`（`JSON.parse_string` / `JSON.stringify`）；`ConfigFile`（INI 风格）；`XMLParser`；任何 Godot 数据类型可（反）序列化（含 Vector2/3、Color）。
- 导出项目中无需导入系统即可加载/保存图像、音频/视频、字体与 ZIP（`Image.load_from_file`、`AudioStreamWAV.load_from_file`、`ZIPReader`/`ZIPPacker`）。
- 打包：PCK（快速搜索优化的自定义格式）、ZIP 或直接打进可执行文件（单文件分发）；额外 PCK 支持 mod/DLC（`ProjectSettings` 的 `pck` 命令行参数加载）。
```gdscript
# 存档示例（ConfigFile）
var cfg: ConfigFile = ConfigFile.new()
cfg.set_value("player", "hp", 100)
cfg.save("user://save.cfg")
var cfg2: ConfigFile = ConfigFile.new()
cfg2.load("user://save.cfg")
print(cfg2.get_value("player", "hp", 0))
```

### 4.20 杂项能力
- 视频播放：Ogg Theora（`VideoStreamPlayer`）；Movie Maker 模式（`--write-movie out.avi`，同步音频、完美帧同步）。
- 低层服务器访问：`DisplayServer`、`RenderingServer`、`PhysicsServer3D/2D`、`AudioServer` 等，可绕过场景树开销。
- 命令行自动化、CI 导出部署、Bash/zsh/fish 补全脚本；`print_rich("[color=red]文本[/color]")` 彩色输出。
- 编辑器可检测项目使用的功能并生成编译配置 → 更小的自定义导出模板；C++ 模块可静态链接（引擎 C++17，GCC/Clang/MSVC/MinGW 编译，MIT 许可，可复现构建）。

## 5. 完整开发工作流（AI 自主开发）

### 阶段 0：设计决策与背景确认
1. 用 **§0.4 单项目背景信息模板** 明确：项目定位、Godot 版本、目标平台、基准分辨率与朝向、开发阶段（极速原型期 / 正式迭代期）、美术风格与外部依赖。
2. 联动 **`game-dev-taste`** 完成方案前置五问、确立少量设计支柱（Design Pillars），并对参考作品明确「取什么 / 为什么取 / 哪些不适合本项目」。
3. 据此确定渲染器（见 §3）、输入方案、UI 布局策略，以及放在 `res://data/` 的核心数据结构（自定义 `Resource` / `JSON`）。
4. 列出最小可玩原型（MVP）范围：一个可玩关卡 + 核心机制 + 胜负条件。

### 阶段 1：项目脚手架与 Git 初始化
1. 创建标准五目录结构（`assets/`、`scenes/`、`scripts/`、`data/`、`autoloads/`）、Godot 官方 `.gitignore` 与 `project.godot`。
2. 创建全局自动加载单例（如 `res://autoloads/event_bus.gd`、`save_manager.gd`、`audio_manager.gd`）。
3. 创建主场景 `res://scenes/main.tscn`，确保 `godot --headless --path . --quit` 无报错启动。
4. 提醒用户在 GitHub Desktop 完成首次 Commit 存档（如 `chore: 初始化 Godot 4 标准目录与基础配置`）。

### 阶段 2：核心玩法原型
1. 玩家角色：`CharacterBody2D/3D` + 移动脚本（`Input.get_vector` + `move_and_slide` / `move_and_slide()`）+ 相机跟随。
2. 关卡搭建：`TileMapLayer`/`GridMap`/`StaticBody*` + `CollisionShape*`。
3. 交互：`Area*` 触发（拾取、伤害区、检查点）；信号连接。
4. 敌人/AI：`CharacterBody*` + `NavigationAgent*` 或状态机（`match` 或 `AnimationTree` 状态机）。
5. 游戏流程：生成（`Timer` + 随机位置）、死亡/重生（`queue_free` / `get_tree().reload_current_scene`）、得分/血量 UI。

### 阶段 3：内容实现
- UI（`CanvasLayer` + Control）：主菜单、HUD、暂停、设置（音量/画质/键位重映射）、结算界面；`get_tree().paused` + 处理节点 `process_mode`。
- 音频：背景音乐（`AudioStreamPlayer`，总线“Music”）、音效（总线“SFX”）、`AudioStreamRandomizer` 变化。
- 动画：`AnimationPlayer`（UI/场景/角色动作）、`Tween`（程序式动效）、粒子（死亡/命中/环境）。
- 存档：`ConfigFile`/`JSON` 到 `user://`；设置持久化。
- 网络（如联机）：`MultiplayerSpawner/Synchronizer` + `@rpc`（见 §4.13）。
- 国际化：所有用户可见文本走 `tr()` + CSV/PO 翻译。

### 阶段 4：打磨与性能
- 世界环境：`WorldEnvironment`（雾、辉光、SSAO、色调映射、体积雾）。
- 性能：合并静态网格、`LightmapGI`/`VoxelGI` 烘焙、粒子数量、`remote transform`、LOD、`Profiler` 检查 CPU/GPU 热点。
- 输入细节：手柄支持、死区、UI 导航（`focus_neighbor_*`）、触屏虚拟按键。

### 阶段 5：测试与调试
- `godot --path . --debug` 或直接运行；用 `print()`、`print_rich()`、`push_error()` 诊断。
- 远程调试：从编辑器运行项目 + 远程检查器（改动不回写，仅查看）；热重载/热编辑用于迭代。
- 常见错误与修法：
  | 症状 | 原因/修法 |
  | --- | --- |
  | 空引用崩溃 | 节点路径写错；`@onready` 引用不存在的节点；改用 `get_node_or_null()` 或 `is_instance_valid()` |
  | 无碰撞/穿透 | `collision_layer/mask` 位不匹配；子级 CollisionShape 未启用；物理体类型选错 |
  | 信号不触发 | 未 `connect`；在 `_ready` 前发射；对象已释放（自动断开需 `CONNECT_REFERENCE_COUNTED` 或绑定） |
  | 场景切换报错 | 路径写错（`res://` 开头、.tscn 后缀）；场景未保存 |
  | 导入后黑屏/紫 | 资源未导入（跑一次 `--import`）；渲染器不支持的功能（如 Web 用 Forward+） |
  | C# 无法导出 Web | Godot 4 限制，改 GDScript 或用 3.x |
  | 手柄无反应 | InputMap 未映射；死区太大 |

### 阶段 6：导出与发布
1. `项目 → 导出` 创建预设，或手写 `export_presets.cfg`；配置图标、包名、权限、架构。
2. 命令行：`godot --headless --path . --export-release "Windows Desktop" build/game.exe`（先确保导入完成：`godot --headless --path . --import`）。
3. Web：`--export-release "Web" build/index.html`（注意 C# 不支持）。
4. 内容更新：额外 PCK 支持 mod/DLC；`--main-pack` 指定 PCK。
5. CI：GitHub Actions 等跑上述命令自动出包。

## 6. 速查：常见节点选型表

| 需求 | 用这个 |
| --- | --- |
| 2D 角色控制 | `CharacterBody2D` + `move_and_slide()` |
| 3D 角色控制 | `CharacterBody3D`（+ `move_and_slide()`，含坡度/墙检测） |
| 刚体物理 | `RigidBody2D/3D` + `_integrate_forces` |
| 触发器/拾取/伤害区 | `Area2D/3D`（`body_entered` 信号） |
| 2D 关卡 | `TileMapLayer` + `TileSet`（4.3+） |
| 3D 关卡 | `GridMap` 或 CSG 或 `MultiMeshInstance3D` |
| 跟随路径移动 | `Path2D/3D` + `PathFollow2D/3D` |
| 寻路 | `NavigationRegion*` + `NavigationAgent*`（或 `AStar*` 纯逻辑） |
| UI 布局 | 容器 + 锚点，勿用绝对坐标 |
| 对话/日志 | `RichTextLabel`（BBCode） |
| 动画状态机 | `AnimationTree` + `AnimationNodeStateMachine` |
| 程序动画 | `Tween`（`create_tween()`） |
| 全局音效总线 | `AudioBusLayout` + `AudioStreamPlayer*` |
| 全局状态 | 自动加载单例（autoload） |
| 存档 | `ConfigFile` / `JSON` + `user://` |
| 联网 | `ENetMultiplayerPeer` + `@rpc` |
| 保存场景实例 | `PackedScene` + `instantiate()` |
| 定时器 | `Timer`（`timeout` 信号）或 `get_tree().create_timer()` |
| 背景/天空 | `WorldEnvironment`（2D 用 `CanvasModulate` 调色） |

## 7. 规范代码模板（严格静态类型 + 解耦示范）

```gdscript
# --- 1) 自定义数据资源（res://scripts/data/character_data.gd → 实例化为 res://data/*.tres）---
extends Resource
class_name CharacterData

@export var display_name: String = ""
@export var max_hp: int = 100
@export var move_speed: float = 300.0
@export var jump_velocity: float = -400.0

# --- 2) 全局信号总线（res://autoloads/event_bus.gd）---
extends Node

signal player_hp_changed(current_hp: int, max_hp: int)
signal dialog_requested(dialog_id: String)

# --- 3) 2D 玩家（CharacterBody2D，数据从 Resource 读取，严禁硬编码属性）---
extends CharacterBody2D
class_name PlatformerPlayer

@export var data: CharacterData

func _physics_process(delta: float) -> void:
    if data == null:
        return
    if not is_on_floor():
        velocity += get_gravity() * delta
    if Input.is_action_just_pressed("jump") and is_on_floor():
        velocity.y = data.jump_velocity
    var dir: float = Input.get_axis("move_left", "move_right")
    velocity.x = dir * data.move_speed
    move_and_slide()

# --- 4) 摄像机跟随（强类型 @export 引用，严禁脆弱路径）---
extends Camera2D
class_name FollowCamera2D

@export var target: Node2D

func _process(_delta: float) -> void:
    if target != null:
        global_position = target.global_position
# 开启 position_smoothing_enabled 可获得平滑跟随

# --- 5) 生成敌人（强类型实例 + 向下初始化）---
@export var enemy_scene: PackedScene
@export var spawn_bounds: Rect2 = Rect2(0.0, 0.0, 480.0, 270.0)

func _on_timer_timeout() -> void:
    if enemy_scene == null:
        return
    var enemy: Node2D = enemy_scene.instantiate() as Node2D
    if enemy == null:
        return
    enemy.global_position = Vector2(
        randf_range(spawn_bounds.position.x, spawn_bounds.end.x),
        randf_range(spawn_bounds.position.y, spawn_bounds.end.y)
    )
    add_child(enemy)

# --- 6) HTTP 请求（显式类型回调）---
func fetch_json(url: String) -> void:
    var http: HTTPRequest = HTTPRequest.new()
    add_child(http)
    http.request_completed.connect(func(_result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
        if code == 200:
            var parsed: Variant = JSON.parse_string(body.get_string_from_utf8())
            if parsed is Dictionary:
                print(parsed)
        http.queue_free()
    )
    http.request(url)

# --- 7) 场景切换与暂停 ---
get_tree().change_scene_to_file("res://scenes/game.tscn")
get_tree().paused = true   # 暂停期间仍需响应的 UI 节点设 process_mode = PROCESS_MODE_ALWAYS
```

## 8. 参考资料
- 特性列表（本文档来源）：<https://docs.godotengine.org/zh-cn/4.x/about/list_of_features.html>
- 类参考（API 权威）：<https://docs.godotengine.org/zh-cn/4.x/classes/>
- 教程索引：<https://docs.godotengine.org/zh-cn/4.x/tutorials/index.html>
- 渲染器概述：<https://docs.godotengine.org/zh-cn/4.x/tutorials/rendering/>
- 导出：<https://docs.godotengine.org/zh-cn/4.x/tutorials/export/>
- 系统需求：<https://docs.godotengine.org/zh-cn/4.x/about/system_requirements.html>
