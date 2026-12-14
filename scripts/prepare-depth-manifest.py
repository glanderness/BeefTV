"""Verify built packages and prepare the unsigned v3 payload for the signing job."""
import hashlib
import json
from pathlib import Path
import sys

CNB_BASE = "https://cnb.cool/beeftv-downloads/desktop/-/releases/download/depth-runtime-v3/"
R2_BASE = "https://updates.beeftv.app/beeftv/components/depth-runtime-v3/"
GITHUB_BASE = "https://github.com/glanderness/BeefTV/releases/download/depth-runtime-v3/"
RUNTIME_ARCHIVE_NAME = "beeftv-depth-runtime-v3-windows-amd64-directml.zip"
MODEL_NAME = "video_depth_anything_vits.onnx"


def component_urls(name, include_cnb=False):
    urls = [R2_BASE + name, GITHUB_BASE + name]
    return [CNB_BASE + name, *urls] if include_cnb else urls


def verify_file(root, entry, include_cnb=False):
    name = entry["name"]
    if Path(name).name != name or "/" in name or "\\" in name:
        raise ValueError("unsafe artifact name")
    path = root / name
    if path.stat().st_size != entry["size"] or entry["size"] <= 0:
        raise ValueError("artifact size mismatch")
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if digest != entry["sha256"]:
        raise ValueError("artifact hash mismatch")
    return {"urls": component_urls(name, include_cnb=include_cnb), "size": entry["size"], "sha256": digest}


def prepare(root, include_cnb=False):
    meta = json.loads((root / (RUNTIME_ARCHIVE_NAME + ".json")).read_text(encoding="utf-8-sig"))
    if meta["name"] != RUNTIME_ARCHIVE_NAME or not 0 < meta["files"] <= 50000 or not 0 < meta["expandedSize"] <= 2 << 30:
        raise ValueError("invalid runtime metadata")
    if meta["size"] >= 2 << 30:
        raise ValueError("directml runtime exceeds single-asset limit")
    artifact = verify_file(root, meta, include_cnb=include_cnb)
    artifact.update(files=meta["files"], expandedSize=meta["expandedSize"])

    model_meta = json.loads((root / (MODEL_NAME + ".json")).read_text(encoding="utf-8-sig"))
    if model_meta["name"] != MODEL_NAME or len(model_meta.get("sha256", "")) != 64:
        raise ValueError("invalid model metadata")
    model_artifact = verify_file(root, model_meta, include_cnb=include_cnb)

    return {
        "version": 3,
        "runtimes": {"windows-amd64/directml": artifact},
        "model": model_artifact,
    }


if __name__ == "__main__":
    include_cnb = "--include-cnb" in sys.argv[3:]
    Path(sys.argv[2]).write_text(json.dumps(prepare(Path(sys.argv[1]), include_cnb=include_cnb), separators=(",", ":")), encoding="utf-8")
