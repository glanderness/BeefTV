from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import importlib
import json
from pathlib import Path
import sys
import types

import onnx
import torch
import torch.nn as nn
import torch.nn.functional as F


VDA_SMALL_SIZE = 116440756
VDA_SMALL_SHA256 = "13379300b739e659f076a59d52e9801bd8d38c541a7e71f73bbca4dcfb013609"
INFER_LEN = 32
PATCH_SIZE = 14
POS_EMBED_GRID = 37
INTERPOLATE_OFFSET = 0.1


def verify_checkpoint(path: Path) -> None:
    if not path.is_file():
        raise FileNotFoundError(f"找不到模型权重：{path}")
    size = path.stat().st_size
    if size != VDA_SMALL_SIZE:
        raise ValueError(f"模型权重大小不匹配：got {size} want {VDA_SMALL_SIZE}")
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    actual_sha256 = digest.hexdigest()
    if actual_sha256 != VDA_SMALL_SHA256:
        raise ValueError(f"模型权重 SHA-256 不匹配：got {actual_sha256} want {VDA_SMALL_SHA256}")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _disable_xformers() -> None:
    for mod_name in (
        "video_depth_anything.dinov2_layers.attention",
        "video_depth_anything.motion_module.attention",
        "video_depth_anything.motion_module.motion_module",
    ):
        module = importlib.import_module(mod_name)
        module.XFORMERS_AVAILABLE = False


def _patch_cross_attention() -> None:
    motion_attn = importlib.import_module("video_depth_anything.motion_module.attention")

    def _onnx_safe_attention(self, query, key, value, attention_mask=None):
        if self.upcast_attention:
            query = query.float()
            key = key.float()
        attention_scores = torch.bmm(query, key.transpose(-1, -2)) * self.scale
        if attention_mask is not None:
            attention_scores = attention_scores + attention_mask
        if self.upcast_softmax:
            attention_scores = attention_scores.float()
        attention_probs = attention_scores.softmax(dim=-1).to(value.dtype)
        hidden_states = torch.bmm(attention_probs, value)
        return self.reshape_batch_dim_to_heads(hidden_states)

    motion_attn.CrossAttention._attention = _onnx_safe_attention


def _bicubic_1d(tensor: torch.Tensor, dim: int, dst_coords: torch.Tensor, scale: torch.Tensor) -> torch.Tensor:
    """Separable Catmull-Rom (a=-0.75) bicubic interpolation using Gather + Mul + Add (no Resize)."""
    a = -0.75
    real_x = (dst_coords + 0.5) * scale - 0.5
    in_x = torch.floor(real_x)
    t = real_x - in_x
    one_minus_t = 1.0 - t

    w_m1 = a * t * one_minus_t * one_minus_t
    w_0 = ((a + 2.0) * t - (a + 3.0)) * t * t + 1.0
    w_1 = ((a + 2.0) * one_minus_t - (a + 3.0)) * one_minus_t * one_minus_t + 1.0
    w_2 = a * one_minus_t * t * t

    base = in_x.to(torch.int64)
    max_idx = POS_EMBED_GRID - 1
    idx_m1 = torch.clamp(base - 1, 0, max_idx)
    idx_0 = torch.clamp(base, 0, max_idx)
    idx_1 = torch.clamp(base + 1, 0, max_idx)
    idx_2 = torch.clamp(base + 2, 0, max_idx)

    view_shape = [1, 1, 1, 1]
    view_shape[dim] = -1

    out = (
        torch.index_select(tensor, dim, idx_m1) * w_m1.view(view_shape)
        + torch.index_select(tensor, dim, idx_0) * w_0.view(view_shape)
        + torch.index_select(tensor, dim, idx_1) * w_1.view(view_shape)
        + torch.index_select(tensor, dim, idx_2) * w_2.view(view_shape)
    )
    return out


