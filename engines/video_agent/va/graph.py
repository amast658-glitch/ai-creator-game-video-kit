"""ComfyUI UI-workflow graph handling.

Responsibilities
----------------
* read a workflow JSON without ever modifying it on disk;
* classify it (i2v / flf2v / r2v / t2v / prompt_reverse / concat), doc §2.2;
* convert the *upstream closure* of an output node into an API-format prompt,
  respecting mute/bypass semantics and virtual (frontend-only) nodes;
* expose a small, patchable template so the orchestrator can inject a new
  prompt, duration, seed, images and output prefix in memory (doc §1).

Everything is pure functions over parsed JSON, so unit-testing needs no server.
"""
from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

VIRTUAL_TYPES = {
    "Note", "MarkdownNote", "Label (rgthree)", "Fast Groups Bypasser (rgthree)",
    "Reroute", "PrimitiveNode", "Bookmark (rgthree)", "Anything Everywhere",
    "Anything Everywhere3", "SetNode", "GetNode", "ShowText|pysssss",
}
# Nodes the frontend never sends to the server, but which carry a value through
# links: handled specially by the resolver.
PASSTHROUGH_TYPES = {"Reroute"}

MODE_ALWAYS = 0
MODE_MUTED = 2
MODE_BYPASS = 4


class CapabilityError(RuntimeError):
    """A workflow cannot be turned into a runnable prompt (missing node/model)."""


def load_graph(path: Path) -> dict[str, Any]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if "nodes" not in data or "links" not in data:
        raise CapabilityError(f"{path.name} is not a UI-format workflow (no nodes/links)")
    return data


def node_types(graph: dict[str, Any]) -> set[str]:
    return {node.get("type", "") for node in graph.get("nodes", [])}


def _is_minimax_video(node: dict[str, Any]) -> bool:
    typ = node.get("type", "")
    if "MiniMaxH3" not in typ and "MiniMax" not in typ:
        return False
    outputs = {out.get("type") for out in node.get("outputs", [])}
    return "LATENT" in outputs and "CONDITIONING" in outputs


def _input_link(node: dict[str, Any], name: str) -> int | None:
    for item in node.get("inputs", []):
        if item.get("name") == name:
            return item.get("link")
    return None


@dataclass
class VideoPipeline:
    """One video-generation pipeline inside a workflow file."""

    workflow: Path
    root_id: int            # SaveVideo (or equivalent output) node id
    video_id: int           # MiniMaxH3* video node id
    video_type: str
    category: str           # i2v | flf2v | r2v | t2v
    active: bool            # pipeline output node currently enabled
    has_first: bool
    has_last: bool
    ref_slots: int
    missing_models: list[str] = field(default_factory=list)
    score: float = 0.0


@dataclass
class WorkflowInfo:
    path: Path
    name: str
    categories: list[str]
    node_count: int
    pipelines: list[VideoPipeline]
    has_prompt_reverse: bool
    has_concat: bool
    referenced_models: list[str]
    missing_models: list[str]
    min_modes: dict[str, int]


# ---------------------------------------------------------------------------
# classification
# ---------------------------------------------------------------------------
MODEL_INPUTS = {
    "UNETLoader": ["unet_name"],
    "UnetLoaderGGUF": ["unet_name"],
    "CLIPLoader": ["clip_name"],
    "CLIPLoaderGGUF": ["clip_name"],
    "VAELoader": ["vae_name"],
    "CheckpointLoaderSimple": ["ckpt_name"],
    "LoraLoaderModelOnly": ["lora_name"],
    "LoraLoader": ["lora_name"],
    "QwenTE_ModelLoader": ["主模型", "视觉投影mmproj"],
}


def _collect_model_refs(graph: dict[str, Any]) -> list[str]:
    refs: list[str] = []
    for node in graph.get("nodes", []):
        keys = MODEL_INPUTS.get(node.get("type", ""))
        if not keys:
            continue
        values = node.get("widgets_values") or []
        if isinstance(values, dict):
            for key in keys:
                if key in values:
                    refs.append(str(values[key]))
            continue
        for index, key in enumerate(keys):
            if index < len(values) and isinstance(values[index], str):
                refs.append(values[index])
    return refs


