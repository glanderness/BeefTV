from __future__ import annotations

import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np


TOOL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOL_ROOT))

from depth_capture.cli import resolve_backend  # noqa: E402
from depth_capture.onnx_model import (  # noqa: E402
    DXGI_ADAPTER_FLAG_SOFTWARE,
    ONNX_MODEL_FILENAME,
    _build_session_options,
    _select_directml_device_id,
    _uses_directml,
    compute_model_input_size,
    compute_scale_and_shift,
    get_interpolate_frames,
    infer_relative_depth_onnx,
    resize_depth_align_corners,
    select_providers,
)


class ModelInputSizeTests(unittest.TestCase):
    def test_preserves_multiples_of_14_across_aspect_ratios(self) -> None:
        w16, h16 = compute_model_input_size(360, 640, 280)
        self.assertEqual((w16 % 14, h16 % 14), (0, 0))
        self.assertGreaterEqual(w16, 280)
        self.assertGreaterEqual(h16, 280)
        self.assertGreater(w16, h16)

        w9, h9 = compute_model_input_size(640, 360, 280)
        self.assertEqual((w9 % 14, h9 % 14), (0, 0))
        self.assertEqual((w9, h9), (h16, w16))

        w1, h1 = compute_model_input_size(480, 480, 280)
        self.assertEqual((w1, h1), (280, 280))

    def test_shrinks_ultrawide_ratio_above_178(self) -> None:
        w_ultra, h_ultra = compute_model_input_size(360, 1280, 280)
        self.assertEqual((w_ultra % 14, h_ultra % 14), (0, 0))
        self.assertLess(h_ultra, 280)


class AlignmentAndResizeTests(unittest.TestCase):
    def test_resize_depth_align_corners_preserves_corners_and_exact_bilinear(self) -> None:
        src = np.array([[0.0, 10.0], [20.0, 30.0]], dtype=np.float32)
        resized = resize_depth_align_corners(src, 3, 5)
        self.assertEqual(resized.shape, (3, 5))
        self.assertEqual(resized.dtype, np.float32)
        self.assertAlmostEqual(float(resized[0, 0]), 0.0, places=6)
        self.assertAlmostEqual(float(resized[0, -1]), 10.0, places=6)
        self.assertAlmostEqual(float(resized[-1, 0]), 20.0, places=6)
        self.assertAlmostEqual(float(resized[-1, -1]), 30.0, places=6)
        self.assertAlmostEqual(float(resized[1, 1]), 12.5, places=6)
        self.assertAlmostEqual(float(resized[1, 2]), 15.0, places=6)

    def test_compute_scale_and_shift_recovers_linear_transform(self) -> None:
        pred = np.array([1.0, 2.0, 3.0, 4.0], dtype=np.float32)
        target = 2.5 * pred + 1.25
        mask = np.ones_like(pred)
        scale, shift = compute_scale_and_shift(pred, target, mask)
        self.assertAlmostEqual(scale, 2.5, places=4)
        self.assertAlmostEqual(shift, 1.25, places=4)

    def test_get_interpolate_frames_blends_linearly(self) -> None:
        pre = [np.zeros((2, 2), dtype=np.float32) for _ in range(4)]
        post = [np.full((2, 2), 9.0, dtype=np.float32) for _ in range(4)]
        blended = get_interpolate_frames(pre, post)
        self.assertEqual(len(blended), 4)
        self.assertAlmostEqual(float(blended[0][0, 0]), 0.0, places=5)
        self.assertAlmostEqual(float(blended[1][0, 0]), 3.0, places=5)
        self.assertAlmostEqual(float(blended[2][0, 0]), 6.0, places=5)
        self.assertAlmostEqual(float(blended[3][0, 0]), 9.0, places=5)


