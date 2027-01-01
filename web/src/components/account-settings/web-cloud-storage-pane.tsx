import { Skeleton } from "@/components/ui/base/skeleton";
import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { useI18n } from "@/i18n";
import { officialMembershipUrl } from "@/lib/official-site-urls";
import { getWebCloudSpaceStatus, purgeWebCloudTrash, type WebCloudSpaceStatus } from "@/services/api/web-edition";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

function formatStorageSize(bytes?: number): string {
    const value = Number(bytes || 0);
    if (!Number.isFinite(value) || value <= 0) return "0 MB";
    if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
    if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(value / 1024))} KB`;
}

function usageRatio(used?: number, limit?: number): number {
    const u = Number(used || 0);
    const l = Number(limit || 0);
    if (!Number.isFinite(u) || !Number.isFinite(l) || l <= 0) return 0;
    return Math.max(0, Math.min(100, (u / l) * 100));
}

function formatRetention(hours: number | undefined, isEn: boolean): string {
    const h = Number(hours || 0);
    if (!Number.isFinite(h) || h <= 0) return "";
    if (h >= 24 && h % 24 === 0) {
        const days = h / 24;
        return isEn ? `${days} day${days === 1 ? "" : "s"}` : `${days} 天`;
    }
    return isEn ? `${h} hour${h === 1 ? "" : "s"}` : `${h} 小时`;
}

export function WebCloudStoragePane() {
    const { l, isEn } = useI18n();
    const { message } = useFeedback();
    const { connection } = useBeefTVConnection();
    const [status, setStatus] = useState<WebCloudSpaceStatus | null>(null);
    const [loading, setLoading] = useState(true);
    const [confirmingPurge, setConfirmingPurge] = useState(false);
    const [purging, setPurging] = useState(false);

    const loadStatus = useCallback(async (signal?: AbortSignal) => {
        setLoading(true);
        try {
            const res = await getWebCloudSpaceStatus(signal);
            if (!signal?.aborted) {
                setStatus(res.status);
                if (Number(res.status?.trash_canvas_count || 0) <= 0) {
                    setConfirmingPurge(false);
                }
            }
        } catch {
            if (!signal?.aborted) {
                setStatus(null);
            }
        } finally {
            if (!signal?.aborted) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void loadStatus(controller.signal);
        return () => controller.abort();
    }, [loadStatus]);

    const storagePct = usageRatio(status?.used_bytes, status?.quota_bytes);
    const downloadPct = usageRatio(status?.monthly_download_used_bytes, status?.monthly_download_limit_bytes);
    const trashCount = Number(status?.trash_canvas_count || 0);
    const canPurgeTrash = status?.can_purge_trash !== false;
    const retentionText = formatRetention(status?.trash_retention_hours, isEn);

    const handlePurgeTrash = async () => {
        if (purging || trashCount <= 0 || !canPurgeTrash) return;
        setPurging(true);
        try {
            const { result } = await purgeWebCloudTrash();
            setConfirmingPurge(false);
            const freedText = formatStorageSize(result.freed_bytes);
            message.success(
                isEn
                    ? `Trash emptied (${result.purged_canvases} canvas${result.purged_canvases === 1 ? "" : "es"}, ${freedText} freed)`
                    : `已清空回收站（清理 ${result.purged_canvases} 个画布，释放 ${freedText}）`,
            );
            await loadStatus();
        } catch (error) {
            message.error(error instanceof Error ? error.message : l("清空回收站失败，请重试", "Failed to empty trash. Please try again."));
        } finally {
            setPurging(false);
        }
    };

    return (
        <div className="settings-stack">
            <section className="web-storage-quota-card" aria-label={l("云空间存储与下载配额", "Cloud storage and download quota")}>
                <div className="web-storage-quota-head">
                    <div>
                        <h3>{status?.team_id ? l("团队共享云空间", "Team Cloud Space") : l("个人云空间", "Personal Cloud Space")}</h3>
                    </div>
                    <Button
                        size="sm"
                        onClick={() => window.open(officialMembershipUrl(connection?.walletUrl), "_blank", "noopener,noreferrer")}
                    >
                        {l("升级云空间", "Upgrade Storage")}
                    </Button>
                </div>

                {loading ? (
                    <Skeleton active paragraph={{ rows: 2 }} title={false} />
                ) : status?.connected ? (
                    <div className="web-storage-meters">
                        <div className="web-storage-meter">
                            <div className="web-storage-meter-row">
                                <span>{l("已用云端存储", "Cloud Storage Used")}</span>
                                <strong className="tabular-nums">
                                    {formatStorageSize(status.used_bytes)} / {formatStorageSize(status.quota_bytes)}
                                </strong>
                            </div>
                            <div className="account-quota-bar" role="progressbar" aria-label={l("已用云端存储", "Cloud Storage Used")} aria-valuenow={Math.round(storagePct)} aria-valuemin={0} aria-valuemax={100}>
                                <span style={{ width: `${storagePct}%` }} />
                            </div>
                        </div>

                        <div className="web-storage-meter">
                            <div className="web-storage-meter-row">
                                <span>{l("本月云端下行流量", "Monthly Download Traffic")}</span>
                                <strong className="tabular-nums">
                                    {formatStorageSize(status.monthly_download_used_bytes)} / {formatStorageSize(status.monthly_download_limit_bytes)}
                                </strong>
                            </div>
                            <div className="account-quota-bar" role="progressbar" aria-label={l("本月云端下行流量", "Monthly Download Traffic")} aria-valuenow={Math.round(downloadPct)} aria-valuemin={0} aria-valuemax={100}>
                                <span style={{ width: `${downloadPct}%` }} />
                            </div>
                        </div>
                    </div>
                ) : (
                    <p className="text-xs text-foreground/65">{l("暂未能读取当前云空间用量，请稍后重新打开设置查看。", "Unable to load cloud storage usage. Reopen Settings to try again.")}</p>
                )}
            </section>

            <section className="account-setting-row settings-group" aria-label={l("云端回收站", "Cloud Trash")}>
                <div>
                    <h3 className="flex items-center gap-1.5">
                        <Trash2 className="size-4 text-foreground/70" aria-hidden="true" />
                        <span>{l("云端回收站", "Cloud Trash")}</span>
                    </h3>
                    <p>
                        {loading
                            ? l("正在检查回收站…", "Checking trash…")
                            : !status?.connected
                                ? l("暂未能读取回收站状态，请稍后重试。", "Unable to check trash status. Reopen Settings to try again.")
                                : trashCount > 0
                                    ? confirmingPurge
                                        ? l("此操作不可恢复，确定永久清空回收站中的画布吗？", "This cannot be undone. Permanently delete all canvases in Trash?")
                                        : (retentionText
                                            ? l(`共 ${trashCount} 个已删画布，保留 ${retentionText} 后自动清理。`, `${trashCount} deleted canvas${trashCount === 1 ? "" : "es"}. Auto-purged after ${retentionText}.`)
                                            : l(`共 ${trashCount} 个已删画布，可立即清空释放云空间。`, `${trashCount} deleted canvas${trashCount === 1 ? "" : "es"}. Empty trash to free storage.`))
                                    : l("回收站为空。", "Trash is empty.")}
                    </p>
                </div>
                <div className="account-setting-row-actions">
                    {trashCount > 0 && canPurgeTrash ? (
                        confirmingPurge ? (
                            <>
                                <Button size="sm" disabled={purging} onClick={() => setConfirmingPurge(false)}>
                                    {l("取消", "Cancel")}
                                </Button>
                                <Button size="sm" danger loading={purging} onClick={() => void handlePurgeTrash()}>
                                    {l("永久清空", "Delete Forever")}
                                </Button>
                            </>
                        ) : (
                            <Button size="sm" danger onClick={() => setConfirmingPurge(true)}>
                                {l("清空回收站", "Empty Trash")}
                            </Button>
                        )
                    ) : trashCount > 0 ? (
                        <span className="text-xs text-foreground/60">{l("仅管理员可清空", "Admin only")}</span>
                    ) : null}
                </div>
            </section>
        </div>
    );
}