def classify_workflow(path: Path) -> WorkflowInfo:
    graph = load_graph(path)
    nodes = graph.get("nodes", [])
    types = {n.get("type", "") for n in nodes}
    pipelines: list[VideoPipeline] = []

    # save/output nodes for video
    save_ids = [n["id"] for n in nodes if n.get("type") in ("SaveVideo", "VHS_VideoCombine", "SaveVideo|pysssss")]

    for save_id in save_ids:
        upstream = _upstream_closure(graph, save_id, ignore_mode=True)
        for node_id in upstream:
            node = _node(graph, node_id)
            if not node or not _is_minimax_video(node):
                continue
            first = _input_link(node, "first_frame") is not None
            last = _input_link(node, "last_frame") is not None
            refs = [item for item in node.get("inputs", []) if str(item.get("name", "")).startswith("ref_images.")]
            ref_slots = sum(1 for item in refs if item.get("link") is not None)
            if "ReferenceToVideo" in node.get("type", "") or refs:
                category = "r2v"
            elif first and last:
                category = "flf2v"
            elif first:
                category = "i2v"
            else:
                category = "t2v"
            pipelines.append(VideoPipeline(
                workflow=path,
                root_id=save_id,
                video_id=node_id,
                video_type=node.get("type", ""),
                category=category,
                active=_node(graph, save_id).get("mode", MODE_ALWAYS) == MODE_ALWAYS,
                has_first=first,
                has_last=last,
                ref_slots=ref_slots,
            ))

    has_prompt_reverse = any(t.startswith("QwenTE_") for t in types) and "LoadImage" in types
    has_concat = bool({"AD_video_merge", "VHS_VideoCombine"} & types)
    referenced = _collect_model_refs(graph)
    categories = sorted({p.category for p in pipelines})
    if has_prompt_reverse:
        categories.append("prompt_reverse")
    if has_concat:
        categories.append("concat")
    return WorkflowInfo(
        path=path,
        name=path.name,
        categories=categories,
        node_count=len(nodes),
        pipelines=pipelines,
        has_prompt_reverse=has_prompt_reverse,
        has_concat=has_concat,
        referenced_models=referenced,
        missing_models=[],
        min_modes={},
    )


def _node(graph: dict[str, Any], node_id: int) -> dict[str, Any] | None:
    for node in graph.get("nodes", []):
        if node.get("id") == node_id:
            return node
    return None


def _link_map(graph: dict[str, Any]) -> dict[int, tuple]:
    return {row[0]: tuple(row[1:]) for row in graph.get("links", [])}


def _upstream_closure(graph: dict[str, Any], root_id: int, ignore_mode: bool = False) -> set[int]:
    nodes = {n["id"]: n for n in graph.get("nodes", [])}
    links = _link_map(graph)
    result: set[int] = set()

    def walk(node_id: int) -> None:
        if node_id in result:
            return
        node = nodes.get(node_id)
        if node is None:
            return
        result.add(node_id)
        for inp in node.get("inputs", []):
            lid = inp.get("link")
            if lid is None or lid not in links:
                continue
            src_id = links[lid][0]
            walk(src_id)

    walk(root_id)
    return result


