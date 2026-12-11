---
name: game-asset-forge
description: Generate and integrate game assets (icons, props, characters, tiles, UI, backgrounds, 8-direction sprites, maps, music, SFX) with the local ComfyUI image pipelines and the 游戏素材大师 plugin, then export them into a Godot project. Use for any game art / asset / sprite / tileset / game-audio request, especially inside a Godot project.
---

# Game asset forge (local ComfyUI + 游戏素材大师 → Godot)

Two local systems cooperate. Pick the right one per asset type; never duplicate work.

| Need | Use | Cost |
|---|---|---|
| Icon, item, prop, tile texture, UI, VFX, pixel art, turnaround | **forge** (`D:\videoout\godot_asset_forge`, local ComfyUI, Qwen-Image 2.1 default / Krea2 fallback) | free, ~10–40 s / 768px image |
| High-craft **2D anime portraits, dialogue busts, story CGs, key art, poster text** | **MOSS-Image** on unified G313 via `comfyui-bridge` (`Moss-OneObsession` / `Hassaku` / `dirtyMossV2` + `SpectrumMOSSImageManual`, 25 steps `er_sde`) | free, ~30–43 s / 1024px image |
| 8-direction walk sprites, rigged animation, sequence frames | **游戏素材大师** `sprite` / `rig` / `sequence` modules | local if image backend is ComfyUI, otherwise cloud |
| Top-down / 45° tile maps | **游戏素材大师** `map` / `iso` modules (local) + forge tiles | free |
| Music, SFX | **游戏素材大师** `music` / `sfx` modules | cloud, billed |
| Scene wiring, SpriteFrames, TileSet, import settings | Godot Creator mode's Godot tools, or the forge manifest | free |

## 0. Before generating anything

1. Find the target Godot project: look for `project.godot` upward from the cwd; if there are several or none, ask the user.
2. Read the project's art context: existing `assets/` folders, resolutions, palette, naming style, target pixel scale, and whether the game is pixel-art or hand-painted. Do not invent a new style if the project already has one. When analyzing art references or judging visual polish, follow **`game-dev-taste`** (focus on silhouette, proportion, detail density, value/color hierarchy, and visual unity before adding surface effects; avoid vague adjectives like "精致/高级").
3. Confirm with the user (one compact question set):
   - exact asset list and target sizes;
   - art style preset (`handpainted` / `pixel` / `anime` / `dark` / `chibi` / `flat` / `stylized3d`);
   - transparent background needed? (icons/props/characters yes; backgrounds no);
   - for `游戏素材大师` modules: review mode `auto` or `manual`;
   - for music/SFX: confirm the cloud cost before submitting.
4. Prefer batch generation from a pack spec over many one-off calls.

## 1. Static images — forge

Working directory: `D:\videoout\godot_asset_forge`. Wrapper: `forge.bat` (any cwd).

```bat
forge.bat probe
forge.bat discover
forge.bat gen --prompt "一瓶红色治疗药水，软木塞，玻璃高光" --type icon --style handpainted --name potion_health --pack dungeon_crawler
forge.bat gen --prompt "红色治疗药水" --type icon --style pixel --pixel 32 --palette 16 --scale 4 --pack pixel_dungeon
forge.bat pack --spec tasks\example_pack.json --godot-project "D:\path\to\godot_project"
forge.bat --backend krea gen ...      :: Krea2 fallback (port 8188)
```

- Both **Qwen-Image 2.1** (default) and **Krea2 Kroma** (`--backend krea`) now run on the unified
  `D:\videoout\ComfyUI_windows_portable-G313` instance (ComfyUI `0.47.0+`, port `8188`).
