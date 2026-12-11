#!/usr/bin/env python
"""Launcher for the orchestration CLI.

ComfyUI's embedded Python is an isolated distribution (python313._pth), so the
project directory is not on sys.path automatically.  This script inserts it and
hands over to va.cli.main.

Examples:
    python run.py probe
    python run.py discover
    python run.py plan --task tasks/example_40s.json
    python run.py run  --task tasks/example_40s.json
"""
from __future__ import annotations

import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from va.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
