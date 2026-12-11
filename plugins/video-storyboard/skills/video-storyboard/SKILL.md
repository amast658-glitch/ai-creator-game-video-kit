---
name: video-storyboard
description: >-
  Token-efficient video inspection workflow using the video-storyboard MCP tools
  (video_probe, video_storyboard, video_zoom, video_frame). Use this skill whenever
  the user asks to inspect, summarize, debug, locate timestamps in, or QA-check a
  local video longer than ~20 seconds, a screen recording, a bug reproduction clip,
  a coding/game tutorial, a Bilibili BV ID, or a video URL.
---

# Video Storyboard Inspection Workflow

Use the `video-storyboard` MCP server tools to inspect videos at a fraction of the token cost of raw video ingestion, with pixel-burned cell numbers and timecodes for exact timestamp anchoring.

## When to Use Storyboard vs Native `read_file`

- **Use `video-storyboard` MCP tools** for:
  - Videos longer than ~20 seconds (screen recordings, tutorials, gameplay, talks, reviews).
  - Finding "what happens at minute X" or "where does bug/dialog Y appear".
  - Bilibili `BV...` IDs or `http(s)` video URLs.
  - Multi-shot consistency / drift QA (e.g. reviewing outputs from `video-orchestrator`).
- **Use native `read_file` directly on the video** when:
  - The clip is very short (≤ 15 seconds) AND motion fluidity or raw spoken audio nuance matters more than token savings.

## Standard 4-Stage Progressive Workflow

1. **Probe first (0 vision tokens)**
   - Call `video_probe(input)` to learn duration, resolution, fps, audio/subtitle presence, and shot cut count.
   - If the video is > 12 minutes, plan `from`/`to` slices (up to 12 minutes per storyboard call).

2. **Global scan (`video_storyboard`)**
   - Call `video_storyboard(input, ...)` to get ONE contact-sheet PNG + text timeline (`cell | time range | loudness bar | subtitles`).
   - Tuning parameters:
     - Slides, coding screencasts, or subtle UI demos: lower `threshold` to `0.08`–`0.15` and keep `sample: "last"` (captures completed text/slides).
     - Fast-cut videos / trailers / gameplay: `threshold: 0.3`–`0.4`, optionally `sample: "mid"` to avoid transition frames.
     - Longer windows (5–12 min): increase `cells` to `12` or `16` (`cols: 4`) — cost is per image, not per frame.

3. **Window zoom (`video_zoom`)**
   - Once the storyboard pinpoints the relevant cell(s), call `video_zoom(input, from, to, cells=6, width=420)` to inspect that 15–60 second window at higher temporal and visual density.
   - Because downloads and cut detection are cached for 30 minutes, follow-up `video_zoom` calls reuse cached data rapidly.

4. **Crisp single frame (`video_frame`)**
   - When you need to read small code lines, stack traces, UI labels, or pixel details at a specific second, call `video_frame(input, at="2:41", max_width=1280)` to pull one sharp high-res PNG.

## Reading the Output Effectively

- Match the **top-left burned label** (`5  2m41s`) directly to row `5` in the returned text index — never guess grid positions.
- Use the **loudness bar** (`▁▂▃▄▅▆▇ dB`) to distinguish silent pauses, voice segments, and loud/action sections even without subtitles.
- If a `.srt` / `.vtt` sits next to the video or the container has an embedded text subtitle track, subtitles are automatically aligned into the index; pass `srt` explicitly only if the subtitle file is stored elsewhere.
