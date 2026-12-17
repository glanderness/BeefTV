from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
import json
from pathlib import Path
import subprocess

import numpy as np


@dataclass(frozen=True)
class VideoMetadata:
    width: int
    height: int
    fps: float
    frames: int
    duration: float


def probe_video(path: Path) -> VideoMetadata:
    completed = subprocess.run(
        [
            "ffprobe",
            "-v", "error",
            "-select_streams", "v:0",
            "-show_entries", "stream=width,height,avg_frame_rate,nb_frames:format=duration",
            "-of", "json",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    payload = json.loads(completed.stdout)
    if not payload.get("streams"):
        raise ValueError("输入文件不包含视频流")
    stream = payload["streams"][0]
    duration = float(payload.get("format", {}).get("duration") or 0)
    fps = float(Fraction(stream.get("avg_frame_rate") or "0/1"))
    frames = int(stream.get("nb_frames") or round(duration * fps))
    return VideoMetadata(
        width=int(stream["width"]),
        height=int(stream["height"]),
        fps=fps,
        frames=frames,
        duration=duration,
    )


def encode_depth_preview(
    frames: np.ndarray,
    output_path: Path,
    *,
    fps: float,
    width: int,
    height: int,
    crf: int = 18,
    min_output_fps: float | None = None,
) -> None:
    values = np.asarray(frames)
    if values.ndim != 3 or values.dtype != np.uint8 or not values.size:
        raise ValueError("预览帧必须是非空的 uint8 [frames, height, width] 数组")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    input_height, input_width = values.shape[1:]
    output_fps = max(fps, min_output_fps) if (min_output_fps is not None and min_output_fps > 0) else fps
    command = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", f"{input_width}x{input_height}",
        "-framerate", f"{fps:.6f}", "-i", "-",
        "-vf", f"scale={width}:{height}:flags=bicubic",
    ]
    if abs(output_fps - fps) > 1e-3:
        command.extend(["-r", f"{output_fps:.6f}"])
    command.extend([
        "-an", "-c:v", "libx264", "-crf", str(crf),
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output_path),
    ])
    process = subprocess.Popen(command, stdin=subprocess.PIPE)
    assert process.stdin is not None
    try:
        process.stdin.write(values.tobytes(order="C"))
        process.stdin.close()
        return_code = process.wait()
    except BaseException:
        process.kill()
        process.wait()
        raise
    if return_code != 0:
        raise RuntimeError(f"FFmpeg 编码失败，退出码 {return_code}")


def validate_input(metadata: VideoMetadata, max_seconds: float) -> None:
    if metadata.duration <= 0 or metadata.frames <= 0 or metadata.fps <= 0:
        raise ValueError("输入视频缺少有效的视频帧或时间信息")
    # Match the application's 100 ms container-metadata tolerance, including
    # low-frame-rate inputs where a whole-frame tolerance could add seconds.
    if metadata.duration > max_seconds + 0.1:
        raise ValueError(f"视频超过 {max_seconds:g} 秒，请先剪辑缩短")


def build_output_paths(output_dir: Path, input_path: Path) -> tuple[Path, Path]:
    stem = input_path.stem
    return (
        output_dir / f"{stem}_depth_preview.mp4",
        output_dir / f"{stem}_depth_raw.npz",
    )


def normalize_depth_clip(
    depths: np.ndarray,
    *,
    low_percentile: float = 2.0,
    high_percentile: float = 98.0,
    near_is_high: bool = True,
    gamma: float = 1.0,
) -> np.ndarray:
    values = np.asarray(depths, dtype=np.float32)
    if values.ndim != 3 or not values.size:
        raise ValueError("深度数据必须是非空的 [frames, height, width] 数组")
    if not 0 <= low_percentile < high_percentile <= 100:
        raise ValueError("深度百分位必须满足 0 <= low < high <= 100")
    if gamma <= 0:
        raise ValueError("gamma 必须大于 0")

    low, high = np.percentile(values, [low_percentile, high_percentile])
    if not np.isfinite(low) or not np.isfinite(high) or high <= low:
        return np.zeros(values.shape, dtype=np.uint8)

    normalized = np.clip((values - low) / (high - low), 0.0, 1.0)
    if not near_is_high:
        normalized = 1.0 - normalized
    normalized = np.power(normalized, gamma)
    return np.rint(normalized * 255.0).astype(np.uint8)


def read_image_rgb(input_path: Path, max_resolution: int = 1024) -> np.ndarray:
    """Read an image file into RGB uint8 array, resizing long side down to max_resolution."""
    import cv2

    raw = np.fromfile(str(input_path), dtype=np.uint8)
    bgr = cv2.imdecode(raw, cv2.IMREAD_COLOR) if raw.size else None
    if bgr is None:
        raise RuntimeError(f"无法读取输入图片：{input_path}")
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    h, w = rgb.shape[:2]
    if max_resolution > 0 and max(h, w) > max_resolution:
        scale = max_resolution / max(h, w)
        new_w = max(2, round(w * scale))
        new_h = max(2, round(h * scale))
        rgb = cv2.resize(rgb, (new_w, new_h), interpolation=cv2.INTER_AREA)
    return np.ascontiguousarray(rgb)


def save_image_depth_png(
    depth_hw: np.ndarray,
    output_path: Path,
    *,
    low_percentile: float = 2.0,
    high_percentile: float = 98.0,
    near_is_high: bool = True,
    gamma: float = 1.25,
) -> tuple[int, int]:
    """Normalize a 2D depth map to uint8 grayscale (near=255) and write PNG."""
    import cv2

    values = np.asarray(depth_hw, dtype=np.float32)
    if values.ndim != 2 or not values.size:
        raise ValueError("单图深度结果必须是非空的二维数组")
    gray = normalize_depth_clip(
        values[None, :, :],
        low_percentile=low_percentile,
        high_percentile=high_percentile,
        near_is_high=near_is_high,
        gamma=gamma,
    )[0]
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ok, encoded = cv2.imencode(".png", gray)
    if not ok:
        raise RuntimeError("编码单图深度 PNG 失败")
    output_path.write_bytes(encoded.tobytes())
    height, width = gray.shape
    return int(width), int(height)