class ProviderAndBackendTests(unittest.TestCase):
    def test_selects_platform_hardware_provider_with_cpu_fallback(self) -> None:
        mac_auto = select_providers(
            "auto",
            sys_platform="darwin",
            available_providers=["CoreMLExecutionProvider", "CPUExecutionProvider"],
        )
        self.assertEqual(mac_auto[0][0], "CoreMLExecutionProvider")
        self.assertEqual(mac_auto[0][1]["ModelFormat"], "MLProgram")
        self.assertEqual(mac_auto[1], "CPUExecutionProvider")

        win_auto = select_providers(
            "auto",
            sys_platform="win32",
            available_providers=["DmlExecutionProvider", "CPUExecutionProvider"],
            dxgi_adapters=[(0, "Discrete GPU", 16 * 1024**3, 0)],
        )
        self.assertEqual(win_auto, [("DmlExecutionProvider", {"device_id": 0}), "CPUExecutionProvider"])

        dual_gpu = select_providers(
            "directml",
            sys_platform="win32",
            available_providers=["DmlExecutionProvider", "CPUExecutionProvider"],
            dxgi_adapters=[
                (0, "Integrated Graphics", 512 * 1024**2, 0),
                (1, "AMD Radeon RX 9070", 16 * 1024**3, 0),
                (2, "Microsoft Basic Render Driver", 0, DXGI_ADAPTER_FLAG_SOFTWARE),
            ],
        )
        self.assertEqual(dual_gpu, [("DmlExecutionProvider", {"device_id": 1}), "CPUExecutionProvider"])

        sw_only_auto = select_providers(
            "directml",
            sys_platform="win32",
            available_providers=["DmlExecutionProvider", "CPUExecutionProvider"],
            dxgi_adapters=[(0, "Microsoft Basic Render Driver", 0, DXGI_ADAPTER_FLAG_SOFTWARE)],
        )
        self.assertEqual(sw_only_auto, ["CPUExecutionProvider"])

        no_dxgi = select_providers(
            "directml",
            sys_platform="win32",
            available_providers=["DmlExecutionProvider", "CPUExecutionProvider"],
            dxgi_adapters=[],
        )
        self.assertEqual(no_dxgi, ["DmlExecutionProvider", "CPUExecutionProvider"])
        self.assertIsNone(_select_directml_device_id([]))

        cpu_only = select_providers("cpu", sys_platform="win32", available_providers=["DmlExecutionProvider", "CPUExecutionProvider"])
        self.assertEqual(cpu_only, ["CPUExecutionProvider"])

    def test_strict_mode_raises_when_hardware_provider_missing(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "DirectML"):
            select_providers("directml", strict=True, available_providers=["CPUExecutionProvider"], dxgi_adapters=[])
        with self.assertRaisesRegex(RuntimeError, "硬件 GPU"):
            select_providers(
                "directml",
                strict=True,
                sys_platform="win32",
                available_providers=["DmlExecutionProvider", "CPUExecutionProvider"],
                dxgi_adapters=[(0, "Microsoft Basic Render Driver", 0, DXGI_ADAPTER_FLAG_SOFTWARE)],
            )
        with self.assertRaisesRegex(RuntimeError, "CoreML"):
            select_providers("coreml", strict=True, available_providers=["CPUExecutionProvider"])

    def test_resolve_backend_prefers_onnx_when_model_exists(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / ONNX_MODEL_FILENAME).write_bytes(b"onnx")
            self.assertEqual(resolve_backend("auto", root), "onnx")
            self.assertEqual(resolve_backend("pytorch", root), "pytorch")

    def test_build_session_options_configures_directml_safely(self) -> None:
        try:
            import onnxruntime as ort
        except ModuleNotFoundError:
            from types import SimpleNamespace

            class _FakeSessionOptions:
                def __init__(self) -> None:
                    self.enable_mem_pattern = True
                    self.execution_mode = None
                    self.graph_optimization_level = None

            ort = SimpleNamespace(
                SessionOptions=_FakeSessionOptions,
                GraphOptimizationLevel=SimpleNamespace(ORT_ENABLE_ALL="ORT_ENABLE_ALL"),
                ExecutionMode=SimpleNamespace(ORT_SEQUENTIAL="ORT_SEQUENTIAL"),
            )

        dml_opts = _build_session_options(ort, [("DmlExecutionProvider", {"device_id": 0}), "CPUExecutionProvider"])
        self.assertEqual(dml_opts.graph_optimization_level, ort.GraphOptimizationLevel.ORT_ENABLE_ALL)
        self.assertFalse(dml_opts.enable_mem_pattern)
        self.assertEqual(dml_opts.execution_mode, ort.ExecutionMode.ORT_SEQUENTIAL)

        cpu_opts = _build_session_options(ort, ["CPUExecutionProvider"])
        self.assertEqual(cpu_opts.graph_optimization_level, ort.GraphOptimizationLevel.ORT_ENABLE_ALL)
        self.assertTrue(cpu_opts.enable_mem_pattern)

    def test_directml_failure_falls_back_in_process_to_cpu(self) -> None:
        class FakeSession:
            def __init__(self, providers):
                self._providers = providers

            def get_providers(self):
                return self._providers

            def run(self, _outputs, inputs):
                if _uses_directml(self._providers):
                    raise RuntimeError("DML device removed")
                frames = inputs["frames"]
                return [np.ones((frames.shape[0], frames.shape[2], frames.shape[3]), dtype=np.float32)]

        with tempfile.TemporaryDirectory() as directory:
            model_path = Path(directory) / "model.onnx"
            model_path.write_bytes(b"fake")
            fake_frames = np.zeros((4, 24, 32, 3), dtype=np.uint8)
            stderr_buf = io.StringIO()
            with (
                mock.patch("depth_capture.onnx_model.read_video_frames", return_value=(fake_frames, 30.0)),
                mock.patch("depth_capture.onnx_model._enumerate_dxgi_adapters", return_value=[(0, "Mock GPU", 8 * 1024**3, 0)]),
                mock.patch("sys.stderr", stderr_buf),
            ):
                depths, fps, stats = infer_relative_depth_onnx(
                    Path(directory) / "in.mp4",
                    model_path=model_path,
                    device="directml",
                    session_factory=lambda _path, provs: FakeSession(provs),
                )
        self.assertEqual(depths.shape, (4, 24, 32))
        self.assertEqual(fps, 30.0)
        self.assertEqual(stats["active_providers"], ["CPUExecutionProvider"])
        self.assertIn("DML device removed", stats["fallback_reason"])
        self.assertIn("DirectML 不可用", stderr_buf.getvalue())


if __name__ == "__main__":
    unittest.main()
