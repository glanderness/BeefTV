import { cloneElement, isValidElement, useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Check, ChevronRight, LogOut, Monitor, RefreshCw, Settings } from "lucide-react";

import {
    accountSpaceOptions,
    workspaceBalance,
} from "@/components/account-settings/account-workspace-space-card";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { Popover, type PopupPlacement } from "@/components/ui/base/popover";
import { useI18n } from "@/i18n";
import { officialDownloadUrl } from "@/lib/official-site-urls";
import { cn } from "@/lib/utils";
import {
    findActiveBeefTVTeam,
    hasBeefTVTeamSpaces,
    isBeefTVAuthenticated,
    isBeefTVCreditsMode,
    isBeefTVUSDMode,
    safeAccountDisplayName,
    teamSpaceInvalidReasonLabel,
    type BeefTVConnectionSummary,
} from "@/services/api/beeftv-connection";
import { getWebMediaQuota, type CloudMediaQuota } from "@/services/api/web-edition";
import { isWebWorkspaceMode } from "@/services/workspace-mode";

const OPEN_REFRESH_THROTTLE_MS = 15_000;
let sharedLastBalanceRefreshAt = 0;
let sharedLastQuotaRefreshAt = 0;

export type CompactBalancePill = {
    text: string;
    label: string;
    isLow: boolean;
    isTeamLimit: boolean;
    isTeamSpace: boolean;
};

function parseDisplayNumber(raw: string): number | null {
    const cleaned = raw.replace(/,/g, "").replace(/[^\d.-]/g, "");
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
}

function formatGroupedAmount(raw: string, locale: string): string {
    const num = parseDisplayNumber(raw);
    if (num === null) return raw;
    return num.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatCompactBalancePill(
    connection: BeefTVConnectionSummary | null | undefined,
): CompactBalancePill | null {
    if (!isBeefTVAuthenticated(connection)) return null;
    const info = workspaceBalance(connection ?? null);
    if (!info.amount) return null;

    const activeTeamId = connection?.activeTeamId?.trim() || "";
    const activeTeam = activeTeamId ? findActiveBeefTVTeam(connection) : undefined;
    const isTeamSpace = Boolean(activeTeamId);
    const isTeamLimit = Boolean(
        isTeamSpace &&
            activeTeam &&
            activeTeam.hasLimit &&
            !(activeTeam.role === "owner" || activeTeam.role === "admin"),
    );

    const unit = "unit" in info ? info.unit : "cny";
    const num = parseDisplayNumber(info.value);
    let text: string;
    let isLow = !isTeamSpace && connection?.balance === "zero";

    if (unit === "usd" || (!isTeamSpace && isBeefTVUSDMode(connection))) {
        text = `$${formatGroupedAmount(info.value, "en-US")}`;
        if (num !== null && num < 1) isLow = true;
    } else if (unit === "credits" || (!isTeamSpace && isBeefTVCreditsMode(connection))) {
        text = info.value;
        if (num !== null && num < 100) isLow = true;
    } else {
        text = `¥${formatGroupedAmount(info.value, "zh-CN")}`;
        if (num !== null && num < 5) isLow = true;
    }

    return {
        text,
        label: info.label,
        isLow,
        isTeamLimit,
        isTeamSpace,
    };
}

type WorkspaceAccountBalancePopoverProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    placement: PopupPlacement;
    onOpenAccountSettings: () => void;
    children: ReactNode;
    trigger?: "click" | ("hover" | "click")[];
};