def _patch_dinov2_pos_encoding(backbone: nn.Module) -> None:
    def _dynamic_interpolate_pos_encoding(self, x: torch.Tensor, w: int, h: int) -> torch.Tensor:
        # Note: upstream DinoVisionTransformer binds B, nc, w, h = x.shape
        # where `w` is dim 2 (height) and `h` is dim 3 (width).
        previous_dtype = x.dtype
        pos_embed = self.pos_embed.float()
        class_pos_embed = pos_embed[:, 0]
        patch_pos_embed = pos_embed[:, 1:]
        dim = x.shape[-1]

        dst_h = getattr(self, "_onnx_dst_h", None)
        dst_w = getattr(self, "_onnx_dst_w", None)
        if dst_h is None or dst_w is None:
            raise RuntimeError("Missing dynamic coordinate vectors for ONNX export")

        target_h_f = torch.sum(torch.ones_like(dst_h, dtype=torch.float32))
        target_w_f = torch.sum(torch.ones_like(dst_w, dtype=torch.float32))
        scale_h = float(POS_EMBED_GRID) / (target_h_f + INTERPOLATE_OFFSET)
        scale_w = float(POS_EMBED_GRID) / (target_w_f + INTERPOLATE_OFFSET)

        grid = patch_pos_embed.reshape(1, POS_EMBED_GRID, POS_EMBED_GRID, dim).permute(0, 3, 1, 2)
        grid = _bicubic_1d(grid, 2, dst_h, scale_h)
        grid = _bicubic_1d(grid, 3, dst_w, scale_w)

        patch_pos_embed = grid.permute(0, 2, 3, 1).reshape(1, -1, dim)
        return torch.cat((class_pos_embed.unsqueeze(0), patch_pos_embed), dim=1).to(previous_dtype)

    backbone.interpolate_pos_encoding = types.MethodType(_dynamic_interpolate_pos_encoding, backbone)


def _run_temporal_module_4d(temporal_module: nn.Module, hidden_states: torch.Tensor, frame_length: int) -> torch.Tensor:
    """Invoke TemporalTransformer3DModel on 4D (T, C, H, W) without 5D round-trips."""
    tt = temporal_module.temporal_transformer
    batch, channel, height, width = hidden_states.shape
    residual = hidden_states

    hidden_states = tt.norm(hidden_states)
    hidden_states = hidden_states.permute(0, 2, 3, 1).reshape(batch, height * width, channel).contiguous()
    hidden_states = tt.proj_in(hidden_states)

    for block in tt.transformer_blocks:
        hidden_states, _ = block(
            hidden_states,
            encoder_hidden_states=None,
            video_length=frame_length,
            attention_mask=None,
            cached_hidden_state_list=None,
        )

    hidden_states = tt.proj_out(hidden_states)
    hidden_states = hidden_states.reshape(batch, height, width, channel).permute(0, 3, 1, 2).contiguous()
    return hidden_states + residual