# ---------------------------------------------------------------------------
# UI graph -> API prompt
# ---------------------------------------------------------------------------
class UIGraph:
    def __init__(self, graph: dict[str, Any]):
        self.graph = graph
        self.nodes = {n["id"]: n for n in graph.get("nodes", [])}
        self.links = _link_map(graph)
        self._bypass_cache: dict[int, int | None] = {}
        self._ignore_mode = False

    # ------------------------------------------------------------- resolution
    def resolve_link(self, link_id: int, schemas: dict[str, Any] | None = None,
                     depth: int = 0) -> tuple[str, Any]:
        """Resolve a UI link to ("link", [node_id, slot]) or ("value", literal)."""
        if depth > 64:
            raise CapabilityError("link resolution loop")
        if link_id not in self.links:
            raise CapabilityError(f"dangling link {link_id}")
        src_id, slot, _dst, _dslot, _typ = self.links[link_id]
        node = self.nodes.get(src_id)
        if node is None:
            raise CapabilityError(f"link {link_id} points at missing node {src_id}")
        typ = node.get("type", "")
        mode = node.get("mode", MODE_ALWAYS)
        ignore_mode = self._ignore_mode

        if typ == "PrimitiveNode":
            values = node.get("widgets_values") or []
            return ("value", values[0] if values else None)
        if typ in PASSTHROUGH_TYPES:
            for inp in node.get("inputs", []):
                if inp.get("link") is not None:
                    return self.resolve_link(inp["link"], schemas, depth + 1)
            raise CapabilityError(f"{typ} {src_id} has no input")
        if typ in VIRTUAL_TYPES:
            raise CapabilityError(f"virtual node {typ} cannot be used as an input")
        if mode == MODE_MUTED and not ignore_mode:
            raise CapabilityError(f"input comes from muted node {src_id} ({typ})")
        if mode == MODE_BYPASS and not ignore_mode:
            out_type = (node.get("outputs") or [{}])[slot].get("type") if node.get("outputs") else None
            for inp in node.get("inputs", []):
                if inp.get("link") is None:
                    continue
                if inp.get("type") in (out_type, "*") or out_type in (None, "*"):
                    return self.resolve_link(inp["link"], schemas, depth + 1)
            return ("link", None)
        return ("link", [str(src_id), slot])

    # ------------------------------------------------------------ conversion
    def to_api(self, roots: Iterable[int], schemas: dict[str, Any], ignore_mode: bool = True,
               prune_unreachable: bool = True) -> dict[str, Any]:
        self._ignore_mode = ignore_mode
        reachable: set[int] = set()
        for root in roots:
            reachable |= _upstream_closure(self.graph, root, ignore_mode)
        api: dict[str, Any] = {}
        for node_id in sorted(reachable):
            node = self.nodes.get(node_id)
            if node is None:
                continue
            typ = node.get("type", "")
            mode = node.get("mode", MODE_ALWAYS)
            if typ in VIRTUAL_TYPES:
                continue
            if not ignore_mode and mode in (MODE_MUTED, MODE_BYPASS):
                continue
            entry = self._convert_node(node, typ, schemas)
            if entry is not None:
                api[str(node_id)] = entry
        if prune_unreachable:
            api = prune_prompt(api, [str(r) for r in roots if str(r) in api])
        return api

    def _convert_node(self, node: dict[str, Any], typ: str, schemas: dict[str, Any]) -> dict[str, Any] | None:
        schema = schemas.get(typ)
        if schema is None:
            # Unknown class: keep it (the server will reject with a clear error).
            schema_inputs: dict[str, Any] = {}
            schema_required: dict[str, Any] = {}
            input_order: dict[str, list[str]] = {}
        else:
            schema_inputs = {}
            required = schema.get("input", {}).get("required") or {}
            schema_required = dict(required)
            for group in ("required", "optional"):
                for name, spec in (schema.get("input", {}).get(group) or {}).items():
                    schema_inputs[name] = spec
            input_order = schema.get("input_order") or {}

        values = node.get("widgets_values")
        widget_values: list[Any]
        if isinstance(values, dict):
            widget_values = []
        else:
            widget_values = list(values or [])
        pointer = 0
        inputs: dict[str, Any] = {}

        for item in node.get("inputs", []):
            name = item.get("name", "")
            has_widget = "widget" in item or "widget" == item.get("type", "").lower()
            link = item.get("link")
            if isinstance(values, dict):
                if name in values:
                    widget_value = values[name]
                elif item.get("widget", {}).get("name") in values:
                    widget_value = values[item["widget"]["name"]]
                else:
                    widget_value = None
                has_widget = widget_value is not None or has_widget
            else:
                widget_value = widget_values[pointer] if pointer < len(widget_values) else None
                if has_widget:
                    pointer += 1
                    spec = schema_inputs.get(name)
                    if isinstance(spec, list) and len(spec) > 1 and isinstance(spec[1], dict):
                        if spec[1].get("control_after_generate"):
                            pointer += 1
                    # Some custom nodes expose a frontend "control after generate"
                    # value without advertising control_after_generate in /object_info.
                    if (pointer < len(widget_values)
                            and isinstance(widget_values[pointer], str)
                            and widget_values[pointer].lower() in ("fixed", "randomize", "increment", "decrement")
                            and "seed" in name.lower()):
                        pointer += 1

            if link is not None:
                kind, resolved = self.resolve_link(link, schemas)
                if kind == "link" and resolved is not None:
                    inputs[name] = resolved
                elif kind == "value" and resolved is not None:
                    inputs[self._api_input_name(item, schema_inputs)] = resolved
                continue

            if has_widget:
                api_name = self._api_input_name(item, schema_inputs)
                if api_name not in schema_inputs and schema_inputs:
                    continue  # frontend-only widget (e.g. LoadImage.upload)
                value = widget_value
                if value is None and isinstance(schema_inputs.get(api_name), list) and len(schema_inputs[api_name]) > 1:
                    default = (schema_inputs[api_name][1] or {}).get("default")
                    value = default
                if value is not None:
                    inputs[api_name] = _normalise_dynamic(api_name, value, schema_inputs.get(api_name))

        # Node packs can add required widgets after a workflow was saved.  The
        # ComfyUI frontend fills those with the schema default on load; an API
        # prompt built from the stale UI JSON must do the same or validation
        # fails with required_input_missing before execution starts.
        for name, spec in schema_required.items():
            if name in inputs:
                continue
            has_default, default = _schema_default(spec)
            if has_default:
                inputs[name] = default

        entry = {"class_type": typ, "inputs": inputs}
        title = node.get("title")
        if title:
            entry["_meta"] = {"title": str(title)}
        return entry

    @staticmethod
    def _api_input_name(item: dict[str, Any], schema_inputs: dict[str, Any]) -> str:
        name = item.get("name", "")
        if name in schema_inputs:
            return name
        widget_name = (item.get("widget") or {}).get("name")
        if widget_name and widget_name in schema_inputs:
            return widget_name
        # autogrow sockets such as "values.a" or "ref_images.ref_image_0"
        return name


