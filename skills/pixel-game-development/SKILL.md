---
name: pixel-game-development
description: 像素游戏从原型到可玩版的完整开发流程：逻辑分辨率、像素美术与动画一致性、Godot 2D 工程结构、战斗/相机/UI、素材生成与抠图、验证与导出。用于制作或迭代 2D 像素动作、平台、Roguelike 游戏。
whenToUse: 当用户要做像素风 2D 游戏、像素角色/动画、Godot 2D 原型，或需要把参考图与生成素材落进可玩版本时。
---

# 像素游戏开发（实战版）

这个 skill 不是 Godot API 手册，而是一套“从参考图到可玩包”的像素游戏生产流程，以及一套踩过的坑。经验来自《猫娘体内大冒险》：Godot 4.7.2、1280×720、左右侧栏 UI、鼠标娘主角、体内器官房间、Roguelike 路线、45 枚遗物图标、Windows/Android 目标。

配套使用：
- `game-dev-taste`：人机协作审美与决策总纲（感受/手段/约束分离、方案前置五问、设计支柱与新增内容校验、视觉/玩法/演出/完整性基准、评审取舍与结论先行四类边界输出）。
- `godot-ai-orchestration`：所有编辑器写入、运行、读回、截图验证。
- `godot-4-development`：协同架构红线（数据/逻辑分离、单脚本 ≤ 250 行、Call down signal up + `EventBus`、GDScript 显式静态类型、五目录结构、单一职责修改/改前播报/报错翻译、GitHub Desktop 存档提醒）与 Godot 4 全栈参考。**本技能中所有代码、目录与协同行为均须遵守 `godot-4-development` §0.1–§0.4。**
- `game-asset-forge`：本地 ComfyUI 与游戏素材大师的素材生产；需 2D 骨骼拆件时联动 `anime-part-splitter`。
- 本 skill 只负责像素游戏特有的判断与流程，不重复它们的 API 细节。

## 0. 核心原则（先记住这 6 条）

1. **先做可玩竖切，再堆内容。** 一张地图、一个敌人、一套攻击、一个 HUD、一次死亡重开，跑通后再加房间、遗物、Boss。
2. **角色保真度是硬指标。** 用户给了参考图，就以参考图为准；不要用“差不多可爱”的通用像素小人替代。怪物可以自由发挥。
3. **像素游戏怕“比例漂移”。** 同一角色的所有动画必须共用一个世界缩放，只允许脚底对齐偏移不同；不能按每套动画的包围盒分别缩放。
4. **可读性优先于细节。** 角色轮廓、平台边、危险物、可交互物，在 1 倍画面下必须先看清，再谈纹理。
5. **UI 不遮挡战斗。** 像素动作游戏的有效可玩区必须独立；左右信息栏和中间世界分开，不要用半透明面板盖住敌人。
6. **每个结论都要有运行时证据。** 节点数、截图、日志、导出包冒烟，四者至少有两个，不能只看代码“应该没问题”。

## 1. 开工前先定 6 个参数

先把这些写进 `docs/PROGRESS.md`，中途不要反复改：

| 参数 | 建议 | 本案例 |
| --- | --- | --- |
| 逻辑分辨率 | 16:9，640×360 或 320×180 | 1280×720 窗口，世界区 680×720 |
| 像素尺度 | 角色 48/64/96 px 高；地块 16/32 | 主角约 96 px 高，敌人 64–160 px |
| 相机取景 | 一屏能看清 2–4 个敌人 | 初始 680 px 宽，后按侧栏缩窄 |
| 输入 | 键盘 + 手柄 + 触屏 | A/D、Space、Shift、J/I/K、E、Tab、Esc |
| 一局长度 | 5–15 分钟 | 5–9 个房间 + Boss + 商店 |
| 目标平台 | Windows 优先，Android 后补 | Windows 已出包；Android 模板待装 |

像素尺度不要中途从 32 改成 48；一旦改，所有碰撞、平台、UI 间距都要重调。

## 2. 逻辑分辨率与渲染设置