class VideoDepthAnythingONNX(nn.Module):
    """Export wrapper taking 4D (32, 3, H, W) frames and returning 3D (32, H, W) depth."""

    def __init__(self, vda_model: nn.Module, micro_batch_size: int = 4) -> None:
        super().__init__()
        self.pretrained = vda_model.pretrained
        self.head = vda_model.head
        self.intermediate_layer_idx = vda_model.intermediate_layer_idx[vda_model.encoder]
        self.micro_batch_size = micro_batch_size

    def _head_forward_4d(self, out_features, patch_h: int, patch_w: int) -> torch.Tensor:
        head = self.head
        out = []
        for i, feat in enumerate(out_features):
            if head.use_clstoken:
                x, cls_token = feat[0], feat[1]
                readout = cls_token.unsqueeze(1).expand_as(x)
                x = head.readout_projects[i](torch.cat((x, readout), -1))
            else:
                x = feat[0]
            x = x.permute(0, 2, 1).reshape((x.shape[0], x.shape[-1], patch_h, patch_w)).contiguous()
            x = head.projects[i](x)
            x = head.resize_layers[i](x)
            out.append(x)

        layer_1, layer_2, layer_3, layer_4 = out

        layer_3 = _run_temporal_module_4d(head.motion_modules[0], layer_3, INFER_LEN)
        layer_4 = _run_temporal_module_4d(head.motion_modules[1], layer_4, INFER_LEN)

        layer_1_rn = head.scratch.layer1_rn(layer_1)
        layer_2_rn = head.scratch.layer2_rn(layer_2)
        layer_3_rn = head.scratch.layer3_rn(layer_3)
        layer_4_rn = head.scratch.layer4_rn(layer_4)

        path_4 = head.scratch.refinenet4(layer_4_rn, size=layer_3_rn.shape[2:])
        path_4 = _run_temporal_module_4d(head.motion_modules[2], path_4, INFER_LEN)
        path_3 = head.scratch.refinenet3(path_4, layer_3_rn, size=layer_2_rn.shape[2:])
        path_3 = _run_temporal_module_4d(head.motion_modules[3], path_3, INFER_LEN)

        out_h = patch_h * PATCH_SIZE
        out_w = patch_w * PATCH_SIZE
        if INFER_LEN <= self.micro_batch_size or INFER_LEN % self.micro_batch_size != 0:
            path_2 = head.scratch.refinenet2(path_3, layer_2_rn, size=layer_1_rn.shape[2:])
            path_1 = head.scratch.refinenet1(path_2, layer_1_rn)
            decoded = head.scratch.output_conv1(path_1)
            decoded = F.interpolate(decoded, (out_h, out_w), mode="bilinear", align_corners=True)
            return head.scratch.output_conv2(decoded)

        slices = []
        for i in range(0, INFER_LEN, self.micro_batch_size):
            end = i + self.micro_batch_size
            path_2 = head.scratch.refinenet2(
                path_3[i:end], layer_2_rn[i:end], size=layer_1_rn[i:end].shape[2:]
            )
            path_1 = head.scratch.refinenet1(path_2, layer_1_rn[i:end])
            decoded = head.scratch.output_conv1(path_1)
            decoded = F.interpolate(decoded, (out_h, out_w), mode="bilinear", align_corners=True)
            slices.append(head.scratch.output_conv2(decoded))
        return torch.cat(slices, dim=0)

    def forward(self, frames: torch.Tensor) -> torch.Tensor:
        height = frames.shape[2]
        width = frames.shape[3]
        patch_h = height // PATCH_SIZE
        patch_w = width // PATCH_SIZE

        # Derive dynamic 0..patch_h-1 and 0..patch_w-1 directly from input slices
        # so TorchScript tracing keeps spatial dimensions symbolic without Range/If ops.
        dst_h = torch.cumsum(torch.ones_like(frames[0, 0, ::PATCH_SIZE, 0], dtype=torch.float32), dim=0) - 1.0
        dst_w = torch.cumsum(torch.ones_like(frames[0, 0, 0, ::PATCH_SIZE], dtype=torch.float32), dim=0) - 1.0
        self.pretrained._onnx_dst_h = dst_h
        self.pretrained._onnx_dst_w = dst_w
        try:
            features = self.pretrained.get_intermediate_layers(
                frames, self.intermediate_layer_idx, return_class_token=True
            )
        finally:
            self.pretrained._onnx_dst_h = None
            self.pretrained._onnx_dst_w = None

        depth = self._head_forward_4d(features, patch_h, patch_w)
        depth = F.relu(depth)
        return depth.squeeze(1)


def audit_onnx_graph(model_path: Path) -> dict[str, object]:
    model = onnx.load(str(model_path), load_external_data=False)
    op_counts: Counter[str] = Counter()
    resize_modes: set[str] = set()
    high_rank_ops: list[str] = []

    shape_map: dict[str, int] = {}
    for value_info in list(model.graph.input) + list(model.graph.value_info) + list(model.graph.output):
        tensor_type = value_info.type.tensor_type
        if tensor_type.HasField("shape"):
            shape_map[value_info.name] = len(tensor_type.shape.dim)

    for node in model.graph.node:
        op_counts[node.op_type] += 1
        if node.op_type == "Resize":
            attrs = {attr.name: attr for attr in node.attribute}
            mode = attrs["mode"].s.decode("utf-8") if "mode" in attrs else "default"
            coord = attrs["coordinate_transformation_mode"].s.decode("utf-8") if "coordinate_transformation_mode" in attrs else "default"
            resize_modes.add(f"{mode}:{coord}")
        for name in list(node.input) + list(node.output):
            if shape_map.get(name, 0) > 4:
                high_rank_ops.append(f"{node.op_type}({node.name}) -> rank {shape_map[name]}")

    sidecars = [p.name for p in model_path.parent.iterdir() if p.name.startswith(model_path.name) and p.name != model_path.name]
    return {
        "file": str(model_path),
        "bytes": model_path.stat().st_size,
        "opset": [imp.version for imp in model.opset_import],
        "nodes": len(model.graph.node),
        "op_counts": dict(sorted(op_counts.items())),
        "resize_modes": sorted(resize_modes),
        "rank_gt_4_ops": high_rank_ops,
        "sidecars": sidecars,
    }


