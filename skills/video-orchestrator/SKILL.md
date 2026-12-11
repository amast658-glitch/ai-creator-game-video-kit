---
name: video-orchestrator
description: Plan and generate long-form video with the local ComfyUI MiniMax H3 setup (segments, last-frame handoff, drift QA, ffmpeg concat). Use whenever the user asks for a local video longer than ~10s, a multi-scene clip, or consistent recurring characters across shots.
---

# Local long-video orchestration (ComfyUI MiniMax H3)

The tool lives at `D:\videoout\video_agent`. It discovers the installed workflows
and models itself, plans segments, generates them serially (one queue slot at a
time), hands the last frame to the next segment, retries OOM/timeout/drift, and
concats with ffmpeg. It never edits the ComfyUI installation or workflow JSON.

## Current single-server setup

- `8188` is the unified **ComfyUI_windows_portable-G313** (`0.47.0+`, with `.git`),
  which runs **MiniMax H3 (Heretic NVFP4)**, **MOSS-Image (OneObsession / Hassaku / dirtyMossV2 + Spectrum-MOSS + 漫转真)**,
  **Qwen Image 2.1**, **Krea2 (Kroma / 大师 V4 / AnyPaint / Edit V2)**,
  and **WeVisOne-VL** from one single instance and model store. (`ComfyUI-Image` has
  been retired and merged into G313. For pure-text / anime multi-shot long videos in Antigravity, prefer the newer `long-video-director` skill.)
- `video_agent/config.json` points `comfy_root`/`comfy_python` at `ComfyUI_windows_portable-G313`,
  so `va.bat` auto-starts the same unified server on port `8188`.
- Qwen prompt reverse in the web UI: use
  `▶▷Qwen3.5-提示词反推(4B-Image).json` (the original 9B workflow is kept only as
  a backup). The CLI/agent selects this 4B workflow automatically.
- `custom_nodes\TE_MAN` is installed in G313 for the MiniMax workflow's
  prompt-enhancement group (`TE_H3_Prompt_Enhancer`, `TE_prompt_text`,
  `TE_text_display`). If the UI shows those as missing, verify the folder exists,
  restart ComfyUI, and hard-refresh (`Ctrl+F5`). This group is separate from the
  Qwen reverse workflow.
- VRAM/RAM/GPU-temperature in the menu is provided by `ComfyUI-Crystools` (with
  `pynvml`/`py-cpuinfo`/`deepdiff`), installed in G313; if the monitor disappears,
  check Crystools settings and make sure `Refresh rate` is not 0.
- `comfyui-memory-buttons` (bottom-right `Unload` / `Free cache` buttons) and
  `ComfyUI-ClearCache-Heihe` are both installed in G313.

## When to use

- The user wants a locally generated video of more than ~10 seconds.
- The request needs several scenes/shots or character consistency across shots.
- The user provides a first frame and/or reference image(s) and a scene description.
- The user gives only a short idea: first compile it with `va.bat expand` (see
  “Prompt reverse” below), then generate.
- The user wants a specific ending frame or a controlled reveal: generate a Qwen
  tail frame, then use `last_frame` with MiniMax flf2v (see below).

## Procedure

1. Read `D:\videoout\video_agent\README.md` for the full task schema and the
   documented deviations from the original spec.
2. Write a task JSON (UTF-8) — for example `D:\videoout\video_agent\tasks\my_task.json`:

   ```json
   {
     "name": "my_30s",
     "total_duration_s": 30,
     "scenes": [{"desc": "中文场景描述，包含人物、动作、镜头、光线", "duration_s": 30}],
     "consistency": "strict",
     "needs_audio": true,
     "first_frame": "D:/path/to/first_frame.png",
     "reference_images": ["D:/path/to/character_ref.png"],
     "aspect_ratio": "9:16 (Portrait Widescreen)",
     "megapixels": 0.4
   }
   ```

   - One scene description can cover the whole duration; the planner splits it.
   - For a scene transition that must hit a specific picture, add
     `"scene_last_frames": {"1": "D:/path/target.png"}` (0-based scene index).
   - `consistency: "strict"` enables the semantic drift check (Qwen prompt-reverse
     + text overlap); it costs ~10s per segment.
   - Never put NSFW or disallowed content into the task.

3. Run it **in the background** — a 40s video takes about 20–30 minutes:

   ```
   cd /d D:\videoout\video_agent
   va.bat run --task tasks\my_task.json
   ```

   In DSH use a background job and poll its output. Do not block a foreground
   tool call for the whole render.