def _schema_default(spec: Any) -> tuple[bool, Any]:
    """Return the explicit default for a schema widget spec, if it has one."""
    if isinstance(spec, list) and len(spec) > 1 and isinstance(spec[1], dict):
        if "default" in spec[1]:
            return True, spec[1]["default"]
    return False, None


def _normalise_dynamic(name: str, value: Any, spec: Any) -> Any:
    """Dynamic combo widgets are stored as a scalar key in UI files."""
    if not isinstance(spec, list) or len(spec) < 2 or not isinstance(spec[1], dict):
        return value
    if spec[0] == "COMFY_DYNAMICCOMBO_V3" and isinstance(value, str):
        return value
    return value


def prune_prompt(prompt: dict[str, Any], roots: list[str]) -> dict[str, Any]:
    """Keep only nodes reachable from the given output roots."""
    keep: set[str] = set()

    def walk(node_id: str) -> None:
        if node_id in keep or node_id not in prompt:
            return
        keep.add(node_id)
        for value in prompt[node_id].get("inputs", {}).values():
            if isinstance(value, list) and len(value) == 2 and isinstance(value[0], str):
                walk(value[0])

    for root in roots:
        walk(root)
    return {key: value for key, value in prompt.items() if key in keep}


# ---------------------------------------------------------------------------
# templates
# ---------------------------------------------------------------------------
@dataclass
class VideoTemplate:
    category: str
    workflow: Path
    prompt: dict[str, Any]
    video_node: str
    save_node: str
    image_nodes: dict[str, str]        # input name -> LoadImage api id
    resolution_node: str | None
    random_noise_node: str | None
    ref_slots: list[str]
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "category": self.category,
            "workflow": str(self.workflow),
            "video_node": self.video_node,
            "save_node": self.save_node,
            "image_nodes": self.image_nodes,
            "resolution_node": self.resolution_node,
            "random_noise_node": self.random_noise_node,
            "ref_slots": self.ref_slots,
            "notes": self.notes,
        }


