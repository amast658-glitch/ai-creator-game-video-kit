"""Image post-processing for game assets: keying, trimming, pixel-art snap, sheets."""
from __future__ import annotations

from collections import deque
from pathlib import Path

from PIL import Image, ImageFilter

try:
    import numpy as np
except Exception as exc:  # pragma: no cover
    raise SystemExit(f"numpy is required ({exc})")

BG_COLORS = {
    "green": (0, 255, 0),
    "magenta": (255, 0, 255),
    "blue": (0, 0, 255),
    "white": (255, 255, 255),
    "black": (0, 0, 0),
}


class PostError(RuntimeError):
    pass


def open_rgba(path: Path | str) -> Image.Image:
    return Image.open(path).convert("RGBA")


def key_background(image: Image.Image, color: str = "green", tolerance: int = 46,
                   despill: float = 0.55, border_connected: bool = True) -> Image.Image:
    """Remove a painted/uneven background colour using HSV chroma + border flood.

    Image models rarely output a perfectly flat #00FF00; a plain RGB distance key
    leaves a green halo.  Hue+saturation ranges tolerate lighting and texture,
    and the border flood keeps similarly coloured pixels inside the subject.
    """
    if color not in BG_COLORS:
        raise PostError(f"unknown background colour: {color}")
    rgb = np.asarray(image.convert("RGB"), dtype=np.float32) / 255.0
    hsv = np.asarray(image.convert("HSV"), dtype=np.float32) / 255.0
    hue, sat, val = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    hue_scale = 0.06 + (max(0, min(255, tolerance)) / 255.0) * 0.10

    if color in ("green", "magenta", "blue"):
        centers = {"green": 85.0 / 255.0, "magenta": 212.0 / 255.0, "blue": 170.0 / 255.0}
        center = centers[color]
        hue_distance = np.minimum(np.abs(hue - center), 1.0 - np.abs(hue - center))
        background_like = (hue_distance <= hue_scale) & (sat >= 0.15) & (val >= 0.05)
    elif color == "white":
        background_like = (val >= 0.82) & (sat <= 0.18)
    else:  # black
        background_like = val <= 0.14

    if border_connected:
        connected = _flood_from_border(background_like)
    else:
        connected = background_like
    alpha = np.where(connected, 0.0, 255.0).astype(np.float32)

    # soften the cut by one pixel, then keep edges opaque enough for sprites
    from PIL import ImageFilter

    alpha_image = Image.fromarray(alpha.astype(np.uint8), mode="L")
    alpha_image = alpha_image.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.5))
    alpha = np.asarray(alpha_image, dtype=np.float32)

    out = rgb * 255.0
    if color == "green":
        green = out[..., 1]
        limit = np.maximum(out[..., 0], out[..., 2]) * (0.85 + 0.15 * despill) + 2
        out[..., 1] = np.where(alpha < 252.0, np.minimum(green, limit), green)
    elif color == "magenta":
        out[..., 0] = np.where(alpha < 252.0, np.minimum(out[..., 0], out[..., 1] * 1.05 + 2), out[..., 0])
        out[..., 2] = np.where(alpha < 252.0, np.minimum(out[..., 2], out[..., 1] * 1.05 + 2), out[..., 2])
    elif color == "blue":
        out[..., 2] = np.where(alpha < 252.0, np.minimum(out[..., 2], np.maximum(out[..., 0], out[..., 1]) * 1.05 + 2), out[..., 2])

    rgba = np.dstack([np.clip(out, 0, 255), np.clip(alpha, 0, 255)]).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def _flood_from_border(mask: np.ndarray) -> np.ndarray:
    """True for background-like pixels connected to the image border."""
    try:
        from scipy import ndimage  # type: ignore

        labels, count = ndimage.label(mask)
        if count == 0:
            return np.zeros_like(mask, dtype=bool)
        border = set()
        for row in (0, mask.shape[0] - 1):
            border.update(int(v) for v in np.unique(labels[row, :]))
        for col in (0, mask.shape[1] - 1):
            border.update(int(v) for v in np.unique(labels[:, col]))
        border.discard(0)
        if not border:
            return np.zeros_like(mask, dtype=bool)
        return np.isin(labels, list(border))
    except Exception:
        pass
    # BFS fallback
    height, width = mask.shape
    visited = np.zeros_like(mask, dtype=bool)
    queue: deque[tuple[int, int]] = deque()
    for x in range(width):
        for y in (0, height - 1):
            if mask[y, x] and not visited[y, x]:
                visited[y, x] = True
                queue.append((y, x))
    for y in range(height):
        for x in (0, width - 1):
            if mask[y, x] and not visited[y, x]:
                visited[y, x] = True
                queue.append((y, x))
    while queue:
        y, x = queue.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < height and 0 <= nx < width and mask[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                queue.append((ny, nx))
    return visited


def trim(image: Image.Image, padding: int = 4) -> Image.Image:
    alpha = image.getchannel("A")
    bbox = alpha.getbbox()
    if not bbox:
        return image
    left, top, right, bottom = bbox
    width, height = image.size
    return image.crop((
        max(0, left - padding), max(0, top - padding),
        min(width, right + padding), min(height, bottom + padding),
    ))


def fit_canvas(image: Image.Image, size: tuple[int, int], mode: str = "contain") -> Image.Image:
    """Place the image on a transparent canvas without distortion."""
    target_w, target_h = max(1, size[0]), max(1, size[1])
    width, height = image.size
    if mode == "stretch":
        return image.resize((target_w, target_h), Image.LANCZOS)
    scale = max(target_w / width, target_h / height) if mode == "cover" else min(target_w / width, target_h / height)
    new_w, new_h = max(1, round(width * scale)), max(1, round(height * scale))
    resized = image.resize((new_w, new_h), Image.LANCZOS)
    canvas = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
    offset = ((target_w - new_w) // 2, (target_h - new_h) // 2)
    canvas.paste(resized, offset, resized)
    if mode == "cover":
        left = max(0, (new_w - target_w) // 2)
        top = max(0, (new_h - target_h) // 2)
        canvas = resized.crop((left, top, left + target_w, top + target_h))
    return canvas


def quantize_rgba(image: Image.Image, colors: int) -> Image.Image:
    if colors <= 0:
        return image
    alpha = image.getchannel("A")
    rgb = image.convert("RGB")
    reduced = rgb.quantize(colors=max(2, colors), method=Image.MEDIANCUT, dither=Image.NONE).convert("RGB")
    reduced.putalpha(alpha)
    return reduced


def pixelate(image: Image.Image, logical_size: int | tuple[int, int], palette: int = 0,
             padding: int = 0) -> Image.Image:
    """Snap to a logical pixel grid; returns a small RGBA image."""
    if isinstance(logical_size, int):
        size = (logical_size, logical_size)
    else:
        size = (int(logical_size[0]), int(logical_size[1]))
    inner = (max(1, size[0] - padding * 2), max(1, size[1] - padding * 2))
    canvas = fit_canvas(image, size)
    if padding:
        # keep the transparent border, shrink the subject area then paste back
        subject = fit_canvas(image, inner)
        canvas = Image.new("RGBA", size, (0, 0, 0, 0))
        canvas.paste(subject, (padding, padding), subject)
    snapped = canvas.resize(size, Image.LANCZOS)
    if palette:
        snapped = quantize_rgba(snapped, palette)
    return snapped


def upscale_nearest(image: Image.Image, factor: int) -> Image.Image:
    factor = max(1, int(factor))
    if factor == 1:
        return image
    return image.resize((image.width * factor, image.height * factor), Image.NEAREST)


def pack_sheet(frames: list[Image.Image], columns: int | None = None,
               padding: int = 0, background: tuple[int, int, int, int] = (0, 0, 0, 0)) -> tuple[Image.Image, list[dict]]:
    if not frames:
        raise PostError("no frames to pack")
    cell_w = max(frame.width for frame in frames)
    cell_h = max(frame.height for frame in frames)
    columns = columns or len(frames)
    rows = (len(frames) + columns - 1) // columns
    sheet = Image.new("RGBA", (columns * (cell_w + padding) + padding, rows * (cell_h + padding) + padding), background)
    rects = []
    for index, frame in enumerate(frames):
        row, col = divmod(index, columns)
        x = padding + col * (cell_w + padding)
        y = padding + row * (cell_h + padding)
        sheet.paste(frame, (x, y), frame)
        rects.append({"index": index, "x": x, "y": y, "w": cell_w, "h": cell_h})
    return sheet, rects


def save_png(image: Image.Image, path: Path | str) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, "PNG", optimize=True)
    return path


def describe(image: Image.Image) -> dict:
    alpha = image.getchannel("A")
    bbox = alpha.getbbox()
    return {
        "size": [image.width, image.height],
        "bbox": list(bbox) if bbox else None,
        "has_alpha": bool(alpha.getextrema()[0] < 255),
        "colors": len(image.convert("RGB").getcolors(maxcolors=1_000_000) or []),
    }
