import { Skeleton } from "@/components/ui/base/skeleton";
import { Select } from "@/components/ui/base/select";
import { useEffect, useState } from "react";

import { useCanvasMemoryMode, type CanvasMemoryMode } from "@/lib/canvas/canvas-memory-policy";
import { getWebCloudSpaceStatus, type WebCloudSpaceStatus } from "@/services/api/web-edition";
import { clearWebMediaCache } from "@/services/web-media-cache";
import { clearVideoPreviewCache } from "@/services/api/resources";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

const MEMORY_MODE_OPTIONS: { value: CanvasMemoryMode; label: string }[] = [
    { value: "normal", label: "正常（自动按缩放清晰度加载）" },
    { value: "low-memory", label: "低内存（最高 512px，关闭悬停预播）" },
    { value: "thumbnail-only", label: "安全模式（仅 256px 缩略图）" },
];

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

export function WebCloudStoragePane() {
    const { message } = useFeedback();
    const [status, setStatus] = useState<WebCloudSpaceStatus | null>(null);
    const [loading, setLoading] = useState(true);
    const [clearingCache, setClearingCache] = useState(false);
    const [memoryMode, setMemoryMode] = useCanvasMemoryMode();

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        void getWebCloudSpaceStatus(controller.signal)
            .then((res) => {
                if (!controller.signal.aborted) {
                    setStatus(res.status);
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) {
                    setStatus(null);
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) {
                    setLoading(false);
                }
            });
        return () => controller.abort();
    }, []);

    const storagePct = usageRatio(status?.used_bytes, status?.quota_bytes);
    const downloadPct = usageRatio(status?.monthly_download_used_bytes, status?.monthly_download_limit_bytes);

    const handleClearBrowserCache = async () => {
        if (clearingCache) return;
        setClearingCache(true);
        try {
            await Promise.all([clearWebMediaCache(), clearVideoPreviewCache().catch(() => ({ cleared: 0 }))]);
            message.success("已清理浏览器媒体与预览缓存，云空间原素材不受影响");
        } finally {
            setClearingCache(false);
        }
    };

    return (
        <div className="settings-stack">
            <section className="web-storage-quota-card" aria-label="云空间存储与下载配额">
                <div className="web-storage-quota-head">
                    <div>
                        <h3>{status?.team_id ? "团队共享云空间" : "个人云空间"}</h3>
                    </div>
                    <Button
                        size="sm"
                        onClick={() => window.open("https://beeftv.cn/console/membership", "_blank", "noopener,noreferrer")}
                    >
                        管理回收站与空间
                    </Button>
                </div>

                {loading ? (
                    <Skeleton active paragraph={{ rows: 2 }} title={false} />
                ) : status?.connected ? (
                    <div className="web-storage-meters">
                        <div className="web-storage-meter">
                            <div className="web-storage-meter-row">
                                <span>已用云端存储</span>
                                <strong className="tabular-nums">
                                    {formatStorageSize(status.used_bytes)} / {formatStorageSize(status.quota_bytes)}
                                </strong>
                            </div>
                            <div className="account-quota-bar" role="progressbar" aria-label="已用云端存储" aria-valuenow={Math.round(storagePct)} aria-valuemin={0} aria-valuemax={100}>
                                <span style={{ width: `${storagePct}%` }} />
                            </div>
                        </div>

                        <div className="web-storage-meter">
                            <div className="web-storage-meter-row">
                                <span>本月云端下行流量</span>
                                <strong className="tabular-nums">
                                    {formatStorageSize(status.monthly_download_used_bytes)} / {formatStorageSize(status.monthly_download_limit_bytes)}
                                </strong>
                            </div>
                            <div className="account-quota-bar" role="progressbar" aria-label="本月云端下行流量" aria-valuenow={Math.round(downloadPct)} aria-valuemin={0} aria-valuemax={100}>
                                <span style={{ width: `${downloadPct}%` }} />
                            </div>
                        </div>
                    </div>
                ) : (
                    <p className="text-xs text-foreground/65">暂未能读取当前云空间用量，请稍后重新打开设置查看。</p>
                )}
            </section>

            <div className="account-setting-row settings-group">
                <div>
                    <h3>画布显存与预览模式</h3>
                    <p>降低预览清晰度可节省显存</p>
                </div>
                <Select
                    ariaLabel="画布显存与预览模式"
                    className="w-64 max-w-full shrink-0"
                    value={memoryMode}
                    options={MEMORY_MODE_OPTIONS}
                    onChange={(value) => {
                        const next = MEMORY_MODE_OPTIONS.find((item) => item.value === value)?.value;
                        if (next) {
                            setMemoryMode(next);
                            message.success("已更新画布预览清晰度");
                        }
                    }}
                />
            </div>

            <div className="account-setting-row settings-group">
                <div>
                    <h3>浏览器离线缓存</h3>
                    <p>仅清理本机缓存，保留云端素材和项目</p>
                </div>
                <Button loading={clearingCache} onClick={() => void handleClearBrowserCache()}>
                    清理浏览器缓存
                </Button>
            </div>
        </div>
    );
}
