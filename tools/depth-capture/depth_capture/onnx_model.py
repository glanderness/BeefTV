from __future__ import annotations

import ctypes
import gc
from pathlib import Path
import sys
import time
from typing import Any, Sequence

import cv2
import numpy as np


INFER_LEN = 32
OVERLAP = 10
KEYFRAMES = [0, 12, 24, 25, 26, 27, 28, 29, 30, 31]
INTERP_LEN = 8
PATCH_MULTIPLE = 14
ONNX_MODEL_FILENAME = "video_depth_anything_vits.onnx"
DXGI_ADAPTER_FLAG_SOFTWARE = 0x2

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def resolve_onnx_model(runtime_dir: Path) -> Path:
    for candidate in (
        runtime_dir / ONNX_MODEL_FILENAME,
        runtime_dir / "checkpoints" / ONNX_MODEL_FILENAME,
    ):
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"找不到 ONNX 深度模型：{runtime_dir / ONNX_MODEL_FILENAME}")


def read_video_frames(
    input_path: Path,
    max_frames: int = -1,
    target_fps: float = -1,
    max_resolution: int = 960,
) -> tuple[np.ndarray, float]:
    capture = cv2.VideoCapture(str(input_path))
    if not capture.isOpened():
        raise RuntimeError(f"无法打开视频：{input_path}")
    try:
        original_fps = float(capture.get(cv2.CAP_PROP_FPS) or 0.0)
        original_height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
        original_width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
        if original_fps <= 0 or original_height <= 0 or original_width <= 0:
            raise ValueError("输入视频缺少有效的视频帧或时间信息")

        width, height = original_width, original_height
        resized = max_resolution > 0 and max(original_height, original_width) > max_resolution
        if resized:
            scale = max_resolution / max(original_height, original_width)
            height = round(original_height * scale)
            width = round(original_width * scale)

        fps = original_fps if target_fps < 0 else float(target_fps)
        stride = max(round(original_fps / fps), 1)

        frames: list[np.ndarray] = []
        frame_count = 0
        while capture.isOpened():
            ok, frame = capture.read()
            if not ok or (max_frames > 0 and frame_count >= max_frames):
                break
            if frame_count % stride == 0:
                frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                if resized:
                    frame = cv2.resize(frame, (width, height))
                frames.append(frame)
            frame_count += 1

        if not frames:
            raise ValueError("输入视频没有可读取的帧")
        return np.stack(frames, axis=0), float(fps)
    finally:
        capture.release()


def _constrain_to_multiple_of(value: float, multiple: int, min_val: int) -> int:
    y = int(np.round(value / multiple) * multiple)
    if y < min_val:
        y = int(np.ceil(value / multiple) * multiple)
    return y


def compute_model_input_size(
    frame_height: int,
    frame_width: int,
    input_size: int,
) -> tuple[int, int]:
    """Return (target_width, target_height) matching VDA's Resize(lower_bound, x14)."""
    if frame_height <= 0 or frame_width <= 0 or input_size <= 0:
        raise ValueError("视频宽高与推理尺寸必须为正整数")

    ratio = max(frame_height, frame_width) / min(frame_height, frame_width)
    effective_size = input_size
    if ratio > 1.78:
        effective_size = int(input_size * 1.777 / ratio)
        effective_size = round(effective_size / PATCH_MULTIPLE) * PATCH_MULTIPLE
        effective_size = max(effective_size, PATCH_MULTIPLE)

    scale_height = effective_size / frame_height
    scale_width = effective_size / frame_width
    if scale_width > scale_height:
        scale_height = scale_width
    else:
        scale_width = scale_height

    target_height = _constrain_to_multiple_of(scale_height * frame_height, PATCH_MULTIPLE, effective_size)
    target_width = _constrain_to_multiple_of(scale_width * frame_width, PATCH_MULTIPLE, effective_size)
    return target_width, target_height


