import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { ChevronRight, CreditCard, Ellipsis, LogOut, Repeat2, UserRound } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { beefTVConnectionLabel, bizExpiryPolicyLabel, formatInlinePartnerLabel, isBeefTVCreditsMode, isBizEdition, isBizExpiringSoon, isInternalPartnerUsername } from "@/services/api/beeftv-connection";
import type { CloudMediaQuota } from "@/services/api/web-edition";

import { AccountSpacePicker, AccountSpaceWarning, formatBizExpiryDate, workspaceBalance } from "./account-workspace-space-card";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

export function AccountLogin() {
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
            message.success("授权地址已复制");
        } catch {
            message.error("复制失败，请重试");
        }
    };

    if (bizMode && !pending) {
        return (
            <section className="account-login">
                <BrandLogo className="account-login-mark" fallback={<UserRound size={32} />} />
                <h3>{connection?.partnerName?.trim() ? `${connection.partnerName.trim()} · 企业版` : "企业版账号"}</h3>
                <p role="status">
                    请先在{partnerInline}中登录您的账号，再从软件入口进入 BeefTV，账号与积分将自动同步。
                </p>
                <div className="account-login-actions">
                    <Button variant="primary" loading={busy} onClick={() => void refresh()}>刷新登录状态</Button>
                </div>
            </section>
        );
    }

    return (
        <section className="account-login">
            <BrandLogo className="account-login-mark" fallback={<UserRound size={32} />} />
            <h3>{pending ? "等待授权" : "BeefTV 账号"}</h3>
            <p role="status">
                {!connection || connection.state === "disconnected"
                    ? "登录后查看余额、用量并充值"
                    : beefTVConnectionLabel(connection)}
            </p>
            <div className="account-login-actions">
                {pending ? (
                    <>
                        {uri ? <Button onClick={() => void copyAddress()}>复制授权地址</Button> : null}
                        <Button variant="text" loading={busy} onClick={() => void cancel()}>取消本次登录</Button>
                    </>
                ) : (
                    <Button variant="primary" loading={busy} onClick={() => void connect()}>登录</Button>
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
    onSwitch: () => void;
    onLogout: () => void;
};

export function AccountBalanceSummary({ name, webMode, plan, busy, syncFailed, onOpenActivity, onSwitch, onLogout }: SummaryProps) {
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
    const balanceText = balance.amount ? (isCreditsBalance ? balance.value : `¥ ${balance.value}`) : balance.value;
    const creditsMode = isBeefTVCreditsMode(connection);
    const expiryDate = creditsMode ? formatBizExpiryDate(connection?.nextExpiringAt) : "";
    const expiringCredits = typeof connection?.nextExpiringCredits === "number" && connection.nextExpiringCredits > 0
        ? Math.round(connection.nextExpiringCredits).toLocaleString("zh-CN")
        : "";
    const expiringSoon = isBizExpiringSoon(connection);
    const expiryPolicyText = bizExpiryPolicyLabel(connection?.creditsExpiryPolicy);
    const spaceProps = { connection, busy, onSwitchSpace: switchActiveSpace };
    const actions: MenuProps["items"] = [
        webMode ? {
            key: "membership",
            label: "管理会员",
            icon: <CreditCard size={16} aria-hidden />,
            onClick: () => window.open("https://beeftv.cn/console/membership", "_blank", "noopener,noreferrer"),
        } : null,
        !bizMode ? { key: "switch", label: "切换账号", icon: <Repeat2 size={16} aria-hidden />, onClick: onSwitch } : null,
        { key: "logout", label: "退出登录", icon: <LogOut size={16} aria-hidden />, onClick: onLogout, danger: true },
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
                        aria-label="账号操作"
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
                        aria-label={`余额与用量，${balance.label} ${balanceText}`}
                        title={creditsMode && onOpenActivity ? "查看消费与积分明细" : "查看用量"}
                        disabled={busy}
                        onClick={() => {
                            if (creditsMode && onOpenActivity) onOpenActivity();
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
                            <span>明细</span>
                            <ChevronRight size={13} aria-hidden="true" />
                        </button>
                    ) : null}
                </div>
                <AccountSpacePicker {...spaceProps} />
            </div>
            {creditsMode && expiringCredits && expiryDate ? (
                <p role="status" className={expiringSoon ? "account-balance-expiry account-balance-expiry-soon" : "account-balance-expiry"}>
                    {expiringSoon
                        ? `即将到期：${expiringCredits} 积分将于 ${expiryDate} 23:59 清零`
                        : `有效期：${expiryPolicyText}（最近 ${expiringCredits} 积分于 ${expiryDate} 到期）`}
                </p>
            ) : null}
            {syncFailed ? <p role="status" className="account-balance-sync">余额同步失败，当前展示上次记录</p> : null}
            <AccountSpaceWarning {...spaceProps} />
        </section>
    );
}

export function AccountCloudQuota({ cloudQuota }: { cloudQuota: CloudMediaQuota }) {
    const limit = Number(cloudQuota.included_minutes_limit || 0);
    const used = Number(cloudQuota.included_minutes_used || 0);
    const pct = limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : 0;
    return (
        <section className="account-quota-card" data-testid="web-media-quota-card" aria-label="网页版云端处理额度">
            <div className="account-quota-card-head">
                <span className="account-balance-label">
                    云端影音处理额度{!cloudQuota.plan_name && cloudQuota.plan_code ? " · " + cloudQuota.plan_code : ""}
                </span>
                <span className="account-quota-month tabular-nums">{cloudQuota.usage_month}</span>
            </div>
            <div className="account-quota-main">
                <strong className="tabular-nums">
                    剩余 {cloudQuota.included_minutes_remaining.toFixed(1)} / {cloudQuota.included_minutes_limit} 分钟
                </strong>
                <span className="account-quota-used tabular-nums">
                    本月已用 {cloudQuota.included_minutes_used.toFixed(1)} 分钟
                    {cloudQuota.overage_minutes_used > 0 ? ` · 超额 ${cloudQuota.overage_minutes_used.toFixed(1)} 分钟` : ""}
                </span>
            </div>
            <div className="account-quota-bar" role="progressbar" aria-label="本月已用额度" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${pct}%` }} />
            </div>
            {cloudQuota.pricing ? (
                <details className="account-quota-pricing-details">
                    <summary>超额计费标准 · 每月 1 日重置</summary>
                    <p className="account-quota-pricing-text tabular-nums">
                        {`标准合成 ¥${cloudQuota.pricing.compose_standard_cny_per_min}/分 · 极速合成 ¥${cloudQuota.pricing.compose_top_speed_cny_per_min}/分 · 云剪辑 ¥${cloudQuota.pricing.edit_cny_per_min}/分 · 转写 ¥${cloudQuota.pricing.transcribe_cny_per_min}/分`}
                    </p>
                </details>
            ) : null}
        </section>
    );
}