4. When it finishes, read `run_dir/report.json` and `report.md`. Report to the user:
   final `.mp4` path, actual duration, the per-segment table (mode/duration/attempts/
   drift score/seam SSIM/status), plus `errors`, `warnings`, and capability `gaps`.
   If `status` is `partial` or `failed`, quote the structured errors and do not
   claim success.

## Prompt reverse: simple idea → MiniMax H3 prompt (primary use)

The Qwen `prompt_reverse` workflow is **not primarily an image captioner**. Its
main job is to compile the user's short, plain-language idea into a complete
MiniMax H3 structured prompt. Image description is only the secondary use
(style calibration / drift QA).

Use `va.bat expand` for this. It runs the Qwen node in **text mode** (no image
needed), with the project's H3 compiler system prompt:

```bat
va.bat expand --prompt "一位黑发少女在工业废墟中向镜头挥手，10秒，无音乐，无字幕" --duration 10 --no-music --no-subtitles --output tasks\expanded.txt
```

The output must be used as the H3 prompt itself, with these six sections:

```text
subject_definitions:
<Subject 1>：...
summary:
...
retention_analysis:
...
detailed_description:
[Shot 1] At 0:00.000：...
[Shot 2] At ...：...
overall_soundscape:
...
non_diegetic_music:
N/A（无配乐）
```

After each `expand`, do a quick QA: `subject_definitions` must be non-empty,
all six sections must exist, and every `[Shot N]` timestamp must be **smaller
than the clip duration** (10s → 0:00/0:02.5/0:05/0:07.5, not 0:10). The 4B model
can occasionally slip; rerun or fix the text before using it.

For a long video, expand **per segment**, never once for the whole timeline:

1. Plan first: `va.bat plan --task tasks\my_task.json --json`; read the segment
   durations (usually `8 + 8 + 4` for 20s).
2. For each segment, write a short description of only that segment's action and
   continuity, then run `va.bat expand --prompt "<segment idea>" --duration <segment_s>`.
3. Add the results to the task in segment order:

   ```json
   "h3_prompts": [
     "<expanded H3 prompt for segment 1>",
     "<expanded H3 prompt for segment 2>",
     "<expanded H3 prompt for segment 3>"
   ]
   ```

4. `h3_prompts` must have exactly one entry per planned segment. The runner uses
   each entry verbatim instead of the automatic H3 wrapper.

Important: a pre-expanded `h3_prompts` entry bypasses the automatic style,
continuity and audio injection. The expanded text itself must therefore mention
the first-frame/previous-tail continuity, `无背景音乐` (keep ambience/action
audio), and `无字幕` when those are required. Do not paste a 20s timeline into
every 8s segment.

`va.bat reverse --image ...` is the secondary path: image → visual/style text,
used internally for style calibration and semantic drift. It is not a substitute
for the text-mode `expand` step.

## Qwen tail frame → MiniMax flf2v (controlled ending)

This is the tested “generate the expected last frame first” method. Prefer
**image-to-image**: edit the first frame with Qwen-Image 2.1 so the target keeps
the same composition, then let H3 flf2v fill the motion between first and last.

1. Generate the target tail frame **from the first frame**:

   ```bat
   python tools\qwen_tail.py --image "D:\path\first.jpg" --prompt "保持原图构图、人物、红色兜帽、白色上衣和背景不变，只让黑发女孩抬起头，狼耳女孩害羞用手背遮脸，尾巴轻摆，画面无字幕" --output D:\out\tail.png
   ```

   - Uses the installed Qwen-Image 2.1 “多合一图像编辑” workflow, only image1,
     original aspect ratio, 12 steps, 0.5MP input; the output is ~1280×1856.
   - The helper bypasses the **missing 9B prompt-enhancer branch**, feeds
     `TextEncodeQwenImage21` directly, replaces `SaveImageAdvanced` with plain
     `SaveImage`, and fixes the lowercase `qwen\...` UNET name.
   - The script frees the Qwen model when done.
   - If you omit `--image`, it falls back to Qwen T2I. That creates a **new
     composition**, so a close-up first frame → full-body tail will make H3 pull
     out. Use T2I only when the user has no first frame.