def preprocess_frame(frame_rgb: np.ndarray, target_w: int, target_h: int) -> np.ndarray:
    image = frame_rgb.astype(np.float32) / 255.0
    resized = cv2.resize(image, (target_w, target_h), interpolation=cv2.INTER_CUBIC)
    normalized = (resized - IMAGENET_MEAN) / IMAGENET_STD
    return np.ascontiguousarray(np.transpose(normalized, (2, 0, 1)), dtype=np.float32)


def resize_depth_align_corners(depth_hw: np.ndarray, out_h: int, out_w: int) -> np.ndarray:
    """Exact float32 bilinear resize matching torch.nn.functional.interpolate(..., align_corners=True)."""
    src = np.asarray(depth_hw, dtype=np.float32)
    src_h, src_w = src.shape
    if src_h == out_h and src_w == out_w:
        return np.ascontiguousarray(src, dtype=np.float32)
    y = np.zeros(1, dtype=np.float32) if out_h == 1 else np.linspace(0.0, src_h - 1.0, out_h, dtype=np.float32)
    x = np.zeros(1, dtype=np.float32) if out_w == 1 else np.linspace(0.0, src_w - 1.0, out_w, dtype=np.float32)
    y0 = np.floor(y).astype(np.intp)
    x0 = np.floor(x).astype(np.intp)
    y1 = np.minimum(y0 + 1, src_h - 1)
    x1 = np.minimum(x0 + 1, src_w - 1)
    wy = (y - y0)[:, None]
    wx = (x - x0)[None, :]
    top = src[y0[:, None], x0[None, :]] * (1.0 - wx) + src[y0[:, None], x1[None, :]] * wx
    bot = src[y1[:, None], x0[None, :]] * (1.0 - wx) + src[y1[:, None], x1[None, :]] * wx
    return (top * (1.0 - wy) + bot * wy).astype(np.float32)


def compute_scale_and_shift(
    prediction: np.ndarray,
    target: np.ndarray,
    mask: np.ndarray,
) -> tuple[float, float]:
    prediction = np.asarray(prediction, dtype=np.float32)
    target = np.asarray(target, dtype=np.float32)
    mask = np.asarray(mask, dtype=np.float32)

    a_00 = float(np.sum(mask * prediction * prediction))
    a_01 = float(np.sum(mask * prediction))
    a_11 = float(np.sum(mask))

    b_0 = float(np.sum(mask * prediction * target))
    b_1 = float(np.sum(mask * target))

    x_0 = 1.0
    x_1 = 0.0
    det = a_00 * a_11 - a_01 * a_01
    if det != 0.0:
        x_0 = (a_11 * b_0 - a_01 * b_1) / det
        x_1 = (-a_01 * b_0 + a_00 * b_1) / det
    return x_0, x_1


def get_interpolate_frames(
    frame_list_pre: Sequence[np.ndarray],
    frame_list_post: Sequence[np.ndarray],
) -> list[np.ndarray]:
    if len(frame_list_pre) != len(frame_list_post):
        raise ValueError("插值前后帧列表长度不一致")
    count = len(frame_list_pre)
    if count == 0:
        return []
    if count == 1:
        return [frame_list_post[0]]
    step = 1.0 / (count - 1)
    weights = [0.0] + [i * step for i in range(1, count - 1)] + [1.0]
    return [
        frame_list_pre[i] * (1.0 - weights[i]) + frame_list_post[i] * weights[i]
        for i in range(count)
    ]


