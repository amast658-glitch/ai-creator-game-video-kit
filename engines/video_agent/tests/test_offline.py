"""Offline tests for video_agent (no GPU work).

Run with the embedded interpreter:
    python "D:\\videoout\\ComfyUI_windows_portable-G313\\python_embeded\\python.exe" tests\\test_offline.py

Cases that need ComfyUI's /object_info are skipped automatically when the
server is offline.
"""
from __future__ import annotations

import copy
import json
import sys
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from va.client import ComfyClient  # noqa: E402
from va.config import Settings  # noqa: E402
from va.env import server_alive  # noqa: E402
from va.graph import (  # noqa: E402
    build_reverse_template,
    build_video_template,
    classify_workflow,
    load_graph,
    materialize_reverse,
    materialize_video,
    snap_frames,
)
from va.plan import Segment, plan_task, parse_task, split_duration  # noqa: E402
from va.prompts import PromptContext, build_h3_prompt  # noqa: E402
from va.qa import ssim, text_similarity  # noqa: E402

WORKFLOWS = Path(r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\user\default\workflows")
MINIMAX = next(VIEW for VIEW in WORKFLOWS.glob("*MiniMaxH3-*.json") if "加速" in VIEW.name) if WORKFLOWS.is_dir() else None
REVERSE = next(iter(WORKFLOWS.glob("*Qwen3.5-*.json")), None) if WORKFLOWS.is_dir() else None


def _schemas() -> dict | None:
    try:
        url = Settings.load().comfy_url
        with urllib.request.urlopen(url.rstrip("/") + "/object_info", timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except Exception:
        return None


class FrameSnapTests(unittest.TestCase):
    def test_grid(self):
        self.assertEqual(snap_frames(8), 192)
        self.assertEqual(snap_frames(10), 243)
        self.assertEqual(snap_frames(5), 124)
        for seconds in (4, 6, 8, 9.5, 10):
            frames = snap_frames(seconds)
            self.assertEqual((frames - 5) % 17, 0, frames)
            self.assertGreaterEqual(frames, round(seconds * 24))


class SplitTests(unittest.TestCase):
    def setUp(self):
        self.settings = Settings(segment_target_s=8, segment_hard_max_s=10, segment_min_s=4)

    def test_greedy(self):
        self.assertEqual(split_duration(8, self.settings), [8])
        self.assertEqual(split_duration(9, self.settings), [9])
        self.assertEqual(split_duration(20, self.settings), [8, 8, 4])
        self.assertEqual(split_duration(40, self.settings), [8, 8, 8, 8, 8])
        self.assertEqual(split_duration(15, self.settings), [8, 7])

    def test_ceiling(self):
        for duration in (11, 12.5, 19.9, 23, 31):
            for chunk in split_duration(duration, self.settings):
                self.assertLessEqual(chunk, 10.0 + 1e-9)


class PlanTests(unittest.TestCase):
    def _task(self, **overrides):
        payload = {
            "name": "unit",
            "total_duration_s": 40,
            "scenes": [{"desc": "场景一", "duration_s": 20}, {"desc": "场景二", "duration_s": 20}],
            "consistency": "strict",
            "first_frame": str(ROOT / "README.md"),   # any existing file passes validation
            "reference_images": [str(ROOT / "README.md")],
        }
        payload.update(overrides)
        return parse_task(payload)

    def _caps(self):
        return {key: {"workflow": f"{key}.json", "root_id": 1} for key in ("i2v", "flf2v", "r2v", "t2v")}

    def test_segments_and_modes(self):
        plan = plan_task(self._task(), Settings(), self._caps())
        self.assertFalse(plan.errors)
        self.assertEqual(len(plan.segments), 6)
        self.assertAlmostEqual(plan.total_planned_s, 40.0, places=2)
        self.assertEqual(plan.segments[0].mode, "i2v")
        self.assertEqual(plan.segments[3].scene_index, 1)
        self.assertEqual(plan.segments[3].mode, "r2v")
        self.assertEqual(plan.segments[1].first_source, "prev_tail")

    def test_flf2v_with_target_frame(self):
        plan = plan_task(
            self._task(scene_last_frames={"1": str(ROOT / "README.md")}), Settings(), self._caps()
        )
        boundary = next(seg for seg in plan.segments if seg.scene_index == 1)
        self.assertEqual(boundary.mode, "flf2v")
        self.assertEqual(boundary.last_source, "scene_last:1")

    def test_too_many_segments(self):
        task = self._task(total_duration_s=200, scenes=[{"desc": "长场景", "duration_s": 200}])
        plan = plan_task(task, Settings(), self._caps())
        self.assertTrue(plan.errors)
        self.assertIn("max_segments", plan.errors[0])

    def test_strict_requires_image(self):
        task = parse_task({"name": "x", "total_duration_s": 8, "scenes": [{"desc": "x"}], "consistency": "strict"})
        plan = plan_task(task, Settings(), {"i2v": {}, "t2v": {}})
        self.assertTrue(plan.errors)

    def test_h3_prompts_must_match_segment_count(self):
        bad = plan_task(self._task(h3_prompts=["one", "two"]), Settings(), self._caps())
        self.assertTrue(any("h3_prompts" in error for error in bad.errors))
        good = plan_task(
            self._task(h3_prompts=[f"prompt {i}" for i in range(6)]), Settings(), self._caps()
        )
        self.assertFalse(any("h3_prompts" in error for error in good.errors))

    def test_last_frame_forces_flf2v(self):
        task = self._task(
            total_duration_s=8,
            scenes=[{"desc": "单段首尾帧", "duration_s": 8}],
            last_frame=str(ROOT / "README.md"),
        )
        plan = plan_task(task, Settings(), self._caps())
        self.assertFalse(plan.errors)
        self.assertEqual(len(plan.segments), 1)
        self.assertEqual(plan.segments[0].mode, "flf2v")
        self.assertEqual(plan.segments[0].last_source, "user_last")

    def test_last_frame_only_overrides_final_segment(self):
        task = self._task(
            total_duration_s=20,
            scenes=[{"desc": "长场景", "duration_s": 20}],
            last_frame=str(ROOT / "README.md"),
        )
        plan = plan_task(task, Settings(), self._caps())
        self.assertFalse(plan.errors)
        self.assertEqual([seg.mode for seg in plan.segments], ["i2v", "i2v", "flf2v"])
        self.assertEqual(plan.segments[-1].first_source, "prev_tail")
        self.assertEqual(plan.segments[-1].last_source, "user_last")


class PromptTests(unittest.TestCase):
    def test_structure(self):
        text = build_h3_prompt(PromptContext(
            scene_desc="女孩坐在窗边，抬头看向镜头，阳光从侧面照进来。",
            duration_s=8,
            style_text="冷色调电影感",
            continuity="previous_tail",
            needs_audio=True,
            consistency="strict",
        ))
        for marker in ("subject_definitions:", "summary:", "retention_analysis:",
                       "detailed_description:", "overall_soundscape:", "non_diegetic_music:"):
            self.assertIn(marker, text)
        self.assertIn("[Shot 1] At 0:00.000", text)
        self.assertIn("禁止跳切", text)

    def test_silent(self):
        text = build_h3_prompt(PromptContext(scene_desc="空镜", duration_s=4, needs_audio=False))
        self.assertIn("N/A", text)

    def test_no_music_keeps_audio(self):
        text = build_h3_prompt(PromptContext(
            scene_desc="海边摊位，少女举起鲸鱼奶纸盒", duration_s=4,
            needs_audio=True, music=False,
        ))
        self.assertIn("N/A（无配乐）", text)
        self.assertNotIn("轻柔氛围音乐", text)
        self.assertIn("无背景音乐", text)
        self.assertIn("保留现场环境声", text)


class SimilarityTests(unittest.TestCase):
    def test_text(self):
        a = "长发微卷，佩戴细框眼镜，身穿酒红色连衣裙"
        b = "深色长卷发，戴细框眼镜，酒红色露肩皮质上衣"
        c = "紫发女性，深紫色长礼服，银色金属链"
        self.assertGreater(text_similarity(a, b)["overlap"], 0.3)
        self.assertLess(text_similarity(a, c)["overlap"], 0.2)

    def test_ssim_self(self):
        image = ROOT / "README.md"
        self.assertFalse(image.suffix in (".png", ".jpg"))
        frame = next(iter((ROOT / "runs").rglob("seg_*_tail.png")), None) if (ROOT / "runs").is_dir() else None
        if frame:
            self.assertGreater(ssim(frame, frame), 0.999)


@unittest.skipIf(MINIMAX is None, "MiniMax workflow not found")
class GraphTemplateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schemas = _schemas()
        cls.graph = load_graph(MINIMAX)
        cls.info = classify_workflow(MINIMAX)

    def _pipeline(self, category):
        return next(p for p in self.info.pipelines if p.category == category)

    def test_classification(self):
        categories = set(self.info.categories)
        self.assertTrue({"i2v", "flf2v", "r2v", "t2v"} <= categories)

    @unittest.skipIf(_schemas() is None, "ComfyUI offline")
    def test_i2v_materialize(self):
        template = build_video_template(self.graph, self._pipeline("i2v"), self.schemas)
        api = materialize_video(
            template, prompt_text="测试提示词", duration_s=8, seed=7,
            images={"first_frame": "video_agent/test.png"}, save_prefix="unit/seg_001",
        )
        video = api[template.video_node]["inputs"]
        self.assertEqual(video["prompt"], "测试提示词")
        self.assertEqual(video["length"], 192)
        self.assertEqual(api[template.save_node]["inputs"]["filename_prefix"], "unit/seg_001")
        noise = next(entry for entry in api.values() if entry["class_type"] == "RandomNoise")
        self.assertEqual(noise["inputs"]["noise_seed"], 7)
        self.assertEqual(api[template.image_nodes["first_frame"]]["inputs"]["image"], "video_agent/test.png")

    @unittest.skipIf(_schemas() is None, "ComfyUI offline")
    def test_flf2v_materialize(self):
        template = build_video_template(self.graph, self._pipeline("flf2v"), self.schemas)
        api = materialize_video(
            template, prompt_text="过渡", duration_s=5, seed=1,
            images={"first_frame": "a.png", "last_frame": "b.png"}, save_prefix="unit/seg",
        )
        video = api[template.video_node]["inputs"]
        self.assertIn("first_frame", video)
        self.assertIn("last_frame", video)
        self.assertEqual(api[template.image_nodes["last_frame"]]["inputs"]["image"], "b.png")

    @unittest.skipIf(_schemas() is None, "ComfyUI offline")
    def test_r2v_extra_refs(self):
        template = build_video_template(self.graph, self._pipeline("r2v"), self.schemas)
        api = materialize_video(
            template, prompt_text="参考", duration_s=8, seed=1,
            images={name: f"ref{i}.png" for i, name in enumerate(template.image_nodes)},
            save_prefix="unit/seg", extra_refs=["extra.png"],
        )
        video = api[template.video_node]["inputs"]
        keys = [key for key in video if key.startswith("ref_images.")]
        expected = f"ref_images.ref_image_{len(template.image_nodes)}"
        self.assertIn(expected, keys)
        added = video[expected]
        self.assertEqual(api[added[0]]["inputs"]["image"], "extra.png")

    @unittest.skipIf(_schemas() is None, "ComfyUI offline")
    def test_unset_slots_removed(self):
        template = build_video_template(self.graph, self._pipeline("r2v"), self.schemas)
        api = materialize_video(
            template, prompt_text="参考", duration_s=8, seed=1,
            images={"ref_images.ref_image_0": "only.png"}, save_prefix="unit/seg",
        )
        video = api[template.video_node]["inputs"]
        self.assertIn("ref_images.ref_image_0", video)
        self.assertNotIn("ref_images.ref_image_1", video)


@unittest.skipIf(REVERSE is None, "prompt-reverse workflow not found")
class ReverseTemplateTests(unittest.TestCase):
    @unittest.skipIf(_schemas() is None, "ComfyUI offline")
    def test_build_and_materialize(self):
        schemas = _schemas()
        graph = load_graph(REVERSE)
        template = build_reverse_template(graph, REVERSE, schemas)
        api = materialize_reverse(template, image="video_agent/x.png", system_prompt="描述", max_tokens=128, seed=3)
        self.assertEqual(api[template.image_node]["inputs"]["image"], "video_agent/x.png")
        self.assertEqual(api[template.save_node]["class_type"], "SaveText")
        self.assertEqual(api[template.infer_node]["inputs"]["最大生成token"], 128)


if __name__ == "__main__":
    unittest.main(verbosity=2)