Godot 4 推荐：

```ini
[display]
window/size/viewport_width=1280
window/size/viewport_height=720
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"

[rendering]
textures/canvas_textures/default_texture_filter=0   # Nearest
```

- 世界贴图用 Nearest，关闭 mipmap；UI 文字可以用更高分辨率字体，不要强行像素化。
- 相机“拉近”优先改 **SubViewport 的可视宽度**，不要缩放 UI。UI 缩放会糊，文字也会变形。
- 位置尽量落在整数像素；相机平滑跟随会产生亚像素，像素风可接受轻微抖动，但角色脚底和平台边缘要稳。
- 不要在游戏运行时用非整数缩放角色；如果必须缩放，至少保持同一角色所有动画一致。

## 3. 像素美术与动画管线

### 3.1 参考图 → 静态站姿 → 动画

正确顺序：

1. 收集用户参考图，确认发型、耳朵、衣服、尾巴、鞋子、配色。
2. 先做**正面/侧面中性站姿**，脚底完整、全身入镜、背景干净。
3. 用站姿做 idle 的首末帧，再做 walk / jump / attack。
4. 不要拿行走帧当 idle；这是“站立像走路”的根因。
5. 每个动作单独目录：`assets/generated/cat_body/anim/<name>/f00.png` …
6. 记录每套的 fps、有效帧、命中帧、碰撞盒；不要只靠肉眼看。

### 3.2 生成视频/序列帧时的硬约束

- **立项先出多档比例试稿（重设头身比，而非直接缩图）**：使用 `forge.bat char-sheet` 对比 `32x48`（地图小人）、`64x96`（横版中精度）、`96x128`（高细节动作），确认尺度后锁死不改。
- **角色目标尺寸与动画画布留白分离（禁止逐帧 tight-crop）**：例如角色占 `96×128`，先用 `forge.bat char-pad --tier 96x128 --video-scale 4` 将其按固定脚底坐标（如 `y=144`）垫入 `160×160` 留白画布，给抬手、挥砍、尾巴留足空间；生成与抽帧全程保持统一 `160×160` 画布和固定枢轴。
- 用图生视频时，**首帧和末帧都要锁同一张站姿**（flf2v，first=last），否则模型会慢慢推近、拉远或改构图；优先用 `forge.bat char-sample --strategy preserve_ends` 保留首末帧抽 6/8/12/16 帧并直接导出 `.tres`。
- 固定机位、固定焦距、全身入镜、脚底不裁切；背景用纯绿或纯洋红，别用和角色相近的灰绿。
- 每个片段只做一个动作，不要在一个 clip 里让角色转身 + 走 + 攻击。
- 生成后先看漂移：抽首/中/末帧比较 SSIM 或直接叠图；低于约 0.75 的片段不要硬用。
- 视频转帧后统一脚底基线（用 `qa_strip.png` 红线验收），不要逐帧各自缩放或各自裁边。

### 3.2.1 2.5D 正交像素场景分层与无限扩图（`pixel_scene`）

- 适用于顶视角城镇、固定探索房等整图场景：正交无透视底图 → 同参考原位抽取 `#FF00FF` 前景物件层 → `forge.bat scene-slice` 按真实非透明轮廓切片（不截断屋顶/树冠）并计算脚底枢轴与底部 30% 碰撞盒 → `forge.bat scene-to-godot` 一键导出 `y_sort_enabled = true` 的 `StaticBody2D` 场景。
- 需要横/纵向无缝外扩地图时，使用 `forge.bat scene-tile-prep --overlap 0.30` 与 `scene-tile-stitch` 保留 30% 重叠区切片拼接并看 `qa_seam.png` 验收接缝。

### 3.3 抠图（透明 PNG）

不要只用“全图绿幕阈值”。可靠流程：