def _enumerate_dxgi_adapters() -> list[tuple[int, str, int, int]]:
    """Return (index, description, dedicated_vram_bytes, flags) for Windows DXGI adapters."""
    if sys.platform != "win32":
        return []
    winfunctypes = getattr(ctypes, "WINFUNCTYPE", None)
    windll = getattr(ctypes, "windll", None)
    if winfunctypes is None or windll is None:
        return []

    class _LUID(ctypes.Structure):
        _fields_ = [("LowPart", ctypes.c_uint32), ("HighPart", ctypes.c_int32)]

    class _DXGIAdapterDesc1(ctypes.Structure):
        _fields_ = [
            ("Description", ctypes.c_wchar * 128),
            ("VendorId", ctypes.c_uint32),
            ("DeviceId", ctypes.c_uint32),
            ("SubSysId", ctypes.c_uint32),
            ("Revision", ctypes.c_uint32),
            ("DedicatedVideoMemory", ctypes.c_size_t),
            ("DedicatedSystemMemory", ctypes.c_size_t),
            ("SharedSystemMemory", ctypes.c_size_t),
            ("AdapterLuid", _LUID),
            ("Flags", ctypes.c_uint32),
        ]

    class _GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", ctypes.c_uint32),
            ("Data2", ctypes.c_uint16),
            ("Data3", ctypes.c_uint16),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    def vtable_fn(ptr: ctypes.c_void_p, index: int, restype: Any, *argtypes: Any) -> Any:
        vtable = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
        return winfunctypes(restype, ctypes.c_void_p, *argtypes)(vtable[index])

    adapters: list[tuple[int, str, int, int]] = []
    factory = ctypes.c_void_p()
    try:
        dxgi = windll.dxgi
        iid_factory1 = _GUID(
            0x770AAE78,
            0xF26F,
            0x4DBA,
            (ctypes.c_ubyte * 8)(0xA8, 0x29, 0x25, 0x3C, 0x83, 0xD1, 0xB3, 0x87),
        )
        if dxgi.CreateDXGIFactory1(ctypes.byref(iid_factory1), ctypes.byref(factory)) != 0 or not factory.value:
            return []
        enum_adapters1 = vtable_fn(factory, 12, ctypes.c_long, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p))
        idx = 0
        while True:
            adapter = ctypes.c_void_p()
            if enum_adapters1(factory, idx, ctypes.byref(adapter)) != 0 or not adapter.value:
                break
            try:
                get_desc1 = vtable_fn(adapter, 10, ctypes.c_long, ctypes.POINTER(_DXGIAdapterDesc1))
                desc = _DXGIAdapterDesc1()
                if get_desc1(adapter, ctypes.byref(desc)) == 0:
                    adapters.append((idx, desc.Description, int(desc.DedicatedVideoMemory), int(desc.Flags)))
            finally:
                release_adapter = vtable_fn(adapter, 2, ctypes.c_ulong)
                release_adapter(adapter)
            idx += 1
    except Exception:
        return []
    finally:
        if factory.value:
            try:
                vtable_fn(factory, 2, ctypes.c_ulong)(factory)
            except Exception:
                pass
    return adapters


def _select_directml_device_id(adapters: Sequence[tuple[int, str, int, int]] | None = None) -> int | None:
    """Pick the DXGI hardware adapter with largest dedicated VRAM (-1 if software-only, None if unknown)."""
    if adapters is None:
        adapters = _enumerate_dxgi_adapters()
    if not adapters:
        return None
    hardware = [item for item in adapters if (item[3] & DXGI_ADAPTER_FLAG_SOFTWARE) == 0]
    if not hardware:
        return -1
    best = max(hardware, key=lambda item: (item[2], -item[0]))
    return int(best[0])


