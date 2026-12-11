"""Offline tests for godot_asset_forge (no GPU)."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from PIL import Image  # noqa: E402

from forge import assets, godot, post, prompts  # noqa: E402
from forge.workflows import (  # noqa: E402
    QwenEditPipeline,
    QwenModels,
    QwenT2IPipeline,
    qwen_tool_workflow_json,
)


class PromptTests(unittest.TestCase):
    def test_icon_prompt(self):
        info = prompts.build_prompt(prompts.AssetRequest(subject="红色治疗药水", type="icon", style="handpainted"))
        self.assertEqual(info["size"], (768, 768))
        self.assertEqual(info["background"], "green")
        self.assertIn("纯绿色", info["prompt"])
        self.assertIn("水印", info["negative"])

    def test_green_subject_switches_backdrop(self):
        info = prompts.build_prompt(prompts.AssetRequest(subject="绿色史莱姆", type="icon"))
        self.assertEqual(info["background"], "magenta")
        self.assertIn("品红", info["prompt"])

    def test_background_type(self):
        info = prompts.build_prompt(prompts.AssetRequest(subject="森林", type="background"))
        self.assertEqual(info["background"], "none")
        self.assertNotIn("纯绿色", info["prompt"])


class PostTests(unittest.TestCase):
    def _green_icon(self) -> Image.Image:
        image = Image.new("RGB", (128, 128), (0, 255, 0))
        for x in range(32, 96):
            for y in range(32, 96):
                image.putpixel((x, y), (220, 30, 30))
        return image

    def test_keying(self):
        keyed = post.key_background(self._green_icon(), "green")
        self.assertEqual(keyed.getpixel((0, 0))[3], 0)
        self.assertEqual(keyed.getpixel((64, 64))[3], 255)

    def test_trim_and_square(self):
        keyed = post.key_background(self._green_icon(), "green")
        trimmed = post.trim(keyed, 2)
        self.assertLess(trimmed.width, 128)
        square = post.fit_canvas(trimmed, (96, 96))
        self.assertEqual(square.size, (96, 96))

    def test_pixelate(self):
        keyed = post.key_background(self._green_icon(), "green")
        small = post.pixelate(keyed, 32, palette=12)
        self.assertEqual(small.size, (32, 32))
        big = post.upscale_nearest(small, 4)
        self.assertEqual(big.size, (128, 128))


class GodotExportTests(unittest.TestCase):
    def test_export_and_nearest_filter(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / "project.godot").write_text(
                'config_version=5\n\n[rendering]\nrenderer/rendering_method="gl_compatibility"\n',
                encoding="utf-8",
            )
            image = Image.new("RGBA", (64, 64), (255, 0, 0, 255))
            source = project / "src" / "potion.png"
            source.parent.mkdir()
            post.save_png(image, source)
            record = godot.ExportRecord(id="potion", type="icon", file="potion.png",
                                        size=(64, 64), tags=["consumable"])
            export = godot.export_pack("demo", [record], {"potion": source}, project / "out",
                                       godot_project=project)
            dest = project / "assets" / "generated" / "demo"
            self.assertTrue((dest / "potion.png").is_file())
            manifest = json.loads((dest / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["assets"][0]["id"], "potion")
            self.assertIn("res://assets/generated/demo/potion.png", manifest["assets"][0]["res_path"])
            settings = (project / "project.godot").read_text(encoding="utf-8")
            self.assertIn("textures/canvas_textures/default_texture_filter=0", settings)
            self.assertTrue((project / "project.godot.forge.bak").is_file())
            self.assertIn("dest", export)

    def test_pack_spec_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pack.json"
            path.write_text(json.dumps({"pack": "x", "assets": [{"id": "a", "prompt": "p"}]}), encoding="utf-8")
            spec = assets.load_spec(path)
            self.assertEqual(spec["pack"], "x")
            path.write_text(json.dumps({"pack": "x", "assets": []}), encoding="utf-8")
            with self.assertRaises(assets.AssetError):
                assets.load_spec(path)


class QwenPipelineTests(unittest.TestCase):
    def setUp(self):
        self.models = QwenModels(unet="Qwen\\qwen_image_2.1_int8_convrot.safetensors",
                                 clip="qwen3vl_8b_int8_convrot.safetensors",
                                 vae="qwen_image_2.1_vae_bf16.safetensors",
                                 lora="Qwen-功能2.1\\Qwen-Image-2.1-LR-8step-lora-r128.safetensors")

    def test_graph(self):
        api = QwenT2IPipeline(self.models).build_api(
            prompt="图标", negative="文字", width=768, height=768, seed=7)
        self.assertEqual(api["5"]["class_type"], "TextEncodeQwenImage21")
        self.assertEqual(api["5"]["inputs"]["prompt"], "图标")
        self.assertEqual(api["5"]["inputs"]["negative_prompt"], "文字")
        self.assertEqual(api["7"]["inputs"]["positive"], ["5", 0])
        self.assertEqual(api["7"]["inputs"]["negative"], ["5", 1])
        self.assertEqual(api["6"]["inputs"]["width"], 768)
        self.assertEqual(api["2"]["class_type"], "LoraLoaderModelOnly")

    def test_without_lora(self):
        models = QwenModels(unet="u", clip="c", vae="v", lora=None, steps=20)
        api = QwenT2IPipeline(models).build_api(prompt="p", negative="n", width=512, height=512, seed=1)
        self.assertNotIn("2", api)
        self.assertEqual(api["7"]["inputs"]["model"], ["1", 0])
        self.assertEqual(api["7"]["inputs"]["steps"], 20)

    def test_tool_placeholders(self):
        api = qwen_tool_workflow_json(self.models)
        self.assertEqual(api["5"]["inputs"]["prompt"], "{{prompt}}")
        self.assertEqual(api["5"]["inputs"]["negative_prompt"], "{{negative_prompt}}")
        self.assertEqual(api["6"]["inputs"]["width"], "{{width}}")
        self.assertEqual(api["7"]["inputs"]["seed"], "{{seed}}")

    def test_edit_graph(self):
        api = QwenEditPipeline(self.models).build_api(
            image="ref.png", prompt="改成蓝色", negative="文字", seed=3)
        self.assertEqual(api["5"]["class_type"], "LoadImage")
        self.assertEqual(api["5"]["inputs"]["image"], "ref.png")
        self.assertEqual(api["6"]["class_type"], "ImageScaleToTotalPixels")
        self.assertEqual(api["7"]["inputs"]["images.image_1"], ["6", 0])
        self.assertEqual(api["8"]["inputs"]["latent_image"], ["7", 2])
        self.assertEqual(api["8"]["inputs"]["positive"], ["7", 0])

    def test_edit_reframe(self):
        api = QwenEditPipeline(self.models).build_api(
            image="ref.png", prompt="扩展横幅", negative="", seed=1, size=(1280, 720))
        self.assertEqual(api["11"]["inputs"]["width"], 1280)
        self.assertEqual(api["8"]["inputs"]["latent_image"], ["11", 0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