1. 每帧取边框像素的中位数作为背景色，适应不同光照。
2. 从边缘做 flood fill，距离阈值约 60；只删与边缘连通的背景，保留角色内部的深色。
3. 对边缘做 despill（去绿/去洋红），再收 1 px 半透明脏边。
4. 检查深色衣服、白鞋、粉耳朵有没有被误删；灰绿背景和近黑背景最容易翻车。
5. 输出 RGBA PNG；不要用 JPG 再转 PNG。
6. 保留原始生成图与处理脚本，生成结果不要当源文件。

### 3.4 全局缩放 + 脚底对齐（关键）

错误做法：每套动画按自己的 union bbox 算一个 scale。结果是 idle 一套、walk 一套、attack 一套，切换时角色突然缩小/变大。

正确做法：

```gdscript
const SPRITE_H: float = 96.0
var tex_h: float = float(texture.get_height())
var s: float = SPRITE_H / tex_h
_sprite.scale = Vector2.ONE * s
# 只调 offset，让脚底对齐；不要每套再乘 0.94
_sprite.offset = Vector2(0.0, (tex_h * 0.5) - foot_y)
```

- 所有动画共用 `_anim_scale`。
- 切换动画时不要加过渡缩放；透明度/闪光可以过渡，比例不行。
- 攻击判定用“每帧 hitbox 表”，不要用一个固定大盒覆盖整段动画。

## 4. Godot 2D 工程结构

推荐主场景：

```text
Main (Node)
├─ WorldView (SubViewportContainer)
│  └─ SubViewport (680×720)
│     └─ GameWorld (Node2D)
│        ├─ Room
│        ├─ Player
│        ├─ Enemies
│        └─ Camera2D
├─ HUDLayer (CanvasLayer)
│  └─ HUD (Control)
└─ ScreenLayer (CanvasLayer)
```

- `Main` 负责标题、选人、存档、设置、暂停菜单。
- `GameWorld` 只负责一局：房间、玩家、敌人、掉落、Boss。
- HUD 独立 CanvasLayer，`process_mode = ALWAYS`，否则暂停时 HUD 不刷新。
- 左右侧栏放在 `WorldView` 外；中间 SubViewport 只渲染世界。
- UI 挂到 `get_tree().root` 时，`add_child.call_deferred()` 有竞态风险；如果出现 HUD 没进树，改为立即 `add_child()` 并确认没有“parent busy”错误。

## 5. 角色控制与战斗

### 5.1 移动手感

- `CharacterBody2D` + `move_and_slide()`。
- 加速度/减速度分开；空中控制略低于地面。
- 土狼时间（coyote time）约 0.08–0.12s；跳跃缓冲约 0.10–0.15s。
- 二段跳、冲刺要有输入锁存，不能要求玩家在精确帧按下。
- 触屏用虚拟摇杆/按钮时，和键盘共用同一套动作名，不要写第二套逻辑。

### 5.2 攻击表

每个攻击用数据表驱动，而不是 if/else 堆帧数。**正式迭代期统一把攻击配置存为 `res://data/attacks/*.tres`（自定义 `Resource`）或 `res://data/attacks.json`**，逻辑脚本只做强类型读取（以下为字段结构示意）：

```json
{
  "bite": {
    "fps": 11.0,
    "active": [1, 3],
    "reach": [28, 44, 48, 38, 28, 26],
    "size": [46, 34],
    "cooldown": 0.52,
    "knockback": 190.0
  }
}
```

- 每帧根据 `reach[i]` 生成 hitbox，位置跟随朝向。
- 攻击前摇、命中、后摇分开；命中后加 hitstop（0.03–0.08s）和轻微屏幕震动。
- 玩家和敌人都要有受击无敌帧（约 0.2–0.3s），否则多段伤害会瞬间秒杀。
- 敌人被重击时把击退向量限制在房间边界内；否则会飞出画面。尾击等大击退要单独降数值。
- Boss 被反推出场外要有兜底：掉出边界后拉回最近地面/出生点，并给短暂眩晕。

### 5.3 完美反击/盾反

- 只有真正进入攻击判定的前几帧才算完美窗口，蓄力期不算。
- 完美反击可以接“撞墙眩晕”“反弹子弹”“处决”，但必须先保证普通反击也能正常结算。
- 反击伤害和反击位移分开测试；不要用同一个变量同时控制。

