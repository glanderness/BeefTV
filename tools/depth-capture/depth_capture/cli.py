from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
import sys
import time

import numpy as np

from .device_failure import CUDA_DEVICE_EXIT_CODE, is_cuda_device_failure
from .onnx_model import (
    ONNX_MODEL_FILENAME,
    infer_image_relative_depth_onnx,
    infer_relative_depth_onnx,
    resolve_onnx_model,
)
from .pipeline import (
    build_output_paths,
    encode_depth_preview,
    normalize_depth_clip,
    probe_video,
    read_image_rgb,
    save_image_depth_png,
    validate_input,
)


def parse_resolution(value: str, source_width: int, source_height: int) -> tuple[int, int]:
    if value == "source":
        return source_width, source_height
    try:
        width_text, height_text = value.lower().split("x", 1)
        width, height = int(width_text), int(height_text)
    except (TypeError, ValueError) as error:
        raise ValueError("输出分辨率必须是 source 或 WIDTHxHEIGHT") from error
    if width <= 0 or height <= 0 or width % 2 or height % 2:
        raise ValueError("输出宽高必须是正偶数")
    return width, height


def standard_target_fps(source_fps: float) -> float:
    """Keep ordinary clips unchanged while bounding the standard profile at 30fps."""
    return min(source_fps, 30.0)


def resolve_backend(requested: str, runtime_dir: Path) -> str:
    if requested in ("onnx", "pytorch"):
        return requested
    if requested != "auto":
        raise ValueError(f"不支持的推理后端：{requested}")
    if (runtime_dir / ONNX_MODEL_FILENAME).is_file() or (runtime_dir / "checkpoints" / ONNX_MODEL_FILENAME).is_file():
        return "onnx"
    if importlib.util.find_spec("torch") is None:
        return "onnx"
    return "pytorch"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="将普通视频或单张图片转换成稳定的灰度深度图")
    parser.add_argument("input", nargs="?", type=Path, help="输入视频")
    parser.add_argument("--output-dir", type=Path, default=None, help="视频模式输出目录")
    parser.add_argument("--image", type=Path, default=None, help="单图模式：输入图片路径")
    parser.add_argument("--output", type=Path, default=None, help="单图模式：输出灰度深度 PNG 路径")
    parser.add_argument("--runtime-dir", type=Path, default=None, help="模型权重缓存目录")
    parser.add_argument("--backend", choices=["auto", "onnx", "pytorch"], default="auto")
    parser.add_argument("--device", choices=["auto", "mps", "cuda", "directml", "cpu"], default="auto")
    parser.add_argument("--input-size", type=int, default=280, help="模型推理尺寸；默认 280")
    parser.add_argument("--max-resolution", type=int, default=960, help="推理前输入最大边")
    parser.add_argument("--output-resolution", default="1920x1080", help="source 或 WIDTHxHEIGHT")
    parser.add_argument("--max-seconds", type=float, default=15.0)
    parser.add_argument("--low-percentile", type=float, default=2.0)
    parser.add_argument("--high-percentile", type=float, default=98.0)
    parser.add_argument("--gamma", type=float, default=1.25)
    parser.add_argument("--min-output-fps", type=float, default=30.0, help="输出预览视频最低帧率，默认 30fps")
    parser.add_argument("--save-raw", action="store_true", help="额外保存 float32 NPZ 深度数据")
    return parser


def _resolve_runtime_dir(configured: Path | None) -> Path:
    if configured is None:
        from .model import default_runtime_dir

        configured = default_runtime_dir()
    return configured.expanduser().resolve()


