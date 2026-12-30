import { Popover } from "@/components/ui/base/popover";
import { CheckCircle2, CircleAlert, LoaderCircle, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { l } from "@/i18n/store";
import { appHref } from "@/lib/app-routing";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import { ApiError } from "@/services/api/request";
import { fetchExternalCanvasWrites, subscribeExternalCanvasEvent, undoExternalCanvasWrite, type ExternalCanvasWrite } from "@/services/canvas-external-writes";
import { refreshLocalCanvasProjectIfChanged, syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import { loadCanvasProjectForEditing } from "@/services/local-workspace-sync";
import { highlightAssistantNodes } from "./canvas-assistant-highlight";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { canvasSyncProgressKey, useSyncProgressStore, type SyncProjectProgress } from "@/stores/use-sync-progress-store";
import { isWebWorkspaceMode, workspaceCapabilities } from "@/services/workspace-mode";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

export type CanvasSyncStatusView = {
    label: string;
    detail: string;
    reason?: string;
    tone: "saved" | "saving" | "failed";
    action?: "retry-save";
};

const GENERIC_LOCAL_SAVE_ERROR = "保存没有完成，修改仍保留在本机。";
const GENERIC_WEB_SYNC_ERROR = "云端同步暂未完成，请检查网络或重试。";

/** 顶栏保存状态的文案与可用操作：只说这份画布现在是否已保存、失败时支持重试并透出具体原因。 */
export function canvasSyncStatusView(
    progress: Pick<SyncProjectProgress, "phase" | "message"> | undefined,
    webMode: boolean = isWebWorkspaceMode(),
): CanvasSyncStatusView {
    const phase = progress?.phase;
    if (phase === "error") {
        const rawReason = typeof progress?.message === "string" ? progress.message.trim() : "";
        const reason = rawReason && rawReason !== GENERIC_LOCAL_SAVE_ERROR && rawReason !== GENERIC_WEB_SYNC_ERROR
            ? rawReason
            : undefined;
        return {
            label: webMode ? l("同步失败", "Sync failed") : l("保存失败", "Save failed"),
            tone: "failed",
            detail: webMode
                ? l(GENERIC_WEB_SYNC_ERROR, "Cloud sync failed. Check your connection and retry.")
                : l(GENERIC_LOCAL_SAVE_ERROR, "Save failed. Changes remain stored locally."),
            ...(reason ? { reason } : {}),
            action: "retry-save",
        };
    }
    if (phase === "pending" || phase === "saving" || phase === "uploading") {
        return {
            label: webMode ? l("正在同步", "Syncing") : l("正在保存", "Saving"),
            tone: "saving",
            detail: webMode ? l("正在同步画布到云空间。", "Syncing canvas to cloud storage.") : l("正在保存到本机。", "Saving locally."),
        };
    }
    return {
        label: webMode ? l("已同步到云端", "Synced to cloud") : l("已保存在本地", "Saved locally"),
        tone: "saved",
        detail: webMode ? l("画布已实时保存在云空间。", "Canvas is saved in cloud storage.") : l("画布已保存在本机。", "Canvas is saved locally."),
    };
}

/** 本地自动保存正常时静默隐藏；保存失败或未来接入云同步等非纯本地模式时按需展示。 */
export function shouldShowCanvasSyncStatus(
    view: Pick<CanvasSyncStatusView, "tone">,
    localOnly: boolean = workspaceCapabilities().local,
): boolean {
    return !localOnly || view.tone === "failed";
}

function syncStatusIcon(tone: CanvasSyncStatusView["tone"]) {
    if (tone === "saving") return <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />;
    return tone === "failed" ? <CircleAlert className="size-3.5" /> : <CheckCircle2 className="size-3.5 text-emerald-500" />;
}

export function CanvasSyncStatus({ projectId, onOpenVersions }: { projectId: string; onOpenVersions?: () => void }) {
    const { l } = useI18n();
    const { message } = useFeedback();
    const progress = useSyncProgressStore((state) => state.syncingProjects[canvasSyncProgressKey(projectId)]);
    const localOnly = workspaceCapabilities().local;
    const webMode = isWebWorkspaceMode();
    const backendBacked = localOnly || webMode;
    const [busy, setBusy] = useState(false);
    const [statusOpen, setStatusOpen] = useState(false);
    const [externalWrites, setExternalWrites] = useState<ExternalCanvasWrite[]>([]);
    const [externalWriteOpen, setExternalWriteOpen] = useState(false);
    const [undoingOpId, setUndoingOpId] = useState<string | null>(null);
    const highlightedOpIdsRef = useRef<Set<string>>(new Set());
    const lastProjectIdRef = useRef<string>(projectId);

    useEffect(() => {
        if (lastProjectIdRef.current !== projectId) {
            lastProjectIdRef.current = projectId;
            setStatusOpen(false);
            setExternalWrites([]);
            setExternalWriteOpen(false);
        }
        if (!backendBacked || !projectId) {
            setExternalWrites([]);
            return;
        }
        let cancelled = false;
        const loadWrites = () => {
            void fetchExternalCanvasWrites(projectId)
                .then((items) => {
                    if (cancelled) return;
                    setExternalWrites(items);
                    const latest = items.find((item) => !item.undone);
                    if (latest && !highlightedOpIdsRef.current.has(latest.opId)) {
                        highlightedOpIdsRef.current.add(latest.opId);
                        if (latest.changedNodeIds?.length && typeof document !== "undefined") {
                            highlightAssistantNodes(document.body, latest.changedNodeIds);
                        }
                    }
                })
                .catch(() => {});
        };
        loadWrites();
        const unsubscribe = subscribeExternalCanvasEvent((changedCanvasId) => {
            if (changedCanvasId === projectId) loadWrites();
        });
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [backendBacked, projectId]);

    const latestExternalWrite = externalWrites.find((item) => !item.undone);
    const handleUndoExternalWrite = async (write: ExternalCanvasWrite) => {
        setUndoingOpId(write.opId);
        let restoredNodeIds: string[] = write.changedNodeIds ?? [];
        try {
            try {
                const result = await undoExternalCanvasWrite(projectId, write.opId);
                if (result.restoredNodeIds?.length) {
                    restoredNodeIds = result.restoredNodeIds;
                }
            } catch (error) {
                if (!(error instanceof ApiError && error.reason === "already_undone")) {
                    throw error;
                }
            }
            setExternalWrites((current) =>
                current.map((item) => (item.opId === write.opId ? { ...item, undone: true } : item)),
            );
            setExternalWriteOpen(false);
            message.success(`已撤销 ${write.clientLabel} 的改动`);
            if (write.op === "canvas.create") {
                useCanvasStore.getState().deleteProjects([projectId]);
                if (typeof window !== "undefined") {
                    window.location.assign(appHref("/canvas"));
                }
                return;
            }
            void refreshLocalCanvasProjectIfChanged(projectId)
                .then(() => {
                    if (restoredNodeIds.length && typeof document !== "undefined") {
                        highlightAssistantNodes(document.body, restoredNodeIds);
                    }
                })
                .catch(() => {});
            void fetchExternalCanvasWrites(projectId)
                .then((refreshed) => setExternalWrites(refreshed))
                .catch(() => {});
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "撤销外部改动失败，请重试");
        } finally {
            setUndoingOpId(null);
        }
    };
    const view = canvasSyncStatusView(progress);
    const label = view.label;
    const showSaveStatus = shouldShowCanvasSyncStatus(view, localOnly);
    useEffect(() => {
        if (!showSaveStatus) setStatusOpen(false);
    }, [showSaveStatus]);
    const run = async (operation: () => Promise<unknown>) => {
        setBusy(true);
        try {
            await operation();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "操作失败，请重试");
        } finally {
            setBusy(false);
        }
    };

    if (!latestExternalWrite && !showSaveStatus) return null;

    return (
        <>
            {latestExternalWrite ? (
                <Popover
                    trigger="click"
                    placement="bottom"
                    open={externalWriteOpen}
                    onOpenChange={setExternalWriteOpen}
                    content={
                        <div className="max-w-80 space-y-2.5" data-canvas-no-zoom>
                            <div className="space-y-1">
                                <p className="text-xs font-medium">
                                    外部改动来源：{latestExternalWrite.clientLabel}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                    {latestExternalWrite.summary}（v{latestExternalWrite.revisionBefore} → v{latestExternalWrite.revisionAfter}）
                                </p>
                                {latestExternalWrite.modifiedNodes?.length ? (
                                    <p className="text-xs text-muted-foreground">
                                        涉及节点：{latestExternalWrite.modifiedNodes.map((node) => node.title || node.id).join("、")}
                                    </p>
                                ) : null}
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {latestExternalWrite.changedNodeIds?.length ? (
                                    <Button
                                        size="sm"
                                        onClick={() => {
                                            if (typeof document !== "undefined") {
                                                highlightAssistantNodes(document.body, latestExternalWrite.changedNodeIds);
                                            }
                                        }}
                                    >
                                        定位改动节点
                                    </Button>
                                ) : null}
                                <Button
                                    size="sm"
                                    danger
                                    icon={<Undo2 className="size-3.5" />}
                                    loading={undoingOpId === latestExternalWrite.opId}
                                    onClick={() => void handleUndoExternalWrite(latestExternalWrite)}
                                >
                                    撤销此次改动
                                </Button>
                            </div>
                        </div>
                    }
                >
                    <Button
                        size="sm"
                        variant="text"
                        data-canvas-external-write-op={latestExternalWrite.opId}
                        aria-label={`外部改动：${latestExternalWrite.clientLabel} ${latestExternalWrite.summary}`}
                        icon={<Undo2 className="size-3.5" />}
                    >
                        <span className="canvas-sync-status-label text-xs">
                            外部改动 · {latestExternalWrite.clientLabel}：{latestExternalWrite.summary}
                        </span>
                    </Button>
                </Popover>
            ) : null}
            {showSaveStatus ? (
                <Popover
                    trigger="click"
                    placement="bottom"
                    open={statusOpen}
                    onOpenChange={setStatusOpen}
                    content={
                        <div className="max-w-80 space-y-3" data-canvas-no-zoom>
                            <div className="space-y-1">
                                <p role="status" className="text-sm">{view.detail}</p>
                                {view.reason ? (
                                    <p
                                        className="text-xs text-muted-foreground"
                                        style={{ overflowWrap: "anywhere" }}
                                    >
                                        原因：{view.reason}
                                    </p>
                                ) : null}
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {view.action === "retry-save" ? (
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        loading={busy}
                                        onClick={() => void run(async () => {
                                            await syncLocalCanvasProjectToBackend(projectId);
                                            if (lastProjectIdRef.current === projectId) setStatusOpen(false);
                                            message.success(webMode ? "已重新同步到云空间" : "已重新保存到本地");
                                        })}
                                    >
                                        重试保存
                                    </Button>
                                ) : null}
                                {webMode ? (
                                    <Button
                                        size="sm"
                                        loading={busy}
                                        onClick={() => void run(async () => {
                                            const updated = await refreshLocalCanvasProjectIfChanged(projectId);
                                            if (lastProjectIdRef.current === projectId) setStatusOpen(false);
                                            message.success(updated ? "已同步云空间最新版本" : "当前已是云空间最新版本");
                                        })}
                                    >
                                        云空间有新版本 · 刷新
                                    </Button>
                                ) : null}
                                <Button
                                    size="sm"
                                    disabled={busy}
                                    onClick={() =>
                                        void run(async () => {
                                            const store = useCanvasStore.getState();
                                            const cached = store.openProject(projectId);
                                            const project = (cached && !cached.summaryOnly ? cached : undefined)
                                                ?? await loadCanvasProjectForEditing(projectId).catch(() => undefined);
                                            if (project) {
                                                let skippedCount = 0;
                                                const displayTitle = resolveCanvasProjectDisplayTitle(project, store.projects);
                                                const result = await exportCanvasProjects([project], `${displayTitle}-备份`, {
                                                    folders: store.folders,
                                                    allowMissingMedia: true,
                                                    onSkippedFiles: (missing) => { skippedCount = missing.length; },
                                                });
                                                if (result === "cancelled") return;
                                                if (skippedCount > 0) message.warning(`已导出备份，已自动跳过 ${skippedCount} 个缺失或无法读取的素材`);
                                            }
                                        })
                                    }
                                >
                                    导出备份
                                </Button>
                                {onOpenVersions ? (
                                    <Button
                                        size="sm"
                                        onClick={() => {
                                            setStatusOpen(false);
                                            onOpenVersions();
                                        }}
                                    >
                                        版本记录{progress?.draftCount ? ` · ${progress.draftCount} 份草稿` : ""}
                                    </Button>
                                ) : null}
                            </div>
                        </div>
                    }
                >
                    <Button
                        variant="text"
                        size="sm"
                        danger={view.tone === "failed"}
                        aria-label={l(`画布保存状态：${label}`, `Canvas save status: ${label}`)}
                        icon={syncStatusIcon(view.tone)}
                    >
                        <span className="canvas-sync-status-label text-xs">{label}</span>
                    </Button>
                </Popover>
            ) : null}
        </>
    );
}