## 6. 相机、房间与关卡

- `Camera2D` 跟随玩家，设置左右/上下 limit；房间切换时先设 bounds 再移动玩家。
- 相机平滑速度 4–8；像素风不要用过低平滑，否则画面永远在漂。
- 一屏 2–4 个敌人最舒服；超过 5 个近战会变成数值墙。
- 房间池手写：入口、走廊、战斗房、商店、Boss、出口。随机只随机“顺序 + 变体”，不要随机到无法通过的组合。
- 平台/地面与背景的对比要够；红肉壁背景上用粉色平台会看不清，至少加暗边或亮边。
- 危险物（酸液、刺、激光）用高饱和色 + 闪烁/粒子，不要只靠形状。

## 7. UI：左右侧栏 + 中间世界

推荐 1280×720：

| 区域 | 宽度 | 内容 |
| --- | --- | --- |
| 左侧 HUD | 300 | 头像、HP/盾、金币/干粮/基因、当前器官、技能、背包/基因/暂停 |
| 中间世界 | 680 | SubViewport，可操作区 |
| 右侧 Kate | 300 | 立绘、表情、活动文本、器官刺激条 |

- 所有文字/图标放在面板内沿 20–32 px 安全区，长文本自动缩号或换行。
- 技能图标 48–56 px；不要再给图标套 48 px 九宫格槽。九宫格边距 24+24=48 时没有中心区，会渲染成整块奶白方块。
- 技能槽直接：

```gdscript
var box: Control = Control.new()
box.custom_minimum_size = Vector2(48.0, 48.0)
box.add_child(icon)   # TextureRect
box.add_child(pie)    # 冷却扇形
box.add_child(badge)  # 层数 Label
```

- 冷却用扇形遮罩或 `draw_arc`，不要用整块半透明黑盖住图标。
- 对话/商店/背包是模态层时，暂停世界；关闭后恢复。暂停状态要可读回，不要只改一个布尔。
- 触屏按钮至少 44×44，放在拇指区；不要和键盘提示混在同一行。

## 8. 音频

- 环境音只保留用户指定的一条；不要“好心”叠加呼吸、风声、底噪。
- 一个 `AudioStreamPlayer`，`bus=Ambient`，`volume_db=-19`，`loop=true`；MP3 还要设 `loop_offset=0`。
- 对话暂停整棵树时，音频会暂停；关闭对话后检查 `playing=true`、`stream_paused=false`、`playback_position>0`。
- 受击/反击/完美反击分别用不同 SFX；音量基于实测峰值调，不靠猜。
- 删除旧音频时，保留文件可以，但代码引用必须清空；用运行时全树检查确认没有 legacy 播放器。

## 9. 存档、难度与元进度

- 用 `ConfigFile`，带 `version`；字段只增不删，旧档读不到就给默认值。
- 难度顺序解锁：
  - `max_cleared_difficulty = -1` 表示还没通关。
  - 难度 0 始终开放；难度 N 需要 `max_cleared >= N-1`。
  - `record_clear` 只提升，不下降；`selected` 每次加载 clamp 到已解锁上限。
  - 旧档迁移：没有新字段时，按 `clears>0` 和旧 `selected` 推导，不要一刀切清零。
- 测试矩阵至少覆盖：未通关、通关 0、通关 1、最高难度。
- 测试后恢复 meta：备份 `meta_progress.cfg`，验证完写回 `max=-1 / clears=0 / selected=0`，并删除测试存档。
- 不要把测试用 `max_cleared` / 金币 / 遗物留在用户档里。

## 10. 验证闭环（每次改动都走）

