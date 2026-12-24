import { useCallback, useEffect, useRef, useState } from "react";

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

import { executeTimelineRender } from "./canvas-timeline-export";

type UseTimelineExportActionsOptions = {
    open: boolean;
    projectId?: string;
    draft: TimelineProject;
    nodes: CanvasNodeData[];
    defaultBaseTitle: string;
    message: { info: (text: string) => void; success: (text: string) => void; error: (text: string) => void };
};

function draftLabel(app: TimelineDraftApp): string {
    return app === "capcut" ? "CapCut" : "剪映专业版";
}

export function useTimelineExportActions({
    open,
    projectId,
    draft,
    nodes,
    defaultBaseTitle,
    message,
}: UseTimelineExportActionsOptions) {
    // 仅影响本次剪辑会话的文件交付，不写入视频渲染参数。
    const [companionExport, setCompanionExport] = useState<TimelineCompanionExport>("none");
    const [draftTargets, setDraftTargets] = useState<TimelineDraftTarget[]>([]);
    const [exporting, setExporting] = useState(false);
    const [finalizingExport, setFinalizingExport] = useState(false);
    const [exportPercent, setExportPercent] = useState(0);
    const [exportDetail, setExportDetail] = useState("");
    const finalizingExportRef = useRef(false);
    const exportControllerRef = useRef<AbortController | null>(null);

    useEffect(() => {
        if (!open) setCompanionExport("none");
        return () => exportControllerRef.current?.abort();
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
            throw new Error("请先保存画布后再导出桌面剪辑草稿");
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
        exportControllerRef.current = controller;
        setExporting(true);
        setExportPercent(0);
        setExportDetail("准备导出");
        let videoSaved = false;
        const hasCompanion = companionExport !== "none";
        try {
            const outcome = await executeTimelineRender({
                projectId, draft, nodes, controller,
                onProgress: (percent, detail) => {
                    setExportPercent(hasCompanion ? Math.round(percent * 0.8) : percent);
                    setExportDetail(detail);
                },
            });
            signal.throwIfAborted();
            setFinalizing(true);
            setExportDetail("正在保存成片");
            const saved = await downloadOwnedOrBrowserMedia({
                fileName: `${defaultBaseTitle}.mp4`,
                resourceId: outcome.resourceId,
            });
            if (saved !== "saved" || signal.aborted) return;
            if (companionExport === "none") {
                message.success("成片导出完成");
                return;
            }

            videoSaved = true;
            setFinalizing(false);
            if (companionExport === "fcpxml") {
                setExportDetail("正在打包剪辑工程");
                const archive = await exportTimelineFcpxmlPackage({
                    draft, nodes, title: defaultBaseTitle, signal,
                    onProgress: (percent, detail) => {
                        setExportPercent(80 + Math.round(percent * 0.2));
                        setExportDetail(detail);
                    },
                    onSaving: () => setFinalizing(true),
                });
                if (archive.status === "saved") {
                    message.success("成片和工程包已导出");
                } else {
                    message.info("成片已导出，工程包已取消");
                }
                return;
            }

            setExportPercent(88);
            setExportDetail(`正在写入${draftLabel(companionExport)}草稿…`);
            const draftRes = await runCompanionDraftExport(companionExport, signal);
            setExportPercent(100);
            message.success(`成片已保存，并已写入${draftRes.label}草稿：${draftRes.draftDir}`);
        } catch (error) {
            if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
                if (videoSaved) message.info("成片已导出，附带导出已取消");
            } else {
                const reason = error instanceof Error ? error.message : "请重试";
                message.error(videoSaved ? `成片已导出，附带导出失败（${reason}）` : reason);
            }
        } finally {
            finishExport();
        }
    }, [companionExport, defaultBaseTitle, draft, finishExport, message, nodes, projectId, runCompanionDraftExport, setFinalizing]);

    const handleExportArchive = useCallback(async () => {
        if (exportControllerRef.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        exportControllerRef.current = controller;
        setExporting(true);
        setExportPercent(5);
        setExportDetail("准备剪辑工程包…");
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
                message.success(`剪辑工程包已导出（ZIP：FCPXML + ${outcome.mediaCount} 个素材${outcome.subtitleCount ? `、${outcome.subtitleCount} 条字幕` : ""}），可导入达芬奇 / FCP / Premiere`);
            } else {
                message.info("已取消导出剪辑工程");
            }
        } catch (error) {
            if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
            message.error(error instanceof Error ? error.message : "剪辑工程包导出失败");
        } finally {
            finishExport();
        }
    }, [defaultBaseTitle, draft, finishExport, message, nodes, setFinalizing]);

    const handleExportDraft = useCallback(async (app: TimelineDraftApp) => {
        if (exportControllerRef.current) return;
        if (!projectId) {
            message.error("请先保存画布后再导出桌面剪辑草稿");
            return;
        }
        const controller = new AbortController();
        exportControllerRef.current = controller;
        setExporting(true);
        setExportPercent(20);
        setExportDetail(`正在导出${draftLabel(app)}草稿…`);
        try {
            const result = await exportTimelineDraft(projectId, {
                app,
                title: defaultBaseTitle,
                timeline: draft,
            }, controller.signal);
            setExportPercent(100);
            message.success(`已导出到${result.label}草稿目录：${result.draftDir}（${result.materialCount} 个素材${result.subtitleCount ? `、${result.subtitleCount} 条字幕` : ""}），打开软件即可继续精剪`);
        } catch (error) {
            if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
            message.error(error instanceof Error ? error.message : `导出${draftLabel(app)}草稿失败`);
        } finally {
            finishExport();
        }
    }, [defaultBaseTitle, draft, finishExport, message, projectId]);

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
    };
}
