import { useEffect, useId, useRef, useState } from "react";

import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { Spin } from "@/components/ui/base/spin";
import { AlertTriangle, ChevronDown, Crown, Database, ExternalLink, Trash2, Users } from "lucide-react";

import {
    formatCloudSyncBytes,
    resolveCloudSyncSpaceBadge,
    resolveTeamCloudSyncBlockedKind,
    shouldShowCloudSyncSpaceSwitcher,
    type CloudSyncStatus,
} from "@/services/api/cloud-sync";
import { Button } from "@/components/ui/base/buttons";

export const BEEFTV_MEMBERSHIP_URL = "https://beeftv.cn/console/cloud-space";
export const BEEFTV_TEAM_URL = "https://beeftv.cn/console/team";

export type CloudSyncMembershipFooter = {
    tone: "warning" | "muted";
    hint: string;
    actionLabel: string;
};

export function resolveCloudSyncMembershipFooter(
    status: Pick<CloudSyncStatus, "space_type" | "plan_code" | "plan_status" | "can_write" | "cloud_sync_seat_assigned"> | null | undefined,
): CloudSyncMembershipFooter {
    const blocked = resolveTeamCloudSyncBlockedKind(status);
    if (blocked === "not_activated") {
        return {
            tone: "muted",
            hint: "团队共享算力池正常可用；如需多人云端同步画布，可开通 Studio 团队云空间（含 5 个可分配席位，独立支付）。",
            actionLabel: "开通团队云空间",
        };
    }
    if (blocked === "seat_unassigned") {
        return {
            tone: "muted",
            hint: "你暂未获分配该团队的云同步席位（不影响继续使用团队共享算力池）。",
            actionLabel: "查看团队席位",
        };
    }
    const canWrite = status?.can_write !== false;
    if (!canWrite) {
        return {
            tone: "warning",
            hint: "当前空间会员已到期，支持拉取已有备份；续费独立支付，与算力余额分开。",
            actionLabel: "前往续费",
        };
    }
    const isTeamSpace = status?.space_type === "team";
    if (isTeamSpace) {
        return {
            tone: "muted",
            hint: "团队空间由团队管理员统一续费与分配云同步席位（会员独立支付，与算力余额分开）",
            actionLabel: "续费 / 管理云空间",
        };
    }
    const normalizedPlanCode = (status?.plan_code || "").trim().toLowerCase();
    if (!normalizedPlanCode || normalizedPlanCode === "free") {
        return {
            tone: "muted",
            hint: "会员独立支付，与算力余额分开",
            actionLabel: "升级云空间",
        };
    }
    return {
        tone: "muted",
        hint: "会员独立支付，与算力余额分开",
        actionLabel: "续费 / 管理云空间",
    };
}

function openMembershipPage(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!window.runtime?.BrowserOpenURL) return;
    event.preventDefault();
    window.runtime.BrowserOpenURL(event.currentTarget.href);
}

export function formatTrashRetention(hours?: number): string {
    const h = typeof hours === "number" && Number.isFinite(hours) && hours > 0 ? Math.round(hours) : 24;
    if (h % 24 === 0) return `${h / 24} 天`;
    return `${h} 小时`;
}

type CloudSyncQuotaCardProps = {
    loading: boolean;
    spaceReady?: boolean;
    status: CloudSyncStatus | null;
    selectedTeamId: string;
    onSelectTeamId: (teamId: string) => void;
    busyKey: string | null;
    confirmPurgeTrash: boolean;
    onRequestPurgeTrash: () => void;
    onCancelPurgeTrash: () => void;
    onConfirmPurgeTrash: () => void;
    onOpenMembership?: () => void;
};

