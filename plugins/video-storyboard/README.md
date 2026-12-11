# Video Storyboard Plugin for Antigravity

Token-efficient video inspection plugin ported and upgraded from Coopanion's `cortico-world-storyboard`.

## Tools (via `video-storyboard` MCP server)

- `video_probe`: 0-vision-token inspection of duration, resolution, fps, audio/subtitle tracks, and shot cut count.
- `video_storyboard`: Compresses a video or time window into 1 contact-sheet PNG (burned-in cell numbers & timecodes) + text index with loudness envelopes and aligned subtitles.
- `video_zoom`: Zooms into a narrow time window with fewer, larger cells.
- `video_frame`: Captures a single crisp high-resolution frame (default up to 1280px wide) for reading code, error dialogs, or fine UI details.

## Key Upgrades

- 4-way async concurrency for frame extraction and loudness measurement.
- 30-minute temporary cache for remote `yt-dlp` downloads and `detectCuts` results.
- Automatic subtitle detection (explicit `.srt`/`.vtt`, adjacent `.srt`/`.vtt`, embedded subtitle stream, or `yt-dlp` subtitles).
- Always converts via `format=yuv420p` to prevent purple tint on HDR / 10-bit screen recordings.