def select_providers(
    requested: str = "auto",
    *,
    strict: bool = False,
    sys_platform: str | None = None,
    available_providers: Sequence[str] | None = None,
    coreml_compute_units: str = "ALL",
    dxgi_adapters: Sequence[tuple[int, str, int, int]] | None = None,
) -> list[Any]:
    if available_providers is None:
        import onnxruntime as ort

        available_providers = ort.get_available_providers()
    available = set(available_providers)
    platform_name = sys_platform or sys.platform

    def coreml_entry() -> tuple[str, dict[str, str]]:
        return (
            "CoreMLExecutionProvider",
            {
                "ModelFormat": "MLProgram",
                "MLComputeUnits": coreml_compute_units,
            },
        )

    def directml_providers(strict_flag: bool) -> list[Any]:
        if "DmlExecutionProvider" not in available:
            if strict_flag:
                raise RuntimeError("当前环境没有可用的 DirectML GPU 执行引擎")
            return ["CPUExecutionProvider"]
        use_dxgi = platform_name.startswith("win") or dxgi_adapters is not None
        device_id = _select_directml_device_id(dxgi_adapters) if use_dxgi else None
        if device_id == -1:
            if strict_flag:
                raise RuntimeError("当前环境没有可用的 DirectML 硬件 GPU")
            return ["CPUExecutionProvider"]
        if device_id is not None:
            return [("DmlExecutionProvider", {"device_id": device_id}), "CPUExecutionProvider"]
        return ["DmlExecutionProvider", "CPUExecutionProvider"]

    if requested == "cpu":
        return ["CPUExecutionProvider"]

    if requested == "coreml":
        if "CoreMLExecutionProvider" not in available:
            if strict:
                raise RuntimeError("当前环境没有可用的 Apple CoreML 执行引擎")
            return ["CPUExecutionProvider"]
        return [coreml_entry(), "CPUExecutionProvider"]

    if requested == "directml":
        return directml_providers(strict)

    if requested == "auto":
        if platform_name == "darwin" and "CoreMLExecutionProvider" in available:
            return [coreml_entry(), "CPUExecutionProvider"]
        if platform_name.startswith("win") and "DmlExecutionProvider" in available:
            return directml_providers(False)
        return ["CPUExecutionProvider"]

    raise ValueError(f"不支持的执行设备：{requested}")


def _uses_directml(provider_list: Sequence[Any]) -> bool:
    for entry in provider_list:
        name = entry[0] if isinstance(entry, (tuple, list)) and entry else entry
        if name == "DmlExecutionProvider":
            return True
    return False


def _build_session_options(ort_module: Any, provider_list: Sequence[Any]) -> Any:
    opts = ort_module.SessionOptions()
    opts.graph_optimization_level = ort_module.GraphOptimizationLevel.ORT_ENABLE_ALL
    if _uses_directml(provider_list):
        # DirectML requires sequential execution and mem pattern disabled.
        opts.enable_mem_pattern = False
        opts.execution_mode = ort_module.ExecutionMode.ORT_SEQUENTIAL
    return opts


def _run_onnx_windows(
    session: Any,
    frame_list: list[np.ndarray],
    org_video_len: int,
    target_w: int,
    target_h: int,
    frame_height: int,
    frame_width: int,
) -> tuple[list[np.ndarray], int]:
    frame_step = INFER_LEN - OVERLAP
    depth_list: list[np.ndarray] = []
    pre_input: np.ndarray | None = None
    windows = 0

    for frame_id in range(0, org_video_len, frame_step):
        cur_input = np.empty((INFER_LEN, 3, target_h, target_w), dtype=np.float32)
        start_idx = 0
        if pre_input is not None:
            cur_input[:OVERLAP] = pre_input[KEYFRAMES]
            start_idx = OVERLAP
        for i in range(start_idx, INFER_LEN):
            cur_input[i] = preprocess_frame(frame_list[frame_id + i], target_w, target_h)

        depth_batch = session.run(["depth"], {"frames": cur_input})[0]
        windows += 1
        for i in range(depth_batch.shape[0]):
            depth_list.append(resize_depth_align_corners(depth_batch[i], frame_height, frame_width))
        pre_input = cur_input

    return depth_list, windows