def _find_downstream_source(graph: dict[str, Any], node_id: int, input_name: str) -> int | None:
    """Follow a video node input upstream until a LoadImage is reached."""
    nodes = {n["id"]: n for n in graph.get("nodes", [])}
    links = _link_map(graph)

    def walk(current: int, depth: int = 0) -> int | None:
        if depth > 24:
            return None
        node = nodes.get(current)
        if node is None:
            return None
        if node.get("type") == "LoadImage":
            return current
        for inp in node.get("inputs", []):
            lid = inp.get("link")
            if lid is not None and lid in links:
                found = walk(links[lid][0], depth + 1)
                if found:
                    return found
        return None

    node = nodes.get(node_id)
    if node is None:
        return None
    for inp in node.get("inputs", []):
        if inp.get("name") == input_name and inp.get("link") in links:
            return walk(links[inp["link"]][0])
    return None


def build_video_template(graph: dict[str, Any], pipeline: VideoPipeline, schemas: dict[str, Any]) -> VideoTemplate:
    ui = UIGraph(graph)
    api = ui.to_api([pipeline.root_id], schemas, ignore_mode=True)
    api = _flatten_control_inputs(api, pipeline.video_id)

    video_key = str(pipeline.video_id)
    if video_key not in api:
        raise CapabilityError("video node was pruned from the template")
    image_nodes: dict[str, str] = {}
    for name in ("first_frame", "last_frame", "ref_images.ref_image_0", "ref_images.ref_image_1",
                 "ref_images.ref_image_2", "ref_images.ref_image_3"):
        if name in api[video_key]["inputs"] and isinstance(api[video_key]["inputs"][name], list):
            src = api[video_key]["inputs"][name][0]
            if api.get(src, {}).get("class_type") == "LoadImage":
                image_nodes[name] = src
            else:
                load = _find_downstream_source(graph, pipeline.video_id, name)
                if load is not None and str(load) in api:
                    image_nodes[name] = str(load)

    # strip stale text/values: prompt and duration are always injected
    api[video_key]["inputs"].pop("prompt", None)
    api[video_key]["inputs"].pop("length", None)

    resolution_node = None
    for node_id, entry in api.items():
        if entry.get("class_type") == "ResolutionSelector":
            resolution_node = node_id
            break
    noise_node = next((nid for nid, e in api.items() if e.get("class_type") == "RandomNoise"), None)
    save_node = str(pipeline.root_id)
    if save_node not in api:
        raise CapabilityError("output node missing from template")
    ref_slots = [name for name in image_nodes if name.startswith("ref_images.")]
    return VideoTemplate(
        category=pipeline.category,
        workflow=pipeline.workflow,
        prompt=api,
        video_node=video_key,
        save_node=save_node,
        image_nodes=image_nodes,
        resolution_node=resolution_node,
        random_noise_node=noise_node,
        ref_slots=ref_slots,
    )


def _flatten_control_inputs(api: dict[str, Any], video_id: int) -> dict[str, Any]:
    """Replace the frame-count plumbing with a literal so the orchestrator can set it."""
    prompt = copy.deepcopy(api)
    video_key = str(video_id)
    inputs = prompt[video_key]["inputs"]
    length = inputs.get("length")
    if isinstance(length, list):
        source = prompt.get(length[0])
        if source and source.get("class_type") == "ComfyMathExpression":
            # keep the expression node's siblings out of the prompt
            pass
        inputs.pop("length", None)
    # the seed plumbing is replaced by a literal as well
    for node_id, entry in prompt.items():
        if entry.get("class_type") == "RandomNoise":
            seed = entry["inputs"].get("noise_seed")
            if isinstance(seed, list):
                source = prompt.get(seed[0])
                if source and source.get("class_type", "").startswith("Seed"):
                    entry["inputs"]["noise_seed"] = source["inputs"].get("seed", 0)
                else:
                    entry["inputs"]["noise_seed"] = 0
            break
    return prompt


