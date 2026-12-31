import { useCallback, useEffect, useRef, useState } from "react";

import { resolveMediaUrl } from "@/services/file-storage";
import type { CanvasNodeData } from "@/types/canvas";
import type { DirectorInStageRenderState } from "./director-v2-render-panel";

export type DirectorExportedDraftHandles = {
    heroNodeId: string;
    videoNodeId: string;
    firstFrameNodeId?: string;
    clayVideoNodeId?: string;
    heroPrompt: string;
    videoPrompt: string;
};

type UseDirectorInStageRenderOptions = {
    projectId: string;
    directorNodeId: string | null;
    nodes: CanvasNodeData[];
    nodesRef: { current: CanvasNodeData[] };
    exportDraftsForRender: (
        nodeId: string,
        options: { sequence?: boolean; keepStageOpen: true; stylePrompt?: string; styleReferenceNodeId?: string },
    ) => Promise<DirectorExportedDraftHandles | null>;
    handleGenerateNode: (
        nodeId: string,
        mode: "image" | "video",
        prompt: string,
        options?: { rememberVideoDefaults?: boolean },
    ) => Promise<void>;
};

const INITIAL_STATE: DirectorInStageRenderState = { stage: "idle" };

function nodeErrorMessage(node: CanvasNodeData | undefined, fallback: string): string {
    const meta = node?.metadata as Record<string, unknown> | undefined;
    const raw =
        (typeof meta?.generationPreflightError === "string" && meta.generationPreflightError.trim()) ||
        (typeof node?.metadata?.errorDetails === "string" && node.metadata.errorDetails.trim()) ||
        (typeof node?.metadata?.taskFailureDiagnostics?.summary === "string" &&
            node.metadata.taskFailureDiagnostics.summary.trim()) ||
        "";
    return raw || fallback;
}

/**
 * Orchestrates 3-step in-stage cinema rendering (`clay -> hero frame -> cinema video`)
 * without closing the 3D Director Stage or duplicating canvas generation logic.
 */