def assert_directml_clean_audit(audit: dict[str, object]) -> None:
    op_counts = audit["op_counts"]
    if op_counts.get("If", 0) != 0:
        raise RuntimeError(f"ONNX 图包含 If 控制流节点：{op_counts.get('If')}")
    if audit["rank_gt_4_ops"]:
        raise RuntimeError(f"ONNX 图包含超过 4 维的张量算子：{audit['rank_gt_4_ops']}")
    if audit["resize_modes"] != ["linear:align_corners"]:
        raise RuntimeError(f"ONNX 图包含非预期的 Resize 模式：{audit['resize_modes']}")
    if audit["sidecars"]:
        raise RuntimeError(f"ONNX 导出产生了外部权重分片：{audit['sidecars']}")


def export_vda_small_onnx(
    *,
    checkpoint_path: Path,
    vda_source_dir: Path,
    output_path: Path,
    micro_batch_size: int = 4,
    opset_version: int = 17,
    metadata_output: Path | None = None,
) -> dict[str, object]:
    verify_checkpoint(checkpoint_path)
    if not (vda_source_dir / "video_depth_anything" / "video_depth.py").is_file():
        raise FileNotFoundError(f"找不到固定版本的 Video Depth Anything 源码：{vda_source_dir}")

    sys.path.insert(0, str(vda_source_dir))
    try:
        _disable_xformers()
        _patch_cross_attention()
        video_depth_module = importlib.import_module("video_depth_anything.video_depth")
        vda_model = video_depth_module.VideoDepthAnything(
            encoder="vits",
            features=64,
            out_channels=[48, 96, 192, 384],
        )
        state = torch.load(checkpoint_path, map_location="cpu")
        vda_model.load_state_dict(state, strict=True)
        vda_model = vda_model.eval().float()
        _patch_dinov2_pos_encoding(vda_model.pretrained)

        wrapper = VideoDepthAnythingONNX(vda_model, micro_batch_size=micro_batch_size).eval().float()
        dummy_input = torch.randn(INFER_LEN, 3, 280, 504, dtype=torch.float32)

        output_path.parent.mkdir(parents=True, exist_ok=True)
        with torch.no_grad():
            torch.onnx.export(
                wrapper,
                dummy_input,
                str(output_path),
                export_params=True,
                opset_version=opset_version,
                do_constant_folding=True,
                dynamo=False,
                input_names=["frames"],
                output_names=["depth"],
                dynamic_axes={
                    "frames": {2: "height", 3: "width"},
                    "depth": {1: "height", 2: "width"},
                },
            )
    finally:
        if sys.path and sys.path[0] == str(vda_source_dir):
            sys.path.pop(0)

    onnx.checker.check_model(str(output_path))
    audit = audit_onnx_graph(output_path)
    assert_directml_clean_audit(audit)

    if metadata_output is not None:
        metadata_output.parent.mkdir(parents=True, exist_ok=True)
        metadata = {
            "name": output_path.name,
            "size": output_path.stat().st_size,
            "sha256": sha256_file(output_path),
            "sourceModelSha256": VDA_SMALL_SHA256,
            "opset": opset_version,
            "microBatchSize": micro_batch_size,
        }
        metadata_output.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")

    return audit


def main() -> int:
    parser = argparse.ArgumentParser(description="导出 Video Depth Anything Small FP32 ONNX 模型")
    parser.add_argument("--checkpoint", type=Path, required=True, help="video_depth_anything_vits.pth 路径")
    parser.add_argument("--vda-source", type=Path, required=True, help="固定提交的 Video-Depth-Anything 源码目录")
    parser.add_argument("--output", type=Path, required=True, help="输出 .onnx 文件路径")
    parser.add_argument("--micro-batch-size", type=int, default=4, help="DPT head micro-batch 大小（4 或 32）")
    parser.add_argument("--opset", type=int, default=17, help="ONNX opset 版本")
    parser.add_argument("--metadata-output", type=Path, default=None, help="可选元数据 JSON 输出路径")
    args = parser.parse_args()

    audit = export_vda_small_onnx(
        checkpoint_path=args.checkpoint.expanduser().resolve(),
        vda_source_dir=args.vda_source.expanduser().resolve(),
        output_path=args.output.expanduser().resolve(),
        micro_batch_size=args.micro_batch_size,
        opset_version=args.opset,
        metadata_output=args.metadata_output.expanduser().resolve() if args.metadata_output else None,
    )
    print(json.dumps(audit, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
