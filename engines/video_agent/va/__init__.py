"""video_agent — planning + execution layer for long-form video on a local ComfyUI.

The package is intentionally dependency-light: only the Python standard library
plus numpy/Pillow (already present in ComfyUI's embedded Python) are required at
runtime.  All ComfyUI access goes through HTTP, so nothing inside the ComfyUI
installation is ever modified.
"""

__version__ = "1.0.0"