def infer_relative_depth_onnx(
    input_path: Path,
    *,
    model_path: Path,
    device: str = "auto",
    input_size: int = 280,
    max_resolution: int = 960,
    target_fps: float = -1,
    max_frames: int = -1,
    strict_device: bool = False,
    coreml_compute_units: str = "ALL",
    session_options: Any = None,
    session_factory: Any = None,
) -> tuple[np.ndarray, float, dict[str, Any]]:
    if not model_path.is_file():
        raise FileNotFoundError(f"找不到 ONNX 深度模型：{model_path}")

    frames, output_fps = read_video_frames(
        input_path,
        max_frames=max_frames,
        target_fps=target_fps,
        max_resolution=max_resolution,
    )
    frame_height, frame_width = frames[0].shape[:2]
    target_w, target_h = compute_model_input_size(frame_height, frame_width, input_size)

    if session_factory is None:
        import onnxruntime as ort

        providers = select_providers(
            device,
            strict=strict_device,
            coreml_compute_units=coreml_compute_units,
        )
        def make_session(provider_list: list[Any]) -> Any:
            opts = session_options if session_options is not None else _build_session_options(ort, provider_list)
            return ort.InferenceSession(str(model_path), sess_options=opts, providers=provider_list)
    else:
        providers = select_providers(
            device,
            strict=strict_device,
            available_providers=["DmlExecutionProvider", "CPUExecutionProvider"] if device in ("auto", "directml") else ["CPUExecutionProvider"],
            sys_platform="win32" if device == "auto" else None,
            coreml_compute_units=coreml_compute_units,
        )

        def make_session(provider_list: list[Any]) -> Any:
            return session_factory(str(model_path), provider_list)

    frame_list = [frames[i] for i in range(frames.shape[0])]
    frame_step = INFER_LEN - OVERLAP
    org_video_len = len(frame_list)
    append_frame_len = (frame_step - (org_video_len % frame_step)) % frame_step + (INFER_LEN - frame_step)
    frame_list = frame_list + [frame_list[-1].copy()] * append_frame_len

    can_fallback_to_cpu = (
        not strict_device
        and device in ("auto", "directml")
        and _uses_directml(providers)
    )
    fallback_reason = ""
    session_start = time.monotonic()
    infer_start = session_start
    try:
        session = make_session(providers)
        infer_start = time.monotonic()
        depth_list, windows = _run_onnx_windows(
            session, frame_list, org_video_len, target_w, target_h, frame_height, frame_width
        )
    except Exception as error:
        if not can_fallback_to_cpu:
            raise
        fallback_reason = str(error)
        print(f"DirectML 不可用，自动切换为 CPU 推理：{fallback_reason}", file=sys.stderr)
        session_start = time.monotonic()
        session = make_session(["CPUExecutionProvider"])
        infer_start = time.monotonic()
        depth_list, windows = _run_onnx_windows(
            session, frame_list, org_video_len, target_w, target_h, frame_height, frame_width
        )

    session_init_seconds = infer_start - session_start
    infer_seconds = time.monotonic() - infer_start
    del frame_list
    gc.collect()

    depth_list_aligned: list[np.ndarray] = []
    ref_align: list[np.ndarray] = []
    align_len = OVERLAP - INTERP_LEN
    kf_align_list = KEYFRAMES[:align_len]

    for frame_id in range(0, len(depth_list), INFER_LEN):
        if len(depth_list_aligned) == 0:
            depth_list_aligned += depth_list[:INFER_LEN]
            for kf_id in kf_align_list:
                ref_align.append(depth_list[frame_id + kf_id])
        else:
            curr_align = [depth_list[frame_id + i] for i in range(len(kf_align_list))]
            pred_cat = np.concatenate(curr_align)
            ref_cat = np.concatenate(ref_align)
            scale, shift = compute_scale_and_shift(
                pred_cat,
                ref_cat,
                np.ones_like(ref_cat, dtype=np.float32),
            )

            pre_depth_list = depth_list_aligned[-INTERP_LEN:]
            post_depth_list = depth_list[frame_id + align_len : frame_id + OVERLAP]
            for i in range(len(post_depth_list)):
                adjusted = post_depth_list[i] * scale + shift
                adjusted[adjusted < 0] = 0
                post_depth_list[i] = adjusted
            depth_list_aligned[-INTERP_LEN:] = get_interpolate_frames(pre_depth_list, post_depth_list)

            for i in range(OVERLAP, INFER_LEN):
                new_depth = depth_list[frame_id + i] * scale + shift
                new_depth[new_depth < 0] = 0
                depth_list_aligned.append(new_depth)

            ref_align = ref_align[:1]
            for kf_id in kf_align_list[1:]:
                new_depth = depth_list[frame_id + kf_id] * scale + shift
                new_depth[new_depth < 0] = 0
                ref_align.append(new_depth)

    stats = {
        "active_providers": session.get_providers(),
        "model_input_size": [target_w, target_h],
        "windows": windows,
        "session_init_seconds": round(session_init_seconds, 3),
        "infer_seconds": round(infer_seconds, 3),
        "fallback_reason": fallback_reason,
    }
    return np.stack(depth_list_aligned[:org_video_len], axis=0).astype(np.float32), float(output_fps), stats


