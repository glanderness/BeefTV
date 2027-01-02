import type { Dispatch, SetStateAction } from "react";
import { nanoid } from "nanoid";

import { findAvailableGenerationGroupPosition } from "@/lib/canvas/canvas-generation-layout";
import {
    buildAnchorDraftNodesFromReversePrompt,
    buildClonePipelineGroupFromReversePrompt,
    buildDownstreamVideoNodesFromReversePrompt,
    buildReverseCompileCacheKey,
    buildReversePromptResultTitle,
} from "@/lib/canvas/video-reverse-prompt";
import { generationErrorMessage } from "@/lib/generation-error";
import { analyzeMediaFacts, type FactOutputMode } from "@/services/api/operations";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import type { createCanvasMediaOperation } from "./canvas-media-operation";
import { type FeedbackContextValue } from "@/components/ui/product/feedback";

export type VideoReversePromptSubmitOptions = {
    outputMode: FactOutputMode;
    targetModel: string;
    includeNegative: boolean;
    includeAudio: boolean;
    separateLocks: boolean;
    preserveComposition?: boolean;
    replacementSubject?: string;
    replacementSetting?: string;
};

export type RunCanvasVideoReversePromptDeps = {
    projectId: string;
    config?: AiConfig | null;
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    pageUi: CanvasPageUiStoreHook;
    prepareUpscaleResource: (node: CanvasNodeData) => Promise<string>;
    beginMediaOperation: () => ReturnType<typeof createCanvasMediaOperation>;
    persistMediaNodes: (mediaNodes: CanvasNodeData[], mediaConnections?: CanvasConnection[], options?: { signal?: AbortSignal }) => Promise<Map<string, string>>;
    message: FeedbackContextValue["message"];
};

