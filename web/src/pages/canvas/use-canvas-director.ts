import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { nanoid } from "nanoid";

import {
    DIRECTOR_MAX_DURATION_SEC,
    buildShotPrompts,
    defaultStageSpec,
    normalizeDirectorStageSpec,
} from "@/lib/director-v2/compiler";
import type { DirectorStageSpec, ReconstructionMode, ReconstructResponse, StageProp } from "@/lib/director-v2/types";
import { buildCloudPrevisPrompt, type CloudPrevisModelId } from "@/services/api/director-cloud";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { preferredMediaGeneratorMetadata } from "@/lib/canvas/canvas-generation-config";
import { wrapNodesIntoRegion } from "@/lib/canvas/canvas-frame";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useConfigStore } from "@/stores/use-config-store";
import { http } from "@/services/api/request";
import { renderableMediaUrl, resourceFileUrl } from "@/services/api/resources";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";

import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import { useFeedback } from "@/components/ui/product/feedback";

type UseCanvasDirectorOptions = {
    pageUi: CanvasPageUiStoreHook;
    projectId: string;
    directorNodeId: string | null;
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    getCanvasCenter: () => Position;
    focusNodesInView?: (targetNodes: CanvasNodeData[], maxScale?: number) => boolean;
    followCanvasNodes?: (nodeIds: readonly string[], options?: { padding?: number; durationMs?: number; zoomPolicy?: "preserve" | "fit" }) => boolean;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setDirectorNodeId: Dispatch<SetStateAction<string | null>>;
};

function errorMessageOf(err: unknown, fallback: string): string {
    if (err instanceof Error && err.message.trim()) return err.message.trim();
    const record = err as { response?: { data?: { message?: string; error?: string } } } | null;
    return record?.response?.data?.message || record?.response?.data?.error || fallback;
}

function resourceIdOf(metadata?: CanvasNodeData["metadata"]): string | undefined {
    const key = metadata?.storageKey?.trim();
    if (key && key.startsWith("resource:")) return key.slice("resource:".length);
    return undefined;
}

function nextDirectorTitle(nodes: CanvasNodeData[], base?: string): string {
    if (base?.trim()) return `${base.trim()} · 3D 片场`;
    const count = nodes.filter((node) => node.type === CanvasNodeType.Director).length + 1;
    return `3D 导演片场 ${count}`;
}

function ensureEdge(connections: CanvasConnection[], fromNodeId: string, toNodeId: string): CanvasConnection[] {
    if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) return connections;
    if (connections.some((edge) => edge.fromNodeId === fromNodeId && edge.toNodeId === toNodeId)) {
        return connections;
    }
    return [...connections, { id: `edge-${nanoid(8)}`, fromNodeId, toNodeId }];
}

export const DIRECTOR_NODE_SIZE = { width: 340, height: 280 } as const;
export const DIRECTOR_REF_NODE_SIZE = { width: 300, height: 169 } as const;
export const DIRECTOR_DRAFT_NODE_SIZE = { width: 480, height: 270 } as const;
export const DIRECTOR_LAYOUT_GAP_X = 96;
export const DIRECTOR_REF_ROW_STEP_Y = 225;
export const DIRECTOR_VIDEO_OFFSET_Y = 180;
export const DIRECTOR_MAX_EXPORT_DURATION_SEC = DIRECTOR_MAX_DURATION_SEC;

export function createNodeAtTopLeft(
    type: CanvasNodeType,
    topLeft: Position,
    size?: { width: number; height: number },
    metadata?: CanvasNodeData["metadata"],
): CanvasNodeData {
    const node = createCanvasNode(type, { x: 0, y: 0 }, metadata);
    if (size) {
        node.width = size.width;
        node.height = size.height;
    }
    node.position = { x: topLeft.x, y: topLeft.y };
    return node;
}

export function computeDirectorExportLayout(
    director: Pick<CanvasNodeData, "position" | "width" | "height">,
    hasRefs: boolean,
    heroWidth: number,
    hasClay = false,
) {
    const refColumnX = director.position.x + director.width + DIRECTOR_LAYOUT_GAP_X;
    const baseY = director.position.y;
    const heroX = hasRefs ? refColumnX + DIRECTOR_REF_NODE_SIZE.width + DIRECTOR_LAYOUT_GAP_X : refColumnX;
    const videoX = heroX + heroWidth + DIRECTOR_LAYOUT_GAP_X;
    const videoY = baseY + (hasClay ? DIRECTOR_VIDEO_OFFSET_Y : 0);
    return { refColumnX, baseY, heroX, videoX, videoY };
}

