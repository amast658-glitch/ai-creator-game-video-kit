import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from va.plan import parse_task
from va.prompts import PromptContext, build_h3_prompt

task = parse_task({
    "total_duration_s": 4,
    "scenes": [{"desc": "少女举起鲸鱼奶纸盒，海风轻拂", "duration_s": 4}],
    "needs_audio": True,
    "music": False,
})
assert task.needs_audio is True
assert task.music is False

prompt = build_h3_prompt(PromptContext(
    scene_desc=task.scenes[0]["desc"],
    duration_s=4,
    needs_audio=True,
    music=False,
))
assert "N/A（无配乐）" in prompt, prompt
assert "轻柔氛围音乐" not in prompt, prompt
assert "无背景音乐" in prompt, prompt
assert "overall_soundscape:" in prompt

silent = build_h3_prompt(PromptContext(
    scene_desc=task.scenes[0]["desc"],
    duration_s=4,
    needs_audio=False,
    music=False,
))
assert "无人声对白" in silent
print("OK: music flag keeps audio and removes only BGM")
