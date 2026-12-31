import { useEffect, useId, useRef, useState } from "react";

import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { l as pickLocale, useI18n } from "@/i18n";
import { officialCloudSpaceUrl, officialTeamUrl } from "@/lib/official-site-urls";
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

export const BEEFTV_MEMBERSHIP_URL = officialCloudSpaceUrl();
export const BEEFTV_TEAM_URL = officialTeamUrl();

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
            hint: pickLocale(
                "团队共享算力池正常可用；如需多人云端同步画布，可开通 Studio 团队云空间（含 5 个可分配席位，独立支付）。",
                "Shared team credits work normally. Activate Studio Team Cloud Space (5 assignable seats) to sync canvases across your team.",
            ),
            actionLabel: pickLocale("开通团队云空间", "Activate Team Cloud Space"),
        };
    }
    if (blocked === "seat_unassigned") {
        return {
            tone: "muted",
            hint: pickLocale(
                "你暂未获分配该团队的云同步席位（不影响继续使用团队共享算力池）。",
                "No cloud sync seat is assigned to you in this team yet (you can still use shared team credits).",
            ),
            actionLabel: pickLocale("查看团队席位", "View Team Seats"),
        };
    }
    const canWrite = status?.can_write !== false;
    if (!canWrite) {
        return {
            tone: "warning",
            hint: pickLocale(
                "当前空间会员已到期，支持拉取已有备份；续费独立支付，与算力余额分开。",
                "Cloud Space plan expired. You can still pull existing backups; renewal is billed separately from compute credits.",
            ),
            actionLabel: pickLocale("前往续费", "Renew Plan"),
        };
    }
    const isTeamSpace = status?.space_type === "team";
    if (isTeamSpace) {
        return {
            tone: "muted",
            hint: pickLocale(
                "团队空间由团队管理员统一续费与分配云同步席位（会员独立支付，与算力余额分开）",
                "Team Cloud Space and seats are managed by team admins (billed separately from compute credits).",
            ),
            actionLabel: pickLocale("续费 / 管理云空间", "Renew / Manage Cloud Space"),
        };
    }
    const normalizedPlanCode = (status?.plan_code || "").trim().toLowerCase();
    if (!normalizedPlanCode || normalizedPlanCode === "free") {
        return {
            tone: "muted",
            hint: pickLocale("会员独立支付，与算力余额分开", "Storage plans are billed separately from compute credits"),
            actionLabel: pickLocale("升级云空间", "Upgrade Cloud Space"),
        };
    }
    return {
        tone: "muted",
        hint: pickLocale("会员独立支付，与算力余额分开", "Storage plans are billed separately from compute credits"),
        actionLabel: pickLocale("续费 / 管理云空间", "Renew / Manage Cloud Space"),
    };
}

function openMembershipPage(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!window.runtime?.BrowserOpenURL) return;
    event.preventDefault();
    window.runtime.BrowserOpenURL(event.currentTarget.href);
}