function UsageMeter({ label, used, limit, download = false }: {
    label: string;
    used: number;
    limit: number;
    download?: boolean;
}) {
    const percent = limit > 0 ? Math.max(0, Math.min(100, Math.round(100 * used / limit))) : 0;
    const value = formatCloudSyncBytes(used) + (limit > 0 ? " / " + formatCloudSyncBytes(limit) : "");
    return (
        <span className="sync-usage" data-testid={download ? "cloud-sync-download-meter" : undefined}>
            <span className="sync-usage-label">{label}</span>
            <span className="tabular-nums" style={{ color: percent >= 90 ? "var(--status-warning)" : "var(--user-ink)" }}>{value}</span>
            {limit > 0 && (
                <span className="sync-meter" role="progressbar" aria-label={label} aria-valuenow={percent}
                    aria-valuemin={0} aria-valuemax={100} aria-valuetext={value}>
                    <span style={{ width: `${percent}%`, background: percent >= 90 ? "var(--status-warning)" : "var(--user-ink)" }} />
                </span>
            )}
        </span>
    );
}

export function CloudSyncQuotaCard({
    loading,
    spaceReady = true,
    status,
    selectedTeamId,
    onSelectTeamId,
    busyKey,
    confirmPurgeTrash,
    onRequestPurgeTrash,
    onCancelPurgeTrash,
    onConfirmPurgeTrash,
    onOpenMembership,
}: CloudSyncQuotaCardProps) {
    const trashButton = useRef<React.ComponentRef<typeof Button>>(null);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const detailsId = useId();
    useEffect(() => {
        setDetailsOpen(false);
    }, [selectedTeamId]);
    const switchRef = useWorkspaceSwitchFade<HTMLElement>(selectedTeamId, { pending: !spaceReady });
    const quotaBytes = status?.quota_bytes ?? 0;
    const usedBytes = status?.used_bytes ?? 0;
    const dlLimitBytes = status?.monthly_download_limit_bytes ?? 0;
    const dlUsedBytes = status?.monthly_download_used_bytes ?? 0;
    const memberLimitBytes = status?.member_storage_limit_bytes ?? 0;
    const memberUsedBytes = status?.member_storage_used_bytes ?? 0;
    const showDownload = dlLimitBytes > 0 && dlUsedBytes >= dlLimitBytes * 0.9;
    const showMember = memberLimitBytes > 0 && memberUsedBytes >= memberLimitBytes * 0.9;
    const isTeamSpace = status?.space_type === "team";
    const teamBlockedKind = resolveTeamCloudSyncBlockedKind(status);
    const canWrite = status?.can_write !== false;
    const canPurgeTrash = status?.can_purge_trash !== false;
    const membershipFooter = resolveCloudSyncMembershipFooter(status);
    const showSwitcher = shouldShowCloudSyncSpaceSwitcher(status);
    const trashCount = status?.trash_canvas_count ?? 0;
    const retentionText = formatTrashRetention(status?.trash_retention_hours);
    const purgingTrash = busyKey === "purge-trash";
    const badgeLabel = resolveCloudSyncSpaceBadge(status);

    return (
        <div className="flex flex-col gap-2.5">
            {showSwitcher && status?.spaces ? (
                <div
                    role="tablist"
                    aria-label="选择云同步空间"
                    data-testid="cloud-sync-space-switcher"
                    className="sync-spaces"
                >
                    {status.spaces.map((space) => {
                        const targetId = space.team_id || "";
                        const active = targetId === selectedTeamId;
                        const spaceLabel = space.name || (space.space_type === "team" ? "团队空间" : "个人空间");
                        return (
                            <button
                                key={targetId || "personal"}
                                type="button"
                                role="tab"
                                title={targetId ? "切换后使用团队算力池" : "切换后使用个人余额"}
                                aria-selected={active}
                                disabled={Boolean(busyKey)}
                                onClick={() => {
                                    if (!active) onSelectTeamId(targetId);
                                }}
                                className="sync-space"
                            >
                                {space.space_type === "team" ? (
                                    <Users className="size-3.5 shrink-0" aria-hidden="true" />
                                ) : null}
                                <span className="max-w-[180px] truncate" title={spaceLabel}>
                                    {spaceLabel}
                                </span>
                            </button>
                        );
                    })}
                </div>
            ) : null}

            <section
                ref={switchRef}
                className="sync-summary"
            >
                {loading && (!status || !spaceReady) ? (
                    <div className="flex items-center gap-2 text-sm" style={{ color: "var(--user-ink-muted)" }}>
                        <Spin size="small" />
                        <span>{status ? "正在切换空间…" : "正在获取云同步状态…"}</span>
                    </div>
                ) : !spaceReady ? (
                    <div className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                        当前空间状态加载未完成，请点击上方「重试」或「刷新」。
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
                ) : status && teamBlockedKind === "not_activated" ? (
                    <div className="flex flex-col gap-2" data-testid="cloud-sync-team-not-activated">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="inline-flex flex-wrap items-center gap-1.5 font-medium" style={{ color: "var(--user-ink)" }}>
                                <Users className="size-3.5 shrink-0" aria-hidden="true" />
                                <span>{status.space_name || "团队空间"}</span>
                                <span
                                    className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-normal"
                                    style={{
                                        color: "var(--user-ink-muted)",
                                        background: "var(--user-surface)",
                                        border: "1px solid var(--user-border)",
                                    }}
                                >
                                    {badgeLabel}
                                </span>
                            </span>
                        </div>
                        <div className="text-sm font-medium" style={{ color: "var(--user-ink)" }}>
                            该团队暂未开通团队云空间
                        </div>
                        <p className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>
                            不影响使用该团队的共享算力池。团队所有者可开通 Studio 以同步画布。
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {status.role === "owner" && onOpenMembership ? (
                                <Button size="sm" variant="primary" onClick={onOpenMembership} data-testid="cloud-sync-activate-team-btn">
                                    开通团队云空间
                                </Button>
                            ) : (
                                <a
                                    href={BEEFTV_MEMBERSHIP_URL}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={openMembershipPage}
                                    data-testid="cloud-sync-upgrade-link"
                                    className="inline-flex items-center gap-1 text-xs font-medium hover:underline underline-offset-2"
                                    style={{ color: "var(--user-ink)" }}
                                >
                                    <span>了解 Studio 团队云空间</span>
                                    <ExternalLink className="size-3" aria-hidden="true" />
                                </a>
                            )}
                            <Button size="sm" onClick={() => onSelectTeamId("")}>
                                切回个人空间同步
                            </Button>
                        </div>
                    </div>
                ) : status && teamBlockedKind === "seat_unassigned" ? (
                    <div className="flex flex-col gap-2" data-testid="cloud-sync-team-seat-unassigned">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="inline-flex flex-wrap items-center gap-1.5 font-medium" style={{ color: "var(--user-ink)" }}>
                                <Users className="size-3.5 shrink-0" aria-hidden="true" />
                                <span>{status.space_name || "团队空间"}</span>
                                <span
                                    className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-normal"
                                    style={{
                                        color: "var(--user-ink-muted)",
                                        background: "var(--user-surface)",
                                        border: "1px solid var(--user-border)",
                                    }}
                                >
                                    {badgeLabel}
                                </span>
                            </span>
                        </div>
                        <div className="text-sm font-medium" style={{ color: "var(--user-ink)" }}>
                            你尚未获分配该团队的云同步席位
                        </div>
                        <p className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>
                            不影响正常使用该团队的共享算力池。请联系团队管理员在「成员与权限」中分配席位。
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {(status.role === "owner" || status.role === "admin") ? (
                                <a
                                    href={BEEFTV_TEAM_URL}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={openMembershipPage}
                                    data-testid="cloud-sync-manage-team-seats-link"
                                    className="inline-flex items-center gap-1 text-xs font-medium hover:underline underline-offset-2"
                                    style={{ color: "var(--user-ink)" }}
                                >
                                    <span>前往官网分配云同步席位</span>
                                    <ExternalLink className="size-3" aria-hidden="true" />
                                </a>
                            ) : null}
                            <Button size="sm" onClick={() => onSelectTeamId("")}>
                                切回个人空间同步
                            </Button>
                        </div>
                    </div>
                ) : status ? (
                    <div className="sync-overview">
                        <button type="button" className="sync-disclosure-trigger" aria-expanded={detailsOpen} aria-controls={detailsId}
                            title="空间用量与账号详情" onClick={() => setDetailsOpen((v) => !v)}>
                            <Database size={15} aria-hidden="true" />
                            <UsageMeter label="云存储" used={usedBytes} limit={quotaBytes} />
                            <ChevronDown size={14} aria-hidden="true" className="sync-disclosure-chevron" />
                        </button>
                        <div className="sync-actions">
                            {trashCount > 0 && (
                                <Button size="sm" variant="text" ref={trashButton} icon={<Trash2 size={16} />} data-testid="cloud-sync-trash-strip"
                                    aria-label={`回收站（${trashCount}）`} aria-expanded={confirmPurgeTrash}
                                    title={`回收站 · ${trashCount} 个画布`} disabled={Boolean(busyKey)}
                                    onClick={confirmPurgeTrash ? onCancelPurgeTrash : onRequestPurgeTrash}>
                                    <span className="tabular-nums text-xs">{trashCount}</span>
                                </Button>
                            )}
                            {onOpenMembership ? (
                                <Button size="sm" variant="text" onClick={onOpenMembership} data-testid="cloud-sync-upgrade-link"
                                    title={membershipFooter.actionLabel} aria-label={membershipFooter.actionLabel}
                                    icon={<Crown size={17} style={!canWrite ? { color: "var(--status-warning)" } : undefined} />} />
                            ) : (
                                <a href={BEEFTV_MEMBERSHIP_URL} target="_blank" rel="noopener noreferrer"
                                    className="inline-flex size-8 items-center justify-center rounded-md hover:bg-[var(--user-surface-hover)]"
                                    style={{ color: !canWrite ? "var(--status-warning)" : "var(--user-ink-muted)" }}
                                    title={membershipFooter.actionLabel} aria-label={membershipFooter.actionLabel}
                                    onClick={openMembershipPage} data-testid="cloud-sync-upgrade-link">
                                    <Crown size={17} aria-hidden="true" />
                                </a>
                            )}
                        </div>
                        {detailsOpen && (
                            <div id={detailsId} className="sync-note">
                                <div className="sync-meters">
                                    {dlLimitBytes > 0 && !showDownload && (
                                        <UsageMeter label="本月下载" used={dlUsedBytes} limit={dlLimitBytes} download />
                                    )}
                                    {isTeamSpace && memberLimitBytes > 0 && !showMember && (
                                        <UsageMeter label="个人用量" used={memberUsedBytes} limit={memberLimitBytes} />
                                    )}
                                </div>
                                <div>{[isTeamSpace ? status.space_name : status.username, badgeLabel, `${status.canvas_count} 个画布`].filter(Boolean).join(" · ")}</div>
                                {status.device_name && <div>当前设备 · {status.device_name}</div>}
                            </div>
                        )}
                        {canWrite ? (
                            <div className="sync-note">{membershipFooter.hint}</div>
                        ) : (
                            <div className="sync-error" role="status">{membershipFooter.hint}</div>
                        )}
                        {showDownload && <UsageMeter label="本月下载" used={dlUsedBytes} limit={dlLimitBytes} download />}
                        {isTeamSpace && showMember && <UsageMeter label="个人用量" used={memberUsedBytes} limit={memberLimitBytes} />}
                        {confirmPurgeTrash && trashCount > 0 && (
                            <div className="sync-trash">
                                <span>回收站 · {trashCount} 个画布，保留 {retentionText}</span>
                                {canPurgeTrash ? (
                                    <div className="sync-actions">
                                        <Button size="sm" danger loading={purgingTrash}
                                            disabled={Boolean(busyKey)} onClick={onConfirmPurgeTrash}>确认清空</Button>
                                        <Button size="sm" disabled={purgingTrash} onClick={() => {
                                            onCancelPurgeTrash();
                                            trashButton.current?.focus();
                                        }}>取消</Button>
                                    </div>
                                ) : <span>仅管理员可清空</span>}
                            </div>
                        )}
                    </div>
                ) : null}
            </section>
        </div>
    );
}
