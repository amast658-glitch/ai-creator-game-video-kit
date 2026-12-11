# 内置 4 大模板 Props 契约与示例

公共字段说明：
- `aspect`: `"16:9"` | `"9:16"` | `"1:1"`（默认 `"16:9"`，`ShortCaption` 默认 `"9:16"`）
- `resolution`: `"720p"` | `"1080p"`（默认 `"1080p"`，快速草稿预览可用 `"720p"`）
- `fps`: 帧率，默认 `30`

---

## 1. `AigcPackager`（AI 视频精装合辑）
```json
{
  "aspect": "16:9",
  "resolution": "1080p",
  "fps": 30,
  "title": "霓虹雨夜侦探",
  "subtitle": "ComfyUI MiniMax H3 × Remotion 精装",
  "introDurationSec": 2.0,
  "outroText": "未完待续",
  "outroSubtext": "Made with Local AI Pipeline",
  "outroDurationSec": 1.8,
  "accentColor": "#38BDF8",
  "watermark": "@Studio",
  "clips": [
    {
      "src": "D:/videoout/flf2v_i2i_lastframe_test.mp4",
      "durationSec": 4.0,
      "startFromSec": 0,
      "volume": 1,
      "label": "Scene 01",
      "transition": "fade",
      "transitionSec": 0.45
    }
  ],
  "captions": [
    { "startSec": 2.1, "endSec": 4.8, "text": "高一致性首尾帧生成与自动包装测试", "emphasis": "首尾帧生成" }
  ]
}
```

### 一键接力 `long-video-director` 产物：
```bat
"C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2\node.exe" D:\videoout\remotion_studio\scripts\pack_from_director.mjs --report D:\videoout\long_video_director\runs\demo\report.json --out D:\videoout\remotion_studio\specs\demo_pack.json --title "成片标题"
```

---

## 2. `GameShowcase`（游戏 PV / 角色系统展示）
```json
{
  "aspect": "16:9",
  "resolution": "1080p",
  "fps": 30,
  "gameTitle": "像素奇谭 · 原型实机",
  "tagline": "Godot 4 独立动作项目",
  "accentColor": "#F59E0B",
  "introDurationSec": 2.0,
  "slides": [
    {
      "title": "高机动连招系统",
      "subtitle": "闪避取消后摇 + 精确受击帧反馈",
      "mediaSrc": "D:/path/to/gameplay.mp4",
      "mediaType": "video",
      "badges": ["动作", "60 FPS", "像素风"],
      "stats": [
        { "label": "战斗节奏", "value": 94, "max": 100 },
        { "label": "操作手感", "value": 90, "max": 100 }
      ],
      "durationSec": 4.0
    }
  ],
  "ctaText": "加入愿望单",
  "outroDurationSec": 1.8
}
```

---

## 3. `MotionExplainer`（技术科普 / 代码 / 数据汇报）
支持 4 种 `scene.type`：`"title"` | `"bullets"` | `"code"` | `"metrics"`。
```json
{
  "aspect": "16:9",
  "resolution": "720p",
  "fps": 30,
  "watermark": "Antigravity Studio",
  "scenes": [
    {
      "type": "title",
      "heading": "Remotion 程序化视频管线",
      "subheading": "用 React 组件精确生成每一帧",
      "durationSec": 2.0,
      "transition": "fade"
    },
    {
      "type": "bullets",
      "heading": "核心优势",
      "items": ["帧级确定性渲染", "原生中文排版与动效字幕", "与 ComfyUI 显存零冲突"],
      "durationSec": 2.5,
      "transition": "slide"
    },
    {
      "type": "code",
      "heading": "帧驱动插值示例",
      "language": "tsx",
      "highlightLines": [2, 3],
      "code": "const frame = useCurrentFrame();\nconst opacity = interpolate(frame, [0, 15], [0, 1], { extrapolateRight: 'clamp' });\nreturn <div style={{ opacity }}>Hello Remotion</div>;",
      "durationSec": 2.5,
      "transition": "fade"
    },
    {
      "type": "metrics",
      "heading": "本地管线基准",
      "metrics": [
        { "label": "支持模板数", "value": 4, "unit": "套" },
        { "label": "默认帧率", "value": 30, "unit": "FPS" },
        { "label": "显存占用", "value": 0, "unit": "GB" }
      ],
      "durationSec": 2.2,
      "transition": "none"
    }
  ],
  "captions": [
    { "startSec": 0.3, "endSec": 2.2, "text": "欢迎使用本地 Remotion 视频工作台", "emphasis": "Remotion" }
  ]
}
```

---

## 4. `ShortCaption`（9:16 竖屏动效字幕）
```json
{
  "aspect": "9:16",
  "resolution": "1080p",
  "fps": 30,
  "durationSec": 6.0,
  "hookTitle": "为什么 AI 视频需要后期代码包装？",
  "bgMedia": {
    "src": "D:/path/to/bg.mp4",
    "type": "video",
    "volume": 0.4,
    "dimOpacity": 0.4
  },
  "accentColor": "#38BDF8",
  "captions": [
    { "startSec": 0.3, "endSec": 2.8, "text": "生成模型擅长出画面，但文字经常乱码", "emphasis": "文字经常乱码" },
    { "startSec": 2.9, "endSec": 5.7, "text": "用 Remotion 叠层包装，一次写好批量导出", "emphasis": "批量导出" }
  ]
}
```