export function formatTrashRetention(hours?: number): string {
    const h = typeof hours === "number" && Number.isFinite(hours) && hours > 0 ? Math.round(hours) : 24;
    if (h % 24 === 0) return pickLocale(`${h / 24} 天`, `${h / 24}d`);
    return pickLocale(`${h} 小时`, `${h}h`);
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
    const { l } = useI18n();
    const membershipUrl = officialCloudSpaceUrl();
    const teamUrl = officialTeamUrl();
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
                    aria-label={l("选择云同步空间", "Select cloud sync space")}
                    data-testid="cloud-sync-space-switcher"
                    className="sync-spaces"
                >
                    {status.spaces.map((space) => {
                        const targetId = space.team_id || "";
                        const active = targetId === selectedTeamId;
                        const spaceLabel = space.name || (space.space_type === "team" ? l("团队空间", "Team Space") : l("个人空间", "Personal Space"));
                        return (
                            <button
                                key={targetId || "personal"}
                                type="button"
                                role="tab"
                                title={targetId ? l("切换后使用团队算力池", "Switch to shared team credits") : l("切换后使用个人余额", "Switch to personal balance")}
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
                        <span>{status ? l("正在切换空间…", "Switching space…") : l("正在获取云同步状态…", "Loading cloud sync status…")}</span>
                    </div>
                ) : !spaceReady ? (
                    <div className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                        {l("当前空间状态加载未完成，请点击上方「重试」或「刷新」。", "Space status did not finish loading. Click Retry or Refresh above.")}
                    </div>
                ) : status && !status.connected ? (
                    <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-warning)" }} aria-hidden="true" />
                        <div className="min-w-0 flex-1 text-sm">
                            <div className="font-medium" style={{ color: "var(--user-ink)" }}>{l("尚未连接 BeefTV 账号", "BeefTV account not connected")}</div>
                            <p className="mt-0.5 text-xs" style={{ color: "var(--user-ink-muted)" }}>
                                {l("请先在「设置」中登录并连接 BeefTV 账号，之后即可跨设备同步画布与原始素材。", "Sign in to your BeefTV account in Settings to sync canvases and source assets across devices.")}
                            </p>
                        </div>
                    </div>
                ) : status && !status.enabled ? (
                    <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-warning)" }} aria-hidden="true" />
                        <div className="min-w-0 flex-1 text-sm">
                            <div className="font-medium" style={{ color: "var(--user-ink)" }}>{l("云同步暂未对当前账号开放", "Cloud sync is not enabled for this account")}</div>
                            <p className="mt-0.5 text-xs" style={{ color: "var(--user-ink-muted)" }}>
                                {l("画布云同步当前正在内测阶段，你的创作数据照常安全保存在本机。", "Cloud sync is in beta. Your projects remain safely saved on this device.")}
                            </p>
                        </div>
                    </div>
                ) : status && teamBlockedKind === "not_activated" ? (
                    <div className="flex flex-col gap-2" data-testid="cloud-sync-team-not-activated">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="inline-flex flex-wrap items-center gap-1.5 font-medium" style={{ color: "var(--user-ink)" }}>
                                <Users className="size-3.5 shrink-0" aria-hidden="true" />
                                <span>{status.space_name || l("团队空间", "Team Space")}</span>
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
                            {l("该团队暂未开通团队云空间", "Team Cloud Space is not active")}
                        </div>
                        <p className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>
                            {l("不影响使用该团队的共享算力池。团队所有者可开通 Studio 以同步画布。", "Shared team credits still work. The team owner can activate Studio to sync canvases.")}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {status.role === "owner" && onOpenMembership ? (
                                <Button size="sm" variant="primary" onClick={onOpenMembership} data-testid="cloud-sync-activate-team-btn">
                                    {l("开通团队云空间", "Activate Team Cloud Space")}
                                </Button>
                            ) : (
                                <a
                                    href={membershipUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={openMembershipPage}
                                    data-testid="cloud-sync-upgrade-link"
                                    className="inline-flex items-center gap-1 text-xs font-medium hover:underline underline-offset-2"
                                    style={{ color: "var(--user-ink)" }}
                                >
                                    <span>{l("了解 Studio 团队云空间", "Learn about Studio Team Cloud")}</span>
                                    <ExternalLink className="size-3" aria-hidden="true" />
                                </a>
                            )}
                            <Button size="sm" onClick={() => onSelectTeamId("")}>
                                {l("切回个人空间同步", "Switch to Personal Space")}
                            </Button>
                        </div>
                    </div>
                ) : status && teamBlockedKind === "seat_unassigned" ? (
                    <div className="flex flex-col gap-2" data-testid="cloud-sync-team-seat-unassigned">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="inline-flex flex-wrap items-center gap-1.5 font-medium" style={{ color: "var(--user-ink)" }}>
                                <Users className="size-3.5 shrink-0" aria-hidden="true" />
                                <span>{status.space_name || l("团队空间", "Team Space")}</span>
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
                            {l("你尚未获分配该团队的云同步席位", "No cloud sync seat assigned")}
                        </div>
                        <p className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>
                            {l("不影响正常使用该团队的共享算力池。请联系团队管理员在「成员与权限」中分配席位。", "Shared team credits still work. Ask your team admin to assign you a seat in Members & Permissions.")}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {(status.role === "owner" || status.role === "admin") ? (
                                <a
                                    href={teamUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={openMembershipPage}
                                    data-testid="cloud-sync-manage-team-seats-link"
                                    className="inline-flex items-center gap-1 text-xs font-medium hover:underline underline-offset-2"
                                    style={{ color: "var(--user-ink)" }}
                                >
                                    <span>{l("前往官网分配云同步席位", "Assign seats on website")}</span>
                                    <ExternalLink className="size-3" aria-hidden="true" />
                                </a>
                            ) : null}
                            <Button size="sm" onClick={() => onSelectTeamId("")}>
                                {l("切回个人空间同步", "Switch to Personal Space")}
                            </Button>
                        </div>
                    </div>
                ) : status ? (
                    <div className="sync-overview">
                        <button type="button" className="sync-disclosure-trigger" aria-expanded={detailsOpen} aria-controls={detailsId}
                            title={l("空间用量与账号详情", "Storage usage and account details")} onClick={() => setDetailsOpen((v) => !v)}>
                            <Database size={15} aria-hidden="true" />
                            <UsageMeter label={l("云存储", "Cloud Storage")} used={usedBytes} limit={quotaBytes} />
                            <ChevronDown size={14} aria-hidden="true" className="sync-disclosure-chevron" />
                        </button>
                        <div className="sync-actions">
                            {trashCount > 0 && (
                                <Button size="sm" variant="text" ref={trashButton} icon={<Trash2 size={16} />} data-testid="cloud-sync-trash-strip"
                                    aria-label={l(`回收站（${trashCount}）`, `Trash (${trashCount})`)} aria-expanded={confirmPurgeTrash}
                                    title={l(`回收站 · ${trashCount} 个画布`, `Trash · ${trashCount} canvases`)} disabled={Boolean(busyKey)}
                                    onClick={confirmPurgeTrash ? onCancelPurgeTrash : onRequestPurgeTrash}>
                                    <span className="tabular-nums text-xs">{trashCount}</span>
                                </Button>
                            )}
                            {onOpenMembership ? (
                                <Button size="sm" variant="text" onClick={onOpenMembership} data-testid="cloud-sync-upgrade-link"
                                    title={membershipFooter.actionLabel} aria-label={membershipFooter.actionLabel}
                                    icon={<Crown size={17} style={!canWrite ? { color: "var(--status-warning)" } : undefined} />} />
                            ) : (
                                <a href={membershipUrl} target="_blank" rel="noopener noreferrer"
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
                                        <UsageMeter label={l("本月下载", "Monthly Downloads")} used={dlUsedBytes} limit={dlLimitBytes} download />
                                    )}
                                    {isTeamSpace && memberLimitBytes > 0 && !showMember && (
                                        <UsageMeter label={l("个人用量", "Personal Usage")} used={memberUsedBytes} limit={memberLimitBytes} />
                                    )}
                                </div>
                                <div>{[isTeamSpace ? status.space_name : status.username, badgeLabel, l(`${status.canvas_count} 个画布`, `${status.canvas_count} canvases`)].filter(Boolean).join(" · ")}</div>
                                {status.device_name && <div>{l(`当前设备 · ${status.device_name}`, `This device · ${status.device_name}`)}</div>}
                            </div>
                        )}
                        {canWrite ? (
                            <div className="sync-note">{membershipFooter.hint}</div>
                        ) : (
                            <div className="sync-error" role="status">{membershipFooter.hint}</div>
                        )}
                        {showDownload && <UsageMeter label={l("本月下载", "Monthly Downloads")} used={dlUsedBytes} limit={dlLimitBytes} download />}
                        {isTeamSpace && showMember && <UsageMeter label={l("个人用量", "Personal Usage")} used={memberUsedBytes} limit={memberLimitBytes} />}
                        {confirmPurgeTrash && trashCount > 0 && (
                            <div className="sync-trash">
                                <span>{l(`回收站 · ${trashCount} 个画布，保留 ${retentionText}`, `Trash · ${trashCount} canvases, kept for ${retentionText}`)}</span>
                                {canPurgeTrash ? (
                                    <div className="sync-actions">
                                        <Button size="sm" danger loading={purgingTrash}
                                            disabled={Boolean(busyKey)} onClick={onConfirmPurgeTrash}>{l("确认清空", "Empty Trash")}</Button>
                                        <Button size="sm" disabled={purgingTrash} onClick={() => {
                                            onCancelPurgeTrash();
                                            trashButton.current?.focus();
                                        }}>{l("取消", "Cancel")}</Button>
                                    </div>
                                ) : <span>{l("仅管理员可清空", "Admins only")}</span>}
                            </div>
                        )}
                    </div>
                ) : null}
            </section>
        </div>
    );
}
