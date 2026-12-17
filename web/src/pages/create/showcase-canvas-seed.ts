import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import {
    resolveShowcaseSourceVideoUrl,
    type CreateShowcaseCase,
    type ShowcaseStarterAsset,
} from "./create-showcase-cases";

/** 在需要参考原片的同款画布左侧预置参考视频节点，供 Agent 与模型节点直接引用。 */
export function buildShowcaseReferenceNode(item: CreateShowcaseCase): CanvasNodeData {
    const videoUrl = resolveShowcaseSourceVideoUrl(item);
    const node = createCanvasNode(
        CanvasNodeType.Video,
        { x: 360, y: 350 },
        {
            content: videoUrl,
            previewContent: item.posterUrl,
            videoPreview: {
                content: item.posterUrl,
                sourceKey: videoUrl,
            },
            size: item.aspect,
            prompt: item.title,
            status: "success",
            nodeRole: "result",
            resultOrigin: "upload",
            workflowTitle: "同款参考原片",
            workflowDescription: item.title,
        },
    );
    const isPortrait = item.aspect === "9:16";
    return {
        ...node,
        title: `参考原片 · ${item.title}`,
        width: isPortrait ? 224 : item.aspect === "1:1" ? 280 : 352,
        height: isPortrait ? 392 : item.aspect === "1:1" ? 280 : 210,
    };
}

/** 将案例声明的官方示例参考资产（图片/音频/视频）排布在画布左侧。 */
export function buildShowcaseStarterAssetNode(
    item: CreateShowcaseCase,
    asset: ShowcaseStarterAsset,
    index: number,
    slotOffset = 0,
): CanvasNodeData {
    const type = asset.kind === "video"
        ? CanvasNodeType.Video
        : asset.kind === "audio"
            ? CanvasNodeType.Audio
            : CanvasNodeType.Image;
    const slot = index + slotOffset;
    const position = {
        x: 360 + (slot % 2) * 280,
        y: 350 + Math.floor(slot / 2) * 320,
    };
    const node = createCanvasNode(type, position, {
        content: asset.url,
        ...(asset.kind !== "audio" ? { previewContent: asset.url } : {}),
        status: "success",
        nodeRole: "result",
        resultOrigin: "upload",
        workflowTitle: asset.role || "案例参考素材",
        workflowDescription: `${item.title} · ${asset.label}`,
    });
    return {
        ...node,
        title: asset.role ? `${asset.role} · ${asset.label}` : asset.label,
    };
}