- `gen` and `pack` take 10–40 s per asset; run them as a **background job** and poll.
- Use `--pixel N --palette M --scale S` for pixel art: model output is snapped to an N×N logical grid, quantized and nearest-upscaled.
- Green subjects (slime, green clothes) automatically switch the backdrop to magenta so chroma keying does not erase the subject; still check the alpha.
- Use `--godot-project` only when the target is known; otherwise assets land in `out\<pack>\` and can be copied later.
- Before showing a result, open it with `read_file`: check silhouette, transparency, stray background, text/watermark, hands/eyes, and that the subject is not cropped.
- When a high-craft portrait/CG/key-art has a localized defect (bad hand, crooked eye, stray text/watermark, clipped edge), use the global `image-qa-repair` skill (`D:\videoout\image_qa_repair\repair.cmd`) to surgically fix only the broken region in ~20s instead of discarding a good composition. Re-run only a fundamentally failed asset (same command with a new seed); never regenerate the whole pack for one bad image.

### Pack spec (batch)

`tasks\example_pack.json` shows the schema. Minimum:

```json
{
  "pack": "dungeon_crawler",
  "style": "handpainted",
  "style_bible": "统一的暗黑奇幻手绘风格，冷色环境光，清晰轮廓",
  "seed": 20261106,
  "assets": [
    {"id": "potion_health", "type": "icon", "prompt": "红色治疗药水，软木塞", "tags": ["consumable"]},
    {"id": "wall_stone", "type": "tile", "prompt": "潮湿的深灰石墙，四方连续", "size": [512, 512], "tile": [64, 64]},
    {"id": "hero_portrait", "type": "portrait", "prompt": "年轻女性游侠，绿色斗篷"}
  ]
}
```

Supported `type`: `icon`, `item`, `character`, `portrait`, `background`, `tile`, `ui`, `vfx`, `concept`.
Per-asset overrides: `size`, `out_size`, `seed`, `steps`, `background`, `pixel_size`, `palette`, `pixel_scale`, `tile`, `tags`, `notes`.

### Optional advance paths

```bat
forge.bat turnaround --image D:\path\character.png --out out\hero_sheet.png
forge.bat upscale    --image out\potion_health.png --resolution 1024 --out out\potion_health@2x.png
```

`turnaround` uses the installed Krea2 four-view workflow (character sheet); `upscale` uses SeedVR2. Both are heavier (1–3 min) and optional.

### Pixel 2D Scene & Character Animation Pipeline (`pixel_scene` / `pixel_char`)

Set `VA_PYTHON=D:\hajimideal\.venv\Scripts\python.exe` when running `forge.bat` in shells where `python_embeded` PIL hits DLL init issues.

- **2.5D Orthogonal Pixel Scene Slicing + 30%-Overlap Expansion + Godot Y-Sort Export**:
  ```bat
  forge.bat scene-slice --fg town_fg_magenta.png --ground town_base.png --background magenta --out-dir scene_build
  forge.bat scene-tile-prep --base town_base.png --direction right --overlap 0.30 --out-dir tile_test
  forge.bat scene-tile-stitch --base town_base.png --expanded right_ext.png --direction right --overlap 0.30 --out stitched.png
  forge.bat scene-to-godot --manifest scene_build\scene_manifest.json --godot-project D:\path\proj --scene-name pixel_town --player-frames res://assets/sprites/hero/hero.tres --player-offset-y -64 --qa-out scene_build\qa_ysort.png --qa-sprite hero_f00.png
  ```
- **Character Proportion Tiers (`16x16`..`96x128`) + Padded Pivot Canvas + Preserve-Ends Video Sampling**:
  ```bat
  forge.bat char-sheet --tier 32x48=t1.png --tier 64x96=t2.png --tier 96x128=t3.png --out qa_proportions.png
  forge.bat char-pad --image hero_96x128.png --tier 96x128 --bg green --video-scale 4 --out-logical hero_160.png --out-video hero_640_fl2v.png
  forge.bat char-sample --input clip.mp4 --out-dir sampled --frames 12 --canvas 160x160 --foot-margin 16 --bg green --palette 40 --fps 6 --strategy preserve_ends --godot-project D:\path\proj --id hero_action
  ```

### Edits and variants (do not re-roll when a base exists)

Use Qwen-Image 2.1 editing for recolors, outfit/skin swaps, style changes and canvas reframing.
This keeps the same design instead of generating a new one:

```bat
forge.bat edit --image out\qwen_demo\potion_qwen.png --prompt "保持构图与光影，把药水改成深蓝色并加入蓝色符文" --background green --name potion_blue --pack qwen_edits
forge.bat variation --image out\qwen_demo\potion_qwen.png --prompt-template "保持瓶子造型，把药水改成{variant}色" --variants 红,蓝,紫 --background green --name potion --pack qwen_variants
forge.bat edit --image out\qwen_edit\potion_blue.png --prompt "保持药水瓶，扩展为宽幅横幅，左右补全背景" --reframe 1280x720 --background green --name potion_wide
```

- Put the invariants first: “保持脸部、发型、姿态、构图、光影、背景不变，只改……”. Vague edits drift.
- Prefer the **raw solid-background** source (`out\_raw\<pack>\<id>.png`); a keyed transparent PNG may be composited on white by ComfyUI and leave a white fringe.
- Edits default to `--background none` (keep the source composition). Pass `--background green|magenta|white` only when you want a transparent cutout.
- Green subject on a green backdrop loses its edge in chroma keying: ask for a magenta backdrop and use `--background magenta`.
- `--reframe WxH` re-composes at the target canvas; it is not mask-based pixel-perfect outpainting.
- In a pack spec, `"edit_from": "<reference.png>"` (plus optional `"edit_size": [1280,720]`) runs the edit pipeline for that asset, so a whole skin set is one `pack` call.

## 2. 8-direction sprites — 游戏素材大师

Always start with the plugin's fixed flow:

```
game_material({action:"intake", module:"sprite"})
```

Ask its questions plus review mode in one message. Then:

1. `createProject({name})` → `saveSettings` / `savePrompts` as needed;
2. `runTurnVideo` (turn mode, one MiniMax bill) or `runImages` (direct mode);
3. after every submit: `game_material({action:"wait", id})`;
4. `review` → inspect → `approve` (auto) or stop and show `openUrl` (manual);
5. `compose` for the sheet, `exportImages` for the zip;
6. copy the exported sheet/PNGs into the Godot project and wire `AnimatedSprite2D` / `Sprite2D`.

The plugin's image backend is configured to the local **Qwen-Image 2.1** ComfyUI
(`imageProvider=custom`, `customProtocol=comfyui`, `http://127.0.0.1:8188`, 768×768, 8 steps).
The server must be running; `forge.bat probe` starts/verifies it.
To move the plugin to Krea2 instead, run `forge.bat --backend krea gm-workflow` and apply its saveConfig.