export function useDirectorInStageRender({
    projectId,
    directorNodeId,
    nodes,
    nodesRef,
    exportDraftsForRender,
    handleGenerateNode,
}: UseDirectorInStageRenderOptions) {
    const [renderState, setRenderState] = useState<DirectorInStageRenderState>(INITIAL_STATE);
    const activeRunIdRef = useRef(0);
    const videoPromptRef = useRef("");
    const videoTriggeredForRunRef = useRef<number | null>(null);
    const verifyTimerRef = useRef<number | null>(null);

    const clearVerifyTimer = useCallback(() => {
        if (verifyTimerRef.current !== null) {
            window.clearTimeout(verifyTimerRef.current);
            verifyTimerRef.current = null;
        }
    }, []);

    // Reset transient render preview & invalidate in-flight async work on project/node change or unmount.
    useEffect(() => {
        activeRunIdRef.current += 1;
        videoTriggeredForRunRef.current = null;
        clearVerifyTimer();
        setRenderState(INITIAL_STATE);
        return () => {
            activeRunIdRef.current += 1;
            videoTriggeredForRunRef.current = null;
            clearVerifyTimer();
        };
    }, [clearVerifyTimer, directorNodeId, projectId]);

    const verifySubmissionStarted = useCallback(
        (runId: number, nodeId: string, fallbackError: string) => {
            clearVerifyTimer();
            verifyTimerRef.current = window.setTimeout(() => {
                verifyTimerRef.current = null;
                if (activeRunIdRef.current !== runId) return;
                const live = nodesRef.current.find((n) => n.id === nodeId);
                const status = live?.metadata?.status;
                if (!live || !status || status === "idle") {
                    setRenderState((curr) =>
                        curr.stage === "generating_hero" || curr.stage === "generating_video"
                            ? { ...curr, stage: "error", errorMessage: nodeErrorMessage(live, fallbackError) }
                            : curr,
                    );
                }
            }, 350);
        },
        [clearVerifyTimer, nodesRef],
    );

    const startInStageRender = useCallback(
        async (params: { stylePrompt: string; styleReferenceNodeId?: string; sequence: boolean }) => {
            if (!directorNodeId) return;
            const runId = ++activeRunIdRef.current;
            videoTriggeredForRunRef.current = null;
            clearVerifyTimer();
            setRenderState({ stage: "exporting_clay" });

            const exported = await exportDraftsForRender(directorNodeId, {
                sequence: params.sequence,
                keepStageOpen: true,
                stylePrompt: params.stylePrompt,
                styleReferenceNodeId: params.styleReferenceNodeId,
            });
            if (activeRunIdRef.current !== runId) return;
            if (!exported) {
                setRenderState({
                    stage: "error",
                    errorMessage: "3D 白模草稿准备失败，请重试或改用免费白模导出。",
                });
                return;
            }

            videoPromptRef.current = exported.videoPrompt;
            setRenderState({
                stage: "generating_hero",
                heroNodeId: exported.heroNodeId,
                videoNodeId: exported.videoNodeId,
            });

            try {
                await handleGenerateNode(exported.heroNodeId, "image", exported.heroPrompt, {
                    rememberVideoDefaults: true,
                });
                if (activeRunIdRef.current !== runId) return;
                verifySubmissionStarted(
                    runId,
                    exported.heroNodeId,
                    "未能发起首帧生图（请确认已登录 BeefTV 账号或已配置默认生图模型）。免费 3D 白模已保留在画布中。",
                );
            } catch (err) {
                if (activeRunIdRef.current !== runId) return;
                setRenderState((curr) => ({
                    ...curr,
                    stage: "error",
                    errorMessage:
                        err instanceof Error && err.message
                            ? err.message
                            : "发起高清首帧生成失败，白模草稿已保留在画布中。",
                }));
            }
        },
        [clearVerifyTimer, directorNodeId, exportDraftsForRender, handleGenerateNode, verifySubmissionStarted],
    );

    // Reactively track hero -> video completion on the real canvas nodes (supporting protected resource URLs).
    useEffect(() => {
        if (renderState.stage === "generating_hero" && renderState.heroNodeId && renderState.videoNodeId) {
            const heroNode = nodes.find((n) => n.id === renderState.heroNodeId);
            if (!heroNode) {
                setRenderState((curr) => ({
                    ...curr,
                    stage: "error",
                    errorMessage: "首帧草稿节点已被移除，已停止原地等待。",
                }));
                return;
            }
            if (heroNode.metadata?.status === "error") {
                setRenderState((curr) => ({
                    ...curr,
                    stage: "error",
                    errorMessage: nodeErrorMessage(heroNode, "高清首帧生成失败，请展开到画布检查模型或余额。"),
                }));
                return;
            }
            if (heroNode.metadata?.status === "success" && (heroNode.metadata?.content || heroNode.metadata?.storageKey)) {
                const runId = activeRunIdRef.current;
                if (videoTriggeredForRunRef.current === runId) return;
                videoTriggeredForRunRef.current = runId;
                const videoNodeId = renderState.videoNodeId;
                const storageKey = heroNode.metadata?.storageKey;
                const fallbackContent = heroNode.metadata?.content || "";
                void resolveMediaUrl(storageKey, fallbackContent, { renderable: true })
                    .catch(() => fallbackContent)
                    .then((resolvedHeroUrl) => {
                        if (activeRunIdRef.current !== runId) return;
                        setRenderState((curr) => ({
                            ...curr,
                            stage: "generating_video",
                            heroImageUrl: resolvedHeroUrl || fallbackContent || undefined,
                        }));
                        return handleGenerateNode(videoNodeId, "video", videoPromptRef.current, {
                            rememberVideoDefaults: true,
                        }).then(() => {
                            if (activeRunIdRef.current !== runId) return;
                            verifySubmissionStarted(
                                runId,
                                videoNodeId,
                                "高清首帧已完成，但未能发起视频生成（请确认已配置默认视频模型或余额充足）。可展开到画布继续。",
                            );
                        });
                    })
                    .catch((err) => {
                        if (activeRunIdRef.current !== runId) return;
                        setRenderState((curr) => ({
                            ...curr,
                            stage: "error",
                            errorMessage:
                                err instanceof Error && err.message
                                    ? err.message
                                    : "发起电影成片生成失败，高清首帧已保留在画布中。",
                        }));
                    });
            }
        } else if (renderState.stage === "generating_video" && renderState.videoNodeId) {
            const videoNode = nodes.find((n) => n.id === renderState.videoNodeId);
            if (!videoNode) {
                setRenderState((curr) => ({
                    ...curr,
                    stage: "error",
                    errorMessage: "成片草稿节点已被移除，已停止原地等待。",
                }));
                return;
            }
            if (videoNode.metadata?.status === "error") {
                setRenderState((curr) => ({
                    ...curr,
                    stage: "error",
                    errorMessage: nodeErrorMessage(videoNode, "电影成片生成失败，高清首帧与白模已保留在画布中。"),
                }));
                return;
            }
            if (videoNode.metadata?.status === "success" && (videoNode.metadata?.content || videoNode.metadata?.storageKey)) {
                const runId = activeRunIdRef.current;
                const storageKey = videoNode.metadata?.storageKey;
                const fallbackContent = videoNode.metadata?.content || "";
                void resolveMediaUrl(storageKey, fallbackContent, { renderable: true })
                    .catch(() => fallbackContent)
                    .then((resolvedVideoUrl) => {
                        if (activeRunIdRef.current !== runId) return;
                        setRenderState((curr) => ({
                            ...curr,
                            stage: "done",
                            finalVideoUrl: resolvedVideoUrl || fallbackContent || undefined,
                        }));
                    });
            }
        }
    }, [handleGenerateNode, nodes, renderState, verifySubmissionStarted]);

    const resetInStageRender = useCallback(() => {
        activeRunIdRef.current += 1;
        videoTriggeredForRunRef.current = null;
        clearVerifyTimer();
        setRenderState(INITIAL_STATE);
    }, [clearVerifyTimer]);

    return {
        renderState,
        startInStageRender,
        resetInStageRender,
    };
}
