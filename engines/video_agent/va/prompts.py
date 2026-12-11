"""Prompt construction for MiniMax H3 video generation.

The local H3 checkpoints were trained on the structured multimodal description
format used by the installed workflows:

    subject_definitions / summary / retention_analysis /
    detailed_description ([Shot N] At M:SS.mmm) / overall_soundscape /
    non_diegetic_music

Everything here is deterministic (no external LLM): the parent agent's scene
text is expanded into that structure, optionally enriched with a style block
produced by the local Qwen prompt-reverse workflow.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

_CLAUSE_SPLIT = re.compile(r"[，。；;、\n]+")
_MOTION_PHRASES = [
    "镜头平稳推进，跟随主体的细微动作，保持首帧构图与光照一致。",
    "动作自然延续，镜头轻微跟随，人物外观与服装保持不变。",
    "画面继续发展，细节逐步丰富，主体始终保持在画面视觉中心。",
    "动作收束，镜头稳定停留，光影与整体氛围保持一致。",
]
_AUDIO_WORDS = ("声", "音", "响", "雨", "风", "水", "音乐", "安静", "嘈杂", "鸟", "脚步")
_STYLE_WORDS = ("风格", "色调", "光线", "光影", "画风", "质感", "氛围", "色彩", "镜头")


@dataclass
class PromptContext:
    scene_desc: str
    duration_s: float
    index: int = 1
    total: int = 1
    style_text: str = ""
    continuity: str = "previous_tail"   # previous_tail | first_frame | none
    transition_notes: str = ""
    needs_audio: bool = True
    music: bool = True
    consistency: str = "loose"
    ref_count: int = 0
    first_ref_is_frame: bool = False
    part_index: int = 0
    part_count: int = 1
    shot_count_max: int = 4
    correction: str = ""

    @property
    def shot_count(self) -> int:
        return estimate_shots(self.duration_s, max(1, self.shot_count_max))


@dataclass
class StyleProfile:
    raw: str = ""
    compact: str = ""
    source: str = ""

    def merged(self, hint: str = "", max_chars: int = 260) -> str:
        parts = [p for p in (self.compact, hint.strip()) if p]
        text = "；".join(parts)
        return text[:max_chars].strip("；， ")


def estimate_shots(duration_s: float, max_shots: int = 4) -> int:
    return max(1, min(max_shots, math.ceil(duration_s / 2.6)))


def _clauses(text: str) -> list[str]:
    parts = [part.strip(" 　") for part in _CLAUSE_SPLIT.split(text or "")]
    return [part for part in parts if part]


def _distribute(clauses: list[str], shots: int) -> list[str]:
    if not clauses:
        return ["画面自然展开，主体动作连贯。"] * shots
    if len(clauses) <= shots:
        result = list(clauses)
        while len(result) < shots:
            result.append("动作自然延续，画面节奏平稳。")
        return result
    chunks: list[str] = []
    size = math.ceil(len(clauses) / shots)
    for i in range(shots):
        chunk = clauses[i * size:(i + 1) * size]
        if chunk:
            chunks.append("，".join(chunk))
    while len(chunks) < shots:
        chunks.append("动作自然延续，画面节奏平稳。")
    return chunks[:shots]


def _timestamp(seconds: float) -> str:
    minutes = int(seconds // 60)
    rest = seconds - minutes * 60
    return f"{minutes}:{rest:06.3f}"


def _scene_slice(ctx: PromptContext) -> list[str]:
    """Split a long scene across its segments so actions progress instead of repeating."""
    clauses = _clauses(ctx.scene_desc)
    if ctx.part_count <= 1 or len(clauses) <= 1:
        return clauses
    size = max(1, math.ceil(len(clauses) / ctx.part_count))
    start = min(ctx.part_index * size, max(0, len(clauses) - 1))
    part = clauses[start:start + size]
    if not part:
        part = [clauses[-1]]
    if ctx.part_index > 0:
        part[0] = f"延续上一段的动作，{part[0]}"
    return part


def _style_sentence(style: str) -> str:
    if not style:
        return ""
    if any(word in style for word in _STYLE_WORDS):
        return f"整体视觉风格：{style}。"
    return f"整体视觉风格参考：{style}。"


def build_h3_prompt(ctx: PromptContext) -> str:
    shots = ctx.shot_count
    clauses = _scene_slice(ctx)
    shot_texts = _distribute(clauses, shots)
    style = _style_sentence(ctx.style_text)
    continuity = {
        "previous_tail": "本段首帧即上一段最后一帧，必须无缝续接：角色外观、服装、发型、场景布置、光照方向与镜头色调完全一致，禁止跳切。",
        "first_frame": "本段首帧由用户提供的参考图决定，必须严格保持该图的主体外观、构图与光照，动作从该画面自然展开。",
        "none": "无首帧输入，由文字描述确定构图与主体；角色外观在整段内保持一致。",
    }.get(ctx.continuity, "")
    if ctx.first_ref_is_frame:
        continuity = "本段以 <Picture 1> 作为首帧，必须与上一段最后一帧无缝衔接：构图、人物位置、服装与光照连续，禁止跳切。"
    if ctx.consistency == "strict":
        continuity += "严格一致性：整段中人物面部、发型、服装细节不得改变。"

    subject_lines = [
        "<Subject 1>：本段主体角色；其性别、年龄、五官、发型、服装与标志性配饰在整个片段中保持一致，不更换造型。",
    ]
    if ctx.ref_count and ctx.first_ref_is_frame:
        subject_lines.append("<Picture 1>：本段首帧（延续上一段画面），提供初始构图、姿态、光影与景别基准。")
        if ctx.ref_count > 1:
            subject_lines.append(
                "<" + "、".join(f"Picture {i + 2}" for i in range(ctx.ref_count - 1))
                + ">：角色参考图，定义人物外观、服装与配色，生成画面需与之一致。"
            )
    elif ctx.ref_count:
        subject_lines.append(
            "<" + "、".join(f"Picture {i + 1}" for i in range(ctx.ref_count)) + ">：参考图，定义角色的外观、服装与配色；生成画面需与之一致。"
        )
    else:
        subject_lines.append("<Picture 1>：本段首帧，提供精确的构图、姿态、光影与景别基准。")

    audio_desc = ""
    sound_source = ctx.scene_desc
    if any(word in sound_source for word in _AUDIO_WORDS):
        audio_desc = "环境声与描述中的声音元素自然融合，声场与画面空间一致。"
    else:
        audio_desc = "环境自然声与轻微动作声，声场贴合画面空间。"
    if ctx.needs_audio:
        soundscape = audio_desc
        if ctx.music:
            music = "轻柔氛围音乐，音量较低，不掩盖环境声，随画面节奏平缓变化。"
        else:
            soundscape += " 无背景音乐；保留现场环境声、动作声和需要的人声对白。"
            music = "N/A（无配乐）"
    else:
        soundscape = "环境自然声偏安静，无人声对白。"
        music = "N/A（无配乐）"

    shot_lines = []
    for i, text in enumerate(shot_texts):
        start = ctx.duration_s * i / max(1, shots)
        motion = _MOTION_PHRASES[min(i, len(_MOTION_PHRASES) - 1)]
        shot_lines.append(f"[Shot {i + 1}] At {_timestamp(start)}：{text}。{motion}")

    summary_bits = ["，".join(clauses).strip("。")]
    if ctx.transition_notes:
        summary_bits.append(f"过渡要求：{ctx.transition_notes.strip()}")
    summary = "；".join(bit for bit in summary_bits if bit)
    if style:
        summary = f"{summary}。{style}"
    summary += f" 时长约 {ctx.duration_s:.1f} 秒。"
    if ctx.index == 1 and ctx.total > 1:
        summary += " 这是整段长视频的第一段，需建立角色与场景基调。"

    retention = [
        "<Picture 1>（首帧）：fully_preserved - 保持该图提供的主体外观、服装与构图，作为本段起始画面。",
        "<Subject 1>：fully_preserved - 保持人物身份、五官、发型与服装的主要视觉特征。",
    ]
    if ctx.ref_count:
        retention.append("<参考图>：fully_preserved - 保持参考图中的角色外观与配色。")

    correction = ""
    if ctx.correction:
        correction = f"\n\nconsistency_correction:\n{ctx.correction.strip()}"

    parts = [
        "subject_definitions:",
        *subject_lines,
        "",
        "summary:",
        f"[reference generation] {summary}",
        "",
        "retention_analysis:",
        *retention,
        "",
        "detailed_description:",
        continuity,
        *shot_lines,
        "",
        "overall_soundscape:",
        soundscape,
        "",
        "non_diegetic_music:",
        music + correction,
    ]
    return "\n".join(parts).strip()


def build_reverse_system_prompt(kind: str = "style") -> str:
    if kind == "drift":
        return (
            "用中文客观描述这张图：人物外观（性别、年龄、五官、发型、发色）、服装与配饰、姿态与表情、"
            "画面光线与色调。150字以内，只描述可见内容，不要评价，不要编造。"
        )
    return (
        "用中文客观描述这张图的视觉信息：画面主体与人物外观（五官、发型、服装、配饰）、"
        "场景环境、镜头景别与视角、光线方向与色调、画面质感与风格。300字以内，只描述可见内容。"
    )


def build_h3_expand_system_prompt(duration_s: float = 10, no_music: bool = True,
                                  no_subtitles: bool = True) -> str:
    """System prompt for the *primary* prompt-reverse use: simple idea -> H3 prompt."""
    shots = max(1, min(4, math.ceil(duration_s / 2.6)))
    music_rule = (
        '无背景音乐时，non_diegetic_music 必须写“N/A（无配乐）”；保留环境声、动作声和人声，'
        '不要写成整条静音。'
        if no_music else
        '如果用户要求音乐，在 non_diegetic_music 中具体描述配乐；否则写“N/A（无配乐）”。'
    )
    subtitle_rule = (
        '画面不得出现任何字幕、说明文字、水印或 UI 文字；在 summary 或 detailed_description 中明确写出“画面无字幕”。'
        if no_subtitles else
        '不要额外生成字幕或说明文字，除非用户明确要求。'
    )
    return f"""你是 MiniMax H3 视频提示词编译器。用户会给你一句简单描述，你要把它扩写成可直接送入 MiniMax H3 的完整中文提示词。

