import { Spin } from "@/components/ui/base/spin";
import { History, RotateCcw } from "lucide-react";

import { formatSyncTime, stateBadgeStyle } from "./CloudSyncCanvasList";
import { useEffect, useState } from "react";
import { listCloudSyncRevisions, type CloudSyncCanvasItem, type CloudSyncRevisionSummary } from "@/services/api/cloud-sync";
import { Button } from "@/components/ui/base/buttons";

// 用途：云同步弹窗内的云端历史版本面板（支持查看修订与一键恢复）。
// 消费 token 组：--user-surface / --user-border / --user-ink / --user-ink-muted / --status-warning。
// 接管对象：无外部组件库覆盖，仅使用 AntD Button/Spin 语义化呈现。

type CloudSyncRevisionsSectionProps = {
    target: CloudSyncCanvasItem;
    teamId: string;
    canWrite: boolean;
    busyKey: string | null;
    onConfirmRestore: (targetCanvasId: string, rev: number) => void;
};

export function CloudSyncRevisionsSection({
    target,
    teamId,
    canWrite,
    busyKey,
    onConfirmRestore,
}: CloudSyncRevisionsSectionProps) {
    const [revisions, setRevisions] = useState<CloudSyncRevisionSummary[]>([]);
    const [revisionsLoading, setRevisionsLoading] = useState(true);
    const [revisionsError, setRevisionsError] = useState("");
    const [confirmRestoreRev, setConfirmRestoreRev] = useState<number | null>(null);
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setRevisionsLoading(true);
        setRevisionsError("");
        setConfirmRestoreRev(null);
        void listCloudSyncRevisions(target.canvasId, 20, signal, teamId || undefined)
            .then(items => {
                if (!signal.aborted) setRevisions(items);
            })
            .catch(error => {
                if (!signal.aborted) setRevisionsError(error instanceof Error ? error.message : "读取云端历史版本失败");
            })
            .finally(() => {
                if (!signal.aborted) setRevisionsLoading(false);
            });
        return () => controller.abort();
    }, [target, teamId, retry]);

    return (
        <section className="sync-history" aria-label={`${target.title}的云端历史版本`}>
            <div className="mb-2 flex items-center gap-1.5 font-medium">
                <History size={15} aria-hidden="true" />
                云端历史版本
            </div>
            {revisionsError ? (
                <p className="text-xs" role="alert" style={{ color: "var(--status-warning)" }}>
                    {revisionsError} <Button variant="text" size="sm" onClick={() => setRetry(n => n + 1)}>重试</Button>
                </p>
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
                        const restoring = busyKey === `restore:${target.canvasId}:${rev.cloud_revision}`;
                        const isLatest = Boolean(
                            target?.cloudExists &&
                            rev.cloud_revision === target.cloudRevision,
                        );
                        return (
                            <div key={rev.cloud_revision} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                                <div className="min-w-0 flex-[1_1_160px]">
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
                                    {isLatest ? (
                                        <span
                                            className="inline-flex items-center rounded px-2 py-0.5 text-xs font-medium"
                                            style={stateBadgeStyle("neutral")}
                                        >
                                            当前版本
                                        </span>
                                    ) : confirming ? (
                                        <>
                                            <Button
                                                size="sm"
                                                variant="primary"
                                                loading={restoring}
                                                disabled={!canWrite || (Boolean(busyKey) && !restoring)}
                                                onClick={() => onConfirmRestore(target.canvasId, rev.cloud_revision)}
                                            >
                                                确认恢复
                                            </Button>
                                            <Button
                                                size="sm"
                                                autoFocus
                                                disabled={restoring}
                                                onClick={event => {
                                                    const actions = event.currentTarget.parentElement;
                                                    setConfirmRestoreRev(null);
                                                    requestAnimationFrame(() => actions?.querySelector("button")?.focus());
                                                }}
                                            >
                                                取消
                                            </Button>
                                        </>
                                    ) : (
                                        <Button
                                            size="sm"
                                            icon={<RotateCcw className="size-3.5" aria-hidden="true" />}
                                            disabled={!canWrite || Boolean(busyKey)}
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
    );
}