export async function runCanvasVideoReversePrompt(
    node: CanvasNodeData,
    options: VideoReversePromptSubmitOptions,
    deps: RunCanvasVideoReversePromptDeps,
): Promise<void> {
    const operation = deps.beginMediaOperation();
    if (!operation.isCurrent()) return;
    if (node.type !== CanvasNodeType.Video || (!node.metadata?.content && !node.metadata?.storageKey)) {
        deps.message.warning("视频节点为空，无法反推提示词");
        return;
    }

    const resultId = nanoid();
    const gap = 96;
    const resultWidth = 480;
    const resultHeight = 440;
    const resultPosition = findAvailableGenerationGroupPosition(
        deps.nodesRef.current,
        { x: node.position.x + node.width + gap, y: node.position.y },
        { width: resultWidth, height: resultHeight },
    );
    const resultTitle = buildReversePromptResultTitle(node.title || "视频", options.outputMode, options.targetModel, deps.config);
    const pendingNode: CanvasNodeData = {
        id: resultId,
        type: CanvasNodeType.Text,
        title: resultTitle,
        position: resultPosition,
        width: resultWidth,
        height: resultHeight,
        metadata: {
            content: "",
            status: "loading",
            fontSize: 13,
            processingLabel: "正在反推视频提示词…",
            generatedFromNodeId: node.id,
        },
    };
    const connection: CanvasConnection = { id: nanoid(), fromNodeId: node.id, toNodeId: resultId };

    const nextNodes = [...deps.nodesRef.current, pendingNode];
    const nextConnections = [...deps.connectionsRef.current, connection];
    deps.nodesRef.current = nextNodes;
    deps.connectionsRef.current = nextConnections;
    deps.setNodes(nextNodes);
    deps.setConnections(nextConnections);
    deps.pageUi.getState().setHoveredNodeId(null);
    deps.pageUi.getState().setToolbarNodeId(null);
    deps.pageUi.getState().setSelectedNodeIds(new Set([resultId]));
    deps.pageUi.getState().setSelectedConnectionId(null);
    deps.pageUi.getState().setDialogNodeId(null);

    try {
        const resourceId = await operation.wait(deps.prepareUpscaleResource(node));
        const opResult = await operation.wait(
            analyzeMediaFacts({
                canvasId: deps.projectId,
                resourceId,
                outputMode: options.outputMode,
                targetModel: options.targetModel,
                includeNegative: options.includeNegative,
                includeAudio: options.includeAudio,
                separateLocks: options.separateLocks,
                preserveComposition: options.preserveComposition,
                replacementSubject: options.replacementSubject,
                replacementSetting: options.replacementSetting,
                signal: operation.signal,
            }),
        );
        const data = opResult.result;
        const compiled = data.compiled;
        const liveNode = deps.nodesRef.current.find((item) => item.id === resultId);
        if (!liveNode) return;
        const finalizedTitle = buildReversePromptResultTitle(node.title || "视频", compiled.outputMode, options.targetModel, deps.config);
        const initialCacheKey = buildReverseCompileCacheKey({
            outputMode: compiled.outputMode,
            targetModel: options.targetModel,
            includeNegative: options.includeNegative,
            includeAudio: options.includeAudio,
            separateLocks: options.separateLocks,
            preserveComposition: options.preserveComposition,
            replacementSubject: options.replacementSubject,
            replacementSetting: options.replacementSetting,
            rewriteMode: "auto",
        });
        const finalizedNode: CanvasNodeData = {
            ...liveNode,
            title: finalizedTitle,
            metadata: {
                ...liveNode.metadata,
                status: "success",
                processingLabel: undefined,
                errorDetails: undefined,
                content: compiled.text,
                richText: undefined,
                videoReversePrompt: {
                    sourceNodeId: node.id,
                    reviewModel: data.reviewModel,
                    chunksAnalyzed: data.chunksAnalyzed,
                    factIR: data.factIR,
                    outputMode: compiled.outputMode,
                    targetModel: options.targetModel,
                    targetFamily: compiled.targetFamily,
                    includeNegative: options.includeNegative,
                    includeAudio: options.includeAudio,
                    separateLocks: options.separateLocks,
                    preserveComposition: options.preserveComposition,
                    replacementSubject: options.replacementSubject,
                    replacementSetting: options.replacementSetting,
                    rewriteMode: "auto",
                    compiled,
                    compiledCache: { [initialCacheKey]: compiled },
                },
            },
        };
        deps.nodesRef.current = deps.nodesRef.current.map((item) => (item.id === resultId ? finalizedNode : item));
        deps.setNodes((current) => current.map((item) => (item.id === resultId ? finalizedNode : item)));
        await operation.wait(deps.persistMediaNodes([finalizedNode], [connection], { signal: operation.signal }));
        const shotCount = (data.factIR.shots ?? []).length;
        deps.message.success(`反推完成（共 ${shotCount} 镜）`);
    } catch (error) {
        if (!operation.isCurrent()) return;
        const details = generationErrorMessage(error);
        const liveNode = deps.nodesRef.current.find((item) => item.id === resultId);
        if (liveNode) {
            const failedNode: CanvasNodeData = {
                ...liveNode,
                metadata: {
                    ...liveNode.metadata,
                    status: "error",
                    processingLabel: undefined,
                    errorDetails: details,
                },
            };
            deps.nodesRef.current = deps.nodesRef.current.map((item) => (item.id === resultId ? failedNode : item));
            deps.setNodes((current) => current.map((item) => (item.id === resultId ? failedNode : item)));
        }
        deps.message.error(`视频反推失败：${details}`);
    } finally {
        operation.dispose();
    }
}