必须严格按以下六段输出，顺序不可变，不要输出解释、Markdown 代码块、前后缀或额外文字：
subject_definitions:
<Subject 1>：主体角色的身份、年龄感、五官、发型、服装、标志性配饰。
summary:
一句话概括本段主体、动作、场景与镜头意图。
retention_analysis:
说明首帧/参考图需要保留哪些外观与构图特征，以及镜头如何维持连续性。
detailed_description:
[Shot 1] At 0:00.000：...
[Shot 2] At ...：...
overall_soundscape:
环境声、动作声、人声；不要写配乐。
non_diegetic_music:
N/A（无配乐）或具体配乐描述。

硬性要求：
- subject_definitions 至少写一条非空的 <Subject 1>，不得留空。
- 总时长 {duration_s:g} 秒，detailed_description 使用 {shots} 个镜头；每个 [Shot N] 单独一行，时间戳从 0:00.000 开始。
- 所有镜头时间戳必须严格小于总时长，最后一个镜头不得从 {duration_s:g}.000 秒开始；例如 10 秒的 4 个镜头可用 0:00.000 / 0:02.500 / 0:05.000 / 0:07.500。
- 明确主体外观、场景、光线方向、镜头景别与运动，并保证动作连续；只写用户提到的主体，不编造新角色、品牌或文字。
- {music_rule}
- {subtitle_rule}
"""


def build_drift_correction(tail_description: str, style_text: str = "") -> str:
    text = (
        "上一段尾帧经反推得到："
        f"{tail_description.strip()[:300]}。"
        "本段必须让角色外观、发型、服装、肤色与首帧保持一致，不得因动作或镜头变化而改变人脸与造型；"
        "若上一段出现外观漂移，本段需将其纠正回首帧设定。"
    )
    if style_text:
        text += f" 视觉基准：{style_text[:160]}。"
    return text


def compact_style(description: str, max_chars: int = 260) -> str:
    """Turn a free-form reverse description into a compact style/anchor block."""
    text = re.sub(r"\s+", " ", description or "").strip()
    text = re.sub(r"^(这张图片|图片中|画面中)展示(了)?", "", text).strip("。 ")
    if not text:
        return ""
    if len(text) <= max_chars:
        return text
    return text[:max_chars].rstrip("，。； ") + "…"