```bat
forge.bat probe          :: starts/verifies unified G313 server on 8188
forge.bat gm-workflow    :: rewrite out\game_material_save_config.json for the selected backend
```

Then apply:

```
game_material({action:"call", method:"saveConfig", payload:<contents of out\game_material_save_config.json>})
game_material({action:"call", method:"testCustomImage"})
```

This changes the plugin-wide image backend (reversible; set `imageProvider` back to `ark` to restore).
The local workflow is text-to-image only: it does not consume reference images.

If a local turntable video already exists (from `video_agent`), `uploadVideo({projectId, key:"turn", name, data})` imports it instead of paying MiniMax.

## 3. Maps and tilesets — 游戏素材大师

- Read `game_material({action:"guide", topic:"map"})` (top-down) or `topic:"iso"` (45°) first.
- For top-down: `createMapProject` → `importMapTileset({data/path})` (or `composeMapAsset` for AI files) → `mapInspect` / `mapRender` + `read_image` → `applyMapOps` → `runMapExport`.
- For 45°: `createIsoProject` → `importIsoTileset` → `isoInspect` / `isoRender` → `applyIsoOps` → `runIsoExport`.
- Tiles for these editors can come from the forge (`--type tile`, square or iso material) or from built-in sample tilesets.
- Import the exported PNG/JSON into Godot; build the `TileSet` in Godot Creator mode (TileMapLayer) rather than hand-writing `.tres` unless the user asks.

## 4. Music and SFX — 游戏素材大师

- Read `game_material({action:"guide", topic:"music"})` / `topic:"sfx"` first.
- These are cloud, billed. Never submit without explicit user confirmation of cost.
- Music flow: `intake` → `createMusicJob` → `runMusicGeneration` (★billed) → `wait` → `renderMusicEdit` (local) → `exportMusic`.
- SFX flow: `intake` → `createSfxJob` → `runSfxGeneration` (★billed) → `wait` → `exportSfx`.
- Copy exported audio into `res://assets/audio/<pack>/`; keep the plugin `openUrl` in the final reply.

## 5. Godot export contract

