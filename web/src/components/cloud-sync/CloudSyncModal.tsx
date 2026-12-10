import { Alert, App, Button, Spin } from "antd";
import {
    AlertTriangle,
    CheckCircle2,
    Cloud,
    CloudDownload,
    CloudUpload,
    History,
    RefreshCw,
    RotateCcw,
    Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
export { useCloudSyncAvailable } from "./use-cloud-sync-available";
import {
    cloudSyncStateMeta,
    deleteCloudSyncCanvas,
    formatCloudSyncBytes,
    getCloudSyncStatus,
    listCloudSyncCanvases,
    listCloudSyncRevisions,
    pullCloudSyncCanvas,
    pushCloudSyncCanvas,
    restoreCloudSyncRevision,
    type CloudSyncCanvasItem,
    type CloudSyncRevisionSummary,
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

function formatSyncTime(raw?: string): string {
    if (!raw) return "—";
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return raw;
    return parsed.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function stateBadgeStyle(tone: "success" | "info" | "warning" | "neutral"): CSSProperties {
    switch (tone) {
        case "success":
            return { color: "var(--status-success)", background: "var(--user-surface-muted)" };
        case "warning":
            return { color: "var(--status-warning)", background: "var(--user-surface-muted)" };
        case "info":
            return {
                color: "var(--user-ink)",
                background: "var(--user-surface-muted)",
                border: "1px solid var(--user-border)",
            };
        default:
            return { color: "var(--user-ink-muted)", background: "var(--user-surface-muted)" };
    }
}

export function CloudSyncModal({
    open,
    canvasId,
    canvasTitle,
    onClose,
    onCanvasUpdated,
}: CloudSyncModalProps) {
    const { message } = App.useApp();
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [status, setStatus] = useState<CloudSyncStatus | null>(null);
    const [canvases, setCanvases] = useState<CloudSyncCanvasItem[]>([]);
    const [busyKey, setBusyKey] = useState<string | null>(null);

    const [activeRevisionCanvasId, setActiveRevisionCanvasId] = useState<string | null>(canvasId ?? null);
    const [revisions, setRevisions] = useState<CloudSyncRevisionSummary[]>([]);
    const [revisionsLoading, setRevisionsLoading] = useState(false);
    const [revisionsError, setRevisionsError] = useState("");
    const [confirmRestoreRev, setConfirmRestoreRev] = useState<number | null>(null);
    const [confirmDeleteCanvasId, setConfirmDeleteCanvasId] = useState<string | null>(null);

    const mountedRef = useRef(true);
    const openRef = useRef(open);
    const loadSeqRef = useRef(0);
    const revisionSeqRef = useRef(0);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        openRef.current = open;
    }, [open]);

    const refreshAll = useCallback(async (signal?: AbortSignal) => {
        const seq = ++loadSeqRef.current;
        setLoading(true);
        setLoadError("");
        try {
            const st = await getCloudSyncStatus(signal);
            if (!mountedRef.current || !openRef.current || seq !== loadSeqRef.current) return;
            setStatus(st);
            if (!st.connected || !st.enabled) {
                setCanvases([]);
                return;
            }
            const list = await listCloudSyncCanvases(signal);
            if (!mountedRef.current || !openRef.current || seq !== loadSeqRef.current) return;
            setCanvases(list);
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") return;
            if (!mountedRef.current || !openRef.current || seq !== loadSeqRef.current) return;
            setLoadError(error instanceof Error ? error.message : "读取云同步状态失败，请重试");
        } finally {
            if (mountedRef.current && seq === loadSeqRef.current) {
                setLoading(false);
            }
        }
    }, []);

    const loadRevisions = useCallback(async (targetId: string, signal?: AbortSignal) => {
        const seq = ++revisionSeqRef.current;
        setRevisionsLoading(true);
        setRevisionsError("");
        setConfirmRestoreRev(null);
        try {
            const items = await listCloudSyncRevisions(targetId, 20, signal);
            if (!mountedRef.current || !openRef.current || seq !== revisionSeqRef.current) return;
            setRevisions(items);
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") return;
            if (!mountedRef.current || !openRef.current || seq !== revisionSeqRef.current) return;
            setRevisions([]);
            setRevisionsError(error instanceof Error ? error.message : "读取云端历史版本失败");
        } finally {
            if (mountedRef.current && seq === revisionSeqRef.current) {
                setRevisionsLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        setActiveRevisionCanvasId(canvasId ?? null);
        setConfirmRestoreRev(null);
        setConfirmDeleteCanvasId(null);
        setRevisions([]);
        setRevisionsError("");
        void refreshAll(controller.signal);
        return () => controller.abort();
    }, [open, canvasId, refreshAll]);

    const currentCanvas = useMemo(
        () => (canvasId ? canvases.find((item) => item.canvasId === canvasId) ?? null : null),
        [canvasId, canvases],
    );

    const syncReady = Boolean(status?.connected && status?.enabled);

    useEffect(() => {
        if (!open || !syncReady || !activeRevisionCanvasId) {
            setRevisions([]);
            setRevisionsError("");
            return;
        }
        const matched = canvases.find((item) => item.canvasId === activeRevisionCanvasId);
        if (!matched?.cloudExists) {
            setRevisions([]);
            setRevisionsError("");
            return;
        }
        const controller = new AbortController();
        void loadRevisions(activeRevisionCanvasId, controller.signal);
        return () => controller.abort();
    }, [open, syncReady, activeRevisionCanvasId, canvases, loadRevisions]);

    const flushPendingLocalEdits = useCallback(async () => {
        await flushLocalWorkspace();
        await flushLocalCanvasBackendSaves();
    }, []);

    const syncLocalCanvasView = useCallback(
        async (targetCanvasId: string) => {
            await hydrateLocalCanvasProjectsFromBackend().catch(() => {});
            await refreshLocalCanvasProjectIfChanged(targetCanvasId).catch(() => {});
            onCanvasUpdated?.(targetCanvasId);
        },
        [onCanvasUpdated],
    );

    const handlePush = async (targetId: string) => {
        setBusyKey(`push:${targetId}`);
        try {
            await flushPendingLocalEdits();
            const res = await pushCloudSyncCanvas(targetId, { autoResolve: true });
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
                message.success(`已上传到云端 v${res.cloudRevision}${mediaNote}`);
            }
            if (!openRef.current) return;
            await refreshAll();
            if (activeRevisionCanvasId === targetId) {
                await loadRevisions(targetId);
            }
        } catch (error) {
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "上传到云端失败，请重试");
            }
        } finally {
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const handlePull = async (targetId: string) => {
        setBusyKey(`pull:${targetId}`);
        try {
            await flushPendingLocalEdits();
            const res = await pullCloudSyncCanvas(targetId);
            await syncLocalCanvasView(targetId);
            if (!mountedRef.current) return;
            if (res.conflictCount > 0) {
                message.warning(
                    `已拉取云端 v${res.cloudRevision} 并自动合并，${res.conflictCount} 个本地冲突副本已折叠保留`,
                );
            } else {
                const mediaNote = res.downloadedBlobs > 0 ? `，同步 ${res.downloadedBlobs} 个素材` : "";
                message.success(`已从云端拉取 v${res.cloudRevision}${mediaNote}`);
            }
            if (openRef.current) await refreshAll();
        } catch (error) {
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "从云端拉取失败，请重试");
            }
        } finally {
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const handleRestore = async (targetId: string, rev: number) => {
        setBusyKey(`restore:${targetId}:${rev}`);
        try {
            await flushPendingLocalEdits();
            const res = await restoreCloudSyncRevision(targetId, rev);
            await syncLocalCanvasView(targetId);
            if (!mountedRef.current) return;
            setConfirmRestoreRev(null);
            message.success(`已恢复历史版本 v${rev} 并同步至云端 v${res.cloudRevision}`);
            if (openRef.current) {
                await refreshAll();
                if (activeRevisionCanvasId === targetId) {
                    await loadRevisions(targetId);
                }
            }
        } catch (error) {
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "恢复云端版本失败，请重试");
            }
        } finally {
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const handleDeleteCloud = async (targetId: string) => {
        setBusyKey(`delete:${targetId}`);
        try {
            await deleteCloudSyncCanvas(targetId);
            if (!mountedRef.current) return;
            setConfirmDeleteCanvasId(null);
            message.success("已移除云端副本（本地画布不受影响）");
            if (openRef.current) await refreshAll();
        } catch (error) {
            if (mountedRef.current) {
                message.error(error instanceof Error ? error.message : "移除云端副本失败，请重试");
            }
        } finally {
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const quotaBytes = status?.quota_bytes ?? 0;
    const usedBytes = status?.used_bytes ?? 0;
    const usagePercent = quotaBytes > 0 ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100)) : 0;
    const activeRevisionTarget = useMemo(
        () => (activeRevisionCanvasId ? canvases.find((c) => c.canvasId === activeRevisionCanvasId) ?? null : null),
        [activeRevisionCanvasId, canvases],
    );
    const otherCanvases = useMemo(
        () => (canvasId ? canvases.filter((item) => item.canvasId !== canvasId) : canvases),
        [canvasId, canvases],
    );
    const currentConfirmingDelete = Boolean(canvasId && confirmDeleteCanvasId === canvasId);
    const currentDeleting = Boolean(canvasId && busyKey === `delete:${canvasId}`);

    return (
        <AppModal
            open={open}
            onCancel={onClose}
            footer={null}
            width={680}
            scrollBody
            title={(
                <div className="flex items-center justify-between gap-3 pr-6">
                    <span className="inline-flex items-center gap-2 text-base font-semibold" style={{ color: "var(--user-ink)" }}>
                        <Cloud className="size-4" aria-hidden="true" />
                        <span>云同步</span>
                    </span>
                    <Button
                        size="small"
                        type="text"
                        icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
                        loading={loading}
                        onClick={() => void refreshAll()}
                    >
                        刷新
                    </Button>
                </div>
            )}
        >
            <div className="flex flex-col gap-4 py-1" data-canvas-keyboard-scope>
                {loadError ? (
                    <Alert
                        type="error"
                        showIcon
                        title={loadError}
                        action={<Button size="small" onClick={() => void refreshAll()}>重试</Button>}
                    />
                ) : null}

                {/* Account & quota summary */}
                <section
                    className="rounded-lg border p-3.5"
                    style={{
                        background: "var(--user-surface-muted)",
                        borderColor: "var(--user-border)",
                    }}
                >
                    {loading && !status ? (
                        <div className="flex items-center gap-2 text-sm" style={{ color: "var(--user-ink-muted)" }}>
                            <Spin size="small" />
                            <span>正在获取云同步状态…</span>
                        </div>
                    ) : status && !status.connected ? (
                        <div className="flex items-start gap-2.5">
                            <AlertTriangle className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-warning)" }} aria-hidden="true" />
                            <div className="min-w-0 flex-1 text-sm">
                                <div className="font-medium" style={{ color: "var(--user-ink)" }}>尚未连接 BeefTV 账号</div>
                                <p className="mt-0.5 text-xs" style={{ color: "var(--user-ink-muted)" }}>
                                    请先在「设置」中登录并连接 BeefTV 账号，之后即可跨设备同步画布与原始素材。
                                </p>
                            </div>
                        </div>
                    ) : status && !status.enabled ? (
                        <div className="flex items-start gap-2.5">
                            <AlertTriangle className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-warning)" }} aria-hidden="true" />
                            <div className="min-w-0 flex-1 text-sm">
                                <div className="font-medium" style={{ color: "var(--user-ink)" }}>云同步暂未对当前账号开放</div>
                                <p className="mt-0.5 text-xs" style={{ color: "var(--user-ink-muted)" }}>
                                    画布云同步当前正在内测阶段，你的创作数据照常安全保存在本机。
                                </p>
                            </div>
                        </div>
                    ) : status ? (
                        <div className="flex flex-col gap-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs" style={{ color: "var(--user-ink-muted)" }}>
                                <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "var(--user-ink)" }}>
                                    <CheckCircle2 className="size-3.5" style={{ color: "var(--status-success)" }} aria-hidden="true" />
                                    <span>{status.username || "已连接账号"}</span>
                                    {status.device_name ? <span style={{ color: "var(--user-ink-muted)" }}>· {status.device_name}</span> : null}
                                </span>
                                <span className="tabular-nums">
                                    {quotaBytes > 0
                                        ? `已用 ${formatCloudSyncBytes(usedBytes)} / ${formatCloudSyncBytes(quotaBytes)}（云端 ${status.canvas_count} 个画布）`
                                        : `已用 ${formatCloudSyncBytes(usedBytes)}（云端 ${status.canvas_count} 个画布）`}
                                </span>
                            </div>
                            {quotaBytes > 0 ? (
                                <div
                                    className="h-1.5 w-full overflow-hidden rounded-full"
                                    style={{ background: "var(--user-border)" }}
                                    role="progressbar"
                                    aria-valuenow={usagePercent}
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-label="云端存储已用比例"
                                >
                                    <div
                                        className="h-full rounded-full transition-opacity"
                                        style={{
                                            width: `${usagePercent}%`,
                                            background: "var(--user-action-bg, var(--user-ink))",
                                        }}
                                    />
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                </section>

                {/* Focused current canvas controls */}
                {canvasId && syncReady ? (
                    <section
                        className="rounded-lg border p-3.5"
                        style={{
                            background: "var(--user-surface)",
                            borderColor: "var(--user-border)",
                        }}
                    >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="truncate text-sm font-medium" style={{ color: "var(--user-ink)" }}>
                                        {currentCanvas?.title || canvasTitle || "当前画布"}
                                    </span>
                                    {currentCanvas ? (() => {
                                        const badge = cloudSyncStateMeta(currentCanvas.syncState);
                                        return (
                                            <span
                                                className="inline-flex items-center rounded px-2 py-0.5 text-xs font-medium"
                                                style={stateBadgeStyle(badge.tone)}
                                            >
                                                {badge.label}
                                            </span>
                                        );
                                    })() : null}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums" style={{ color: "var(--user-ink-muted)" }}>
                                    {currentCanvas?.localRevision ? <span>本地 v{currentCanvas.localRevision}</span> : null}
                                    <span>云端 {currentCanvas?.cloudExists ? `v${currentCanvas.cloudRevision}` : "未上传"}</span>
                                    {currentCanvas?.lastSyncedAt ? <span>上次同步 {formatSyncTime(currentCanvas.lastSyncedAt)}</span> : null}
                                    {currentCanvas?.lastDeviceName ? <span>最近设备 {currentCanvas.lastDeviceName}</span> : null}
                                </div>
                                {currentCanvas?.lastError ? (
                                    <p className="mt-1.5 text-xs" role="alert" style={{ color: "var(--status-warning)" }}>
                                        上次同步异常：{currentCanvas.lastError}
                                    </p>
                                ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    type="primary"
                                    size="small"
                                    icon={<CloudUpload className="size-3.5" aria-hidden="true" />}
                                    disabled={Boolean(busyKey)}
                                    loading={busyKey === `push:${canvasId}`}
                                    onClick={() => void handlePush(canvasId)}
                                >
                                    上传到云端
                                </Button>
                                <Button
                                    size="small"
                                    icon={<CloudDownload className="size-3.5" aria-hidden="true" />}
                                    disabled={!currentCanvas?.cloudExists || Boolean(busyKey)}
                                    loading={busyKey === `pull:${canvasId}`}
                                    onClick={() => void handlePull(canvasId)}
                                >
                                    从云端拉取
                                </Button>
                                {currentCanvas?.cloudExists ? (
                                    currentConfirmingDelete ? (
                                        <>
                                            <Button
                                                size="small"
                                                danger
                                                loading={currentDeleting}
                                                disabled={Boolean(busyKey) && !currentDeleting}
                                                onClick={() => void handleDeleteCloud(canvasId)}
                                            >
                                                确认移除云端
                                            </Button>
                                            <Button size="small" disabled={currentDeleting} onClick={() => setConfirmDeleteCanvasId(null)}>
                                                取消
                                            </Button>
                                        </>
                                    ) : (
                                        <Button
                                            size="small"
                                            type="text"
                                            icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                                            aria-label="移除当前画布的云端副本"
                                            disabled={Boolean(busyKey)}
                                            onClick={() => setConfirmDeleteCanvasId(canvasId)}
                                        />
                                    )
                                ) : null}
                            </div>
                        </div>
                    </section>
                ) : null}

                {/* Cloud revision history panel */}
                {syncReady && activeRevisionCanvasId && activeRevisionTarget?.cloudExists ? (
                    <section
                        className="rounded-lg border p-3.5"
                        style={{
                            background: "var(--user-surface)",
                            borderColor: "var(--user-border)",
                        }}
                    >
                        <div className="mb-2.5 flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-medium" style={{ color: "var(--user-ink)" }}>
                                <History className="size-4" aria-hidden="true" />
                                <span>云端历史版本{!canvasId ? ` · ${activeRevisionTarget.title}` : ""}</span>
                            </span>
                            {!canvasId ? (
                                <Button size="small" type="text" onClick={() => setActiveRevisionCanvasId(null)}>
                                    收起
                                </Button>
                            ) : null}
                        </div>

                        {revisionsError ? (
                            <p className="text-xs" role="alert" style={{ color: "var(--status-warning)" }}>{revisionsError}</p>
                        ) : revisionsLoading ? (
                            <div className="flex items-center gap-2 py-2 text-xs" style={{ color: "var(--user-ink-muted)" }}>
                                <Spin size="small" />
                                <span>正在加载历史版本…</span>
                            </div>
                        ) : revisions.length === 0 ? (
                            <p className="py-2 text-xs" style={{ color: "var(--user-ink-muted)" }}>暂无历史版本记录。</p>
                        ) : (
                            <div className="flex flex-col divide-y" style={{ borderColor: "var(--user-border)" }}>
                                {revisions.map((rev) => {
                                    const confirming = confirmRestoreRev === rev.cloud_revision;
                                    const restoring = busyKey === `restore:${activeRevisionCanvasId}:${rev.cloud_revision}`;
                                    return (
                                        <div key={rev.cloud_revision} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                                    <span className="font-medium tabular-nums" style={{ color: "var(--user-ink)" }}>
                                                        v{rev.cloud_revision}
                                                    </span>
                                                    <span style={{ color: "var(--user-ink-muted)" }}>
                                                        {rev.actor_name || "当前账号"}{rev.device_name ? ` · ${rev.device_name}` : ""}
                                                    </span>
                                                    <span className="tabular-nums" style={{ color: "var(--user-ink-muted)" }}>
                                                        {formatSyncTime(rev.created_at)}
                                                    </span>
                                                </div>
                                                {rev.summary ? (
                                                    <p className="mt-0.5 truncate text-xs" style={{ color: "var(--user-ink-muted)" }} title={rev.summary}>
                                                        {rev.summary}
                                                    </p>
                                                ) : null}
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                {confirming ? (
                                                    <>
                                                        <Button
                                                            size="small"
                                                            type="primary"
                                                            loading={restoring}
                                                            disabled={Boolean(busyKey) && !restoring}
                                                            onClick={() => void handleRestore(activeRevisionCanvasId, rev.cloud_revision)}
                                                        >
                                                            确认恢复
                                                        </Button>
                                                        <Button
                                                            size="small"
                                                            disabled={restoring}
                                                            onClick={() => setConfirmRestoreRev(null)}
                                                        >
                                                            取消
                                                        </Button>
                                                    </>
                                                ) : (
                                                    <Button
                                                        size="small"
                                                        icon={<RotateCcw className="size-3.5" aria-hidden="true" />}
                                                        disabled={Boolean(busyKey)}
                                                        onClick={() => setConfirmRestoreRev(rev.cloud_revision)}
                                                    >
                                                        恢复此版本
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                ) : null}

                {/* All / other canvases list */}
                {syncReady && (otherCanvases.length > 0 || !canvasId) ? (
                    <section className="flex flex-col gap-2">
                        <div className="text-xs font-medium" style={{ color: "var(--user-ink-muted)" }}>
                            {canvasId ? `其他画布（${otherCanvases.length}）` : `全部画布（${otherCanvases.length}）`}
                        </div>
                        {otherCanvases.length === 0 ? (
                            <p className="rounded-lg border p-4 text-center text-xs" style={{ borderColor: "var(--user-border)", color: "var(--user-ink-muted)" }}>
                                暂无画布可同步。
                            </p>
                        ) : (
                            <div
                                className="flex flex-col divide-y rounded-lg border"
                                style={{
                                    background: "var(--user-surface)",
                                    borderColor: "var(--user-border)",
                                }}
                            >
                                {otherCanvases.map((item) => {
                                    const badge = cloudSyncStateMeta(item.syncState);
                                    const deleting = busyKey === `delete:${item.canvasId}`;
                                    const confirmingDelete = confirmDeleteCanvasId === item.canvasId;
                                    return (
                                        <div key={item.canvasId} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="truncate text-sm font-medium" style={{ color: "var(--user-ink)" }} title={item.title}>
                                                        {item.title || "未命名项目"}
                                                    </span>
                                                    <span
                                                        className="inline-flex items-center rounded px-2 py-0.5 text-xs font-medium"
                                                        style={stateBadgeStyle(badge.tone)}
                                                    >
                                                        {badge.label}
                                                    </span>
                                                </div>
                                                <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs tabular-nums" style={{ color: "var(--user-ink-muted)" }}>
                                                    {item.localExists && item.localRevision > 0 ? <span>本地 v{item.localRevision}</span> : null}
                                                    {item.cloudExists ? <span>云端 v{item.cloudRevision}</span> : null}
                                                    {item.lastDeviceName ? <span>{item.lastDeviceName}</span> : null}
                                                    {item.cloudUpdatedAt ? <span>{formatSyncTime(item.cloudUpdatedAt)}</span> : null}
                                                </div>
                                                {item.lastError ? (
                                                    <p className="mt-1 text-xs" role="alert" style={{ color: "var(--status-warning)" }}>
                                                        同步异常：{item.lastError}
                                                    </p>
                                                ) : null}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                {item.localExists ? (
                                                    <Button
                                                        size="small"
                                                        icon={<CloudUpload className="size-3.5" aria-hidden="true" />}
                                                        disabled={Boolean(busyKey)}
                                                        loading={busyKey === `push:${item.canvasId}`}
                                                        onClick={() => void handlePush(item.canvasId)}
                                                    >
                                                        上传
                                                    </Button>
                                                ) : null}
                                                {item.cloudExists ? (
                                                    <Button
                                                        size="small"
                                                        icon={<CloudDownload className="size-3.5" aria-hidden="true" />}
                                                        disabled={Boolean(busyKey)}
                                                        loading={busyKey === `pull:${item.canvasId}`}
                                                        onClick={() => void handlePull(item.canvasId)}
                                                    >
                                                        拉取
                                                    </Button>
                                                ) : null}
                                                {item.cloudExists ? (
                                                    <Button
                                                        size="small"
                                                        type={activeRevisionCanvasId === item.canvasId ? "primary" : "default"}
                                                        icon={<History className="size-3.5" aria-hidden="true" />}
                                                        disabled={Boolean(busyKey)}
                                                        onClick={() =>
                                                            setActiveRevisionCanvasId((prev) => (prev === item.canvasId ? null : item.canvasId))
                                                        }
                                                    >
                                                        历史
                                                    </Button>
                                                ) : null}
                                                {item.cloudExists ? (
                                                    confirmingDelete ? (
                                                        <>
                                                            <Button
                                                                size="small"
                                                                danger
                                                                loading={deleting}
                                                                disabled={Boolean(busyKey) && !deleting}
                                                                onClick={() => void handleDeleteCloud(item.canvasId)}
                                                            >
                                                                确认移除云端
                                                            </Button>
                                                            <Button size="small" disabled={deleting} onClick={() => setConfirmDeleteCanvasId(null)}>
                                                                取消
                                                            </Button>
                                                        </>
                                                    ) : (
                                                        <Button
                                                            size="small"
                                                            type="text"
                                                            icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                                                            aria-label={`移除 ${item.title || "画布"} 的云端副本`}
                                                            disabled={Boolean(busyKey)}
                                                            onClick={() => setConfirmDeleteCanvasId(item.canvasId)}
                                                        />
                                                    )
                                                ) : null}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                ) : null}
            </div>
        </AppModal>
    );
}
