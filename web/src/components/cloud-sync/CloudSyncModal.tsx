import "./cloud-sync.css";
import { Alert, Button } from "antd";
import { Cloud, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { hydrateCanvasLibraryFolders } from "@/lib/canvas/canvas-folder-storage";
export { useCloudSyncAvailable } from "./use-cloud-sync-available";
import { useCloudSyncAccountKey } from "./use-cloud-sync-available";
import {
    invalidateCloudSyncCanvasesCache,
    publishCloudSyncCanvasesSnapshot,
} from "./use-cloud-sync-indicator";
import { CloudSyncListLoading, CloudSyncProgress } from "./CloudSyncProgress";
import { CloudSyncMembershipModal } from "./CloudSyncMembershipModal";
import { CloudSyncPreferencesStrip } from "./CloudSyncPreferencesStrip";
import { CloudSyncQuotaCard } from "./CloudSyncQuotaCard";
import { CloudSyncRevisionsSection } from "./CloudSyncRevisionsSection";
import { CloudSyncCanvasList, CloudSyncCanvasRow } from "./CloudSyncCanvasList";
import { groupCloudSyncCanvases, type CloudSyncProjectGroup } from "./cloud-sync-project-groups";
import { ApiError } from "@/services/api/request";
import { teamSpaceInvalidReasonLabel } from "@/services/api/beeftv-connection";
import {
    deleteCloudSyncCanvas,
    formatCloudSyncBytes,
    getCloudSyncStatus,
    listCloudSyncCanvases,
    pullCloudSyncCanvas,
    purgeCloudSyncTrash,
    pushCloudSyncCanvas,
    resolveTeamCloudSyncBlockedKind,
    restoreCloudSyncRevision,
    type CloudSyncCanvasItem,
    type CloudSyncStatus,
} from "@/services/api/cloud-sync";
import {
    flushLocalCanvasBackendSaves,
    flushLocalWorkspace,
    hydrateLocalCanvasProjectsFromBackend,
    refreshLocalCanvasProjectIfChanged,
} from "@/services/local-workspace-repository";

// 用途：画布与工作区云同步弹窗（配额总览、上传/拉取、云端历史版本查看与恢复）。
// 消费 token 组：--user-surface / --user-surface-muted / --user-border / --user-ink / --user-ink-muted / --status-success / --status-warning / --r-md / --r-lg / --fs-caption / --fs-body。
// 接管对象：AppModal 统一弹窗壳；明暗主题全部由语义 CSS 变量自动适配。

type CloudSyncModalProps = {
    open: boolean;
    canvasId?: string;
    canvasTitle?: string;
    onClose: () => void;
    onCanvasUpdated?: (canvasId: string) => void;
};

export function CloudSyncModal({
    open,
    canvasId,
    canvasTitle,
    onClose,
    onCanvasUpdated,
}: CloudSyncModalProps) {
    const [notice, setNotice] = useState<{ type: "error" | "warning" | "success" | "info"; text: string } | null>(null);
    const message = {
        error: (text: string) => setNotice({ type: "error", text }),
        warning: (text: string) => setNotice({ type: "warning", text }),
        success: (text: string) => setNotice({ type: "success", text }),
        info: (text: string) => setNotice({ type: "info", text }),
    };
    const beefConnectionCtx = useOptionalBeefTVConnection();
    const beefConnection = beefConnectionCtx?.connection;
    const accountKey = useCloudSyncAccountKey();
    const rawActiveTeamId = beefConnection?.activeTeamId?.trim() || "";
    const activeTeamInvalidReason = beefConnection?.activeTeamInvalidReason || "";
    const globalActiveTeamId = activeTeamInvalidReason ? "" : rawActiveTeamId;
    const [selectedTeamId, setSelectedTeamId] = useState<string>(() => globalActiveTeamId);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [status, setStatus] = useState<CloudSyncStatus | null>(null);
    const [canvases, setCanvases] = useState<CloudSyncCanvasItem[]>([]);
    const [busyKey, setBusyKey] = useState<string | null>(null);

    const [detail, setDetail] = useState<{ kind: "history" | "delete"; id: string } | { kind: "trash" } | null>(null);
    const activeRevisionCanvasId = detail?.kind === "history" ? detail.id : null;
    const confirmDeleteCanvasId = detail?.kind === "delete" ? detail.id : null;
    const [membershipModalOpen, setMembershipModalOpen] = useState(false);
    const [prefsRefreshKey, setPrefsRefreshKey] = useState(0);

    useEffect(() => {
        setNotice(null);
    }, [open, canvasId]);

    useEffect(() => {
        if (!notice || notice.type !== "success") return;
        const timer = window.setTimeout(() => setNotice(null), 4000);
        return () => window.clearTimeout(timer);
    }, [notice]);

    const mountedRef = useRef(true);
    const openRef = useRef(open);
    const selectedTeamIdRef = useRef(selectedTeamId);
    const busyRef = useRef(false);
    const refreshAbortRef = useRef<AbortController | null>(null);
    const opAbortRef = useRef<AbortController | null>(null);
    const loadSeqRef = useRef(0);

    useEffect(() => {
        selectedTeamIdRef.current = selectedTeamId;
    }, [selectedTeamId]);

    useEffect(() => {
        selectedTeamIdRef.current = globalActiveTeamId;
        setSelectedTeamId(globalActiveTeamId);
    }, [accountKey, globalActiveTeamId]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            refreshAbortRef.current?.abort();
            refreshAbortRef.current = null;
            opAbortRef.current?.abort();
            opAbortRef.current = null;
        };
    }, []);

    useEffect(() => {
        openRef.current = open;
        if (!open) {
            setMembershipModalOpen(false);
            refreshAbortRef.current?.abort();
            refreshAbortRef.current = null;
        }
    }, [open]);

    const isSpaceAccessMissingError = (err: unknown): boolean => {
        if (!(err instanceof ApiError)) return false;
        const code = err.status ?? err.code;
        return code === 403 || code === 404;
    };

    const refreshAll = useCallback(async (overrideTeamId?: string) => {
        refreshAbortRef.current?.abort();
        const controller = new AbortController();
        refreshAbortRef.current = controller;
        const seq = ++loadSeqRef.current;
        const targetTeamId = overrideTeamId !== undefined ? overrideTeamId : selectedTeamIdRef.current;
        setLoading(true);
        setLoadError("");
        try {
            let activeTeamId = targetTeamId;
            let st: CloudSyncStatus;
            try {
                st = await getCloudSyncStatus(controller.signal, activeTeamId || undefined);
            } catch (err) {
                if (controller.signal.aborted || !mountedRef.current || !openRef.current || seq !== loadSeqRef.current) {
                    return;
                }
                if (activeTeamId && isSpaceAccessMissingError(err)) {
                    activeTeamId = "";
                    selectedTeamIdRef.current = "";
                    setSelectedTeamId("");
                    st = await getCloudSyncStatus(controller.signal);
                } else {
                    throw err;
                }
            }
            if (controller.signal.aborted || !mountedRef.current || !openRef.current || seq !== loadSeqRef.current) return;
            if (
                activeTeamId
                && st.connected
                && st.enabled
                && Array.isArray(st.spaces)
                && !st.spaces.some((s) => (s.team_id || "") === activeTeamId)
            ) {
                activeTeamId = "";
                selectedTeamIdRef.current = "";
                setSelectedTeamId("");
                st = await getCloudSyncStatus(controller.signal);
                if (controller.signal.aborted || !mountedRef.current || !openRef.current || seq !== loadSeqRef.current) return;
            }
            setStatus(st);
            setDetail(prev => prev?.kind === "history" ? prev : null);
            if (!st.connected || !st.enabled || resolveTeamCloudSyncBlockedKind(st) !== null) {
                setCanvases([]);
                return;
            }
            const list = await listCloudSyncCanvases(controller.signal, activeTeamId || undefined);
            if (controller.signal.aborted || !mountedRef.current || !openRef.current || seq !== loadSeqRef.current) return;
            setCanvases(list);
            if (!activeTeamId) {
                publishCloudSyncCanvasesSnapshot(list, accountKey);
            }
        } catch (error) {
            if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
            if (!mountedRef.current || !openRef.current || seq !== loadSeqRef.current) return;
            setLoadError(error instanceof Error ? error.message : "读取云同步状态失败，请重试");
        } finally {
            if (refreshAbortRef.current === controller) {
                refreshAbortRef.current = null;
            }
            if (mountedRef.current && seq === loadSeqRef.current) {
                setLoading(false);
            }
        }
    }, [accountKey]);

    const handleSelectTeamId = useCallback(async (nextTeamId: string) => {
        if (busyRef.current) return;
        if (beefConnectionCtx && nextTeamId !== rawActiveTeamId) {
            setNotice(null);
            busyRef.current = true;
            setBusyKey("switch-space");
            let switched = false;
            try {
                switched = await beefConnectionCtx.switchActiveSpace(nextTeamId);
            } finally {
                busyRef.current = false;
                if (mountedRef.current) {
                    setBusyKey(null);
                }
            }
            if (!mountedRef.current) return;
            if (!switched) {
                setNotice({ type: "error", text: "空间切换失败，请重新选择。" });
                return;
            }
        }
        selectedTeamIdRef.current = nextTeamId;
        setSelectedTeamId(nextTeamId);
        setCanvases([]);
        setDetail(null);
        setLoadError("");
        void refreshAll(nextTeamId);
    }, [beefConnectionCtx, rawActiveTeamId, refreshAll]);

    useEffect(() => {
        if (!open) return;
        const defaultTeamId = beefConnection?.activeTeamInvalidReason
            ? ""
            : (beefConnection?.activeTeamId?.trim() ?? "");
        selectedTeamIdRef.current = defaultTeamId;
        setSelectedTeamId(defaultTeamId);
        setDetail(null);
        void refreshAll(defaultTeamId);
        return () => {
            refreshAbortRef.current?.abort();
            refreshAbortRef.current = null;
        };
    }, [open, canvasId, refreshAll, beefConnection?.activeTeamId, beefConnection?.activeTeamInvalidReason]);

    const currentCanvas = useMemo(
        () => (canvasId ? canvases.find((item) => item.canvasId === canvasId) ?? null : null),
        [canvasId, canvases],
    );

    const spaceReady = Boolean(
        status
        && (!status.connected || !status.enabled || (status.team_id || "") === selectedTeamId),
    );
    const teamCloudSyncBlocked = resolveTeamCloudSyncBlockedKind(status);
    const syncReady = Boolean(spaceReady && status?.connected && status?.enabled && teamCloudSyncBlocked === null);

    const flushPendingLocalEdits = useCallback(async () => {
        await flushLocalWorkspace();
        await flushLocalCanvasBackendSaves();
    }, []);

    const syncLocalCanvasesView = useCallback(
        async (targetCanvasIds: string[]) => {
            await Promise.all([
                hydrateCanvasLibraryFolders().catch(() => {}),
                hydrateLocalCanvasProjectsFromBackend().catch(() => {}),
            ]);
            if (canvasId && targetCanvasIds.includes(canvasId)) {
                await refreshLocalCanvasProjectIfChanged(canvasId).catch(() => {});
                onCanvasUpdated?.(canvasId);
            }
        },
        [canvasId, onCanvasUpdated],
    );

    const syncLocalCanvasView = useCallback(
        async (targetCanvasId: string) => {
            await syncLocalCanvasesView([targetCanvasId]);
        },
        [syncLocalCanvasesView],
    );

    const handleCancelTransfer = useCallback(() => {
        opAbortRef.current?.abort();
    }, []);

    const refreshOrInvalidateIndicator = useCallback(async () => {
        if (mountedRef.current && openRef.current) {
            await refreshAll();
        } else {
            invalidateCloudSyncCanvasesCache();
        }
    }, [refreshAll]);

    const handlePush = async (targetId: string) => {
        if (busyRef.current) return;
        const teamId = selectedTeamIdRef.current || undefined;
        setNotice(null);
        busyRef.current = true;
        const controller = new AbortController();
        opAbortRef.current = controller;
        setBusyKey(`push:${targetId}`);
        try {
            await flushPendingLocalEdits();
            const res = await pushCloudSyncCanvas(targetId, {
                autoResolve: true,
                teamId,
                signal: controller.signal,
            });
            if (!mountedRef.current) return;
            if (res.conflictCount > 0) {
                message.warning(
                    `已自动合并并上传至云端 v${res.cloudRevision}，其中 ${res.conflictCount} 个冲突副本已折叠保留在画布上`,
                );
                await syncLocalCanvasView(targetId);
            } else if (res.merged) {
                message.success(`已合并云端改动并上传至 v${res.cloudRevision}`);
                await syncLocalCanvasView(targetId);
            } else {
                const mediaNote = res.uploadedBlobs > 0 ? `，上传 ${res.uploadedBlobs} 个素材` : "";
                const sessionNote = (res.syncedSessions ?? 0) > 0 ? `，同步 ${res.syncedSessions} 段助手会话` : "";
                message.success(`已上传到云端 v${res.cloudRevision}${mediaNote}${sessionNote}`);
            }
            if (res.sessionSyncWarning) {
                const warning = res.sessionSyncWarning;
                setNotice(prev => ({ type: "warning", text: [prev?.text, warning].filter(Boolean).join(" · ") }));
            }
            await refreshOrInvalidateIndicator();
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
                if (mountedRef.current) message.info("已取消本次同步");
                await refreshOrInvalidateIndicator();
                return;
            }
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "上传到云端失败，请重试");
            }
        } finally {
            if (opAbortRef.current === controller) opAbortRef.current = null;
            busyRef.current = false;
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const handlePull = async (targetId: string) => {
        if (busyRef.current) return;
        const teamId = selectedTeamIdRef.current || undefined;
        setNotice(null);
        busyRef.current = true;
        const controller = new AbortController();
        opAbortRef.current = controller;
        setBusyKey(`pull:${targetId}`);
        try {
            await flushPendingLocalEdits();
            const res = await pullCloudSyncCanvas(targetId, {
                teamId,
                signal: controller.signal,
            });
            await syncLocalCanvasView(targetId);
            if (!mountedRef.current) return;
            if (res.conflictCount > 0) {
                message.warning(
                    `已拉取云端 v${res.cloudRevision} 并自动合并，${res.conflictCount} 个本地冲突副本已折叠保留`,
                );
            } else {
                const mediaNote = res.downloadedBlobs > 0 ? `，同步 ${res.downloadedBlobs} 个素材` : "";
                const sessionNote = (res.syncedSessions ?? 0) > 0 ? `，恢复 ${res.syncedSessions} 段助手会话` : "";
                message.success(`已从云端拉取 v${res.cloudRevision}${mediaNote}${sessionNote}`);
            }
            if (res.sessionSyncWarning) {
                const warning = res.sessionSyncWarning;
                setNotice(prev => ({ type: "warning", text: [prev?.text, warning].filter(Boolean).join(" · ") }));
            }
            await refreshOrInvalidateIndicator();
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
                if (mountedRef.current) message.info("已取消本次同步");
                await refreshOrInvalidateIndicator();
                return;
            }
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "从云端拉取失败，请重试");
            }
        } finally {
            if (opAbortRef.current === controller) opAbortRef.current = null;
            busyRef.current = false;
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const handleRestore = async (targetId: string, rev: number) => {
        if (busyRef.current) return;
        const teamId = selectedTeamIdRef.current || undefined;
        setNotice(null);
        busyRef.current = true;
        setBusyKey(`restore:${targetId}:${rev}`);
        try {
            await flushPendingLocalEdits();
            const res = await restoreCloudSyncRevision(targetId, rev, teamId);
            await syncLocalCanvasView(targetId);
            if (!mountedRef.current) return;
            message.success(`已恢复历史版本 v${rev} 并同步至云端 v${res.cloudRevision}`);
            await refreshOrInvalidateIndicator();
        } catch (error) {
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "恢复云端版本失败，请重试");
            }
        } finally {
            busyRef.current = false;
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const handleDeleteCloud = async (targetId: string) => {
        if (busyRef.current) return;
        setNotice(null);
        busyRef.current = true;
        setBusyKey(`delete:${targetId}`);
        try {
            await deleteCloudSyncCanvas(targetId, selectedTeamIdRef.current || undefined);
            if (!mountedRef.current) return;
            setDetail(null);
            message.success("已移除云端副本（本地画布不受影响）");
            await refreshOrInvalidateIndicator();
        } catch (error) {
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "移除云端副本失败，请重试");
            }
        } finally {
            busyRef.current = false;
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const handlePurgeTrash = async () => {
        if (busyRef.current) return;
        setNotice(null);
        busyRef.current = true;
        setBusyKey("purge-trash");
        try {
            const res = await purgeCloudSyncTrash(undefined, selectedTeamIdRef.current || undefined);
            if (!mountedRef.current) return;
            setDetail(null);
            if (res.freed_bytes > 0) {
                message.success(
                    `已清理回收站（移除 ${res.purged_canvases} 个画布，释放 ${formatCloudSyncBytes(res.freed_bytes)}）`,
                );
            } else if (res.purged_canvases > 0) {
                message.success(`已清理回收站中的 ${res.purged_canvases} 个画布`);
            } else {
                message.success("回收站已清空");
            }
            await refreshOrInvalidateIndicator();
        } catch (error) {
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "清理回收站失败，请重试");
            }
        } finally {
            busyRef.current = false;
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const transferProject = async (group: CloudSyncProjectGroup, direction: "push" | "pull") => {
        const push = direction === "push";
        const targets = push ? group.pushableCanvasIds : group.pullableCanvasIds;
        if (!targets.length || busyRef.current || (push && !canWrite)) return;
        const action = push ? "上传" : "拉取";
        const teamId = selectedTeamIdRef.current || undefined;
        const controller = new AbortController();
        const { signal } = controller;
        setNotice(null);
        busyRef.current = true;
        opAbortRef.current = controller;
        setBusyKey(`${direction}-project:${group.folderId}`);
        try {
            await flushPendingLocalEdits();
            let succeeded = 0;
            let failed = 0;
            let firstError = "";
            let blobCount = 0;
            let conflictCount = 0;
            const updatedIds: string[] = [];
            const warnings = new Set<string>();
            for (const targetId of targets) {
                if (!mountedRef.current || signal.aborted) break;
                try {
                    const res = push
                        ? await pushCloudSyncCanvas(targetId, { autoResolve: true, teamId, signal })
                        : await pullCloudSyncCanvas(targetId, { teamId, signal });
                    succeeded++;
                    blobCount += ("uploadedBlobs" in res ? res.uploadedBlobs : res.downloadedBlobs) ?? 0;
                    conflictCount += res.conflictCount;
                    if (!push || res.merged || res.conflictCount > 0) updatedIds.push(targetId);
                    if (res.sessionSyncWarning) warnings.add(res.sessionSyncWarning);
                } catch (error) {
                    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
                        controller.abort();
                        break;
                    }
                    failed++;
                    if (!firstError) {
                        const title = group.canvases.find(item => item.canvasId === targetId)?.title;
                        const reason = error instanceof Error ? error.message : `${action}失败`;
                        firstError = title ? `「${title}」${reason}` : reason;
                    }
                }
            }

            if (updatedIds.length) await syncLocalCanvasesView(updatedIds);
            if (!mountedRef.current) return;
            if (conflictCount) warnings.add(`${conflictCount} 个冲突副本已折叠保留`);
            const summary = `项目「${group.folderName}」已${action} ${succeeded} 个画布`;
            if (failed && !succeeded) {
                message.error(`项目「${group.folderName}」${action}失败：${firstError}`);
            } else if (failed || warnings.size) {
                const parts = [summary, failed && `${failed} 个失败（${firstError}）`, ...warnings, signal.aborted && "已取消剩余同步"];
                message.warning(parts.filter(Boolean).join(" · "));
            } else if (signal.aborted) {
                message.info(succeeded ? `已取消剩余同步（已完成 ${succeeded} 个画布）` : "已取消本次同步");
            } else {
                message.success(summary + (blobCount ? `，${action} ${blobCount} 个素材` : ""));
            }
            await refreshOrInvalidateIndicator();
        } catch (error) {
            if (mountedRef.current) message.error(error instanceof Error ? error.message : `项目${action}失败，请重试`);
        } finally {
            if (opAbortRef.current === controller) opAbortRef.current = null;
            busyRef.current = false;
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const { projectGroups, ungrouped } = useMemo(() => {
        const grouped = groupCloudSyncCanvases(canvases);
        return {
            projectGroups: grouped.projectGroups,
            ungrouped: canvasId
                ? grouped.ungrouped.filter((item) => item.canvasId !== canvasId)
                : grouped.ungrouped,
        };
    }, [canvases, canvasId]);
    const hasListContent = projectGroups.length > 0 || ungrouped.length > 0;
    const canWrite = status?.can_write !== false;
    const renderRow = (item: CloudSyncCanvasItem | { canvasId: string; title: string; localExists: true; cloudExists: false }) => (
        <CloudSyncCanvasRow
            key={item.canvasId}
            item={item}
            isCurrent={item.canvasId === canvasId}
            canWrite={canWrite}
            busyKey={busyKey}
            activeRevisionCanvasId={activeRevisionCanvasId}
            confirmDeleteCanvasId={confirmDeleteCanvasId}
            onPushCanvas={handlePush}
            onPullCanvas={handlePull}
            onToggleRevisions={id => setDetail(activeRevisionCanvasId === id ? null : { kind: "history", id })}
            onRequestDeleteCanvas={id => setDetail({ kind: "delete", id })}
            onCancelDeleteCanvas={() => setDetail(null)}
            onConfirmDeleteCanvas={handleDeleteCloud}
        >
            {open && item.cloudExists && activeRevisionCanvasId === item.canvasId && (
                <CloudSyncRevisionsSection
                    target={item}
                    teamId={selectedTeamId}
                    canWrite={canWrite}
                    busyKey={busyKey}
                    onConfirmRestore={handleRestore}
                />
            )}
        </CloudSyncCanvasRow>
    );
    const canCancelTransfer = Boolean(
        busyKey
        && (busyKey.startsWith("push:")
            || busyKey.startsWith("pull:")
            || busyKey.startsWith("push-project:")
            || busyKey.startsWith("pull-project:")),
    );

    return (
        <AppModal
            open={open}
            onCancel={onClose}
            footer={null}
            width={680}
            scrollBody
            styles={{ close: { top: 16 } }}
            title={(
                <>
                    <div className="flex items-center justify-between gap-3 pr-9">
                        <span className="inline-flex items-center gap-2 text-base font-semibold leading-6" style={{ color: "var(--user-ink)" }}>
                            <Cloud className="size-4" aria-hidden="true" />
                            <span>云同步</span>
                        </span>
                        <Button
                            size="small"
                            type="text"
                            aria-label="刷新" title="刷新"
                            icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
                            loading={loading}
                            disabled={Boolean(busyKey)}
                            onClick={() => {
                                setNotice(null);
                                setPrefsRefreshKey((n) => n + 1);
                                void refreshAll();
                            }}
                        />
                    </div>
                    {notice && (
                        <Alert className="sync-notice" showIcon closable type={notice.type} title={notice.text}
                            onClose={() => setNotice(null)} />
                    )}
                </>
            )}
        >
            <div className="sync-panel" data-canvas-keyboard-scope>
                {activeTeamInvalidReason && rawActiveTeamId ? (
                    <Alert
                        type="warning"
                        showIcon
                        title={`${teamSpaceInvalidReasonLabel(activeTeamInvalidReason)}，当前已暂停团队共享池扣费`}
                        description={`请切回个人空间以恢复个人余额扣费与云同步（受影响团队：${beefConnection?.activeTeamName || rawActiveTeamId}）。`}
                        action={(
                            <Button
                                size="small"
                                type="primary"
                                loading={busyKey === "switch-space"}
                                disabled={Boolean(busyKey)}
                                onClick={() => void handleSelectTeamId("")}
                            >
                                切回个人空间
                            </Button>
                        )}
                    />
                ) : null}

                {loadError ? (
                    <Alert
                        type="error"
                        showIcon
                        title={loadError}
                        action={<Button size="small" onClick={() => void refreshAll()}>重试</Button>}
                    />
                ) : null}

                <CloudSyncQuotaCard
                    loading={loading}
                    spaceReady={spaceReady}
                    status={status}
                    selectedTeamId={selectedTeamId}
                    onSelectTeamId={(nextTeamId) => void handleSelectTeamId(nextTeamId)}
                    busyKey={busyKey}
                    confirmPurgeTrash={detail?.kind === "trash"}
                    onRequestPurgeTrash={() => setDetail({ kind: "trash" })}
                    onCancelPurgeTrash={() => setDetail(null)}
                    onConfirmPurgeTrash={() => void handlePurgeTrash()}
                    onOpenMembership={() => setMembershipModalOpen(true)}
                />

                <CloudSyncPreferencesStrip visible={syncReady} disabled={Boolean(busyKey)} refreshKey={prefsRefreshKey} onSuccess={message.success} />

                <CloudSyncProgress busy={canCancelTransfer} onCancel={handleCancelTransfer} />

                {syncReady && loading && canvases.length === 0 ? (
                    <CloudSyncListLoading />
                ) : syncReady && !loadError && (
                    <>
                        {canvasId && renderRow(currentCanvas ?? {
                            canvasId, title: canvasTitle || "当前画布", localExists: true, cloudExists: false,
                        })}
                        {(hasListContent || !canvasId) && (
                            <CloudSyncCanvasList
                                projectGroups={projectGroups}
                                ungrouped={ungrouped}
                                currentCanvasId={canvasId}
                                canWrite={canWrite}
                                busyKey={busyKey}
                                renderRow={renderRow}
                                onCollapse={rows => {
                                    if (detail && detail.kind !== "trash" && rows.some(row => row.canvasId === detail.id)) setDetail(null);
                                }}
                                onPushProject={group => void transferProject(group, "push")}
                                onPullProject={group => void transferProject(group, "pull")}
                            />
                        )}
                    </>
                )}
            </div>
            <CloudSyncMembershipModal
                open={membershipModalOpen}
                initialTeamId={selectedTeamId}
                onClose={() => setMembershipModalOpen(false)}
                onSettled={(targetTeamId) => {
                    message.success("云同步会员已生效，空间配额已同步更新");
                    if (targetTeamId !== undefined && targetTeamId !== selectedTeamIdRef.current) {
                        void handleSelectTeamId(targetTeamId);
                        return;
                    }
                    void refreshAll();
                }}
            />
        </AppModal>
    );
}