def _run_image_mode(args: argparse.Namespace, runtime_dir: Path) -> dict[str, object]:
    image_path = args.image.expanduser().resolve()
    if not image_path.is_file():
        raise FileNotFoundError(f"找不到输入图片：{image_path}")
    if args.output is None:
        raise ValueError("单图模式必须指定 --output 输出路径")
    output_path = args.output.expanduser().resolve()

    max_res = args.max_resolution if args.max_resolution != 960 else 1024
    rgb = read_image_rgb(image_path, max_resolution=max_res)
    backend = resolve_backend(getattr(args, "backend", "auto"), runtime_dir)
    started = time.monotonic()

    if backend == "onnx":
        model_path = resolve_onnx_model(runtime_dir)
        depth_hw, stats = infer_image_relative_depth_onnx(
            rgb,
            model_path=model_path,
            device=args.device,
            input_size=args.input_size,
        )
        active_providers = stats.get("active_providers") or []
        effective_device = "directml" if "DmlExecutionProvider" in active_providers else "cpu"
    else:
        from .model import infer_image_relative_depth, select_device

        effective_device, _ = select_device(args.device)
        depth_hw = infer_image_relative_depth(
            rgb,
            runtime_dir=runtime_dir,
            device=effective_device,
            input_size=args.input_size,
        )

    out_w, out_h = save_image_depth_png(
        depth_hw,
        output_path,
        low_percentile=args.low_percentile,
        high_percentile=args.high_percentile,
        near_is_high=True,
        gamma=args.gamma,
    )
    result = {
        "input": str(image_path),
        "output": str(output_path),
        "backend": backend,
        "device": effective_device,
        "width": out_w,
        "height": out_h,
        "seconds": round(time.monotonic() - started, 3),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return result


def run(args: argparse.Namespace) -> dict[str, object]:
    runtime_dir = _resolve_runtime_dir(args.runtime_dir)
    if args.image is not None:
        return _run_image_mode(args, runtime_dir)
    if args.input is None or args.output_dir is None:
        raise ValueError("视频模式必须提供输入视频和 --output-dir，或使用 --image 与 --output 运行单图深度提取")

    input_path = args.input.expanduser().resolve()
    if not input_path.is_file():
        raise FileNotFoundError(f"找不到输入视频：{input_path}")

    metadata = probe_video(input_path)
    validate_input(metadata, args.max_seconds)
    output_width, output_height = parse_resolution(
        args.output_resolution, metadata.width, metadata.height
    )
    preview_path, raw_path = build_output_paths(args.output_dir.expanduser().resolve(), input_path)

    backend = resolve_backend(getattr(args, "backend", "auto"), runtime_dir)
    target_fps = standard_target_fps(metadata.fps)
    print(f"[1/3] 输入 {metadata.width}x{metadata.height} · {metadata.fps:.3f}fps · {metadata.frames} 帧")
    started = time.monotonic()

    if backend == "onnx":
        model_path = resolve_onnx_model(runtime_dir)
        onnx_device = args.device
        print(f"[2/3] Video Depth Anything Small (ONNX) · device={onnx_device} · input_size={args.input_size}")
        depths, output_fps, stats = infer_relative_depth_onnx(
            input_path,
            model_path=model_path,
            device=onnx_device,
            input_size=args.input_size,
            max_resolution=args.max_resolution,
            target_fps=target_fps,
        )
        active_providers = stats.get("active_providers") or []
        effective_device = "directml" if "DmlExecutionProvider" in active_providers else "cpu"
    else:
        from .model import infer_relative_depth, select_device

        effective_device, _ = select_device(args.device)
        print(f"[2/3] Video Depth Anything Small · device={effective_device} · input_size={args.input_size}")
        depths, output_fps = infer_relative_depth(
            input_path,
            runtime_dir=runtime_dir,
            device=effective_device,
            input_size=args.input_size,
            max_resolution=args.max_resolution,
            target_fps=target_fps,
        )

    preview_frames = normalize_depth_clip(
        depths,
        low_percentile=args.low_percentile,
        high_percentile=args.high_percentile,
        near_is_high=True,
        gamma=args.gamma,
    )
    min_output_fps = float(getattr(args, "min_output_fps", 30.0) or 0.0)
    encoded_fps = max(output_fps, min_output_fps) if min_output_fps > 0 else output_fps
    print(f"[3/3] 编码 {output_width}x{output_height} 灰度预览")
    encode_depth_preview(
        preview_frames,
        preview_path,
        fps=output_fps,
        width=output_width,
        height=output_height,
        min_output_fps=min_output_fps if min_output_fps > 0 else None,
    )
    if args.save_raw:
        raw_path.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(raw_path, depths=depths, fps=np.float32(output_fps))
    result = {
        "input": str(input_path),
        "preview": str(preview_path),
        "raw": str(raw_path) if args.save_raw else None,
        "backend": backend,
        "device": effective_device,
        "frames": int(depths.shape[0]),
        "fps": encoded_fps,
        "seconds": round(time.monotonic() - started, 3),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return result


def main() -> int:
    args = build_parser().parse_args()
    try:
        run(args)
    except RuntimeError as error:
        if args.device != "cuda" or not is_cuda_device_failure(error):
            raise
        print(f"CUDA 设备故障：{error}", file=sys.stderr)
        return CUDA_DEVICE_EXIT_CODE
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
