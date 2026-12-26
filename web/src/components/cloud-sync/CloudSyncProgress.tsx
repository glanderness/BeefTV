import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { formatCloudSyncBytes, getCloudSyncProgress, type CloudSyncProgress as Progress } from "@/services/api/cloud-sync";
import { Button } from "@/components/ui/base/buttons";

const POLL_MS = 600;

function progressRatio(p: Progress): number {
    if (p.totalBytes > 0) return Math.min(1, p.completedBytes / p.totalBytes);
    if (p.totalBlobs > 0) return Math.min(1, p.completedBlobs / p.totalBlobs);
    return 0;
}

export function describeCloudSyncProgress(p: Progress, compact = false): string {
    const verb = p.direction === "pull" ? "正在拉取素材" : "正在上传素材";
    const blobs = `${Math.min(p.completedBlobs, p.totalBlobs)} / ${p.totalBlobs}`;
    const bytes = `${formatCloudSyncBytes(Math.min(p.completedBytes, p.totalBytes))} / ${formatCloudSyncBytes(p.totalBytes)}`;
    const pct = Math.min(100, Math.floor(progressRatio(p) * 100));
    if (compact) return `${verb} · ${pct}%`;
    return `${verb} ${blobs} · ${bytes} (${pct}%)`;
}

/** 推送或拉取进行时显示素材传输进度；没有素材要传时不显示。 */
export function CloudSyncProgress({ busy, onCancel }: { busy: boolean; onCancel?: () => void }) {
    const [progress, setProgress] = useState<Progress | null>(null);

    useEffect(() => {
        if (!busy) {
            setProgress(null);
            return;
        }
        let timer: number | undefined;
        const controller = new AbortController();
        const tick = async () => {
            try {
                const next = await getCloudSyncProgress(controller.signal);
                if (!controller.signal.aborted) setProgress(next);
            } catch {
                /* 进度只是辅助信息，读取失败时静默等待下一次 */
            }
            if (!controller.signal.aborted) timer = window.setTimeout(tick, POLL_MS);
        };
        void tick();
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [busy]);

    if (!busy || !progress?.active || progress.totalBlobs <= 0) return null;
    const ratio = progressRatio(progress);
    const description = describeCloudSyncProgress(progress);
    return (
        <div
            role="status"
            data-testid="cloud-sync-progress"
            className="flex flex-col gap-1.5 rounded-lg border px-3.5 py-2.5"
            style={{ borderColor: "var(--user-border)", background: "var(--user-surface-muted)" }}
        >
            <div className="flex items-center justify-between gap-2 text-xs tabular-nums" style={{ color: "var(--user-ink)" }}>
                <div className="flex min-w-0 items-center gap-2">
                    <Loader2 className="size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                    <span className="sync-progress-full">{description}</span>
                    <span className="sync-progress-short" title={description}>{describeCloudSyncProgress(progress, true)}</span>
                </div>
                {onCancel ? (
                    <Button size="sm" variant="text" onClick={onCancel}>
                        取消
                    </Button>
                ) : null}
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full" style={{ background: "var(--user-border)" }}>
                <div
                    className="h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
                    style={{ width: `${ratio * 100}%`, background: "var(--user-ink)" }}
                />
            </div>
        </div>
    );
}

/** 画布列表首次加载中，避免先闪出「暂无画布可同步」。 */
export function CloudSyncListLoading() {
    return (
        <div className="flex items-center gap-2 rounded-lg border p-4 text-xs" style={{ borderColor: "var(--user-border)", color: "var(--user-ink-muted)" }} role="status">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            <span>正在读取画布列表…</span>
        </div>
    );
}
