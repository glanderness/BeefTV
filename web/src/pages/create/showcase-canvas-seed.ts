import { nanoid } from "nanoid";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { FRAME_HEADER_HEIGHT, FRAME_PADDING } from "@/lib/canvas/canvas-frame";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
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

function showcaseMediaNodeSize(type: CanvasNodeType.Image | CanvasNodeType.Video, aspect: CreateShowcaseCase["aspect"]): { width: number; height: number } {
    const fallback = NODE_DEFAULT_SIZE[type];
    const sized = nodeSizeFromRatio(aspect, fallback.width, fallback.height);
    if (sized) return sized;
    if (aspect === "9:16") return { width: 280, height: 498 };
    if (aspect === "1:1") return { width: 420, height: 420 };
    return { width: fallback.width, height: fallback.height };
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
    const originY = 220;
    const columnGap = 96;
    const imageSize = showcaseMediaNodeSize(CanvasNodeType.Image, item.aspect);
    const videoSize = showcaseMediaNodeSize(CanvasNodeType.Video, item.aspect);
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
    let refColumnWidth = 0;
    if (shouldSeedShowcaseReferenceVideo(item)) {
        const refVideo = buildShowcaseReferenceNode(item);
        refVideo.position = { x: colX, y: refY };
        addChild(refVideo);
        refIds.push(refVideo.id);
        refColumnWidth = Math.max(refColumnWidth, refVideo.width);
        refY += refVideo.height + 36;
    }
    if (item.starterAssets?.length) {
        item.starterAssets.forEach((asset, idx) => {
            const starter = buildShowcaseStarterAssetNode(item, asset, idx);
            starter.position = { x: colX, y: refY };
            addChild(starter);
            refIds.push(starter.id);
            refColumnWidth = Math.max(refColumnWidth, starter.width);
            refY += starter.height + 36;
        });
    }
    if (refIds.length > 0) {
        colX += refColumnWidth + columnGap;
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
            manualSize: true,
        }),
    );
    textNode.title = "玩法说明与提示词";
    textNode.position = { x: colX, y: originY };
    textNode.width = 320;
    textNode.height = Math.max(260, Math.min(360, videoSize.height));
    colX += textNode.width + columnGap;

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
                manualSize: true,
            }),
        );
        imageNode.title = "定妆 / 首帧图";
        imageNode.position = { x: colX, y: originY };
        imageNode.width = imageSize.width;
        imageNode.height = imageSize.height;
        connect(textNode.id, imageNode.id);
        for (const rid of refIds) {
            connect(rid, imageNode.id);
        }
        upstreamForVideoId = imageNode.id;
        colX += imageNode.width + columnGap;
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
            manualSize: true,
        }),
    );
    videoNode.title = "成片视频";
    videoNode.position = { x: colX, y: originY };
    videoNode.width = videoSize.width;
    videoNode.height = videoSize.height;
    connect(upstreamForVideoId, videoNode.id);
    if (!usesImageStep) {
        for (const rid of refIds) {
            connect(rid, videoNode.id);
        }
    }

    // 5. Wrap all child nodes cleanly inside a collapsible Playbook Region with generous header & side padding
    const sidePadding = Math.max(FRAME_PADDING, 40);
    const topSafePadding = FRAME_HEADER_HEIGHT + 52;
    const bottomPadding = 44;
    const left = Math.min(...childNodes.map((n) => n.position.x));
    const top = Math.min(...childNodes.map((n) => n.position.y));
    const right = Math.max(...childNodes.map((n) => n.position.x + n.width));
    const bottom = Math.max(...childNodes.map((n) => n.position.y + n.height));
    const regionWidth = Math.max(560, right - left + sidePadding * 2);
    const regionHeight = Math.max(360, bottom - top + topSafePadding + bottomPadding);

    const regionNode: CanvasNodeData = {
        id: regionId,
        type: CanvasNodeType.Frame,
        title: item.title,
        position: { x: left - sidePadding, y: top - topSafePadding },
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