def materialize_video(template: VideoTemplate, *, prompt_text: str, duration_s: float, seed: int,
                      images: dict[str, str], save_prefix: str, fps: int = 24,
                      aspect_ratio: str | None = None, megapixels: float | None = None,
                      bit_depth: int = 8, extra_refs: list[str] | None = None,
                      width_height: tuple[int, int] | None = None) -> dict[str, Any]:
    """Produce a runnable API prompt from the template (doc §1: in-memory copy only)."""
    api = copy.deepcopy(template.prompt)
    video_inputs = api[template.video_node]["inputs"]
    video_inputs["prompt"] = prompt_text
    video_inputs["length"] = snap_frames(duration_s, fps)
    if width_height:
        video_inputs["width"], video_inputs["height"] = width_height

    for name, api_node in template.image_nodes.items():
        if name in images:
            api[api_node]["inputs"]["image"] = images[name]
        else:
            # A template slot without a supplied image must not fall back to the
            # workflow's authoring sample (which may not even exist on disk).
            video_inputs.pop(name, None)
            api.pop(api_node, None)

    if template.random_noise_node and template.random_noise_node in api:
        api[template.random_noise_node]["inputs"]["noise_seed"] = int(seed)

    if template.resolution_node and template.resolution_node in api:
        selector = api[template.resolution_node]["inputs"]
        if aspect_ratio:
            selector["aspect_ratio"] = aspect_ratio
        if megapixels is not None:
            selector["megapixels"] = float(megapixels)

    api[template.save_node]["inputs"]["filename_prefix"] = save_prefix

    if extra_refs:
        next_id = max([int(k) for k in api if k.isdigit()] + [9000]) + 1
        slot_index = len(template.ref_slots)
        for ref_value in extra_refs:
            node_id = str(next_id)
            next_id += 1
            api[node_id] = {"class_type": "LoadImage", "inputs": {"image": ref_value}}
            video_inputs[f"ref_images.ref_image_{slot_index}"] = [node_id, 0]
            slot_index += 1

    api = prune_prompt(api, [template.save_node])
    return api


def snap_frames(duration_s: float, fps: int = 24) -> int:
    """MiniMax H3 length is a 17k+5 frame grid at 24 fps (workflow expression)."""
    frames = max(5, round(duration_s * fps))
    return frames + (5 - frames % 17) % 17


# ---------------------------------------------------------------------------
# prompt-reverse template
# ---------------------------------------------------------------------------
@dataclass
class ReverseTemplate:
    workflow: Path
    prompt: dict[str, Any]
    infer_node: str
    save_node: str
    image_node: str
    notes: list[str] = field(default_factory=list)


def find_prompt_reverse(graph: dict[str, Any]) -> tuple[int, int, int] | None:
    """Return (infer_node, load_image_node, model_loader_node) if present."""
    nodes = {n["id"]: n for n in graph.get("nodes", [])}
    links = _link_map(graph)
    for node in graph.get("nodes", []):
        typ = node.get("type", "")
        if not typ.startswith("QwenTE_") or "Infer" not in typ:
            continue
        image_node = None
        for inp in node.get("inputs", []):
            lid = inp.get("link")
            if lid is None or lid not in links:
                continue
            src = nodes.get(links[lid][0])
            if src and src.get("type") == "LoadImage":
                image_node = src["id"]
                break
        if image_node is None:
            # image may come through a resize node; walk upstream
            for inp in node.get("inputs", []):
                lid = inp.get("link")
                if lid is None or lid not in links:
                    continue
                current = links[lid][0]
                for _ in range(8):
                    candidate = nodes.get(current)
                    if candidate is None:
                        break
                    if candidate.get("type") == "LoadImage":
                        image_node = candidate["id"]
                        break
                    nxt = None
                    for sub in candidate.get("inputs", []):
                        if sub.get("link") is not None:
                            nxt = links.get(sub["link"], (None,))[0]
                            break
                    if nxt is None:
                        break
                    current = nxt
                if image_node is not None:
                    break
        if image_node is None:
            continue
        model_node = None
        for inp in node.get("inputs", []):
            lid = inp.get("link")
            if lid is None or lid not in links:
                continue
            src = nodes.get(links[lid][0])
            if src and src.get("type", "").startswith("QwenTE_ModelLoader"):
                model_node = src["id"]
                break
        return node["id"], image_node, model_node
    return None


