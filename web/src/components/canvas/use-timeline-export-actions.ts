import { useCallback, useEffect, useRef, useState } from "react";
import { l } from "@/i18n";

import { exportTimelineFcpxmlPackage } from "@/lib/timeline/timeline-fcpxml";
import {
    exportTimelineDraft,
    getTimelineDraftTargets,
    type TimelineCompanionExport,
    type TimelineDraftApp,
    type TimelineDraftTarget,
} from "@/services/api/timeline-draft";
import { downloadOwnedOrBrowserMedia } from "@/services/desktop-media-save";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineProject } from "@/types/timeline";

import type { TimelineExportedVideo } from "./canvas-timeline-dialog-types";
import { executeTimelineRender } from "./canvas-timeline-export";

export type TimelineExportResult = TimelineExportedVideo & {
    summary: string;
    addedToCanvas: boolean;
};

export type TimelineExportResultBarState = {
    result: TimelineExportResult | null;
    redownloading: boolean;
    addingToCanvas: boolean;
    canAddToCanvas: boolean;
    onRedownload: () => void;
    onAddToCanvas: () => void;
    onDismiss: () => void;
};

type UseTimelineExportActionsOptions = {
    open: boolean;
    projectId?: string;
    draft: TimelineProject;
    nodes: CanvasNodeData[];
    defaultBaseTitle: string;
    message: { info: (text: string) => void; success: (text: string) => void; error: (text: string) => void };
    onAddExportedVideo?: (video: TimelineExportedVideo) => Promise<boolean> | boolean;
    onExportReady?: () => void;
};

function draftLabel(app: TimelineDraftApp): string {
    return app === "capcut" ? "CapCut" : l("剪映专业版", "Jianying Pro");
}

