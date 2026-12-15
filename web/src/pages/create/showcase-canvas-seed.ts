import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { resolveShowcaseSourceVideoUrl, type CreateShowcaseCase } from "./create-showcase-cases";

/** 在新建同款画布左侧预置已就绪的参考原片视频节点，供 Agent 与模型节点直接引用。 */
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