The forge writes into the project (or `out\<pack>\assets\generated\<pack>\` without a project):

```
assets/generated/<pack>/
  <asset_id>.png
  manifest.json            # id, type, size, pivot, tags, prompt, seed, logical_size, tile
  README.md
```

- Keep `id` in `snake_case`; one pack per feature (`dungeon_crawler`, `ui_hud`, `pixel_props`).
- Pixel packs set the project setting `rendering/textures/canvas_textures/default_texture_filter=0` (Nearest) once; the forge backs up `project.godot` first.
- Use `manifest.json` to pick sprites/pivots in code; do not hardcode sizes twice.
- Animated frames: use the 游戏素材大师 `sequence` / `rig` modules (or generated PNG sequences), import the frames into Godot, and build `SpriteFrames` there (Godot Creator mode has the animation skills). The forge does not synthesise frame animations.
- Let Godot reimport the folder after files appear; then verify in the editor (or in Godot Creator mode read back the scene/resource).
- Never overwrite an existing asset with a different look without telling the user; regenerate with a new id instead.

## 6. Backends and operations

- **Unified Server**: Qwen-Image 2.1 (default), Krea2 Kroma (`--backend krea`), **MOSS-Image Anime stack** (`Moss-OneObsession` / `Hassaku` / `dirtyMossV2` + `SpectrumMOSSImageManual` + `Moss-漫转真real2anime`), plus `turnaround` and `upscale` all run on `D:\videoout\ComfyUI_windows_portable-G313` (ComfyUI `0.47.0+`, port **8188**); `comfyui_start()` or `forge.bat probe` starts/verifies it.
- **When to pick MOSS-Image vs Qwen/Krea2**:
  - Use **MOSS-Image (`OneObsession` / `Hassaku`)** for **2D anime character portraits, dialogue sprites, VN/story CGs, key art, and Chinese/English title posters** (`1024×1024` or `832×1216`, `EmptyFlux2LatentImage`, `CLIPLoader type="moss_image"`, `qwen3.5_9b_int8_convrot.safetensors`, `flux2-vae_small.safetensors`, `cfg=2.5`, `25 steps er_sde/simple`, ~30–43s with `SpectrumMOSSImageManual`). Visual workflow: `▶▷MOSS-Image-动漫双采高清流.json`.
  - Keep **Qwen-Image 2.1 / Krea2** for icons, props, seamless tiles, pixel art, quick edits/recolors, and Krea2 four-view turnaround sheets.
  - Always call `comfyui_free_vram()` when switching between MOSS (`qwen3.5_9b` 9 GB) and Qwen/Krea2 on 8 GB VRAM.
- A 768px image takes ~10–20 s (Qwen) or ~15–40 s (Krea2); a 1024px anime CG takes ~30–43 s (MOSS + Spectrum). Run batch packs in the background.
- The server should be started with UTF-8 (`PYTHONUTF8=1`, configured in `G313\launcher_config.json` and `forge.bat`).
- If a backend is offline or a model is missing, report it; do not invent workflow files or edit
  ComfyUI JSON on disk.

## 7. Quality gates

- Transparent assets: no green/white fringe, no opaque background patch; check the alpha edge at 100%.
- Icons/props: one subject, centered, full silhouette, readable at 25% size.
- Characters: full body in frame, feet not cropped, consistent outfit/colors across variants.
- Tiles: seamless (or the plugin's map editor handles seams); flat lighting; no single object baked in.
- Pixel art: logical size respected, limited palette, no anti-aliased blur at 1:1.
- Text/watermark/logo: reject and rerun; never ship an image with text unless requested.
- Record the seed and prompt in `manifest.json` so a rerun is reproducible.

## 8. Filing the result

Report to the user: pack path, asset table (id/type/size), any rejects/retries, plugin `openUrl` links for 游戏素材大师 work, and the Godot next step (reimport, wire scene). Do not claim a Godot import/visual verification that was not actually performed.

## 9. Antigravity 环境备忘（同步自 DSH）

- **工具差异**：Antigravity 中未挂载 DSH 专属的 `game_material` 插件工具；若需使用「游戏素材大师」的 Web GUI（八方向图选帧、45°/俯视地图编辑器、Spine 骨骼预览），请由用户在 DSH 中操作并导出文件，再交由 Antigravity 接入 Godot。
- **本机 ComfyUI 直连**：Antigravity 已挂载 **`comfyui-bridge` MCP 服务器**（宿主侧运行，彻底绕开沙箱终端 `python_embeded` 的 DLL 限制），可直接用 `comfyui_start` / `comfyui_run_prompt` / `comfyui_free_vram` 驱动本机 **MOSS-Image（二次元立绘/CG 首选）**、**Qwen-Image 2.1** 与 **Krea2（四视图/编辑）**；像素化/绿幕抠图后处理用系统 Python 3.14（含 `PIL`）或 Node 执行。
- **云端快速备选**：需要零显存占用快速试稿时也可直接调用内置 `image-generator` 或 `flow-bridge`（Google Flow）。