export function useCanvasDirector({
    pageUi,
    projectId,
    directorNodeId,
    nodesRef,
    connectionsRef,
    getCanvasCenter,
    focusNodesInView,
    followCanvasNodes,
    setNodes,
    setConnections,
    setDirectorNodeId,
}: UseCanvasDirectorOptions) {
    const { message } = useFeedback();
    const { mountedRef } = useCanvasOwnerLifetime(projectId);
    const projectIdRef = useRef(projectId);
    projectIdRef.current = projectId;

    const [reconstructing, setReconstructing] = useState(false);
    const [reconstructError, setReconstructError] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);

    const saveDirectorSpec = useCallback((nodeId: string, nextSpec: DirectorStageSpec) => {
        const normalized = normalizeDirectorStageSpec(nextSpec, nextSpec.title);
        const updatedNodes = nodesRef.current.map((node) =>
            node.id === nodeId
                ? {
                      ...node,
                      title: normalized.title || node.title,
                      metadata: {
                          ...node.metadata,
                          directorStage: normalized,
                      },
                  }
                : node,
        );
        nodesRef.current = updatedNodes;
        setNodes(updatedNodes);
    }, [nodesRef, setNodes]);

    const appendDirectorProp = useCallback((nodeId: string, prop: StageProp) => {
        const updatedNodes = nodesRef.current.map((node) => {
            if (node.id !== nodeId) return node;
            const currentSpec = normalizeDirectorStageSpec(node.metadata?.directorStage, node.title);
            const nextSpec = normalizeDirectorStageSpec(
                { ...currentSpec, props: [...currentSpec.props, prop] },
                currentSpec.title,
            );
            return {
                ...node,
                metadata: {
                    ...node.metadata,
                    directorStage: nextSpec,
                },
            };
        });
        nodesRef.current = updatedNodes;
        setNodes(updatedNodes);
    }, [nodesRef, setNodes]);

    const uploadDirectorReferenceImage = useCallback(async (nodeId: string, file: File) => {
        try {
            const uploaded = await uploadImage(file);
            if (!mountedRef.current || projectIdRef.current !== projectId) return null;
            const directorNode = nodesRef.current.find((item) => item.id === nodeId);
            const existingRefCount = nodesRef.current.filter((item) => item.type === CanvasNodeType.Image).length;
            const pos: Position = directorNode
                ? {
                      x: directorNode.position.x - DIRECTOR_REF_NODE_SIZE.width - DIRECTOR_LAYOUT_GAP_X,
                      y: directorNode.position.y + (existingRefCount % 3) * DIRECTOR_REF_ROW_STEP_Y,
                  }
                : getCanvasCenter();
            const cleanTitle = file.name.replace(/\.[^.]+$/u, "").trim().slice(0, 24) || `参考图 ${existingRefCount + 1}`;
            const imageNode = createNodeAtTopLeft(CanvasNodeType.Image, pos, DIRECTOR_REF_NODE_SIZE, {
                status: "success",
                nodeRole: "result",
                storageKey: uploaded.storageKey,
                content: uploaded.url,
            });
            imageNode.title = cleanTitle;
            const nextNodes = [...nodesRef.current, imageNode];
            nodesRef.current = nextNodes;
            setNodes(nextNodes);
            const nextConnections = directorNode ? ensureEdge(connectionsRef.current, imageNode.id, directorNode.id) : connectionsRef.current;
            if (nextConnections !== connectionsRef.current) {
                connectionsRef.current = nextConnections;
                setConnections(nextConnections);
            }
            message.success(`已上传参考图「${cleanTitle}」`);
            return {
                nodeId: imageNode.id,
                title: cleanTitle,
                resourceId: resourceIdOf(imageNode.metadata),
                url: uploaded.url,
            };
        } catch (err) {
            if (mountedRef.current && projectIdRef.current === projectId) {
                message.error(errorMessageOf(err, "参考图上传失败，请重试"));
            }
            return null;
        }
    }, [connectionsRef, getCanvasCenter, message, mountedRef, nodesRef, projectId, setConnections, setNodes]);

    const reconstructDirectorStage = useCallback(async (
        nodeId: string,
        mode: ReconstructionMode,
        sourceNodeId?: string,
    ) => {
        const targetNode = nodesRef.current.find((item) => item.id === nodeId);
        if (!targetNode) return;
        const spec = normalizeDirectorStageSpec(targetNode.metadata?.directorStage, targetNode.title);
        const resolvedSourceId = sourceNodeId ?? spec.stage.sourceImageNodeId;
        const sourceNode = resolvedSourceId
            ? nodesRef.current.find((item) => item.id === resolvedSourceId)
            : undefined;
        if (!sourceNode) {
            setReconstructError("请先选择一张实景参考图");
            return;
        }
        setReconstructing(true);
        setReconstructError(null);
        const allowLocalEngine = !isWebWorkspaceMode();
        const effectiveMode: ReconstructionMode = allowLocalEngine ? mode : "cloud";
        try {
            // Synchronously mirror local node/edge refs into canvas store before syncing to backend (Desktop & Web Edition).
            useCanvasStore.getState().updateProject(projectId, {
                nodes: nodesRef.current,
                connections: connectionsRef.current,
            });
            await flushCanvasStorePersistence().catch(() => undefined);
            await syncLocalCanvasProjectToBackend(projectId).catch(() => undefined);
            const res = await http.post<ReconstructResponse>(
                `/canvas-projects/${encodeURIComponent(projectId)}/director/reconstruct`,
                {
                    nodeId,
                    mode: effectiveMode,
                    sourceImageNodeId: sourceNode.id,
                    imageResourceId: resourceIdOf(sourceNode.metadata),
                    imageUrl: sourceNode.metadata?.content || sourceNode.metadata?.storageKey || undefined,
                },
                { timeout: 120_000 },
            );
            if (!mountedRef.current || projectIdRef.current !== projectId) return;
            const nextSpec = normalizeDirectorStageSpec(res.directorStage, targetNode.title);
            const updatedNodes = nodesRef.current.map((item) =>
                item.id === nodeId
                    ? { ...item, metadata: { ...item.metadata, directorStage: nextSpec } }
                    : item,
            );
            nodesRef.current = updatedNodes;
            setNodes(updatedNodes);
            const nextConnections = ensureEdge(connectionsRef.current, sourceNode.id, nodeId);
            if (nextConnections !== connectionsRef.current) {
                connectionsRef.current = nextConnections;
                setConnections(nextConnections);
            }
            message.success(effectiveMode === "local" ? "已完成本地免费深度重建" : "已完成云端 3D 场景重建");
        } catch (err) {
            if (!mountedRef.current || projectIdRef.current !== projectId) return;
            const errText = errorMessageOf(err, "3D 重建失败，请检查参考图或后端连接");
            setReconstructError(errText);
            message.error(errText);
        } finally {
            if (mountedRef.current && projectIdRef.current === projectId) {
                setReconstructing(false);
            }
        }
    }, [connectionsRef, message, mountedRef, nodesRef, projectId, setConnections, setNodes]);

    const openDirectorWorkbench = useCallback((nodeId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node) return;
        if (node.metadata?.directorSceneId && !node.metadata?.directorStage) {
            message.info("该节点为旧版 3D 导演台（只读兼容），请新建新版 3D 导演片场");
            return;
        }
        if (!node.metadata?.directorStage) {
            saveDirectorSpec(nodeId, defaultStageSpec(node.title || "3D 导演片场"));
        }
        setReconstructError(null);
        setDirectorNodeId(nodeId);
    }, [message, nodesRef, saveDirectorSpec, setDirectorNodeId]);

    const createDirectorShot = useCallback((sourceOrPosition?: CanvasNodeData | Position) => {
        const sourceImageNode = sourceOrPosition && "id" in sourceOrPosition ? sourceOrPosition : undefined;
        const explicitPosition = sourceOrPosition && !("id" in sourceOrPosition) ? sourceOrPosition : undefined;
        const title = nextDirectorTitle(nodesRef.current, sourceImageNode?.title);
        const spec = defaultStageSpec(title);
        spec.stage.reconstructionMode = "cloud";
        if (sourceImageNode) {
            spec.stage.sourceImageNodeId = sourceImageNode.id;
            spec.stage.sourceImageTitle = sourceImageNode.title;
        }
        const topLeft: Position = explicitPosition
            ? { x: explicitPosition.x - DIRECTOR_NODE_SIZE.width / 2, y: explicitPosition.y - DIRECTOR_NODE_SIZE.height / 2 }
            : sourceImageNode
              ? { x: sourceImageNode.position.x + sourceImageNode.width + DIRECTOR_LAYOUT_GAP_X, y: sourceImageNode.position.y }
              : (() => {
                    const center = getCanvasCenter();
                    return { x: center.x - DIRECTOR_NODE_SIZE.width / 2, y: center.y - DIRECTOR_NODE_SIZE.height / 2 };
                })();
        const node = createNodeAtTopLeft(CanvasNodeType.Director, topLeft, DIRECTOR_NODE_SIZE, {
            directorStage: spec,
            status: "idle",
        });
        node.title = title;

        const nextNodes = [...nodesRef.current, node];
        nodesRef.current = nextNodes;
        setNodes(nextNodes);

        if (sourceImageNode) {
            const nextConnections = ensureEdge(connectionsRef.current, sourceImageNode.id, node.id);
            connectionsRef.current = nextConnections;
            setConnections(nextConnections);
        }

        const ui = pageUi.getState();
        ui.setSelectedNodeIds(new Set([node.id]));
        ui.setSelectedConnectionId(null);
        ui.setDialogNodeId(null);
        setReconstructError(null);
        setDirectorNodeId(node.id);

        if (
            sourceImageNode &&
            (sourceImageNode.metadata?.content || sourceImageNode.metadata?.storageKey)
        ) {
            void reconstructDirectorStage(node.id, "cloud", sourceImageNode.id);
        }
        return node.id;
    }, [connectionsRef, getCanvasCenter, nodesRef, pageUi, reconstructDirectorStage, setConnections, setDirectorNodeId, setNodes]);

    const exportDirectorDrafts = useCallback(async (
        targetNodeId?: string,
        options?: {
            sequence?: boolean;
        },
    ) => {
        const resolvedId = targetNodeId || directorNodeId;
        if (!resolvedId) return null;
        const directorNode = nodesRef.current.find((item) => item.id === resolvedId);
        if (!directorNode) return null;

        setExporting(true);
        try {
            const spec = normalizeDirectorStageSpec(directorNode.metadata?.directorStage, directorNode.title);
            const activeShot = spec.shots.find((item) => item.id === spec.activeShotId) || spec.shots[0];
            if (!activeShot) {
                message.warning("当前片场没有可导出的镜头");
                return null;
            }
            const useSequence = Boolean(options?.sequence && spec.shots.length > 1);
            const prompts = buildShotPrompts(spec, activeShot.id, useSequence);
            const rawDurationSec = useSequence
                ? spec.shots.reduce((acc, s) => acc + Math.max(1, s.durationSec || 3), 0)
                : activeShot.durationSec || 5;
            let totalDurationSec = Math.min(DIRECTOR_MAX_EXPORT_DURATION_SEC, Math.max(1, rawDurationSec));
            const shotIndex = spec.shots.findIndex((item) => item.id === activeShot.id);
            const shotSuffix = !useSequence && spec.shots.length > 1 && shotIndex >= 0 ? ` · 镜${shotIndex + 1}` : "";
            const groupTitle = useSequence
                ? `${spec.title || "3D 导演导出"}（${spec.shots.length} 镜连贯）`
                : activeShot.name?.trim() || spec.title?.trim() || "3D 导演导出";
            const sourceNode = spec.stage.sourceImageNodeId
                ? nodesRef.current.find((item) => item.id === spec.stage.sourceImageNodeId)
                : undefined;
            const sourceResId = resourceIdOf(sourceNode?.metadata);
            const sourceImageUrl =
                (sourceNode?.metadata?.content ? renderableMediaUrl(sourceNode.metadata.content) : undefined) ||
                (sourceResId ? resourceFileUrl(sourceResId) : undefined);
            const depthMapUrl = spec.stage.depthMapResourceId ? resourceFileUrl(spec.stage.depthMapResourceId) : undefined;

            let firstFrameUploaded: Awaited<ReturnType<typeof uploadImage>> | undefined;
            let endFrameUploaded: Awaited<ReturnType<typeof uploadImage>> | undefined;
            let clayVideoUploaded: Awaited<ReturnType<typeof uploadMediaFile>> | undefined;
            let renderedAssets: Awaited<ReturnType<typeof import("@/components/canvas/director-v2/director-v2-offscreen-renderer")["renderDirectorExportAssets"]>> | undefined;
            try {
                const { renderDirectorExportAssets } = await import("@/components/canvas/director-v2/director-v2-offscreen-renderer");
                renderedAssets = await renderDirectorExportAssets({
                    canvasId: projectId,
                    spec,
                    shotId: useSequence ? "all" : activeShot.id,
                    sequence: useSequence,
                    sourceImageUrl,
                    depthMapUrl,
                    includeVideo: true,
                    durationSec: totalDurationSec,
                });
                if (renderedAssets?.durationSec) {
                    totalDurationSec = renderedAssets.durationSec;
                }
            } catch (renderErr) {
                console.warn("3D 导演片场离屏条件渲染回退为纯文本草稿：", renderErr);
            }
            if (!mountedRef.current || projectIdRef.current !== projectId) return null;
            if (renderedAssets) {
                if (renderedAssets.firstFrameBlob || renderedAssets.firstFramePngBase64) {
                    const input = renderedAssets.firstFrameBlob
                        ? new File([renderedAssets.firstFrameBlob], "director-first-frame.png", { type: "image/png" })
                        : renderedAssets.firstFramePngBase64;
                    firstFrameUploaded = await uploadImage(input);
                }
                if (renderedAssets.endFrameBlob || renderedAssets.endFramePngBase64) {
                    const input = renderedAssets.endFrameBlob
                        ? new File([renderedAssets.endFrameBlob], "director-end-frame.png", { type: "image/png" })
                        : renderedAssets.endFramePngBase64!;
                    endFrameUploaded = await uploadImage(input);
                }
                if (renderedAssets.clayVideoBlob) {
                    const clayMime = renderedAssets.clayVideoMime || renderedAssets.clayVideoBlob.type || "video/webm";
                    const clayFilename = clayMime.toLowerCase().includes("mp4")
                        ? "director-clay-preview.mp4"
                        : "director-clay-preview.webm";
                    const file = new File([renderedAssets.clayVideoBlob], clayFilename, {
                        type: clayMime,
                    });
                    clayVideoUploaded = await uploadMediaFile(file, "video");
                }
            }

            if (!mountedRef.current || projectIdRef.current !== projectId) return null;
            const latestDirector = nodesRef.current.find((item) => item.id === resolvedId) || directorNode;
            const hasRefs = Boolean(firstFrameUploaded || endFrameUploaded || clayVideoUploaded);
            const heroNode = createNodeAtTopLeft(CanvasNodeType.Image, { x: 0, y: 0 }, DIRECTOR_DRAFT_NODE_SIZE);
            const layout = computeDirectorExportLayout(latestDirector, hasRefs, heroNode.width, Boolean(clayVideoUploaded));
            const baseX = layout.refColumnX;
            const baseY = layout.baseY;

            const createdNodes: CanvasNodeData[] = [];
            let refY = baseY;
            let firstFrameRefNode: CanvasNodeData | undefined;
            let endFrameRefNode: CanvasNodeData | undefined;
            let clayVideoRefNode: CanvasNodeData | undefined;

            if (firstFrameUploaded) {
                firstFrameRefNode = createNodeAtTopLeft(CanvasNodeType.Image, { x: baseX, y: refY }, DIRECTOR_REF_NODE_SIZE);
                firstFrameRefNode.title = `首帧白模（¥0）${shotSuffix}`;
                firstFrameRefNode.metadata = {
                    ...firstFrameRefNode.metadata,
                    status: "success",
                    nodeRole: "result",
                    resultOrigin: "derived",
                    storageKey: firstFrameUploaded.storageKey,
                    content: firstFrameUploaded.url,
                };
                createdNodes.push(firstFrameRefNode);
                refY += DIRECTOR_REF_ROW_STEP_Y;
            }
            if (endFrameUploaded) {
                endFrameRefNode = createNodeAtTopLeft(CanvasNodeType.Image, { x: baseX, y: refY }, DIRECTOR_REF_NODE_SIZE);
                endFrameRefNode.title = `尾帧白模（构图参考）${shotSuffix}`;
                endFrameRefNode.metadata = {
                    ...endFrameRefNode.metadata,
                    status: "success",
                    nodeRole: "result",
                    resultOrigin: "derived",
                    storageKey: endFrameUploaded.storageKey,
                    content: endFrameUploaded.url,
                };
                createdNodes.push(endFrameRefNode);
                refY += DIRECTOR_REF_ROW_STEP_Y;
            }
            if (clayVideoUploaded) {
                clayVideoRefNode = createNodeAtTopLeft(CanvasNodeType.Video, { x: baseX, y: refY }, DIRECTOR_REF_NODE_SIZE);
                clayVideoRefNode.title = `3D 白模（¥0）${shotSuffix}`;
                clayVideoRefNode.metadata = {
                    ...clayVideoRefNode.metadata,
                    status: "success",
                    nodeRole: "result",
                    resultOrigin: "derived",
                    directorClayDraft: true,
                    storageKey: clayVideoUploaded.storageKey,
                    content: clayVideoUploaded.url,
                    seconds: String(Math.max(4, Math.min(DIRECTOR_MAX_EXPORT_DURATION_SEC, Math.round(totalDurationSec)))),
                };
                createdNodes.push(clayVideoRefNode);
            }

            const heroRefs: string[] = [];
            const pushHeroRef = (id?: string) => {
                if (!id) return;
                const token = `@[node:${id}]`;
                if (!heroRefs.includes(token)) heroRefs.push(token);
            };
            pushHeroRef(firstFrameRefNode?.id);
            if (spec.stage.sourceImageNodeId && nodesRef.current.some((item) => item.id === spec.stage.sourceImageNodeId)) {
                pushHeroRef(spec.stage.sourceImageNodeId);
            }
            for (const member of spec.cast) {
                if (member.characterNodeId && nodesRef.current.some((item) => item.id === member.characterNodeId)) {
                    pushHeroRef(member.characterNodeId);
                }
            }
            const heroPrompt = heroRefs.length > 0
                ? `参考构图与主体：${heroRefs.join(" ")}。${prompts.heroFramePrompt}`
                : prompts.heroFramePrompt;
            const baseMotionPrompt = prompts.videoMotionPrompt;
            const videoPrompt = clayVideoRefNode
                ? `首帧画风与主体参考 @[node:${heroNode.id}]，运镜与走位参考 @[node:${clayVideoRefNode.id}]。${baseMotionPrompt}`
                : baseMotionPrompt;

            const globalConfig = useConfigStore.getState().config;
            heroNode.position = { x: layout.heroX, y: baseY };
            heroNode.title = `精修首帧${shotSuffix}`;
            heroNode.metadata = preferredMediaGeneratorMetadata(globalConfig, "image", {
                ...heroNode.metadata,
                composerContent: heroPrompt,
                prompt: heroPrompt,
                directorFirstFrameStorageKey: firstFrameUploaded?.storageKey,
                status: "idle",
            });

            const videoNode = createNodeAtTopLeft(CanvasNodeType.Video, { x: layout.videoX, y: layout.videoY }, DIRECTOR_DRAFT_NODE_SIZE);
            videoNode.title = `电影成片${shotSuffix}`;
            videoNode.metadata = preferredMediaGeneratorMetadata(globalConfig, "video", {
                ...videoNode.metadata,
                composerContent: videoPrompt,
                prompt: videoPrompt,
                videoStartFrameNodeId: heroNode.id,
                directorClayVideoNodeId: clayVideoRefNode?.id,
                seconds: String(Math.max(4, Math.min(DIRECTOR_MAX_EXPORT_DURATION_SEC, Math.round(totalDurationSec)))),
                status: "idle",
            });

            const nextSpec: DirectorStageSpec = {
                ...spec,
                shots: spec.shots.map((shot) =>
                    shot.id === activeShot.id
                        ? {
                              ...shot,
                              exported: {
                                  firstFrameNodeId: firstFrameRefNode?.id,
                                  endFrameNodeId: endFrameRefNode?.id,
                                  clayVideoNodeId: clayVideoRefNode?.id,
                                  heroFrameNodeId: heroNode.id,
                                  finalVideoNodeId: videoNode.id,
                                  updatedAt: new Date().toISOString(),
                              },
                          }
                        : shot,
                ),
            };

            let nextConnections = connectionsRef.current;
            if (firstFrameRefNode) {
                nextConnections = ensureEdge(nextConnections, latestDirector.id, firstFrameRefNode.id);
                nextConnections = ensureEdge(nextConnections, firstFrameRefNode.id, heroNode.id);
            } else {
                nextConnections = ensureEdge(nextConnections, latestDirector.id, heroNode.id);
            }
            if (endFrameRefNode) {
                // Exposed for visual review/refinement; never injected into videoEndFrameNodeId as raw clay.
                nextConnections = ensureEdge(nextConnections, latestDirector.id, endFrameRefNode.id);
            }
            if (clayVideoRefNode) {
                nextConnections = ensureEdge(nextConnections, latestDirector.id, clayVideoRefNode.id);
                nextConnections = ensureEdge(nextConnections, clayVideoRefNode.id, videoNode.id);
            }
            if (spec.stage.sourceImageNodeId && nodesRef.current.some((item) => item.id === spec.stage.sourceImageNodeId)) {
                nextConnections = ensureEdge(nextConnections, spec.stage.sourceImageNodeId, heroNode.id);
            }
            for (const member of spec.cast) {
                if (member.characterNodeId && nodesRef.current.some((item) => item.id === member.characterNodeId)) {
                    nextConnections = ensureEdge(nextConnections, member.characterNodeId, heroNode.id);
                }
            }
            nextConnections = ensureEdge(nextConnections, heroNode.id, videoNode.id);

            const exportedNodes = [...createdNodes, heroNode, videoNode];
            const baseNodes = [
                ...nodesRef.current.map((item) =>
                    item.id === latestDirector.id
                        ? { ...item, metadata: { ...item.metadata, directorStage: nextSpec } }
                        : item,
                ),
                ...exportedNodes,
            ];
            const wrapped = wrapNodesIntoRegion(
                baseNodes,
                new Set(exportedNodes.map((n) => n.id)),
                (bounds) => {
                    const region = createNodeAtTopLeft(CanvasNodeType.Frame, { x: bounds.x, y: bounds.y }, { width: bounds.width, height: bounds.height }, {
                        workflowKind: "director_export",
                        frame: { collapsed: false, expandedWidth: bounds.width, expandedHeight: bounds.height },
                    });
                    region.title = groupTitle;
                    return region;
                },
            );
            const nextNodes = wrapped ? wrapped.nodes : baseNodes;
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            pageUi.getState().setSelectedNodeIds(new Set([heroNode.id]));
            setDirectorNodeId(null);
            if (followCanvasNodes) {
                const focusIds = [latestDirector.id, ...exportedNodes.map((item) => item.id)];
                requestAnimationFrame(() => {
                    followCanvasNodes(focusIds, { zoomPolicy: "preserve", padding: 80, durationMs: 280 });
                });
            } else if (focusNodesInView) {
                const focusTargets = [latestDirector, ...exportedNodes];
                requestAnimationFrame(() => {
                    focusNodesInView(focusTargets, 1);
                });
            }
            message.success("已免费导出到画布：先生成当前选中的「精修首帧」验脸，满意再生成右侧「电影成片」", 5);
            return {
                heroNodeId: heroNode.id,
                videoNodeId: videoNode.id,
                firstFrameNodeId: firstFrameRefNode?.id,
                clayVideoNodeId: clayVideoRefNode?.id,
                heroPrompt,
                videoPrompt,
            };
        } catch (exportErr) {
            if (mountedRef.current && projectIdRef.current === projectId) {
                message.error(errorMessageOf(exportErr, "导出 3D 片场草稿失败，请重试"));
            }
            return null;
        } finally {
            if (mountedRef.current && projectIdRef.current === projectId) {
                setExporting(false);
            }
        }
    }, [connectionsRef, directorNodeId, focusNodesInView, followCanvasNodes, message, mountedRef, nodesRef, pageUi, projectId, setConnections, setDirectorNodeId, setNodes]);

    const createCloudPrevisDraft = useCallback((targetNodeId?: string, model: CloudPrevisModelId = "wand-vega-previs-1.0-flash") => {
        const resolvedId = targetNodeId || directorNodeId;
        if (!resolvedId) return;
        const directorNode = nodesRef.current.find((item) => item.id === resolvedId);
        if (!directorNode) return;
        const spec = normalizeDirectorStageSpec(directorNode.metadata?.directorStage, directorNode.title);
        const totalDurationSec = spec.shots.reduce((acc, s) => acc + Math.max(1, s.durationSec || 3), 0);
        const useSequence = spec.shots.length > 1;
        const activeShot = spec.shots.find((s) => s.id === spec.activeShotId) || spec.shots[0];
        const shotPrompts = activeShot ? buildShotPrompts(spec, activeShot.id, useSequence) : null;
        const rawPrompt = buildCloudPrevisPrompt(spec);
        const prompt = spec.stage.sourceImageNodeId
            ? `参考场景画面 @[node:${spec.stage.sourceImageNodeId}]。${rawPrompt}`
            : rawPrompt;

        const heroNode = createNodeAtTopLeft(CanvasNodeType.Image, { x: 0, y: 0 }, DIRECTOR_DRAFT_NODE_SIZE);
        const layout = computeDirectorExportLayout(directorNode, true, heroNode.width, true);
        const clampedSec = String(Math.max(4, Math.min(DIRECTOR_MAX_EXPORT_DURATION_SEC, Math.round(totalDurationSec || 8))));
        const groupTitle = spec.title?.trim() || "AI 动态预演";

        const wandNode = createNodeAtTopLeft(CanvasNodeType.Video, { x: layout.refColumnX, y: layout.baseY }, DIRECTOR_REF_NODE_SIZE);
        wandNode.title = "AI 动态预演";
        wandNode.metadata = {
            ...wandNode.metadata,
            model,
            composerContent: prompt,
            prompt,
            directorClayDraft: true,
            seconds: clampedSec,
            status: "idle",
        };

        const globalConfig = useConfigStore.getState().config;
        const heroPrompt = `${shotPrompts?.heroFramePrompt || spec.title || "请结合角色设定与场景光影精修高清首帧"}（请待左侧 AI 动态预演视频生成后，点视频顶部「截帧」提取第 1 帧连入本节点）`;
        heroNode.position = { x: layout.heroX, y: layout.baseY };
        heroNode.title = "精修首帧";
        heroNode.metadata = preferredMediaGeneratorMetadata(globalConfig, "image", {
            ...heroNode.metadata,
            composerContent: heroPrompt,
            prompt: heroPrompt,
            status: "idle",
        });

        const finalVideoNode = createNodeAtTopLeft(CanvasNodeType.Video, { x: layout.videoX, y: layout.videoY }, DIRECTOR_DRAFT_NODE_SIZE);
        finalVideoNode.title = "电影成片";
        const finalVideoPrompt = `首帧画风与主体参考 @[node:${heroNode.id}]，运镜与走位参考 @[node:${wandNode.id}]。${shotPrompts?.videoMotionPrompt || ""}`;
        finalVideoNode.metadata = preferredMediaGeneratorMetadata(globalConfig, "video", {
            ...finalVideoNode.metadata,
            composerContent: finalVideoPrompt,
            prompt: finalVideoPrompt,
            videoStartFrameNodeId: heroNode.id,
            directorClayVideoNodeId: wandNode.id,
            seconds: clampedSec,
            status: "idle",
        });

        let nextConnections = ensureEdge(connectionsRef.current, directorNode.id, wandNode.id);
        if (spec.stage.sourceImageNodeId && nodesRef.current.some((item) => item.id === spec.stage.sourceImageNodeId)) {
            nextConnections = ensureEdge(nextConnections, spec.stage.sourceImageNodeId, wandNode.id);
            nextConnections = ensureEdge(nextConnections, spec.stage.sourceImageNodeId, heroNode.id);
        }
        for (const member of spec.cast) {
            if (member.characterNodeId && nodesRef.current.some((item) => item.id === member.characterNodeId)) {
                nextConnections = ensureEdge(nextConnections, member.characterNodeId, heroNode.id);
            }
        }
        nextConnections = ensureEdge(nextConnections, wandNode.id, heroNode.id);
        nextConnections = ensureEdge(nextConnections, heroNode.id, finalVideoNode.id);
        nextConnections = ensureEdge(nextConnections, wandNode.id, finalVideoNode.id);

        const exportedNodes = [wandNode, heroNode, finalVideoNode];
        const baseNodes = [...nodesRef.current, ...exportedNodes];
        const wrapped = wrapNodesIntoRegion(
            baseNodes,
            new Set(exportedNodes.map((n) => n.id)),
            (bounds) => {
                const region = createNodeAtTopLeft(CanvasNodeType.Frame, { x: bounds.x, y: bounds.y }, { width: bounds.width, height: bounds.height }, {
                    workflowKind: "director_export",
                    frame: { collapsed: false, expandedWidth: bounds.width, expandedHeight: bounds.height },
                });
                region.title = groupTitle;
                return region;
            },
        );
        const nextNodes = wrapped ? wrapped.nodes : baseNodes;
        nodesRef.current = nextNodes;
        connectionsRef.current = nextConnections;
        setNodes(nextNodes);
        setConnections(nextConnections);
        pageUi.getState().setSelectedNodeIds(new Set([wandNode.id]));
        setDirectorNodeId(null);
        message.success("已在画布分组中铺好「AI 动态预演 → 精修首帧 → 电影成片」草稿，先生成当前选中的预演节点", 5);
    }, [connectionsRef, directorNodeId, message, nodesRef, pageUi, setConnections, setDirectorNodeId, setNodes]);

    return {
        reconstructing,
        reconstructError,
        exporting,
        createDirectorShot,
        openDirectorWorkbench,
        saveDirectorSpec,
        appendDirectorProp,
        uploadDirectorReferenceImage,
        reconstructDirectorStage,
        exportDirectorDrafts,
        createCloudPrevisDraft,
    };
}