def infer_image_relative_depth_onnx(
    image_rgb: np.ndarray,
    *,
    model_path: Path,
    device: str = "auto",
    input_size: int = 392,
    strict_device: bool = False,
    coreml_compute_units: str = "ALL",
    session_options: Any = None,
    session_factory: Any = None,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Run single-image relative depth inference via the ONNX depth model."""
    if not model_path.is_file():
        raise FileNotFoundError(f"找不到 ONNX 深度模型：{model_path}")
    frame_height, frame_width = image_rgb.shape[:2]
    target_w, target_h = compute_model_input_size(frame_height, frame_width, input_size)
    preprocessed = preprocess_frame(image_rgb, target_w, target_h)

    if session_factory is None:
        import onnxruntime as ort

        providers = select_providers(
            device,
            strict=strict_device,
            coreml_compute_units=coreml_compute_units,
        )

        def make_session(provider_list: list[Any]) -> Any:
            opts = session_options if session_options is not None else _build_session_options(ort, provider_list)
            return ort.InferenceSession(str(model_path), sess_options=opts, providers=provider_list)
    else:
        providers = select_providers(
            device,
            strict=strict_device,
            available_providers=["DmlExecutionProvider", "CPUExecutionProvider"] if device in ("auto", "directml") else ["CPUExecutionProvider"],
            sys_platform="win32" if device == "auto" else None,
            coreml_compute_units=coreml_compute_units,
        )

        def make_session(provider_list: list[Any]) -> Any:
            return session_factory(str(model_path), provider_list)

    def run_once(session: Any) -> np.ndarray:
        batch_len = INFER_LEN
        if hasattr(session, "get_inputs"):
            try:
                shape0 = session.get_inputs()[0].shape[0]
                if isinstance(shape0, int) and shape0 > 0:
                    batch_len = shape0
            except Exception:
                batch_len = INFER_LEN
        cur_input = np.broadcast_to(preprocessed[None], (batch_len, 3, target_h, target_w)).copy()
        depth_batch = session.run(["depth"], {"frames": cur_input})[0]
        return resize_depth_align_corners(depth_batch[0], frame_height, frame_width)

    can_fallback_to_cpu = (
        not strict_device
        and device in ("auto", "directml")
        and _uses_directml(providers)
    )
    fallback_reason = ""
    session_start = time.monotonic()
    infer_start = session_start
    try:
        session = make_session(providers)
        infer_start = time.monotonic()
        depth_hw = run_once(session)
    except Exception as error:
        if not can_fallback_to_cpu:
            raise
        fallback_reason = str(error)
        print(f"DirectML 不可用，自动切换为 CPU 推理：{fallback_reason}", file=sys.stderr)
        session_start = time.monotonic()
        session = make_session(["CPUExecutionProvider"])
        infer_start = time.monotonic()
        depth_hw = run_once(session)

    stats = {
        "active_providers": session.get_providers(),
        "model_input_size": [target_w, target_h],
        "session_init_seconds": round(infer_start - session_start, 3),
        "infer_seconds": round(time.monotonic() - infer_start, 3),
        "fallback_reason": fallback_reason,
    }
    return depth_hw.astype(np.float32), stats
