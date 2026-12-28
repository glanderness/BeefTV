import { Popover } from "@/components/ui/base/popover";
import { useBreakpoint } from "@/hooks/use-breakpoint";
import { AlertTriangle, Check, ChevronsUpDown, LoaderCircle, LogOut, Monitor, Settings, UserRound } from "lucide-react";
import { useEffect, useState } from "react";

import { AccountSettingsModal } from "@/components/account-settings/account-settings-modal";
import { AccountSpaceOption, accountSpaceOptions } from "@/components/account-settings/account-workspace-space-card";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { WorkspaceSidebarTooltip } from "@/components/layout/workspace-sidebar-tooltip";
import { useI18n } from "@/i18n";
import { officialDownloadUrl } from "@/lib/official-site-urls";
import { cn } from "@/lib/utils";
import {
    bizPartnerLabel,
    findActiveBeefTVTeam,
    hasBeefTVTeamSpaces,
    isBeefTVAuthenticated,
    isBizEdition,
    safeAccountDisplayName,
    teamSpaceInvalidReasonLabel,
} from "@/services/api/beeftv-connection";
import { getWebMediaQuota, type CloudMediaQuota } from "@/services/api/web-edition";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useSettingsModalStore } from "@/stores/use-settings-modal-store";

export function WorkspaceSidebarAccount({ collapsed }: { collapsed: boolean }) {
    const { t } = useI18n();
    const [localOpen, setLocalOpen] = useState(false);
    const [popoverOpen, setPopoverOpen] = useState(false);
    const roomBesideSidebar = useBreakpoint().sm;
    const [cloudQuota, setCloudQuota] = useState<CloudMediaQuota | null>(null);
    const hostMounted = useSettingsModalStore((state) => state.hostMounted);
    const openSettings = useSettingsModalStore((state) => state.openSettings);
    const account = useBeefTVConnection();
    const { connection, loading, busy } = account;
    const webMode = isWebWorkspaceMode();
    const connected = isBeefTVAuthenticated(connection);
    const pending = connection?.state === "pending" || connection?.state === "connecting";
    const hasTeams = connected && hasBeefTVTeamSpaces(connection);
    const showPopover = connected && webMode;
    const activeTeamId = connection?.activeTeamId?.trim() || "";
    const activeTeam = findActiveBeefTVTeam(connection);
    const activeTeamName = connection?.activeTeamName || activeTeam?.name || activeTeamId;
    const activeInvalid = Boolean(connection?.activeTeamInvalidReason);
    const bizMode = isBizEdition(connection);
    const disconnectedLabel = bizMode
        ? t("nav.signedOutPartner", { partner: bizPartnerLabel(connection) })
        : t("nav.signInBeefTV");
    const name = safeAccountDisplayName(connection);
    const label = loading ? t("nav.loadingAccount") : connected ? name : pending ? t("nav.waitingForSignIn") : disconnectedLabel;
    const spaceSummary = activeTeamId ? (activeInvalid ? t("nav.teamUnavailable") : activeTeamName) : t("common.personal");
    const ariaLabel = connected
        ? hasTeams
            ? t("nav.accountWithSpaceAria", { name, space: spaceSummary })
            : t("nav.accountAria", { name })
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
        ? t("nav.loadingAccount")
        : !connected
          ? (pending ? t("nav.waitingForSignIn") : disconnectedLabel)
          : activeTeamId
            ? (activeInvalid ? t("nav.teamUnavailableSuffix", { name: activeTeamName }) : activeTeamName)
            : name;
    const secondarySpaceBadge = connected && hasTeams && !activeTeamId ? t("common.personal") : null;
    const avatarInitial = Array.from((primaryLabel || "B").trim())[0]?.toUpperCase() || "B";

    const button = (
        <button
            type="button"
            className={cn(
                "app-workspace-nav-link app-workspace-official-account group relative flex w-full min-w-0 items-center justify-between gap-2 rounded-[var(--r-md)] text-[var(--fs-body)] text-foreground/78 hover:bg-surface-hover hover:text-foreground",
                collapsed && "is-collapsed",
            )}
            disabled={loading}
            aria-haspopup={showPopover ? "menu" : "dialog"}
            aria-expanded={showPopover ? popoverOpen : undefined}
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
            {!collapsed && (secondarySpaceBadge || (showPopover && hasTeams)) ? (
                <span className="flex shrink-0 items-center gap-1">
                    {secondarySpaceBadge ? (
                        <span className="rounded-full bg-foreground/6 px-1.5 py-0.5 text-[11px] leading-tight text-muted-foreground">
                            {secondarySpaceBadge}
                        </span>
                    ) : null}
                    {showPopover ? <ChevronsUpDown className="size-3.5 text-muted-foreground" aria-hidden="true" /> : null}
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
        <div className="w-[266px] max-w-[calc(100vw-38px)] max-h-[calc(100dvh-40px)] overflow-y-auto" role="menu" aria-label={t("nav.switchWorkspaceAria")}>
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
                                <span>{t("nav.cloudMinutesRemaining", { remaining: cloudQuota.included_minutes_remaining.toFixed(1), limit: cloudQuota.included_minutes_limit })}</span>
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
                    {activeInvalid ? (
                        <div className="mx-1 mb-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-xs leading-4 text-amber-600 dark:text-amber-400">
                            {t("nav.teamPausedHint", { reason: teamSpaceInvalidReasonLabel(connection?.activeTeamInvalidReason) })}
                        </div>
                    ) : null}
                    <div className="flex max-h-[min(50dvh,256px)] flex-col gap-0.5 overflow-y-auto">
                        {accountSpaceOptions(connection).map((option) => {
                            const selected = activeTeamId === option.value;
                            return (
                                <button
                                    key={option.value}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    disabled={busy || option.disabled}
                                    onClick={() => void handleSwitch(option.value)}
                                    className="app-menu-row flex w-full shrink-0 items-center gap-2 text-left disabled:opacity-50"
                                >
                                    <AccountSpaceOption option={option} />
                                    <span className="size-[15px] shrink-0" aria-hidden>
                                        {selected ? <Check size={15} /> : null}
                                    </span>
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
                className="app-menu-row flex w-full items-center gap-2 text-left text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
            >
                <Settings className="size-4 shrink-0" strokeWidth={1.8} />
                <span>{webMode ? t("nav.accountAndQuotaSettings") : t("nav.accountAndBalanceSettings")}</span>
            </button>
            {webMode ? (
                <>
                    <a
                        role="menuitem"
                        href={officialDownloadUrl(connection?.walletUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setPopoverOpen(false)}
                        className="app-menu-row flex w-full items-center gap-2 text-left text-muted-foreground no-underline transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                        <Monitor className="size-3.5 shrink-0" strokeWidth={1.8} />
                        <span>{t("nav.downloadDesktop")}</span>
                    </a>
                    <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => {
                            setPopoverOpen(false);
                            void account.disconnect();
                        }}
                        className="app-menu-row flex w-full items-center gap-2 text-left text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                        <LogOut className="size-3.5 shrink-0" strokeWidth={1.8} />
                        <span>{t("nav.signOut")}</span>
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
                placement={roomBesideSidebar ? "rightBottom" : "topLeft"}
                align={{ overflow: { adjustX: true, shiftX: true, shiftY: true } }}
                arrow={false}
                classNames={{ root: "app-menu-popup", container: "app-menu-surface" }}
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