export function useTimelineExportActions({
    open,
    projectId,
    draft,
    nodes,
    defaultBaseTitle,
    message,
    onAddExportedVideo,
    onExportReady,
}: UseTimelineExportActionsOptions) {
    // 仅影响本次剪辑会话的文件交付，不写入视频渲染参数。
    const [companionExport, setCompanionExport] = useState<TimelineCompanionExport>("none");
    const [draftTargets, setDraftTargets] = useState<TimelineDraftTarget[]>([]);
    const [exporting, setExporting] = useState(false);
    const [finalizingExport, setFinalizingExport] = useState(false);
    const [exportPercent, setExportPercent] = useState(0);
    const [exportDetail, setExportDetail] = useState("");
    const [lastExportResult, setLastExportResult] = useState<TimelineExportResult | null>(null);
    const [redownloadingExport, setRedownloadingExport] = useState(false);
    const [addingExportToCanvas, setAddingExportToCanvas] = useState(false);
    const finalizingExportRef = useRef(false);
    const exportControllerRef = useRef<AbortController | null>(null);
    const openRef = useRef(open);
    const exportSessionRef = useRef(0);
    const redownloadingRef = useRef(false);
    const addingToCanvasRef = useRef(false);

    useEffect(() => {
        openRef.current = open;
        if (!open) {
            exportSessionRef.current += 1;
            redownloadingRef.current = false;
            addingToCanvasRef.current = false;
            setCompanionExport("none");
            setLastExportResult(null);
            setRedownloadingExport(false);
            setAddingExportToCanvas(false);
        }
        return () => {
            openRef.current = false;
            exportControllerRef.current?.abort();
        };
    }, [open]);

    useEffect(() => {
        if (!open || isWebWorkspaceMode()) {
            setDraftTargets([]);
            return;
        }
        const controller = new AbortController();
        void getTimelineDraftTargets(controller.signal)
            .then((res) => {
                if (!controller.signal.aborted && Array.isArray(res.targets)) {
                    setDraftTargets(res.targets);
                }
            })
            .catch(() => {
                // Best-effort status hint only; export stays clickable.
            });
        return () => controller.abort();
    }, [open]);

    const finishExport = useCallback(() => {
        exportControllerRef.current = null;
        finalizingExportRef.current = false;
        setFinalizingExport(false);
        setExporting(false);
        setExportPercent(0);
        setExportDetail("");
    }, []);

    const setFinalizing = useCallback((value: boolean) => {
        finalizingExportRef.current = value;
        setFinalizingExport(value);
    }, []);

    const runCompanionDraftExport = useCallback(async (app: TimelineDraftApp, signal: AbortSignal) => {
        if (!projectId) {
            throw new Error(l("请先保存画布后再导出桌面剪辑草稿", "Save the canvas before exporting a desktop editing draft"));
        }
        return exportTimelineDraft(projectId, {
            app,
            title: defaultBaseTitle,
            timeline: draft,
        }, signal);
    }, [defaultBaseTitle, draft, projectId]);

    const handleExport = useCallback(async () => {
        if (exportControllerRef.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        const sessionId = exportSessionRef.current + 1;
        exportSessionRef.current = sessionId;
        const isCurrentSession = () => openRef.current && exportSessionRef.current === sessionId;
        exportControllerRef.current = controller;
        redownloadingRef.current = false;
        addingToCanvasRef.current = false;
        setExporting(true);
        setLastExportResult(null);
        setRedownloadingExport(false);
        setAddingExportToCanvas(false);
        setExportPercent(0);
        setExportDetail(l("准备导出", "Preparing export…"));
        let videoSaved = false;
        let exportedVideo: TimelineExportedVideo | null = null;
        const hasCompanion = companionExport !== "none";
        try {
            const outcome = await executeTimelineRender({
                projectId, draft, nodes, controller,
                onProgress: (percent, detail) => {
                    if (!isCurrentSession()) return;
                    setExportPercent(hasCompanion ? Math.round(percent * 0.8) : percent);
                    setExportDetail(detail);
                },
            });
            signal.throwIfAborted();
            if (!isCurrentSession()) return;
            setFinalizing(true);
            setExportDetail(l("正在保存成片", "Saving video…"));
            const fileName = `${defaultBaseTitle}.mp4`;
            const saved = await downloadOwnedOrBrowserMedia({
                fileName,
                resourceId: outcome.resourceId,
            });
            if (saved !== "saved" || signal.aborted || !isCurrentSession()) return;
            exportedVideo = {
                resourceId: outcome.resourceId,
                fileName,
                title: defaultBaseTitle,
                durationMs: outcome.durationMs,
                width: outcome.width,
                height: outcome.height,
                size: outcome.size,
            };
            if (companionExport === "none") {
                onExportReady?.();
                setLastExportResult({
                    ...exportedVideo,
                    summary: l("成片导出完成", "Export complete"),
                    addedToCanvas: false,
                });
                return;
            }

            videoSaved = true;
            setFinalizing(false);
            if (companionExport === "fcpxml") {
                setExportDetail(l("正在打包剪辑工程", "Packaging editing project…"));
                const archive = await exportTimelineFcpxmlPackage({
                    draft, nodes, title: defaultBaseTitle, signal,
                    onProgress: (percent, detail) => {
                        if (!isCurrentSession()) return;
                        setExportPercent(80 + Math.round(percent * 0.2));
                        setExportDetail(detail);
                    },
                    onSaving: () => {
                        if (isCurrentSession()) setFinalizing(true);
                    },
                });
                if (!isCurrentSession()) return;
                onExportReady?.();
                setLastExportResult({
                    ...exportedVideo,
                    summary: archive.status === "saved"
                        ? l("成片和工程包已导出", "Video and project package exported")
                        : l("成片已导出，工程包已取消", "Video exported; project package cancelled"),
                    addedToCanvas: false,
                });
                return;
            }

            setExportPercent(88);
            setExportDetail(l(`正在写入${draftLabel(companionExport)}草稿…`, `Writing ${draftLabel(companionExport)} draft…`));
            const draftRes = await runCompanionDraftExport(companionExport, signal);
            if (!isCurrentSession()) return;
            setExportPercent(100);
            onExportReady?.();
            setLastExportResult({
                ...exportedVideo,
                summary: l(`成片已保存，并已写入${draftRes.label}草稿：${draftRes.draftDir}`, `Video saved and ${draftRes.label} draft written: ${draftRes.draftDir}`),
                addedToCanvas: false,
            });
        } catch (error) {
            if (!isCurrentSession()) return;
            if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
                if (videoSaved && exportedVideo) {
                    onExportReady?.();
                    setLastExportResult({
                        ...exportedVideo,
                        summary: l("成片已导出，附带导出已取消", "Video exported; companion export cancelled"),
                        addedToCanvas: false,
                    });
                }
            } else {
                const reason = error instanceof Error ? error.message : l("请重试", "Please try again");
                if (videoSaved && exportedVideo) {
                    onExportReady?.();
                    setLastExportResult({
                        ...exportedVideo,
                        summary: l(`成片已导出，附带导出失败（${reason}）`, `Video exported; companion export failed (${reason})`),
                        addedToCanvas: false,
                    });
                } else {
                    message.error(reason);
                }
            }
        } finally {
            finishExport();
        }
    }, [companionExport, defaultBaseTitle, draft, finishExport, message, nodes, onExportReady, projectId, runCompanionDraftExport, setFinalizing]);

    const handleExportArchive = useCallback(async () => {
        if (exportControllerRef.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        exportControllerRef.current = controller;
        setExporting(true);
        setExportPercent(5);
        setExportDetail(l("准备剪辑工程包…", "Preparing project package…"));
        try {
            const outcome = await exportTimelineFcpxmlPackage({
                draft, nodes, title: defaultBaseTitle, signal,
                onProgress: (percent, detail) => {
                    setExportPercent(percent);
                    setExportDetail(detail);
                },
                onSaving: () => setFinalizing(true),
            });
            if (outcome.status === "saved") {
                message.success(l(
                    `剪辑工程包已导出（ZIP：FCPXML + ${outcome.mediaCount} 个素材${outcome.subtitleCount ? `、${outcome.subtitleCount} 条字幕` : ""}），可导入达芬奇 / FCP / Premiere`,
                    `Project package exported (ZIP: FCPXML + ${outcome.mediaCount} clips${outcome.subtitleCount ? `, ${outcome.subtitleCount} captions` : ""}) for DaVinci / FCP / Premiere`,
                ));
            } else {
                message.info(l("已取消导出剪辑工程", "Project package export cancelled"));
            }
        } catch (error) {
            if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
            message.error(error instanceof Error ? error.message : l("剪辑工程包导出失败", "Failed to export project package"));
        } finally {
            finishExport();
        }
    }, [defaultBaseTitle, draft, finishExport, message, nodes, setFinalizing]);

    const handleExportDraft = useCallback(async (app: TimelineDraftApp) => {
        if (exportControllerRef.current) return;
        if (!projectId) {
            message.error(l("请先保存画布后再导出桌面剪辑草稿", "Save the canvas before exporting a desktop editing draft"));
            return;
        }
        const controller = new AbortController();
        exportControllerRef.current = controller;
        setExporting(true);
        setExportPercent(20);
        setExportDetail(l(`正在导出${draftLabel(app)}草稿…`, `Exporting ${draftLabel(app)} draft…`));
        try {
            const result = await exportTimelineDraft(projectId, {
                app,
                title: defaultBaseTitle,
                timeline: draft,
            }, controller.signal);
            setExportPercent(100);
            message.success(l(
                `已导出到${result.label}草稿目录：${result.draftDir}（${result.materialCount} 个素材${result.subtitleCount ? `、${result.subtitleCount} 条字幕` : ""}），打开软件即可继续精剪`,
                `Exported ${result.label} draft: ${result.draftDir} (${result.materialCount} clips${result.subtitleCount ? `, ${result.subtitleCount} captions` : ""})`,
            ));
        } catch (error) {
            if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
            message.error(error instanceof Error ? error.message : l(`导出${draftLabel(app)}草稿失败`, `Failed to export ${draftLabel(app)} draft`));
        } finally {
            finishExport();
        }
    }, [defaultBaseTitle, draft, finishExport, message, projectId]);

    const handleRedownloadExport = useCallback(() => {
        if (!lastExportResult || redownloadingRef.current) return;
        const sessionId = exportSessionRef.current;
        const isCurrentSession = () => openRef.current && exportSessionRef.current === sessionId;
        redownloadingRef.current = true;
        setRedownloadingExport(true);
        void downloadOwnedOrBrowserMedia({
            fileName: lastExportResult.fileName,
            resourceId: lastExportResult.resourceId,
        })
            .catch((error) => {
                if (!isCurrentSession()) return;
                message.error(error instanceof Error ? error.message : l("重新下载失败，请重试", "Re-download failed. Please try again."));
            })
            .finally(() => {
                if (!isCurrentSession()) return;
                redownloadingRef.current = false;
                setRedownloadingExport(false);
            });
    }, [lastExportResult, message]);

    const handleAddExportToCanvas = useCallback(() => {
        if (!lastExportResult || !onAddExportedVideo || lastExportResult.addedToCanvas || addingToCanvasRef.current) return;
        const sessionId = exportSessionRef.current;
        const targetResourceId = lastExportResult.resourceId;
        const isCurrentSession = () => openRef.current && exportSessionRef.current === sessionId;
        addingToCanvasRef.current = true;
        setAddingExportToCanvas(true);
        void Promise.resolve(onAddExportedVideo(lastExportResult))
            .then((added) => {
                if (!isCurrentSession()) return;
                if (added) {
                    setLastExportResult((current) => (
                        current && current.resourceId === targetResourceId
                            ? { ...current, addedToCanvas: true }
                            : current
                    ));
                }
            })
            .catch((error) => {
                if (!isCurrentSession()) return;
                message.error(error instanceof Error ? error.message : l("添加到画布失败，请重试", "Failed to add to canvas. Please try again."));
            })
            .finally(() => {
                if (!isCurrentSession()) return;
                addingToCanvasRef.current = false;
                setAddingExportToCanvas(false);
            });
    }, [lastExportResult, message, onAddExportedVideo]);

    const dismissExportResult = useCallback(() => {
        setLastExportResult(null);
    }, []);

    const abortExport = useCallback(() => {
        if (!finalizingExportRef.current) exportControllerRef.current?.abort();
    }, []);

    return {
        exporting,
        finalizingExport,
        exportPercent,
        exportDetail,
        isExportBusy: () => Boolean(exportControllerRef.current),
        isFinalizingExport: () => finalizingExportRef.current,
        abortExport,
        handleExport,
        handleExportArchive,
        handleExportDraft,
        companionExport,
        setCompanionExport,
        draftTargets,
        exportResult: {
            result: lastExportResult,
            redownloading: redownloadingExport,
            addingToCanvas: addingExportToCanvas,
            canAddToCanvas: Boolean(onAddExportedVideo),
            onRedownload: handleRedownloadExport,
            onAddToCanvas: handleAddExportToCanvas,
            onDismiss: dismissExportResult,
        } satisfies TimelineExportResultBarState,
    };
}