def build_reverse_template(graph: dict[str, Any], workflow: Path, schemas: dict[str, Any]) -> ReverseTemplate:
    found = find_prompt_reverse(graph)
    if not found:
        raise CapabilityError("no QwenTE_*Infer node found")
    infer_id, image_id, model_id = found
    ui = UIGraph(graph)
    api = ui.to_api([infer_id], schemas, ignore_mode=True)
    notes: list[str] = []

    # Substitute missing LLM files with whatever the server actually has.
    if model_id is not None and str(model_id) in api:
        entry = api[str(model_id)]["inputs"]
        schema = schemas.get("QwenTE_ModelLoader") or {}
        for key in ("主模型", "视觉投影mmproj"):
            options = _combo_options(schema, key)
            if options and entry.get(key) not in options:
                old = entry.get(key)
                pick = _pick_option(options, str(old or ""), preferred="4B")
                if pick:
                    entry[key] = pick
                    notes.append(f"substituted LLM file {old!r} -> {pick!r}")

    save_id = str(max([int(k) for k in api if k.isdigit()] + [9000]) + 1)
    api[save_id] = {
        "class_type": "SaveText",
        "inputs": {"text": [str(infer_id), 0], "filename_prefix": "video_agent/prompt_reverse", "format": "txt"},
    }
    return ReverseTemplate(
        workflow=workflow,
        prompt=api,
        infer_node=str(infer_id),
        save_node=save_id,
        image_node=str(image_id),
        notes=notes,
    )


def materialize_reverse(template: ReverseTemplate, *, image: str, system_prompt: str | None = None,
                        max_tokens: int | None = None, seed: int | None = None,
                        save_prefix: str | None = None) -> dict[str, Any]:
    api = copy.deepcopy(template.prompt)
    api[template.image_node]["inputs"]["image"] = image
    infer = api[template.infer_node]["inputs"]
    if system_prompt is not None:
        infer["系统提示词"] = system_prompt
    if max_tokens is not None:
        infer["最大生成token"] = int(max_tokens)
    if seed is not None:
        infer["seed"] = int(seed)
    if save_prefix:
        api[template.save_node]["inputs"]["filename_prefix"] = save_prefix
    return api


# ---------------------------------------------------------------------------
# schema helpers
# ---------------------------------------------------------------------------
def _combo_options(schema: dict[str, Any], name: str) -> list[str]:
    for group in ("required", "optional"):
        spec = (schema.get("input", {}).get(group) or {}).get(name)
        if isinstance(spec, list) and spec:
            if isinstance(spec[0], list):
                return [str(item) for item in spec[0]]
    return []


def _pick_option(options: list[str], wanted: str, preferred: str = "") -> str | None:
    base = Path(wanted.replace("\\", "/")).name.lower()
    stem = re.sub(r"[-_.](q\d.*|fp\d.*|bf16.*|int8.*|v\d.*|gguf|safetensors)$", "", base.lower())
    for option in options:
        if Path(option.replace("\\", "/")).name.lower() == base:
            return option
    for option in options:
        name = Path(option.replace("\\", "/")).name.lower()
        if stem and stem[:8] in name:
            return option
    if preferred:
        for option in options:
            if preferred.lower() in option.lower():
                return option
    return None


def iter_workflow_files(workflows_dir: Path) -> list[Path]:
    if not workflows_dir.is_dir():
        return []
    return sorted(path for path in workflows_dir.rglob("*.json") if path.is_file())
