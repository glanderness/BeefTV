import { nanoid } from "nanoid";
import { FRAME_HEADER_HEIGHT, FRAME_PADDING } from "@/lib/canvas/canvas-frame";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import {
    applyShowcaseHintToDraft,
    resolveShowcaseSourceVideoUrl,
    shouldSeedShowcaseReferenceVideo,
    type CreateShowcaseCase,
    type ShowcaseReplacementHint,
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

/**
 * 为任意案例生成一个「可折叠玩法区域」画布：
 * 内部全是真实可编辑的画布节点与连线（参考素材 -> 提示词/首帧 -> 成片视频），
 * 不依赖远端 .zip 包，用户可直接改词/换模型/一键运行区域或折叠收纳。
 */
export function buildShowcasePlaybookRegionCanvas(
    item: CreateShowcaseCase,
    hint?: ShowcaseReplacementHint | null,
): { nodes: CanvasNodeData[]; connections: CanvasConnection[] } {
    const regionId = `region-${nanoid(8)}`;
    const childNodes: CanvasNodeData[] = [];
    const connections: CanvasConnection[] = [];
    const originX = 180;
    const originY = 180;
    let colX = originX;

    const addChild = (node: CanvasNodeData): CanvasNodeData => {
        const attached: CanvasNodeData = { ...node, parentId: regionId };
        childNodes.push(attached);
        return attached;
    };

    const connect = (fromId: string, toId: string) => {
        connections.push({
            id: `conn-${nanoid(8)}`,
            fromNodeId: fromId,
            toNodeId: toId,
        });
    };

    // 1. Optional reference video & starter assets on the left column
    const refIds: string[] = [];
    let refY = originY;
    if (shouldSeedShowcaseReferenceVideo(item)) {
        const refVideo = buildShowcaseReferenceNode(item);
        refVideo.position = { x: colX, y: refY };
        addChild(refVideo);
        refIds.push(refVideo.id);
        refY += refVideo.height + 32;
    }
    if (item.starterAssets?.length) {
        item.starterAssets.forEach((asset, idx) => {
            const starter = buildShowcaseStarterAssetNode(item, asset, idx);
            starter.position = { x: colX, y: refY };
            addChild(starter);
            refIds.push(starter.id);
            refY += starter.height + 32;
        });
    }
    if (refIds.length > 0) {
        colX += 400;
    }

    // 2. Editable prompt / creative brief text node
    const sampleHint = hint ?? item.replacementHints[0] ?? null;
    const resolvedPrompt = sampleHint
        ? applyShowcaseHintToDraft(item.promptTemplate, item.slotPlaceholder, null, sampleHint.value)
        : item.promptTemplate;
    const briefText = [
        `【玩法目标】${item.title}`,
        item.workflowSummary ? `【步骤说明】${item.workflowSummary}` : "",
        `【参考提示词】${resolvedPrompt}`,
    ].filter(Boolean).join("\n\n");

    const textNode = addChild(
        createCanvasNode(CanvasNodeType.Text, { x: colX, y: originY }, {
            content: briefText,
            status: "success",
            nodeRole: "result",
            resultOrigin: "imported",
        }),
    );
    textNode.title = "玩法说明与提示词";
    textNode.width = 320;
    textNode.height = 240;
    colX += 380;

    // 3. Optional keyframe / look-dev image generator node
    const usesImageStep = item.mode !== "prompt_direct"
        || Boolean(item.featuredModels?.some((m) => m.includes("image")));
    const videoPrompt = sampleHint?.value || item.subtitle || item.title;
    let upstreamForVideoId = textNode.id;

    if (usesImageStep) {
        const imageNode = addChild(
            createCanvasNode(CanvasNodeType.Image, { x: colX, y: originY }, {
                prompt: videoPrompt,
                composerContent: videoPrompt,
                model: item.defaultImageModel,
                size: item.aspect,
                status: "idle",
                nodeRole: "generator",
            }),
        );
        imageNode.title = "定妆 / 首帧图";
        imageNode.width = 300;
        imageNode.height = 240;
        connect(textNode.id, imageNode.id);
        for (const rid of refIds) {
            connect(rid, imageNode.id);
        }
        upstreamForVideoId = imageNode.id;
        colX += 360;
    }

    // 4. Target video generator node
    const videoNode = addChild(
        createCanvasNode(CanvasNodeType.Video, { x: colX, y: originY }, {
            prompt: videoPrompt,
            composerContent: videoPrompt,
            model: item.defaultVideoModel,
            size: item.aspect,
            generateAudio: item.hasAudio !== false ? "true" : "false",
            status: "idle",
            nodeRole: "generator",
        }),
    );
    videoNode.title = "成片视频";
    videoNode.width = 320;
    videoNode.height = 240;
    connect(upstreamForVideoId, videoNode.id);
    if (!usesImageStep) {
        for (const rid of refIds) {
            connect(rid, videoNode.id);
        }
    }

    // 5. Wrap all child nodes cleanly inside a collapsible Playbook Region
    const left = Math.min(...childNodes.map((n) => n.position.x));
    const top = Math.min(...childNodes.map((n) => n.position.y));
    const right = Math.max(...childNodes.map((n) => n.position.x + n.width));
    const bottom = Math.max(...childNodes.map((n) => n.position.y + n.height));
    const regionWidth = Math.max(480, right - left + FRAME_PADDING * 2);
    const regionHeight = Math.max(320, bottom - top + FRAME_HEADER_HEIGHT + FRAME_PADDING * 2);

    const regionNode: CanvasNodeData = {
        id: regionId,
        type: CanvasNodeType.Frame,
        title: item.title,
        position: { x: left - FRAME_PADDING, y: top - FRAME_HEADER_HEIGHT - FRAME_PADDING },
        width: regionWidth,
        height: regionHeight,
        metadata: {
            workflowKind: "playbook",
            workflowTitle: item.title,
            workflowDescription: item.workflowSummary || item.subtitle,
            frame: {
                collapsed: false,
                expandedWidth: regionWidth,
                expandedHeight: regionHeight,
            },
        },
    };

    return {
        nodes: [regionNode, ...childNodes],
        connections,
    };
}
