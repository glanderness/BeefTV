import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { ChevronRight, CreditCard, Ellipsis, LogOut, Repeat2, UserRound } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { useI18n } from "@/i18n";
import { officialMembershipUrl } from "@/lib/official-site-urls";
import { beefTVConnectionLabel, bizExpiryPolicyLabel, formatInlinePartnerLabel, isBeefTVCreditsMode, isBeefTVUSDMode, isBizEdition, isBizExpiringSoon, isInternalPartnerUsername } from "@/services/api/beeftv-connection";
import type { CloudMediaQuota } from "@/services/api/web-edition";

import { AccountSpacePicker, AccountSpaceWarning, formatBizExpiryDate, workspaceBalance } from "./account-workspace-space-card";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

export function AccountLogin() {
    const { l } = useI18n();
    const { message } = useFeedback();
    const { connection, busy, connect, cancel, refresh } = useBeefTVConnection();
    const pending = connection?.state === "pending" || connection?.state === "connecting";
    const bizMode = isBizEdition(connection);
    const partnerInline = formatInlinePartnerLabel(connection);
    const uri = connection?.verificationUri;
    const copyAddress = async () => {
        if (!uri) return;
        try {
            await navigator.clipboard.writeText(uri);
            message.success(l("授权地址已复制", "Authorization link copied"));
        } catch {
            message.error(l("复制失败，请重试", "Copy failed. Please try again."));
        }
    };

    if (bizMode && !pending) {
        return (
            <section className="account-login">
                <BrandLogo className="account-login-mark" fallback={<UserRound size={32} />} />
                <h3>{connection?.partnerName?.trim() ? `${connection.partnerName.trim()} · ${l("企业版", "Enterprise")}` : l("企业版账号", "Enterprise Account")}</h3>
                <p role="status">
                    {l(
                        `请先在${partnerInline}中登录您的账号，再从软件入口进入 BeefTV，账号与积分将自动同步。`,
                        `Sign in to ${partnerInline} first, then launch BeefTV from there to sync your account and credits automatically.`,
                    )}
                </p>
                <div className="account-login-actions">
                    <Button variant="primary" loading={busy} onClick={() => void refresh()}>{l("刷新登录状态", "Refresh Sign-In Status")}</Button>
                </div>
            </section>
        );
    }

    return (
        <section className="account-login">
            <BrandLogo className="account-login-mark" fallback={<UserRound size={32} />} />
            <h3>{pending ? l("等待授权", "Waiting for Authorization") : l("BeefTV 账号", "BeefTV Account")}</h3>
            <p role="status">
                {!connection || connection.state === "disconnected"
                    ? l("登录后查看余额、用量并充值", "Sign in to view balance, usage, and top up")
                    : beefTVConnectionLabel(connection)}
            </p>
            <div className="account-login-actions">
                {pending ? (
                    <>
                        {uri ? <Button onClick={() => void copyAddress()}>{l("复制授权地址", "Copy Sign-In Link")}</Button> : null}
                        <Button variant="text" loading={busy} onClick={() => void cancel()}>{l("取消本次登录", "Cancel Sign-In")}</Button>
                    </>
                ) : (
                    <Button variant="primary" loading={busy} onClick={() => void connect()}>{l("登录", "Sign In")}</Button>
                )}
            </div>
        </section>
    );
}

type SummaryProps = {
    name: string;
    webMode: boolean;
    plan?: string;
    busy: boolean;
    syncFailed: boolean;
    onOpenActivity?: () => void;
    onOpenMembership?: () => void;
    onSwitch: () => void;
    onLogout: () => void;
};