export function spawnCanvasVideoNodesFromReversePrompt(
    textNode: CanvasNodeData,
    config: AiConfig,
    deps: Pick<RunCanvasVideoReversePromptDeps, "nodesRef" | "connectionsRef" | "setNodes" | "setConnections" | "pageUi" | "message">,
): void {
    const built = buildDownstreamVideoNodesFromReversePrompt(textNode, config, deps.nodesRef.current);
    if (!built || built.nodes.length === 0) {
        deps.message.warning("当前反推结果没有可生成的提示词内容");
        return;
    }
    const nextNodes = [...deps.nodesRef.current, ...built.nodes];
    const nextConnections = [...deps.connectionsRef.current, ...built.connections];
    deps.nodesRef.current = nextNodes;
    deps.connectionsRef.current = nextConnections;
    deps.setNodes(nextNodes);
    deps.setConnections(nextConnections);
    const first = built.nodes[0]!;
    deps.pageUi.getState().setSelectedNodeIds(new Set(built.nodes.map((item) => item.id)));
    deps.pageUi.getState().setSelectedConnectionId(null);
    deps.pageUi.getState().setDialogNodeId(first.id);
    deps.message.success(
        built.nodes.length > 1
            ? `已生成 ${built.nodes.length} 个分段视频节点（如需参考原片，请先用「处理 → 视频裁剪 → 分段」切开原片后分别连入）`
            : "已生成适配视频节点，核对参数后即可开始生成",
    );
}

export function spawnCanvasAnchorNodesFromReversePrompt(
    textNode: CanvasNodeData,
    config: AiConfig,
    deps: Pick<RunCanvasVideoReversePromptDeps, "nodesRef" | "connectionsRef" | "setNodes" | "setConnections" | "pageUi" | "message">,
): void {
    const built = buildAnchorDraftNodesFromReversePrompt(textNode, config, deps.nodesRef.current);
    if (!built || built.nodes.length === 0) {
        deps.message.warning("当前反推结果没有提取到角色或场景锚点");
        return;
    }
    const nextNodes = [...deps.nodesRef.current, ...built.nodes];
    const nextConnections = [...deps.connectionsRef.current, ...built.connections];
    deps.nodesRef.current = nextNodes;
    deps.connectionsRef.current = nextConnections;
    deps.setNodes(nextNodes);
    deps.setConnections(nextConnections);
    deps.pageUi.getState().setSelectedNodeIds(new Set(built.nodes.map((item) => item.id)));
    deps.pageUi.getState().setSelectedConnectionId(null);
    deps.pageUi.getState().setDialogNodeId(null);
    deps.message.success(`已创建 ${built.nodes.length} 张锚点图草稿`);
}

export function spawnCanvasCloneGroupFromReversePrompt(
    textNode: CanvasNodeData,
    config: AiConfig,
    deps: Pick<RunCanvasVideoReversePromptDeps, "nodesRef" | "connectionsRef" | "setNodes" | "setConnections" | "pageUi" | "message">,
): void {
    const built = buildClonePipelineGroupFromReversePrompt(textNode, config, deps.nodesRef.current);
    if (!built) {
        deps.message.warning("当前反推结果没有可搭建的复刻内容");
        return;
    }
    const nextNodes = [...deps.nodesRef.current, ...built.nodes];
    const nextConnections = [...deps.connectionsRef.current, ...built.connections];
    deps.nodesRef.current = nextNodes;
    deps.connectionsRef.current = nextConnections;
    deps.setNodes(nextNodes);
    deps.setConnections(nextConnections);
    deps.pageUi.getState().setSelectedNodeIds(new Set([built.group.id]));
    deps.pageUi.getState().setSelectedConnectionId(null);
    deps.pageUi.getState().setDialogNodeId(null);
    const previewTag = built.previewQuality ? `${built.previewQuality} ` : "";
    const partsSummary = built.anchorNodes.length > 0
        ? `含 ${built.anchorNodes.length} 张锚点图 + ${built.videoNodes.length} 个 ${previewTag}视频草稿，连线已就绪`
        : `含 ${built.videoNodes.length} 个 ${previewTag}视频草稿`;
    deps.message.success(`已搭好生成分组（${partsSummary}），点分组顶栏「运行」即可按顺序出片`);
}
