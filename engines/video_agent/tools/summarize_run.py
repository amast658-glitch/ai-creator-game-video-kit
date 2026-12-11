#!/usr/bin/env python
"""Print a compact summary of a video_agent run directory.

Usage: python tools/summarize_run.py <run_dir>
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    run = Path(sys.argv[1])
    report_path = run / "report.json"
    if not report_path.is_file():
        print(f"no report.json in {run}")
        return 2
    report = json.loads(report_path.read_text(encoding="utf-8"))
    print(f"run      : {report.get('run_id')}")
    print(f"status   : {report.get('status')}  elapsed={report.get('elapsed_s')}s")
    print(f"duration : requested={report.get('requested_duration_s')}s "
          f"final={report.get('final_duration_s')}s")
    print(f"final    : {report.get('final_video')}")
    print()
    print("| # | mode | plan | actual | tries | drift | ssim | seam | status |")
    print("|---|---|---|---|---|---|---|---|---|")
    for segment in report.get("segments") or []:
        drift = segment.get("drift_score")
        ssim = segment.get("drift_ssim")
        seam = segment.get("seam_ssim")
        fmt = lambda value: f"{value:.3f}" if isinstance(value, (int, float)) else "-"  # noqa: E731
        print(
            f"| {segment.get('index')} | {segment.get('mode')} | {segment.get('duration_s')} | "
            f"{segment.get('actual_duration_s')} | {segment.get('attempts')} | {fmt(drift)} | "
            f"{fmt(ssim)} | {fmt(seam)} | {segment.get('status')} |"
        )
    for label in ("errors", "warnings", "gaps"):
        values = report.get(label) or []
        if values:
            print(f"\n{label}:")
            for value in values:
                print(f"  - {value}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
