import { useBreakpoint } from "@/hooks/use-breakpoint";
import { ChevronsUpDown, LoaderCircle, UserRound } from "lucide-react";
import { useState } from "react";

import { AccountSettingsModal } from "@/components/account-settings/account-settings-modal";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { WorkspaceAccountBalancePopover } from "@/components/layout/workspace-account-balance-popover";
import { WorkspaceSidebarTooltip } from "@/components/layout/workspace-sidebar-tooltip";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import {
    bizPartnerLabel,
    findActiveBeefTVTeam,
    hasBeefTVTeamSpaces,
    isBeefTVAuthenticated,
    isBizEdition,
    safeAccountDisplayName,
} from "@/services/api/beeftv-connection";
import { useSettingsModalStore } from "@/stores/use-settings-modal-store";

export function WorkspaceSidebarAccount({ collapsed }: { collapsed: boolean }) {
    const { t } = useI18n();
    const [localOpen, setLocalOpen] = useState(false);
    const [popoverOpen, setPopoverOpen] = useState(false);
    const roomBesideSidebar = useBreakpoint().sm;
    const hostMounted = useSettingsModalStore((state) => state.hostMounted);
    const openSettings = useSettingsModalStore((state) => state.openSettings);
    const { connection, loading } = useBeefTVConnection();
    const connected = isBeefTVAuthenticated(connection);
    const pending = connection?.state === "pending" || connection?.state === "connecting";
    const hasTeams = connected && hasBeefTVTeamSpaces(connection);
    const showPopover = connected;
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

    const openAccountSettings = () => {
        setPopoverOpen(false);
        if (hostMounted) {
            openSettings("account");
            return;
        }
        setLocalOpen(true);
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
            aria-haspopup={showPopover ? "dialog" : "dialog"}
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
            {!collapsed && showPopover ? (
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

    return (
        <>
            <WorkspaceAccountBalancePopover
                open={popoverOpen}
                onOpenChange={setPopoverOpen}
                placement={roomBesideSidebar ? "rightBottom" : "topLeft"}
                onOpenAccountSettings={openAccountSettings}
            >
                {button}
            </WorkspaceAccountBalancePopover>
            {!hostMounted ? <AccountSettingsModal open={localOpen} initialSection="account" onClose={() => setLocalOpen(false)} /> : null}
        </>
    );
}