1. **静态**：`script_patch` / 编辑器 diagnostics 为 `[]`。
2. **启动**：`project_run` 后 `game_status=live`、`recent_errors` 为空。
3. **节点级**：`game_eval` 读关键节点、数量、路径、属性，不靠截图猜。
4. **视觉**：`editor_screenshot(source="game")`，看 HUD、角色比例、平台可读性、是否白块。
5. **日志**：读 game/editor 日志，确认没有新增脚本错误。
6. **导出**：Windows `--export-release`，再对 exe 跑 `--headless --quit-after 120`；退出码 0 且日志干净才算通过。
7. **记录**：把证据写进 `docs/PROGRESS.md`，包括截图路径、数值、构建大小。

已知本机导出坑：
- Spine GDExtension 在导出结束阶段可能崩溃，导出命令 exit 1，但 `savepack` 已完成；以 exe/pck 时间戳 + 冒烟 exit 0 为准。
- Android 只有 Windows 导出模板时无法出 APK；不要声称已出 Android 包。
- ffmpeg 不能直接写 E: 盘时，先写 `D:\videoout\frames\` 再复制。

## 11. 高频坑清单

- **GDScript 远程 eval 缩进**：多行代码混用空格和 tab 会 `Parser Error`，游戏停在 debugger break；用 tab，或写单行分号。这不是项目脚本错误，别乱改项目。
- **九宫格槽**：`patch_margin*2 >= 尺寸` 时没有中心区，整块变色。
- **每套动画各自缩放**：切换时缩小；改成全局 scale + 脚底 offset。
- **idle 用行走帧**：站立永远像走路；重新生成中性站姿。
- **图生视频推近**：首末帧不一致会慢慢 zoom；用 flf2v 锁首末帧。
- **绿幕抠图**：灰绿/近黑背景用全局阈值会漏；用边框中位数 + 连通域 flood fill。
- **重击飞出画面**：击退不 clamp；给敌人传房间 bounds，并在 `_physics_process` 里钳制。
- **HUD 没挂上**：`add_child.call_deferred` 与暂停/场景释放竞态；改为立即 add_child，并读回 `is_inside_tree`。
- **ConfigFile 默认 null**：`get_value("keys", action, null)` 会被当成“没有默认值”，旧档缺段时刷错误；默认给 `{}`。
- **测试档污染**：验证难度/金币后一定恢复 meta，并删除 `user://save_*.cfg`。
- **导出包没更新**：导出命令 exit 1 时不要只看返回码；检查 exe/pck 时间戳和大小。

## 12. 开工/收工检查表

开工：
- [ ] 已按 `godot-4-development` §0.4 明确项目背景（版本、平台、分辨率、原型期/迭代期）及像素尺度、相机取景。
- [ ] 标准五目录（`assets/`、`scenes/`、`scripts/`、`data/`、`autoloads/`）与 Godot 官方 `.gitignore` 已就位，无超 100 MB 大文件入库。
- [ ] 用户参考图已收集；角色保真度标准已确认。
- [ ] 已有一个可玩竖切的范围，不是“整个游戏”。

角色：
- [ ] 中性站姿脚底完整、背景干净。
- [ ] 所有动画共用全局 scale；切换无缩放跳变。
- [ ] 攻击有逐帧 hitbox、冷却、击退、无敌帧。
- [ ] 敌人击退不越界；Boss 有掉出恢复。

画面：
- [ ] 左右 UI 与中间世界分离，UI 不遮战斗。
- [ ] 平台/危险物在 1 倍画面可读。
- [ ] 技能槽无九宫格白块；长文本不越界。

系统：
- [ ] 环境音只有指定的一条；暂停/恢复可读回。
- [ ] 难度顺序解锁 + 旧档迁移；测试矩阵通过。
- [ ] 测试 meta/存档已清理。

交付：
- [ ] 所有 `.gd` 遵守显式静态类型、≤ 250 行（超限已提议拆组件）、数据已分离至 `res://data/`。
- [ ] 编辑器 diagnostics 空；运行无新增错误。
- [ ] 截图/节点读回/日志至少两套证据。
- [ ] Windows exe + pck 已重导；冒烟 exit 0。
- [ ] 文档记录改动、验证、已知限制，并已提醒用户在 GitHub Desktop Commit & Push（附规范 Commit 备注）。
