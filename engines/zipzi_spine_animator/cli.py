"""
zipzi-spine-animator CLI (cli.py)

Unified AI Spine 3.8 Modeling & Animation Engine pairing:
  - anime-part-splitter (PSD / Spine layers)
  - Zipzi 0.8 alpha (Local native headless OR Connected Desktop Editor)
  - Lossless Spine 4.3/4.2 -> Spine 3.8.75 Converter + official Spine.com 3.8.75 CLI Verifier
  - GPU Visual QA (Rig / Weights / Multi-frame Contact Sheets / Looping GIF / MP4)

Subcommands:
  probe        Check Python 3.14, zipzi/zipzi-native, GPU observation, Zipzi Editor, Spine 3.8 CLI, ffmpeg
  inspect      Inspect any .zipzi / .psd / Spine .json (or live Editor session) + render Rig QA sheet
  auto-rig     Scene A: PSD or anime-part-splitter dir -> full Zipzi rig + animations + QA + Spine 3.8 export
  animate-rig  Scene B: existing Spine 3.8 / .zipzi rig -> add smooth Bezier animation + QA + Spine 3.8 export
  export-38    Export any .zipzi (or live Zipzi Editor session) -> verified Spine 3.8.75 (.spine + .json + .atlas)
  convert-38   Convert an existing Spine 4.x export directory -> verified Spine 3.8.75
  render-qa    Render Rig / Weights / Animation Contact Sheet + GIF/MP4 from .zipzi or live Editor
  open-editor  Launch portable Zipzi 0.8 Desktop Editor (optionally opening a .zipzi file)
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

# Bootstrap isolated site-packages & local modules
_THIS_DIR = Path(__file__).resolve().parent
_SITE_PKGS = _THIS_DIR / "site-packages"
for _p in (str(_THIS_DIR), str(_SITE_PKGS)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import zipzi
from zipzi import values as v

from qa_renderer import find_ffmpeg, render_clip_qa, render_rig_qa_sheet, render_weights_qa_sheet
from rig_presets import animate_existing_rig, auto_rig_character
from runtime_bridge import (
    EDITOR_EXE,
    attach_or_create_session,
    list_all_bones,
    list_all_meshes,
    list_all_motions,
    list_all_parts,
    list_all_skins,
    list_all_slots,
    open_zipzi_runtime,
)
from spine38_converter import convert_zipzi_export_to_spine38, find_spine38_cli


def _resolve_input_from_dir(path: Path) -> tuple[Path, str]:
    """If user passes an anime-part-splitter output directory, auto-resolve its .psd and charName."""
    p = Path(path).resolve()
    if p.is_dir():
        manifest = p / "manifest.json"
        if manifest.is_file():
            m = json.loads(manifest.read_text(encoding="utf-8"))
            psd = m.get("outputs", {}).get("psd")
            cname = m.get("charName") or p.name
            if psd and Path(psd).is_file():
                return Path(psd), cname
        psds = list(p.glob("*.psd"))
        if psds:
            return psds[0], psds[0].stem
        jsons = [j for j in p.glob("*.json") if j.name not in ("manifest.json", "export-report.json", "conversion_report.json")]
        if jsons:
            return jsons[0], jsons[0].stem
        raise FileNotFoundError(f"No .psd or Spine .json found inside {p}")
    return p, p.stem


def cmd_probe(args: argparse.Namespace) -> None:
    spine_cli = find_spine38_cli(Path(args.spine38_dir) if args.spine38_dir else None)
    ffmpeg = find_ffmpeg()
    caps: list[str] = []
    local_ok = False
    local_err = None
    try:
        with open_zipzi_runtime("local") as rt:
            caps = list(rt.capabilities())
            local_ok = True
    except Exception as e:
        local_err = f"{type(e).__name__}: {e}"

    editor_running = False
    editor_sessions = 0
    try:
        with open_zipzi_runtime("connect") as rt:
            editor_sessions = len(rt.sessions.list())
            editor_running = True
    except Exception:
        pass

    info = {
        "python": sys.version.split()[0],
        "zipziModule": zipzi.__file__,
        "localNativeOk": local_ok,
        "localNativeError": local_err,
        "gpuObservation": "gpu_observation" in caps,
        "meshGenerate": "editor_mesh_generate" in caps,
        "capabilitiesCount": len(caps),
        "zipziEditorExe": str(EDITOR_EXE) if EDITOR_EXE.is_file() else None,
        "zipziEditorRunning": editor_running,
        "zipziEditorOpenSessions": editor_sessions,
        "spine38Cli": str(spine_cli) if spine_cli else None,
        "ffmpeg": ffmpeg,
    }
    print(json.dumps(info, indent=2, ensure_ascii=False))


def cmd_inspect(args: argparse.Namespace) -> None:
    src_path = Path(args.input).resolve() if args.input else None
    if src_path and src_path.is_dir():
        src_path, _ = _resolve_input_from_dir(src_path)

    with open_zipzi_runtime(args.mode) as rt:
        session = attach_or_create_session(rt, mode=args.mode, project_path=src_path)
        parts = list_all_parts(session)
        meshes = list_all_meshes(session)
        bones = list_all_bones(session)
        slots = list_all_slots(session)
        skins = list_all_skins(session)
        motions = list_all_motions(session)

        out: dict[str, Any] = {
            "mode": args.mode,
            "input": str(src_path) if src_path else "<connected-editor>",
            "parts": [{"id": p.id, "name": p.name} for p in parts],
            "meshCount": len(meshes),
            "meshes": [
                {
                    "id": m.id,
                    "name": m.name,
                    "vertices": len(m.vertex_ids),
                    "triangles": len(m.triangles),
                    "weighted": m.skinning is not None and len(m.skinning.vertices) > 0,
                    "drawOrder": m.draw_order,
                    "enabled": m.enabled,
                }
                for m in sorted(meshes, key=lambda x: x.draw_order or 0.0)
            ],
            "boneCount": len(bones),
            "bones": [
                {
                    "id": b.bone.id,
                    "name": b.bone.name,
                    "parentId": b.bone.parent_id,
                    "length": b.bone.length,
                }
                for b in bones
            ],
            "slotCount": len(slots),
            "skinCount": len(skins),
            "motions": [
                {
                    "id": m.id,
                    "name": m.name,
                    "duration": round(float(m.duration), 4),
                    "fps": m.fps,
                    "looping": m.looping,
                }
                for m in motions
            ],
        }

        if args.out:
            out_dir = Path(args.out).resolve()
            out_dir.mkdir(parents=True, exist_ok=True)
            rig_qa = render_rig_qa_sheet(session, out_dir / "qa_rig.png")
            out["qaRigSheet"] = str(rig_qa)
            w_qa = render_weights_qa_sheet(session, out_dir / "qa_weights.png")
            if w_qa:
                out["qaWeightsSheet"] = str(w_qa)
            (out_dir / "scene_inspect.json").write_text(
                json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8"
            )

    print(json.dumps(out, indent=2, ensure_ascii=False))


def cmd_auto_rig(args: argparse.Namespace) -> None:
    in_path, inferred_name = _resolve_input_from_dir(Path(args.input))
    char_name = args.name or inferred_name
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    anim_list = [a.strip() for a in args.animations.split(",") if a.strip()]

    zipzi_proj = out_dir / f"{char_name}.zipzi"
    export_4x_dir = out_dir / "zipzi_spine4x"
    spine38_dir = out_dir / "spine38"
    qa_dir = out_dir / "qa"

    with open_zipzi_runtime(args.mode) as rt:
        session = attach_or_create_session(rt, mode=args.mode, project_path=in_path)
        rig_report = auto_rig_character(
            session,
            char_name=char_name,
            animations=anim_list,
            remesh_deformables=not args.no_remesh,
        )

        # Save native .zipzi project (editable in Zipzi Desktop Editor!)
        if zipzi_proj.exists():
            zipzi_proj.unlink()
        with session.save(zipzi_proj) as job:
            save_rcpt = job.wait(timeout=120)

        # Visual QA sheets + preview GIFs
        qa_reports: dict[str, Any] = {}
        if not args.skip_qa and "gpu_observation" in rt.capabilities():
            qa_dir.mkdir(parents=True, exist_ok=True)
            qa_reports["rigSheet"] = str(render_rig_qa_sheet(session, qa_dir / "qa_rig.png"))
            w_sheet = render_weights_qa_sheet(session, qa_dir / "qa_weights.png")
            if w_sheet:
                qa_reports["weightsSheet"] = str(w_sheet)
            clip_qas = []
            for aname in rig_report["animations"]:
                clip_qas.append(
                    render_clip_qa(
                        session,
                        aname,
                        qa_dir,
                        prefix=f"qa_{aname}",
                        sheet_frames=args.qa_frames,
                        gif_fps=15,
                        max_side=480,
                        make_mp4=args.mp4,
                    )
                )
            qa_reports["clips"] = clip_qas

        # Export Spine 4.3 from Zipzi
        if export_4x_dir.exists():
            shutil.rmtree(export_4x_dir)
        export_4x_dir.mkdir(parents=True, exist_ok=True)
        with session.export(export_4x_dir, v.ExportFormat.SPINE) as job:
            exp_rcpt = job.wait(timeout=120)

    # Convert Spine 4.3 -> Verified Spine 3.8.75 (.spine + .json + .atlas + images/)
    conv_report = convert_zipzi_export_to_spine38(
        export_4x_dir,
        spine38_dir,
        name=char_name,
        clean_image_names=True,
        build_spine_project=not args.skip_spine_cli,
        pack_atlas_38=not args.skip_spine_cli,
        spine38_dir=Path(args.spine38_dir) if args.spine38_dir else None,
    )

    summary = {
        "workflow": "auto-rig",
        "charName": char_name,
        "input": str(in_path),
        "zipziProject": str(zipzi_proj),
        "savedPublished": bool(save_rcpt.get("published")),
        "rig": rig_report,
        "qa": qa_reports,
        "spine38": conv_report,
    }
    (out_dir / "pipeline_summary.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(json.dumps(summary, indent=2, ensure_ascii=False))


def cmd_animate_rig(args: argparse.Namespace) -> None:
    in_path, inferred_name = _resolve_input_from_dir(Path(args.input))
    char_name = args.name or inferred_name
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    zipzi_proj = out_dir / f"{char_name}.zipzi"
    export_4x_dir = out_dir / "zipzi_spine4x"
    spine38_dir = out_dir / "spine38"
    qa_dir = out_dir / "qa"

    with open_zipzi_runtime(args.mode) as rt:
        session = attach_or_create_session(rt, mode=args.mode, project_path=in_path)
        anim_report = animate_existing_rig(
            session,
            clip_name=args.clip_name,
            preset=args.preset,
            duration=args.duration,
        )

        if zipzi_proj.exists():
            zipzi_proj.unlink()
        with session.save(zipzi_proj) as job:
            job.wait(timeout=120)

        qa_reports: dict[str, Any] = {}
        if not args.skip_qa and "gpu_observation" in rt.capabilities():
            qa_dir.mkdir(parents=True, exist_ok=True)
            qa_reports["rigSheet"] = str(render_rig_qa_sheet(session, qa_dir / "qa_rig.png"))
            qa_reports["clip"] = render_clip_qa(
                session,
                args.clip_name,
                qa_dir,
                prefix=f"qa_{args.clip_name}",
                sheet_frames=args.qa_frames,
                gif_fps=15,
                max_side=480,
                make_mp4=args.mp4,
            )

        if export_4x_dir.exists():
            shutil.rmtree(export_4x_dir)
        export_4x_dir.mkdir(parents=True, exist_ok=True)
        with session.export(export_4x_dir, v.ExportFormat.SPINE) as job:
            job.wait(timeout=120)

    conv_report = convert_zipzi_export_to_spine38(
        export_4x_dir,
        spine38_dir,
        name=char_name,
        clean_image_names=True,
        build_spine_project=not args.skip_spine_cli,
        pack_atlas_38=not args.skip_spine_cli,
        spine38_dir=Path(args.spine38_dir) if args.spine38_dir else None,
    )

    summary = {
        "workflow": "animate-rig",
        "charName": char_name,
        "input": str(in_path),
        "zipziProject": str(zipzi_proj),
        "animation": anim_report,
        "qa": qa_reports,
        "spine38": conv_report,
    }
    (out_dir / "pipeline_summary.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(json.dumps(summary, indent=2, ensure_ascii=False))


def cmd_export_38(args: argparse.Namespace) -> None:
    src_path = Path(args.input).resolve() if args.input else None
    char_name = args.name or (src_path.stem if src_path else "character")
    out_dir = Path(args.out).resolve()
    export_4x_dir = out_dir / "_zipzi_export_4x"
    export_4x_dir.mkdir(parents=True, exist_ok=True)

    with open_zipzi_runtime(args.mode) as rt:
        session = attach_or_create_session(rt, mode=args.mode, project_path=src_path)
        with session.export(export_4x_dir, v.ExportFormat.SPINE) as job:
            job.wait(timeout=120)

    conv_report = convert_zipzi_export_to_spine38(
        export_4x_dir,
        out_dir,
        name=char_name,
        clean_image_names=True,
        build_spine_project=not args.skip_spine_cli,
        pack_atlas_38=not args.skip_spine_cli,
        spine38_dir=Path(args.spine38_dir) if args.spine38_dir else None,
    )
    print(json.dumps(conv_report, indent=2, ensure_ascii=False))


def cmd_convert_38(args: argparse.Namespace) -> None:
    rep = convert_zipzi_export_to_spine38(
        Path(args.input),
        Path(args.out),
        name=args.name,
        clean_image_names=not args.keep_raw_names,
        build_spine_project=not args.skip_spine_cli,
        pack_atlas_38=not args.skip_spine_cli,
        spine38_dir=Path(args.spine38_dir) if args.spine38_dir else None,
    )
    print(json.dumps(rep, indent=2, ensure_ascii=False))


def cmd_render_qa(args: argparse.Namespace) -> None:
    src_path = Path(args.input).resolve() if args.input else None
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    with open_zipzi_runtime(args.mode) as rt:
        session = attach_or_create_session(rt, mode=args.mode, project_path=src_path)
        res: dict[str, Any] = {
            "rigSheet": str(render_rig_qa_sheet(session, out_dir / "qa_rig.png"))
        }
        w_sheet = render_weights_qa_sheet(session, out_dir / "qa_weights.png")
        if w_sheet:
            res["weightsSheet"] = str(w_sheet)
        if args.clip:
            res["clip"] = render_clip_qa(
                session,
                args.clip,
                out_dir,
                prefix=f"qa_{args.clip}",
                sheet_frames=args.frames,
                gif_fps=args.fps,
                max_side=args.max_side,
                make_mp4=args.mp4,
            )
    print(json.dumps(res, indent=2, ensure_ascii=False))


def cmd_open_editor(args: argparse.Namespace) -> None:
    if not EDITOR_EXE.is_file():
        raise FileNotFoundError(f"Zipzi Editor executable not found at {EDITOR_EXE}")
    cmd = [str(EDITOR_EXE)]
    if args.file:
        cmd.append(str(Path(args.file).resolve()))
    subprocess.Popen(cmd, cwd=str(EDITOR_EXE.parent))
    print(json.dumps({"launched": cmd}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(prog="zipzi-spine", description="Zipzi 0.8 + Spine 3.8.75 AI Animation Engine")
    sub = parser.add_subparsers(dest="command", required=True)

    p_probe = sub.add_parser("probe", help="Check Zipzi SDK, GPU observation, Editor, and Spine 3.8 CLI")
    p_probe.add_argument("--spine38-dir", default=None)
    p_probe.set_defaults(func=cmd_probe)

    p_insp = sub.add_parser("inspect", help="Inspect a .zipzi / .psd / Spine .json or live Editor document")
    p_insp.add_argument("--input", default=None, help="Input .zipzi, .psd, Spine .json, or splitter output dir")
    p_insp.add_argument("--out", default=None, help="Optional dir to save qa_rig.png / qa_weights.png / scene_inspect.json")
    p_insp.add_argument("--mode", choices=("local", "connect"), default="local")
    p_insp.set_defaults(func=cmd_inspect)

    p_auto = sub.add_parser("auto-rig", help="Auto-rig PSD / anime-part-splitter output -> Spine 3.8.75")
    p_auto.add_argument("--input", required=True, help="PSD file or anime-part-splitter output directory")
    p_auto.add_argument("--out", required=True, help="Output workspace directory")
    p_auto.add_argument("--name", default=None, help="Character/skeleton name")
    p_auto.add_argument("--animations", default="idle,walk", help="Comma-separated presets (idle,walk)")
    p_auto.add_argument("--mode", choices=("local", "connect"), default="local")
    p_auto.add_argument("--no-remesh", action="store_true")
    p_auto.add_argument("--skip-qa", action="store_true")
    p_auto.add_argument("--qa-frames", type=int, default=8)
    p_auto.add_argument("--mp4", action="store_true")
    p_auto.add_argument("--skip-spine-cli", action="store_true")
    p_auto.add_argument("--spine38-dir", default=None)
    p_auto.set_defaults(func=cmd_auto_rig)

    p_anim = sub.add_parser("animate-rig", help="Add new AI animation to an existing Spine 3.8 / .zipzi rig")
    p_anim.add_argument("--input", required=True, help="Spine 3.8 .json or .zipzi file")
    p_anim.add_argument("--out", required=True, help="Output directory")
    p_anim.add_argument("--name", default=None)
    p_anim.add_argument("--clip-name", default="ai_idle")
    p_anim.add_argument("--preset", choices=("idle", "bounce"), default="idle")
    p_anim.add_argument("--duration", type=float, default=2.4)
    p_anim.add_argument("--mode", choices=("local", "connect"), default="local")
    p_anim.add_argument("--skip-qa", action="store_true")
    p_anim.add_argument("--qa-frames", type=int, default=8)
    p_anim.add_argument("--mp4", action="store_true")
    p_anim.add_argument("--skip-spine-cli", action="store_true")
    p_anim.add_argument("--spine38-dir", default=None)
    p_anim.set_defaults(func=cmd_animate_rig)

    p_exp = sub.add_parser("export-38", help="Export .zipzi or connected Editor session to Spine 3.8.75")
    p_exp.add_argument("--input", default=None, help="Input .zipzi (omit in --mode connect)")
    p_exp.add_argument("--out", required=True)
    p_exp.add_argument("--name", default=None)
    p_exp.add_argument("--mode", choices=("local", "connect"), default="local")
    p_exp.add_argument("--skip-spine-cli", action="store_true")
    p_exp.add_argument("--spine38-dir", default=None)
    p_exp.set_defaults(func=cmd_export_38)

    p_conv = sub.add_parser("convert-38", help="Convert an existing Spine 4.x export dir to Spine 3.8.75")
    p_conv.add_argument("--input", required=True)
    p_conv.add_argument("--out", required=True)
    p_conv.add_argument("--name", default="character")
    p_conv.add_argument("--keep-raw-names", action="store_true")
    p_conv.add_argument("--skip-spine-cli", action="store_true")
    p_conv.add_argument("--spine38-dir", default=None)
    p_conv.set_defaults(func=cmd_convert_38)

    p_qa = sub.add_parser("render-qa", help="Render Rig / Weights / Animation QA sheets & GIF/MP4")
    p_qa.add_argument("--input", default=None)
    p_qa.add_argument("--out", required=True)
    p_qa.add_argument("--clip", default=None)
    p_qa.add_argument("--frames", type=int, default=8)
    p_qa.add_argument("--fps", type=int, default=15)
    p_qa.add_argument("--max-side", type=int, default=480)
    p_qa.add_argument("--mp4", action="store_true")
    p_qa.add_argument("--mode", choices=("local", "connect"), default="local")
    p_qa.set_defaults(func=cmd_render_qa)

    p_ed = sub.add_parser("open-editor", help="Launch Zipzi 0.8 Desktop Editor")
    p_ed.add_argument("file", nargs="?", default=None)
    p_ed.set_defaults(func=cmd_open_editor)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
