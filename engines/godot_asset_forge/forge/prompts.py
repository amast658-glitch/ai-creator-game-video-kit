"""Game-asset prompt recipes.

Prompts are written in Chinese because both installed image models are driven by
Qwen text encoders (Krea2 uses qwen3vl-4B, Qwen-Image 2.1 uses qwen3vl-8B).
"""
from __future__ import annotations

from dataclasses import dataclass, field

STYLE_PRESETS: dict[str, str] = {
    "handpainted": "手绘 2D 游戏美术，厚涂质感，清晰轮廓，明暗分明，色彩饱满但不刺眼，独立游戏原画质感",
    "pixel": "像素艺术风格，有限调色板，硬边，无抗锯齿，清晰的一像素轮廓，复古 16-bit 游戏素材",
    "anime": "日式动漫游戏美术，赛璐璐上色，干净线稿，明亮高光，二次元角色设计",
    "dark": "黑暗奇幻游戏美术，低饱和冷色调，强对比，厚重材质，神秘压抑的氛围",
    "chibi": "Q 版游戏美术，大头小身，圆润造型，可爱表情，明亮配色，休闲手游风格",
    "flat": "扁平化游戏 UI 美术，简洁几何形状，柔和渐变，图标轮廓清晰，现代界面风格",
    "stylized3d": "风格化 3D 游戏美术，手绘贴图质感，柔和光影，低多边形轮廓，渲染感清晰",
}

TYPE_PRESETS: dict[str, dict] = {
    "icon": {
        "prompt": "单个游戏道具图标，主体居中并占满画面，正面或 3/4 视角，轮廓清晰，细节适合缩小到 64 像素观看",
        "size": (768, 768),
        "background": "green",
        "pivot": (0.5, 0.5),
    },
    "item": {
        "prompt": "单个游戏道具，3/4 视角展示，主体完整，材质细节清晰，轮廓干净",
        "size": (768, 768),
        "background": "green",
        "pivot": (0.5, 0.5),
    },
    "character": {
        "prompt": "游戏角色全身立绘，正面视角，自然站立的中性姿态，完整身体与脚部在画面内，不裁切",
        "size": (768, 1024),
        "background": "green",
        "pivot": (0.5, 1.0),
    },
    "portrait": {
        "prompt": "游戏角色半身头像，正面，中性表情，面部细节清晰，肩部完整",
        "size": (768, 768),
        "background": "green",
        "pivot": (0.5, 0.5),
    },
    "background": {
        "prompt": "游戏场景背景，横版构图，无角色、无文字，画面左右可自然延伸，远景层次清晰",
        "size": (1024, 576),
        "background": "none",
        "pivot": (0.5, 0.5),
    },
    "tile": {
        "prompt": "四方连续的无缝游戏材质贴图，正面平视，均匀光照，无阴影、无单体物体，边缘可无缝拼接",
        "size": (512, 512),
        "background": "none",
        "pivot": (0.5, 0.5),
    },
    "ui": {
        "prompt": "单个游戏 UI 元素，扁平简洁，圆角，无文字，独立元素，边缘清晰",
        "size": (512, 512),
        "background": "green",
        "pivot": (0.5, 0.5),
    },
    "vfx": {
        "prompt": "游戏特效素材，发光能量与粒子，中心构图，轮廓清晰，适合叠加混合",
        "size": (512, 512),
        "background": "black",
        "pivot": (0.5, 0.5),
    },
    "concept": {
        "prompt": "游戏概念插画，完整场景与氛围，电影感构图，主体与背景层次分明",
        "size": (1024, 576),
        "background": "none",
        "pivot": (0.5, 0.5),
    },
}

BACKGROUND_SENTENCES = {
    "green": "背景是均匀的纯绿色 #00FF00，主体之外没有其他物体，不向背景投射阴影，无渐变、无纹理，便于抠像",
    "magenta": "背景是均匀的纯品红色 #FF00FF，主体之外没有其他物体，不向背景投射阴影，便于抠像",
    "white": "背景是均匀的纯白色，主体之外没有其他物体，不向背景投射阴影",
    "black": "背景是均匀的纯黑色，主体之外没有其他物体，无文字",
    "none": "画面是完整场景，无需纯色背景，不出现文字与水印",
}

