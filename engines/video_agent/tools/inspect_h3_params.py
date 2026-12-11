import json
from pathlib import Path

wf_dir = Path(r"D:\videoout\ComfyUI_windows_portable-G313\ComfyUI\user\default\workflows")
path = next(wf_dir.glob("*MiniMaxH3-加速视频流整合.json"))
data = json.loads(path.read_text(encoding="utf-8"))
print("WORKFLOW", path.name.encode("utf-8", "replace").decode("utf-8"))
for node in data.get("nodes", []):
    vals = node.get("widgets_values")
    title = node.get("title") or ""
    typ = node.get("type") or ""
    hit = "步" in title or "步" in typ or "步" in str(vals)
    if isinstance(vals, list):
        for value in vals:
            if isinstance(value, (int, float)) and abs(float(value) - 0.6) < 1e-9:
                hit = True
    if hit:
        print("-" * 70)
        print("id", node.get("id"), "type", typ, "title", title, "mode", node.get("mode"))
        print("widgets", json.dumps(vals, ensure_ascii=False))
print("\nTOTAL NODES", len(data.get("nodes", [])))