export function WorkspaceAccountBalancePopover({
    open,
    onOpenChange,
    placement,
    onOpenAccountSettings,
    children,
    trigger = ["hover", "click"],
}: WorkspaceAccountBalancePopoverProps) {
    const { t } = useI18n();
    const account = useBeefTVConnection();
    const { connection, busy, balanceRefreshFailed } = account;
    const [quotaState, setQuotaState] = useState<{ spaceKey: string; quota: CloudMediaQuota } | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const pinnedRef = useRef(false);
    const hoverOpenedRef = useRef(false);

    const webMode = isWebWorkspaceMode();
    const connected = isBeefTVAuthenticated(connection);
    const hasTeams = connected && hasBeefTVTeamSpaces(connection);
    const activeTeamId = connection?.activeTeamId?.trim() || "";
    const activeTeam = findActiveBeefTVTeam(connection);
    const activeInvalid = Boolean(connection?.activeTeamInvalidReason);
    const name = safeAccountDisplayName(connection);
    const pill = formatCompactBalancePill(connection);
    const balanceInfo = workspaceBalance(connection ?? null);
    const spaceLabel = activeTeamId
        ? (activeInvalid ? t("nav.teamUnavailable") : (connection?.activeTeamName || activeTeam?.name || activeTeamId))
        : t("common.personal");
    const cloudQuota = quotaState && quotaState.spaceKey === activeTeamId ? quotaState.quota : null;

    const triggerBalanceRefresh = useCallback(async (force = false) => {
        if (!connected) return;
        const now = Date.now();
        if (!force && now - sharedLastBalanceRefreshAt < OPEN_REFRESH_THROTTLE_MS) return;
        sharedLastBalanceRefreshAt = now;
        setRefreshing(true);
        try {
            await account.refreshBalance();
        } catch {
            sharedLastBalanceRefreshAt = 0;
        } finally {
            setRefreshing(false);
        }
    }, [account, connected]);

    useEffect(() => {
        if (!open) {
            pinnedRef.current = false;
            hoverOpenedRef.current = false;
            return;
        }
        if (!connected) return;
        void triggerBalanceRefresh(false);
    }, [open, connected, activeTeamId, triggerBalanceRefresh]);

    useEffect(() => {
        if (!webMode || !connected || !open) return;
        const now = Date.now();
        if (quotaState?.spaceKey === activeTeamId && now - sharedLastQuotaRefreshAt < OPEN_REFRESH_THROTTLE_MS) {
            return;
        }
        sharedLastQuotaRefreshAt = now;
        const controller = new AbortController();
        void getWebMediaQuota(controller.signal)
            .then((res) => {
                if (!controller.signal.aborted) {
                    setQuotaState({ spaceKey: activeTeamId, quota: res.quota });
                }
            })
            .catch(() => {
                sharedLastQuotaRefreshAt = 0;
            });
        return () => controller.abort();
    }, [webMode, connected, open, activeTeamId, quotaState?.spaceKey]);

    const handleOpenChange = useCallback((next: boolean) => {
        if (next) {
            if (!pinnedRef.current) hoverOpenedRef.current = true;
            onOpenChange(true);
            return;
        }
        pinnedRef.current = false;
        hoverOpenedRef.current = false;
        onOpenChange(false);
    }, [onOpenChange]);

    // Prevent hover-then-click inversion: clicking a hover-opened popover pins it open instead of closing it.
    const triggerList = Array.isArray(trigger) ? trigger : [trigger];
    const hasHoverAndClick = triggerList.includes("hover") && triggerList.includes("click");
    const wrappedTrigger = hasHoverAndClick && isValidElement<Record<string, unknown>>(children)
        ? cloneElement(children as ReactElement<Record<string, unknown>>, {
            onClick: (event: unknown) => {
                const origOnClick = (children.props as { onClick?: (e: unknown) => void }).onClick;
                origOnClick?.(event);
                if (open && hoverOpenedRef.current && !pinnedRef.current) {
                    pinnedRef.current = true;
                    hoverOpenedRef.current = false;
                    // Keep open by canceling the Popover toggle on the next microtask/frame via controlled prop.
                    queueMicrotask(() => onOpenChange(true));
                    return;
                }
                if (!open) {
                    pinnedRef.current = true;
                    hoverOpenedRef.current = false;
                }
            },
        })
        : children;

    const handleSwitch = async (nextTeamId: string) => {
        if (busy) return;
        if (nextTeamId === activeTeamId) {
            onOpenChange(false);
            return;
        }
        const ok = await account.switchActiveSpace(nextTeamId);
        if (ok) {
            onOpenChange(false);
        }
    };

    const quotaPct = cloudQuota && cloudQuota.included_minutes_limit > 0
        ? Math.max(0, Math.min(100, (cloudQuota.included_minutes_used / cloudQuota.included_minutes_limit) * 100))
        : 0;

    const popoverContent = (
        <div
            className="w-[276px] max-w-[calc(100vw-38px)] max-h-[calc(100dvh-40px)] overflow-y-auto"
            role="dialog"
            aria-label={t("nav.switchWorkspaceAria")}
        >
            <div className="mx-1 mb-1.5 rounded-lg bg-foreground/[0.045] px-3 py-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">{name}</span>
                    <div className="flex shrink-0 items-center gap-1">
                        {cloudQuota ? (
                            <span className="rounded-full bg-foreground/8 px-1.5 py-0.5 text-[var(--fs-tiny)] font-medium text-foreground/75">
                                {cloudQuota.plan_name || cloudQuota.plan_code}
                            </span>
                        ) : null}
                        <span className="rounded-full bg-foreground/8 px-1.5 py-0.5 text-[var(--fs-tiny)] font-medium text-foreground/75">
                            {spaceLabel}
                        </span>
                    </div>
                </div>
                {connection?.account?.email && connection.account.email !== name ? (
                    <div className="mt-0.5 truncate text-[var(--fs-tiny)] text-muted-foreground">{connection.account.email}</div>
                ) : null}

                <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-foreground/[0.07] pt-2">
                    <div className="min-w-0">
                        <div className="text-[var(--fs-tiny)] text-muted-foreground">{balanceInfo.label}</div>
                        <div
                            className={cn(
                                "mt-0.5 text-base font-semibold leading-tight tabular-nums",
                                pill?.isLow
                                    ? "text-amber-500 dark:text-amber-400"
                                    : "text-foreground",
                            )}
                        >
                            {pill ? pill.text : balanceInfo.value}
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => void triggerBalanceRefresh(true)}
                        disabled={refreshing}
                        aria-label={t("nav.refreshBalance")}
                        title={t("nav.refreshBalance")}
                        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground disabled:opacity-50"
                    >
                        <RefreshCw className={cn("size-3.5", refreshing && "motion-safe:animate-spin")} strokeWidth={1.8} />
                    </button>
                </div>

                {pill?.isLow ? (
                    <div className="mt-1.5 text-[var(--fs-tiny)] text-amber-600 dark:text-amber-400">
                        {pill.isTeamLimit ? t("nav.lowTeamLimitHint") : t("nav.lowBalanceHint")}
                    </div>
                ) : null}
                {balanceRefreshFailed ? (
                    <div className="mt-1 text-[var(--fs-tiny)] text-muted-foreground">
                        {t("nav.balanceRefreshFailed")}
                    </div>
                ) : null}

                {webMode && cloudQuota ? (
                    <>
                        <div className="mt-2 flex items-center justify-between gap-2 text-[var(--fs-tiny)] text-muted-foreground tabular-nums">
                            <span>{t("nav.cloudMinutesRemaining", { remaining: cloudQuota.included_minutes_remaining.toFixed(1), limit: cloudQuota.included_minutes_limit })}</span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-foreground/10">
                            <div className="h-full rounded-full bg-foreground/80" style={{ width: `${quotaPct}%` }} />
                        </div>
                    </>
                ) : null}
            </div>

            {hasTeams ? (
                <>
                    <div className="px-2.5 pb-1 pt-0.5 text-[var(--fs-tiny)] text-muted-foreground">
                        {t("nav.switchBillingSpaceHint")}
                    </div>
                    {activeInvalid ? (
                        <div className="mx-1 mb-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-xs leading-4 text-amber-600 dark:text-amber-400">
                            {t("nav.teamPausedHint", { reason: teamSpaceInvalidReasonLabel(connection?.activeTeamInvalidReason) })}
                        </div>
                    ) : null}
                    <div className="flex max-h-[min(50dvh,256px)] flex-col gap-0.5 overflow-y-auto" role="menu">
                        {accountSpaceOptions(connection ?? null).map((option) => {
                            const selected = activeTeamId === option.value;
                            return (
                                <button
                                    key={option.value}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    disabled={busy || option.disabled}
                                    onClick={() => void handleSwitch(option.value)}
                                    title={option.title}
                                    className="app-menu-row w-full min-w-0 shrink-0 items-center gap-2 text-left disabled:opacity-50"
                                    style={{ display: "grid", width: "100%", gridTemplateColumns: "15px minmax(0, 1fr) auto 16px" }}
                                >
                                    <option.icon size={15} className="shrink-0 text-muted-foreground" aria-hidden />
                                    <span className="min-w-0 truncate">{option.label}</span>
                                    <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">{option.detail}</span>
                                    <span className="inline-flex w-4 shrink-0 items-center justify-center" aria-hidden>
                                        {selected ? <Check size={14} /> : null}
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
                onClick={() => {
                    onOpenChange(false);
                    onOpenAccountSettings();
                }}
                className="app-menu-row flex w-full items-center gap-2 text-left text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
            >
                <Settings className="size-4 shrink-0" strokeWidth={1.8} />
                <span className="min-w-0 flex-1 truncate">{webMode ? t("nav.accountAndQuotaSettings") : t("nav.accountAndBalanceSettings")}</span>
                <ChevronRight className="size-3.5 shrink-0 opacity-60" strokeWidth={1.8} aria-hidden="true" />
            </button>

            {webMode ? (
                <>
                    <a
                        href={officialDownloadUrl(connection?.walletUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => onOpenChange(false)}
                        className="app-menu-row flex w-full items-center gap-2 text-left text-muted-foreground no-underline transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                        <Monitor className="size-3.5 shrink-0" strokeWidth={1.8} />
                        <span className="min-w-0 flex-1 truncate">{t("nav.downloadDesktop")}</span>
                    </a>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                            onOpenChange(false);
                            void account.disconnect();
                        }}
                        className="app-menu-row flex w-full items-center gap-2 text-left text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                        <LogOut className="size-3.5 shrink-0" strokeWidth={1.8} />
                        <span className="min-w-0 flex-1 truncate">{t("nav.signOut")}</span>
                    </button>
                </>
            ) : null}
        </div>
    );

    return (
        <Popover
            open={open}
            onOpenChange={handleOpenChange}
            trigger={trigger}
            mouseEnterDelay={0.12}
            mouseLeaveDelay={0.18}
            placement={placement}
            align={{ overflow: { adjustX: true, shiftX: true, shiftY: true } }}
            arrow={false}
            classNames={{ root: "app-menu-popup", container: "app-menu-surface" }}
            content={popoverContent}
        >
            {wrappedTrigger}
        </Popover>
    );
}
