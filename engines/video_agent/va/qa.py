"""Visual similarity checks used for drift and seam QA (doc §4.4 / §8.4).

SSIM is computed on grayscale, resized images with Gaussian-weighted local
statistics.  A CLIP embedding path is intentionally omitted: the local MiniMax
H3 text encoder is not exposed as an embedding endpoint, so SSIM is the reliable
local signal.
"""
from __future__ import annotations

from pathlib import Path

try:  # numpy/Pillow ship with the embedded ComfyUI Python
    import numpy as np
    from PIL import Image
except Exception as exc:  # pragma: no cover
    raise SystemExit(f"numpy/Pillow are required for QA: {exc}")

_SIZE = 256
_BLUR_RADIUS = 2.5
_C1 = (0.01 * 255) ** 2
_C2 = (0.03 * 255) ** 2


def _gray(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        gray = image.convert("L").resize((_SIZE, _SIZE), Image.Resampling.LANCZOS)
        return np.asarray(gray, dtype=np.float32)


def _kernel(radius: float) -> np.ndarray:
    size = max(3, int(radius * 3) * 2 + 1)
    x = np.arange(size, dtype=np.float32) - (size - 1) / 2.0
    weights = np.exp(-(x * x) / (2.0 * radius * radius))
    return (weights / weights.sum()).astype(np.float32)


_KERNEL = _kernel(_BLUR_RADIUS)


def _conv1d(array: np.ndarray, weights: np.ndarray, axis: int) -> np.ndarray:
    pad = len(weights) // 2
    padded = np.pad(array, [(pad, pad) if i == axis else (0, 0) for i in range(array.ndim)], mode="reflect")
    result = np.zeros_like(array)
    for offset, weight in enumerate(weights):
        sl = [slice(None)] * array.ndim
        sl[axis] = slice(offset, offset + array.shape[axis])
        result += weight * padded[tuple(sl)]
    return result


def _blur(array: np.ndarray) -> np.ndarray:
    return _conv1d(_conv1d(array.astype(np.float32), _KERNEL, 0), _KERNEL, 1)


def ssim(path_a: Path | str, path_b: Path | str) -> float:
    a = _gray(Path(path_a))
    b = _gray(Path(path_b))
    mu_a, mu_b = _blur(a), _blur(b)
    mu_a2, mu_b2, mu_ab = mu_a * mu_a, mu_b * mu_b, mu_a * mu_b
    sigma_a2 = np.maximum(_blur(a * a) - mu_a2, 0.0)
    sigma_b2 = np.maximum(_blur(b * b) - mu_b2, 0.0)
    sigma_ab = _blur(a * b) - mu_ab
    numerator = (2 * mu_ab + _C1) * (2 * sigma_ab + _C2)
    denominator = (mu_a2 + mu_b2 + _C1) * (sigma_a2 + sigma_b2 + _C2)
    score = float(np.mean(numerator / denominator))
    return max(0.0, min(1.0, score))


def image_difference(path_a: Path, path_b: Path) -> dict[str, float]:
    a = _gray(path_a)
    b = _gray(path_b)
    return {
        "ssim": ssim(path_a, path_b),
        "mae": float(np.mean(np.abs(a - b))),
    }


_PUNCT = None


def _clean_text(text: str) -> str:
    global _PUNCT
    import re

    if _PUNCT is None:
        _PUNCT = re.compile(r"[^\u4e00-\u9fff0-9A-Za-z]+")
    return _PUNCT.sub("", text or "")


def _bigrams(text: str) -> set[str]:
    cleaned = _clean_text(text)
    return {cleaned[i:i + 2] for i in range(len(cleaned) - 1)}


def text_similarity(reference: str, candidate: str) -> dict[str, float]:
    """Character-bigram comparison between two Chinese descriptions.

    ``overlap`` (intersection / shorter set) is the drift signal: measured on
    this machine it is ~0.43 for the same character and ~0.05-0.11 for a
    different character, while plain Jaccard loses too much resolution.
    """
    a, b = _bigrams(reference), _bigrams(candidate)
    if not a or not b:
        return {"overlap": 0.0, "jaccard": 0.0}
    inter = len(a & b)
    return {
        "overlap": round(inter / max(1, min(len(a), len(b))), 4),
        "jaccard": round(inter / max(1, len(a | b)), 4),
    }
