from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

TOOL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOL_ROOT))

from depth_capture.cli import build_parser  # noqa: E402
from depth_capture.onnx_model import infer_image_relative_depth_onnx  # noqa: E402
from depth_capture.pipeline import read_image_rgb, save_image_depth_png  # noqa: E402


class _FakeSession:
    def get_inputs(self):
        class _InputMeta:
            shape = (32, 3, 280, 392)

        return [_InputMeta()]

    def get_providers(self):
        return ["CPUExecutionProvider"]

    def run(self, _outputs, feed):
        frames = feed["frames"]
        self.batch_seen = frames.shape[0]
        h, w = frames.shape[2], frames.shape[3]
        ramp = np.linspace(1.0, 10.0, h, dtype=np.float32)[:, None]
        depth_frame = np.broadcast_to(ramp, (h, w))
        return [np.broadcast_to(depth_frame[None], (frames.shape[0], h, w)).copy()]


class SingleImageDepthTests(unittest.TestCase):
    def test_parser_accepts_single_image_flags_without_positional_video(self) -> None:
        args = build_parser().parse_args(["--image", "a.jpg", "--output", "out.png"])
        self.assertEqual(args.image, Path("a.jpg"))
        self.assertEqual(args.output, Path("out.png"))
        self.assertIsNone(args.input)

    def test_save_image_depth_png_and_read_image_rgb(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            tmp = Path(directory)
            src = tmp / "sample.jpg"
            img = np.zeros((160, 320, 3), dtype=np.uint8)
            img[:, :, 1] = 180
            cv2.imwrite(str(src), img)

            rgb = read_image_rgb(src, max_resolution=160)
            self.assertEqual(rgb.shape, (80, 160, 3))

            depth = np.linspace(0.5, 10.0, 80, dtype=np.float32)[:, None]
            depth = np.broadcast_to(depth, (80, 160)).copy()
            out_png = tmp / "depth.png"
            w, h = save_image_depth_png(depth, out_png)
            self.assertEqual((w, h), (160, 80))
            loaded = cv2.imread(str(out_png), cv2.IMREAD_GRAYSCALE)
            self.assertEqual(loaded.shape, (80, 160))
            self.assertGreater(int(loaded[-1, 0]), int(loaded[0, 0]))

    def test_infer_image_relative_depth_onnx_repeats_batch(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            tmp = Path(directory)
            model_file = tmp / "video_depth_anything_vits.onnx"
            model_file.write_bytes(b"fake")
            fake_session = _FakeSession()

            rgb = np.full((120, 160, 3), 127, dtype=np.uint8)
            depth_hw, stats = infer_image_relative_depth_onnx(
                rgb,
                model_path=model_file,
                device="cpu",
                input_size=280,
                session_factory=lambda _path, _providers: fake_session,
            )
            self.assertEqual(fake_session.batch_seen, 32)
            self.assertEqual(depth_hw.shape, (120, 160))
            self.assertEqual(stats["active_providers"], ["CPUExecutionProvider"])


if __name__ == "__main__":
    unittest.main()