2. Put it in a task with `first_frame` and `last_frame`; use one `h3_prompts`
   entry for a single clip (≤10s). `last_frame` requires `first_frame`.

   ```json
   {
     "total_duration_s": 8,
     "scenes": [{"desc": "近距离肚脐特写 → 黑发女孩抬头、狼耳女孩遮脸", "duration_s": 8}],
     "first_frame": "D:/path/first.jpg",
     "last_frame": "D:/out/tail.png",
     "h3_prompts": ["<one expanded H3 prompt describing the transition>"],
     "needs_audio": true,
     "music": false
   }
   ```

   The planner switches the **final** segment to flf2v: for a single segment it
   uses first→last; for a 20s task it uses the previous segment's tail→last. The
   earlier segments stay i2v.

3. Run `va.bat run --task ...` as usual. The H3 prompt must describe the same-shot
   motion and the end state; `h3_prompts` is used verbatim.

Caveats from the experiment:

- i2i preserves the composition far better than T2I. The tested i2i target kept
  the close-up, red hood and white outfit; the following 8s flf2v stayed in the
  same shot, with no pull-out.
- i2i can still shift small details (a hand, a strap); inspect the target before
  spending H3 time.
- Keep `--image` input and `last_frame` at the source aspect ratio (2:3 here);
  flf2v crops/resizes to 9:16 internally. A 9:16 target is also fine.
- The `Qwen-Edit2511-GGUF` workflow still references missing models
  (`Qwen-Rapid-NSFW...`, `Qwen2.5-VL...`) and fails validation; that is a
  different workflow. The Qwen-Image 2.1 multi-edit path above uses the installed
  `qwen_image_2.1_int8_convrot` model and works.
- Free Qwen VRAM before flf2v (the helper does by default; `--keep-model` skips it).

Tested result: i2i target + 8s flf2v → 8.03s, 480×864, h264+AAC; the final pose
was reached while keeping the original close-up composition.

## Audio wording — do not conflate

- **“无音乐 / no music”** means remove non-diegetic background music only. Keep
  the audio track, ambient sound, action sound and any requested dialogue. Set
  `needs_audio: true` and `music: false`; never use `needs_audio: false` or
  ffmpeg `-an` for this.
- **“无音轨 / 静音 / silent”** means no audio track at all. Only then set
  `needs_audio: false` (concat uses `-an`).
- **“无字幕 / no subtitles”** only concerns subtitle streams or burned-in
  captions. It says nothing about the audio.
- When reporting, never present “no audio track” as satisfying “no music”.

## Useful commands

| Command | Purpose |
|---|---|
| `va.bat probe` | show root / ffmpeg / server / capabilities |
| `va.bat discover` | rescan workflows and models into `runs\resource_index.json` |
| `va.bat plan --task X.json --json` | preview the plan without generating |
| `va.bat run --task X.json --dry-run` | prepare (starts ComfyUI) and print the plan |
| `va.bat run --task X.json --limit 1` | smoke-test one segment |
| `va.bat run --task X.json --run-dir "runs\<dir>"` | resume an interrupted run |
| `va.bat status "runs\<dir>"` | print state/report summary |
| `va.bat expand --prompt "..." --duration 10` | compile a simple idea into a MiniMax H3 prompt |
| `python tools\qwen_tail.py --image first.jpg --prompt "..." --output X.png` | i2i target tail frame (preferred) |
| `python tools\qwen_tail.py --prompt "..." --output X.png` | t2i tail frame (fallback, new composition) |
| `va.bat reverse --image X.png --kind drift` | debug the image→style/drift reverse workflow |

## Hard facts

- Single segment hard cap **10s** at 24fps (frames snapped to the 17k+5 grid);
  default target 8s, minimum 4s; the planner merges tails shorter than 3s.
- One ComfyUI job at a time; the tool waits for an idle queue before submitting.
- Default resolution 0.4MP (`9:16` → 480×864). On the 8GB RTX 5060 an 8s segment
  takes about 3.5–4 minutes; a 40s / 5–6 segment run takes 20–30 minutes.
- The `prompt_reverse` workflow's primary use is **text-mode prompt compilation**
  (simple idea → H3 prompt); image captioning is only for style/drift QA. It
  references a 9B Qwen model that is not installed; the tool automatically
  substitutes the installed 4B model and logs it.
- Qwen loads from `<running ComfyUI>/models/LLM`; an `extra_model_paths.yaml`
  entry alone may not be enough because the node joins `models_dir` directly.
  If the 4B files are missing, copy or junction them into the running instance's
  `models/LLM` before retrying.
- `h3_prompts` is an optional task array; its length must equal the planned
  segment count, and each entry is used verbatim. Use `va.bat expand` to produce
  the entries, one per segment.
- If the planner returns errors (e.g. >12 segments, no first frame), relay them to
  the user and adjust the task — do not invent workflow files or edit JSON on disk.
