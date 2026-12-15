import { Popover } from "antd";
import { AlertTriangle, Check, ChevronsUpDown, LoaderCircle, LogOut, Monitor, Settings, UserRound, Users } from "lucide-react";
import { useEffect, useState } from "react";

import { AccountSettingsModal } from "@/components/account-settings/account-settings-modal";
import { formatPersonalBalanceMeta, formatTeamBalanceMeta } from "@/components/account-settings/account-workspace-space-card";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { WorkspaceSidebarTooltip } from "@/components/layout/workspace-sidebar-tooltip";
import { cn } from "@/lib/utils";
import {
    findActiveBeefTVTeam,
    hasBeefTVTeamSpaces,
    isBeefTVAuthenticated,
    teamSpaceInvalidReasonLabel,
} from "@/services/api/beeftv-connection";
import { getWebMediaQuota, type CloudMediaQuota } from "@/services/api/web-edition";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useSettingsModalStore } from "@/stores/use-settings-modal-store";

export function WorkspaceSidebarAccount({ collapsed }: { collapsed: boolean }) {
    const [localOpen, setLocalOpen] = useState(false);
    const [popoverOpen, setPopoverOpen] = useState(false);
    const [cloudQuota, setCloudQuota] = useState<CloudMediaQuota | null>(null);
    const hostMounted = useSettingsModalStore((state) => state.hostMounted);
    const openSettings = useSettingsModalStore((state) => state.openSettings);
    const account = useBeefTVConnection();
    const { connection, loading, busy } = account;
    const webMode = isWebWorkspaceMode();
    const connected = isBeefTVAuthenticated(connection);
    const pending = connection?.state === "pending" || connection?.state === "connecting";
    const hasTeams = connected && hasBeefTVTeamSpaces(connection);
    const showPopover = connected && (hasTeams || webMode);
    const activeTeamId = connection?.activeTeamId?.trim() || "";
    const activeTeam = findActiveBeefTVTeam(connection);
    const activeTeamName = connection?.activeTeamName || activeTeam?.name || activeTeamId;
    const activeInvalid = Boolean(connection?.activeTeamInvalidReason);
    const name = connection?.account?.display_name || connection?.account?.username || connection?.account?.email || "BeefTV 账户";
    const label = loading ? "正在读取账户" : connected ? name : pending ? "等待登录确认" : "登录 BeefTV";
    const spaceSummary = activeTeamId ? (activeInvalid ? "团队不可用" : activeTeamName) : "个人";
    const ariaLabel = connected
        ? hasTeams
            ? `BeefTV 账户：${name}（当前空间：${spaceSummary}）`
            : `BeefTV 账户：${name}`
        : label;

    useEffect(() => {
        if (!webMode || !connected || !popoverOpen) return;
        const controller = new AbortController();
        void getWebMediaQuota(controller.signal)
            .then((res) => {
                if (!controller.signal.aborted) {
                    setCloudQuota(res.quota);
                }
            })
            .catch(() => {
                /* keep last known quota */
            });
        return () => controller.abort();
    }, [webMode, connected, popoverOpen, activeTeamId]);

    const openAccountSettings = () => {
        setPopoverOpen(false);
        if (hostMounted) {
            openSettings("account");
            return;
        }
        setLocalOpen(true);
    };

    const handleSwitch = async (nextTeamId: string) => {
        if (busy) return;
        if (nextTeamId === activeTeamId) {
            setPopoverOpen(false);
            return;
        }
        const ok = await account.switchActiveSpace(nextTeamId);
        if (ok) {
            setPopoverOpen(false);
        }
    };

    const primaryLabel = loading
        ? "正在读取账户"
        : !connected
          ? (pending ? "等待登录确认" : "登录 BeefTV")
          : activeTeamId
            ? (activeInvalid ? `${activeTeamName} · 不可用` : activeTeamName)
            : name;
    const secondarySpaceBadge = connected && hasTeams && !activeTeamId ? "个人" : null;
    const avatarInitial = Array.from((primaryLabel || "B").trim())[0]?.toUpperCase() || "B";

    const button = (
        <button
            type="button"
            className={cn(
                "app-workspace-nav-link app-workspace-official-account group relative flex w-full min-w-0 items-center justify-between gap-2 rounded-[var(--r-md)] text-[var(--fs-body)] text-foreground/78 hover:bg-surface-hover hover:text-foreground",
                collapsed && "is-collapsed",
            )}
            disabled={loading}
            aria-label={ariaLabel}
            title={collapsed ? undefined : ariaLabel}
            onClick={showPopover ? undefined : openAccountSettings}
        >
            <span className="app-workspace-nav-main flex min-w-0 items-center gap-2">
                {connected ? (
                    <span
                        className={cn(
                            "grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold leading-none",
                            activeInvalid
                                ? "bg-amber-500/20 text-amber-500"
                                : "bg-foreground/12 text-foreground",
                        )}
                        aria-hidden="true"
                    >
                        {pending ? <LoaderCircle className="size-3.5 motion-safe:animate-spin" strokeWidth={1.8} /> : avatarInitial}
                    </span>
                ) : (
                    <span className="app-workspace-nav-icon" aria-hidden="true">
                        {pending ? (
                            <LoaderCircle className="size-4 motion-safe:animate-spin" strokeWidth={1.8} />
                        ) : (
                            <UserRound className="size-4" strokeWidth={1.8} />
                        )}
                    </span>
                )}
                {!collapsed ? <span className="app-workspace-nav-title truncate">{primaryLabel}</span> : null}
            </span>
            {!collapsed && hasTeams ? (
                <span className="flex shrink-0 items-center gap-1">
                    {secondarySpaceBadge ? (
                        <span className="rounded-full bg-foreground/6 px-1.5 py-0.5 text-[11px] leading-tight text-muted-foreground">
                            {secondarySpaceBadge}
                        </span>
                    ) : null}
                    <ChevronsUpDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                </span>
            ) : null}
        </button>
    );

    if (!showPopover) {
        return (
            <>
                {collapsed ? <WorkspaceSidebarTooltip title={ariaLabel}>{button}</WorkspaceSidebarTooltip> : button}
                {!hostMounted ? <AccountSettingsModal open={localOpen} initialSection="account" onClose={() => setLocalOpen(false)} /> : null}
            </>
        );
    }

    const quotaPct = cloudQuota && cloudQuota.included_minutes_limit > 0
        ? Math.max(0, Math.min(100, (cloudQuota.included_minutes_used / cloudQuota.included_minutes_limit) * 100))
        : 0;

    const popoverContent = (
        <div className="w-[276px] p-1" role="menu" aria-label="切换工作空间与扣费池">
            {webMode ? (
                <div className="mx-1 mb-1.5 rounded-lg bg-foreground/[0.04] px-2.5 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">{name}</span>
                        {cloudQuota ? (
                            <span className="shrink-0 rounded-full bg-foreground/8 px-1.5 py-0.5 text-[11px] font-medium text-foreground/80">
                                {cloudQuota.plan_name || cloudQuota.plan_code}
                            </span>
                        ) : null}
                    </div>
                    {connection?.account?.email && connection.account.email !== name ? (
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{connection.account.email}</div>
                    ) : null}
                    {cloudQuota ? (
                        <>
                            <div className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground tabular-nums">
                                <span>本月云端处理额度剩余 {cloudQuota.included_minutes_remaining.toFixed(1)} / {cloudQuota.included_minutes_limit} 分钟</span>
                            </div>
                            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-foreground/10">
                                <div className="h-full rounded-full bg-foreground/80" style={{ width: `${quotaPct}%` }} />
                            </div>
                        </>
                    ) : null}
                </div>
            ) : null}
            {hasTeams ? (
                <>
                    <div className="px-2 pb-1.5 pt-1">
                        <div className="text-xs font-medium text-foreground">工作空间与算力池</div>
                        <div className="mt-0.5 text-xs leading-4 text-muted-foreground">
                            切换后同步影响云空间默认页签与官方算力扣费池
                        </div>
                    </div>
                    {activeInvalid ? (
                        <div className="mx-1 mb-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-xs leading-4 text-amber-600 dark:text-amber-400">
                            {teamSpaceInvalidReasonLabel(connection?.activeTeamInvalidReason)}，官方算力调用已暂停，可点下方切回个人空间。
                        </div>
                    ) : null}
                    <div className="flex flex-col gap-0.5">
                        <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={activeTeamId === ""}
                            disabled={busy}
                            onClick={() => void handleSwitch("")}
                            className={cn(
                                "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-hover",
                                activeTeamId === "" && "bg-surface-hover",
                            )}
                        >
                            <UserRound className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-xs font-medium text-foreground">个人空间</span>
                                <span className="block truncate text-xs tabular-nums text-muted-foreground">
                                    {formatPersonalBalanceMeta(connection?.balanceCny)}
                                </span>
                            </span>
                            {activeTeamId === "" ? <Check className="size-3.5 shrink-0 text-foreground" strokeWidth={2.2} /> : null}
                        </button>
                        {(connection?.teams || []).map((team) => {
                            const selected = activeTeamId === team.id;
                            const unavailable = team.status !== "active" || team.memberStatus !== "active";
                            return (
                                <button
                                    key={team.id}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    disabled={busy || (unavailable && !selected)}
                                    onClick={() => {
                                        if (!unavailable) void handleSwitch(team.id);
                                    }}
                                    className={cn(
                                        "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-hover",
                                        selected && "bg-surface-hover",
                                        unavailable && "cursor-not-allowed text-muted-foreground",
                                    )}
                                >
                                    <Users className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-xs font-medium text-foreground">{team.name || team.id}</span>
                                        <span className="block truncate text-xs tabular-nums text-muted-foreground">
                                            {formatTeamBalanceMeta(team)}
                                        </span>
                                    </span>
                                    {selected ? <Check className="size-3.5 shrink-0 text-foreground" strokeWidth={2.2} /> : null}
                                </button>
                            );
                        })}
                    </div>
                    <div className="my-1.5 border-t border-border" />
                </>
            ) : null}
            <button
                type="button"
                role="menuitem"
                onClick={openAccountSettings}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
            >
                <Settings className="size-3.5 shrink-0" strokeWidth={1.8} />
                <span>{webMode ? "账号与额度设置" : "账号与余额设置"}</span>
            </button>
            {webMode ? (
                <>
                    <a
                        role="menuitem"
                        href="https://beeftv.cn/#download"
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setPopoverOpen(false)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground no-underline transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                        <Monitor className="size-3.5 shrink-0" strokeWidth={1.8} />
                        <span>下载桌面端（离线精剪与本地扩展）</span>
                    </a>
                    <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => {
                            setPopoverOpen(false);
                            void account.disconnect();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                        <LogOut className="size-3.5 shrink-0" strokeWidth={1.8} />
                        <span>退出登录</span>
                    </button>
                </>
            ) : null}
        </div>
    );

    return (
        <>
            <Popover
                open={popoverOpen}
                onOpenChange={setPopoverOpen}
                trigger="click"
                placement={collapsed ? "rightBottom" : "topLeft"}
                arrow={false}
                content={popoverContent}
            >
                {collapsed ? (
                    <span className="inline-flex w-full justify-center">
                        <WorkspaceSidebarTooltip title={popoverOpen ? null : ariaLabel}>{button}</WorkspaceSidebarTooltip>
                    </span>
                ) : button}
            </Popover>
            {!hostMounted ? <AccountSettingsModal open={localOpen} initialSection="account" onClose={() => setLocalOpen(false)} /> : null}
        </>
    );
}
