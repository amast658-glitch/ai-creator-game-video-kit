# 音视频合成、本地媒体代理与字幕规范

## 1. 本地 Windows 绝对路径自动代理机制
Remotion 运行在无头 Chromium 中，浏览器沙箱无法直接稳定读取 `D:\...` 本地磁盘路径并支持随机 Seek。
`D:\videoout\remotion_studio\scripts\render.mjs` 会在渲染前自动：
1. 递归扫描传入 `--props` JSON 中的所有字符串字段；
2. 识别本地存在的媒体文件（`.mp4/.mov/.webm/.mkv/.mp3/.wav/.m4a/.aac/.ogg/.png/.jpg/.jpeg/.webp/.svg/.gif`）；
3. 启动临时 `http://127.0.0.1:<port>` 本地服务器，支持 `Accept-Ranges: bytes` 与 `206 Partial Content` 分片读取；
4. 自动把 JSON 中的磁盘路径替换为本地 HTTP 流地址，渲染结束后自动关闭服务器。

因此：**写 JSON Props 时直接填 Windows 绝对路径（正斜杠或双反斜杠均可）即可，无需手动拷贝文件到 `public/`。**

## 2. 视频与音频组件准则
- **视频剪辑使用 `<StudioVideo>`（`src/components/StudioVideo.tsx`）**：
  - 默认封装 Remotion `<Html5Video>`（将 `startFrom` 帧号映射为 `trimBefore`），由系统 Chrome 直接解码本地 HTTP Range 流，在 Windows 沙箱内无需依赖 `remotion.exe` / `ffprobe.exe` 即可稳定渲染静帧与 MP4。
  - 若在非沙箱环境下需要高并发逐帧抽离，可传入 `offthread` 属性切换至 `<OffthreadVideo>`。
- **双模音频合流**：
  - 沙箱外运行时直接走 `renderMedia` 原生音视频混合；
  - 当 `render.cmd` 检测到 Remotion 自带 compositor 不可用时，会自动通过 `renderFrames` 出 JPEG 序列帧，并由静态 `C:\ffmpeg\ffmpeg.exe` 按时间轴自动提取并混合各片段音轨与 BGM（支持 `fadeOutSec` 尾音淡出）。
- **背景音乐使用 `<Audio>`**：
  - 建议音量设为 `0.15 ~ 0.30`，避免盖过人声对白；
  - 可用 `interpolate(frame, [durationInFrames - fadeFrames, durationInFrames], [baseVol, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })` 实现平滑收尾淡出。

## 3. 字幕数据格式（`captions`）
内置 `CaptionOverlay` 组件接收按时间排序的数组：
```json
[
  {
    "startSec": 0.4,
    "endSec": 2.6,
    "text": "用 React 代码精准控制每一帧动画",
    "emphasis": "React 代码"
  }
]
```
- `emphasis` 为可选子串；若存在于 `text` 中，会自动以主题强调色 `accentColor` 加粗高亮显示。
- 字体已统一锁定为 `'Noto Sans SC', 'Microsoft YaHei', 'PingFang SC', sans-serif`，避免 Windows 无头环境中文乱码或方块字。