export function AccountBalanceSummary({ name, webMode, plan, busy, syncFailed, onOpenActivity, onOpenMembership, onSwitch, onLogout }: SummaryProps) {
    const { locale, l } = useI18n();
    const { connection, openAccount, switchActiveSpace } = useBeefTVConnection();
    const [menuOpen, setMenuOpen] = useState(false);
    const menuTrigger = useRef<HTMLButtonElement>(null);
    const menuId = useId();

    // Dropdown's delayed autoFocus can steal focus back after a quick Escape.
    useEffect(() => {
        if (!menuOpen) return;
        const frame = requestAnimationFrame(() => {
            document.getElementById(menuId)?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
    }, [menuId, menuOpen]);

    const rawEmail = connection?.account?.email?.trim() || "";
    const bizMode = isBizEdition(connection);
    const email = rawEmail && !(bizMode && isInternalPartnerUsername(rawEmail)) ? rawEmail : "";
    const balance = workspaceBalance(connection);
    const isCreditsBalance = "unit" in balance && balance.unit === "credits";
    const isUSDBalance = "unit" in balance && balance.unit === "usd";
    const balanceText = balance.amount
        ? isCreditsBalance
            ? balance.value
            : isUSDBalance
                ? `$${balance.value}`
                : `¥ ${balance.value}`
        : balance.value;
    const creditsMode = isBeefTVCreditsMode(connection);
    const usdMode = isBeefTVUSDMode(connection);
    const expiryDate = creditsMode ? formatBizExpiryDate(connection?.nextExpiringAt) : "";
    const expiringCredits = typeof connection?.nextExpiringCredits === "number" && connection.nextExpiringCredits > 0
        ? Math.round(connection.nextExpiringCredits).toLocaleString(locale === "en" ? "en-US" : "zh-CN")
        : "";
    const expiringSoon = isBizExpiringSoon(connection);
    const expiryPolicyText = bizExpiryPolicyLabel(connection?.creditsExpiryPolicy);
    const spaceProps = { connection, busy, onSwitchSpace: switchActiveSpace };
    const handleManageMembership = () => {
        if (onOpenMembership) onOpenMembership();
        else window.open(officialMembershipUrl(connection?.walletUrl), "_blank", "noopener,noreferrer");
    };
    const actions: MenuProps["items"] = [
        webMode || onOpenMembership ? {
            key: "membership",
            label: l("管理会员", "Manage Plan"),
            icon: <CreditCard size={16} aria-hidden />,
            onClick: handleManageMembership,
        } : null,
        !bizMode ? { key: "switch", label: l("切换账号", "Switch Account"), icon: <Repeat2 size={16} aria-hidden />, onClick: onSwitch } : null,
        { key: "logout", label: l("退出登录", "Sign Out"), icon: <LogOut size={16} aria-hidden />, onClick: onLogout, danger: true },
    ];

    return (
        <section className="account-summary">
            <div
                className="account-balance-identity"
                onKeyDown={(event) => {
                    if (menuOpen && event.key === "Escape") {
                        event.stopPropagation();
                        setMenuOpen(false);
                        menuTrigger.current?.focus();
                    }
                }}
            >
                <span className="account-avatar" aria-hidden><UserRound size={19} strokeWidth={1.7} /></span>
                <div className="account-balance-identity-meta">
                    <div className="account-balance-identity-title-row">
                        <h3 title={name}>{name}</h3>
                        {plan ? <span className="account-balance-plan-badge">{plan}</span> : null}
                        {webMode && onOpenMembership ? (
                            <Button size="sm" variant="text" onClick={handleManageMembership}>
                                {l("管理会员", "Manage Plan")}
                            </Button>
                        ) : null}
                    </div>
                    {email && name !== email ? <p title={email}>{email}</p> : null}
                    {connection?.state !== "connected" ? <p role="status">{beefTVConnectionLabel(connection)}</p> : null}
                </div>
                <Dropdown
                    trigger={["click"]}
                    placement="rightTop"
                    // Keep focus inside the dialog even if its entrance finishes after the menu opens.
                    getPopupContainer={trigger => trigger.closest<HTMLElement>(".account-settings-modal") ?? trigger.ownerDocument.body}
                    align={{ overflow: { adjustX: true, shiftX: true, shiftY: true } }}
                    menu={{ id: menuId, items: actions }}
                    styles={{ root: { minWidth: 120, pointerEvents: "auto" } }}
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    disabled={busy}
                >
                    <Button
                        ref={menuTrigger}
                        variant="text"
                        aria-expanded={menuOpen}
                        aria-controls={menuOpen ? menuId : undefined}
                        aria-label={l("账号操作", "Account actions")}
                        aria-haspopup="menu"
                        icon={<Ellipsis size={18} />}
                    />
                </Dropdown>
            </div>
            <div className="account-balance-overview">
                <div className="account-balance-figures">
                    {connection?.activeTeamId ? <span className="account-balance-label">{balance.label}</span> : null}
                    <Button
                        className="account-balance-link"
                        variant="text"
                        aria-label={l(`余额与用量，${balance.label} ${balanceText}`, `Balance and usage, ${balance.label} ${balanceText}`)}
                        title={(creditsMode || webMode || usdMode) && onOpenActivity ? l("查看消费与充值明细", "View credits & usage history") : l("查看用量", "View usage")}
                        disabled={busy}
                        onClick={() => {
                            if ((creditsMode || webMode || usdMode) && onOpenActivity) onOpenActivity();
                            else void openAccount();
                        }}
                    >
                        <span className="account-balance-value" data-amount={balance.amount}>
                            {balanceText}
                        </span>
                    </Button>
                    {onOpenActivity ? (
                        <button
                            type="button"
                            className="account-balance-detail-trigger"
                            disabled={busy}
                            onClick={onOpenActivity}
                        >
                            <span>{l("明细", "History")}</span>
                            <ChevronRight size={13} aria-hidden="true" />
                        </button>
                    ) : null}
                </div>
                <AccountSpacePicker {...spaceProps} />
            </div>
            {creditsMode && expiringCredits && expiryDate ? (
                <p role="status" className={expiringSoon ? "account-balance-expiry account-balance-expiry-soon" : "account-balance-expiry"}>
                    {expiringSoon
                        ? l(`即将到期：${expiringCredits} 积分将于 ${expiryDate} 23:59 清零`, `Expiring soon: ${expiringCredits} credits expire on ${expiryDate} at 23:59`)
                        : l(`有效期：${expiryPolicyText}（最近 ${expiringCredits} 积分于 ${expiryDate} 到期）`, `Policy: ${expiryPolicyText} (${expiringCredits} credits expire on ${expiryDate})`)}
                </p>
            ) : null}
            {syncFailed ? <p role="status" className="account-balance-sync">{l("余额同步失败，当前展示上次记录", "Failed to refresh balance; showing last synced amount")}</p> : null}
            <AccountSpaceWarning {...spaceProps} />
        </section>
    );
}

export function AccountCloudQuota({ cloudQuota, isUSD = false, onOpenMembership }: { cloudQuota: CloudMediaQuota; isUSD?: boolean; onOpenMembership?: () => void }) {
    const { l } = useI18n();
    const limit = Number(cloudQuota.included_minutes_limit || 0);
    const used = Number(cloudQuota.included_minutes_used || 0);
    const pct = limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : 0;
    return (
        <section className="account-quota-card" data-testid="web-media-quota-card" aria-label={l("网页版云端处理额度", "Cloud media processing quota")}>
            <div className="account-quota-card-head">
                <span className="account-balance-label">
                    {l("云端影音处理额度", "Cloud Media Processing Quota")}{!cloudQuota.plan_name && cloudQuota.plan_code ? " · " + cloudQuota.plan_code : ""}
                </span>
                <div className="flex items-center gap-2">
                    <span className="account-quota-month tabular-nums">{cloudQuota.usage_month}</span>
                    {onOpenMembership ? (
                        <Button size="sm" variant="text" onClick={onOpenMembership}>
                            {l("升级 / 续费", "Upgrade")}
                        </Button>
                    ) : null}
                </div>
            </div>
            <div className="account-quota-main">
                <strong className="tabular-nums">
                    {l(
                        `已用 ${cloudQuota.included_minutes_used.toFixed(1)} / ${cloudQuota.included_minutes_limit} 分钟`,
                        `${cloudQuota.included_minutes_used.toFixed(1)} / ${cloudQuota.included_minutes_limit} min used`,
                    )}
                </strong>
                <span className="account-quota-used tabular-nums">
                    {l(`本月剩余 ${cloudQuota.included_minutes_remaining.toFixed(1)} 分钟`, `${cloudQuota.included_minutes_remaining.toFixed(1)} min remaining`)}
                    {cloudQuota.overage_minutes_used > 0 ? l(` · 超额 ${cloudQuota.overage_minutes_used.toFixed(1)} 分钟`, ` · Overage ${cloudQuota.overage_minutes_used.toFixed(1)} min`) : ""}
                </span>
            </div>
            <div className="account-quota-bar" role="progressbar" aria-label={l("本月已用额度", "Monthly usage")} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${pct}%` }} />
            </div>
            {isUSD ? (
                <p className="account-quota-pricing-text">
                    {l(
                        "用于云端转码、渲染与转写（AI 生成另计）· 超出部分从美元算力余额扣除 · 每月 1 日重置",
                        "For cloud rendering, transcoding & transcription (AI generation billed separately). Overage is charged to your USD balance. Resets on the 1st of each month.",
                    )}
                </p>
            ) : cloudQuota.pricing ? (
                <details className="account-quota-pricing-details">
                    <summary>{l("超额计费标准 · 每月 1 日重置", "Overage rates · Resets on the 1st of each month")}</summary>
                    <p className="account-quota-pricing-text tabular-nums">
                        {l(
                            `标准合成 ¥${cloudQuota.pricing.compose_standard_cny_per_min}/分 · 极速合成 ¥${cloudQuota.pricing.compose_top_speed_cny_per_min}/分 · 云剪辑 ¥${cloudQuota.pricing.edit_cny_per_min}/分 · 转写 ¥${cloudQuota.pricing.transcribe_cny_per_min}/分`,
                            `Standard render ¥${cloudQuota.pricing.compose_standard_cny_per_min}/min · Fast render ¥${cloudQuota.pricing.compose_top_speed_cny_per_min}/min · Cloud edit ¥${cloudQuota.pricing.edit_cny_per_min}/min · Transcription ¥${cloudQuota.pricing.transcribe_cny_per_min}/min`,
                        )}
                    </p>
                </details>
            ) : null}
        </section>
    );
}