DEFAULT_NEGATIVE = (
    "文字, 字母, 水印, 签名, logo, 边框, 拼图, 多个主体, 低分辨率, 模糊, 噪点, "
    "畸形的身体, 多余的手指, 断肢, 背景杂物, 强烈投影, 过曝, 过饱和, UI 截图, 照片边框"
)


@dataclass
class AssetRequest:
    subject: str
    type: str = "icon"
    style: str = "handpainted"
    background: str = "auto"
    extra: str = ""
    negative: str = ""
    size: tuple[int, int] | None = None
    palette_hint: str = ""
    style_bible: str = ""
    tags: list[str] = field(default_factory=list)


def build_request(spec: dict, style_bible: str = "") -> AssetRequest:
    return AssetRequest(
        subject=str(spec.get("prompt") or spec.get("subject") or "").strip(),
        type=str(spec.get("type") or "icon"),
        style=str(spec.get("style") or "handpainted"),
        background=str(spec.get("background") or "auto"),
        extra=str(spec.get("extra") or ""),
        negative=str(spec.get("negative") or ""),
        size=tuple(spec["size"]) if spec.get("size") else None,
        palette_hint=str(spec.get("palette_hint") or ""),
        style_bible=style_bible,
        tags=list(spec.get("tags") or []),
    )


def build_prompt(request: AssetRequest) -> dict:
    if not request.subject:
        raise ValueError("asset prompt/subject is empty")
    if request.type not in TYPE_PRESETS:
        raise ValueError(f"unknown asset type {request.type!r}; choose from {sorted(TYPE_PRESETS)}")
    if request.style not in STYLE_PRESETS:
        raise ValueError(f"unknown style {request.style!r}; choose from {sorted(STYLE_PRESETS)}")

    preset = TYPE_PRESETS[request.type]
    explicit_background = request.background not in ("auto", "")
    background = preset["background"] if not explicit_background else request.background
    # A green subject on a green screen disappears in the chroma key; switch the
    # backdrop when the prompt itself names the key colour (auto mode only).
    lower = request.subject.lower()
    if not explicit_background and background == "green" and any(
            word in lower for word in ("绿色", "绿", "green")):
        background = "magenta"
    elif not explicit_background and background == "magenta" and any(
            word in lower for word in ("品红", "洋红", "magenta")):
        background = "green"
    size = request.size or tuple(preset["size"])
    parts = [
        request.subject.strip().rstrip("。.,，"),
        preset["prompt"],
        STYLE_PRESETS[request.style],
        BACKGROUND_SENTENCES.get(background, BACKGROUND_SENTENCES["green"]),
    ]
    if request.style_bible:
        parts.append(f"整套游戏的美术基准：{request.style_bible}")
    if request.palette_hint:
        parts.append(f"配色倾向：{request.palette_hint}")
    if request.extra:
        parts.append(request.extra.strip())
    parts.append("构图完整，主体不被裁切，画面中不出现文字")
    prompt = "，".join(part.strip("，。 ") for part in parts if part) + "。"

    negative = DEFAULT_NEGATIVE
    if request.negative:
        negative = f"{negative}, {request.negative}"
    return {
        "prompt": prompt,
        "negative": negative,
        "background": background,
        "size": size,
        "pivot": preset["pivot"],
        "type": request.type,
        "style": request.style,
    }


def style_bible(style: str, extra: str = "", palette: str = "") -> str:
    """Stable extra art direction reused across a pack (the base style is added separately)."""
    bits = []
    if palette:
        bits.append(f"限定配色：{palette}")
    if extra:
        bits.append(extra.strip())
    return "；".join(bits)


def character_turnaround_prompt(description: str) -> str:
    return (
        "Convert the character in the image into a character sheet showing a face close-up, "
        "front full body, side full body and back full body, same outfit and colors, "
        "clean light grey background, no text, no labels, consistent proportions. "
        f"Character: {description}"
    )
