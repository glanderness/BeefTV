import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("prepare_depth", Path(__file__).with_name("prepare-depth-manifest.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ManifestTests(unittest.TestCase):
    def fixture(self, root):
        content = b"directml-runtime"
        meta = dict(
            name=module.RUNTIME_ARCHIVE_NAME,
            size=len(content),
            sha256=hashlib.sha256(content).hexdigest(),
            files=12,
            expandedSize=1024,
        )
        (root / module.RUNTIME_ARCHIVE_NAME).write_bytes(content)
        (root / (module.RUNTIME_ARCHIVE_NAME + ".json")).write_text(json.dumps(meta), encoding="utf-8-sig")

        model_bytes = b"onnx-model-bytes"
        model_meta = dict(
            name=module.MODEL_NAME,
            size=len(model_bytes),
            sha256=hashlib.sha256(model_bytes).hexdigest(),
        )
        (root / module.MODEL_NAME).write_bytes(model_bytes)
        (root / (module.MODEL_NAME + ".json")).write_text(json.dumps(model_meta), encoding="utf-8-sig")

    def test_v3_directml_package_and_onnx_model(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.fixture(root)
            payload = module.prepare(root)
            self.assertEqual(payload["version"], 3)
            self.assertEqual(list(payload["runtimes"].keys()), ["windows-amd64/directml"])
            self.assertEqual(
                payload["runtimes"]["windows-amd64/directml"]["urls"],
                [
                    module.R2_BASE + module.RUNTIME_ARCHIVE_NAME,
                    module.GITHUB_BASE + module.RUNTIME_ARCHIVE_NAME,
                ],
            )
            self.assertEqual(
                payload["model"]["urls"],
                [
                    module.R2_BASE + module.MODEL_NAME,
                    module.GITHUB_BASE + module.MODEL_NAME,
                ],
            )
            with_cnb = module.prepare(root, include_cnb=True)
            self.assertEqual(
                with_cnb["runtimes"]["windows-amd64/directml"]["urls"][0],
                module.CNB_BASE + module.RUNTIME_ARCHIVE_NAME,
            )
            self.assertEqual(
                with_cnb["model"]["urls"][0],
                module.CNB_BASE + module.MODEL_NAME,
            )
            (root / module.MODEL_NAME).write_bytes(b"corrupt-onnx-mod")
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                module.prepare(root)

    def test_rejects_oversized_expanded_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.fixture(root)
            path = root / (module.RUNTIME_ARCHIVE_NAME + ".json")
            meta = json.loads(path.read_text(encoding="utf-8-sig"))
            meta["expandedSize"] = (2 << 30) + 1
            path.write_text(json.dumps(meta))
            with self.assertRaisesRegex(ValueError, "invalid runtime metadata"):
                module.prepare(root)


if __name__ == "__main__":
    unittest.main()
