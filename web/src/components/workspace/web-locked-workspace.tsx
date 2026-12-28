import { useEffect, useState } from "react";
import {
    ArrowUp,
    Check,
    FolderKanban,
    Image,
    Lock,
    LogOut,
    Monitor,
    Plus,
    RefreshCw,
    Sparkles,
    X,
} from "lucide-react";

import { BrandLockup, BrandLogo } from "@/components/brand/brand-logo";
import { useI18n } from "@/i18n";
import { officialDownloadUrl, officialMembershipUrl } from "@/lib/official-site-urls";
import type { LocalUser, WebMembershipSummary } from "@/stores/use-user-store";
import {
    getWebEligiblePlanSpecs,
    getWebPreviewWorkflows,
} from "./web-auth-showcase";

function readInitialUpgradeModalOpen(): boolean {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("upgrade_modal") === "1";
}

export function WebLockedWorkspaceShell({
    user,
    membership,
    busy = false,
    notice = "",
    onRefreshMembership,
    onLogout,
}: {
    user: LocalUser | null;
    membership: WebMembershipSummary | null;
    busy?: boolean;
    notice?: string;
    onRefreshMembership: () => Promise<void> | void;
    onLogout: () => Promise<void> | void;
}) {
    const { locale, l } = useI18n();
    const eligiblePlans = getWebEligiblePlanSpecs(locale);
    const previewWorkflows = getWebPreviewWorkflows(locale);
    const downloadUrl = officialDownloadUrl();
    const membershipUrl = officialMembershipUrl();
    const [upgradeOpen, setUpgradeOpen] = useState(readInitialUpgradeModalOpen);
    const [accountMenuOpen, setAccountMenuOpen] = useState(false);

    useEffect(() => {
        if (!upgradeOpen && !accountMenuOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                setUpgradeOpen(false);
                setAccountMenuOpen(false);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [accountMenuOpen, upgradeOpen]);

    const displayName = user?.displayName || user?.username || l("BeefTV 用户", "BeefTV User");
    const planLabel = membership?.planName || membership?.planCode || l("Free 体验版", "Free Plan");
    const initialChar = displayName.trim().slice(0, 1).toUpperCase() || "B";

    const openUpgrade = () => {
        setAccountMenuOpen(false);
        setUpgradeOpen(true);
    };

    return (
        <div className="web-guest-shell web-locked-shell" data-testid="web-locked-workspace">
            <aside className="web-guest-sidebar" aria-label={l("BeefTV 工作区导航", "BeefTV Workspace Navigation")}>
                <div>
                    <div className="flex items-center gap-2.5 px-2 py-1">
                        <BrandLockup theme="dark" width={98}>
                            <BrandLogo
                                theme="dark"
                                className="size-6 shrink-0"
                                fallback={<span className="font-bold text-white">B</span>}
                                alt="BeefTV"
                            />
                            <span className="text-[15px] font-semibold tracking-tight text-white">BeefTV</span>
                        </BrandLockup>
                        <span className="web-auth-brand-badge">Web</span>
                    </div>

                    <nav className="web-guest-nav-list">
                        <button type="button" className="web-guest-nav-btn is-primary" onClick={openUpgrade}>
                            <Plus size={15} />
                            <span>{l("开始创作", "Create")}</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={openUpgrade}>
                            <FolderKanban size={15} />
                            <span>{l("云端项目", "Cloud Projects")}</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={openUpgrade}>
                            <Image size={15} />
                            <span>{l("个人与团队资产", "Assets")}</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={openUpgrade}>
                            <Sparkles size={15} />
                            <span>{l("导演技能", "Director Skills")}</span>
                        </button>
                    </nav>
                </div>

                <div className="web-locked-sidebar-footer">
                    <a className="web-guest-desktop-pill" href={downloadUrl} target="_blank" rel="noopener noreferrer">
                        <span className="flex items-center gap-2">
                            <Monitor size={14} />
                            <span>{l("免费下载桌面端", "Download Desktop App")}</span>
                        </span>
                        <span className="text-[11px] text-white/55">Mac / Win</span>
                    </a>

                    <div className="web-locked-account-wrap">
                        <button
                            type="button"
                            className="web-locked-account-btn"
                            aria-expanded={accountMenuOpen}
                            onClick={() => setAccountMenuOpen((prev) => !prev)}
                        >
                            <span className="web-locked-avatar" aria-hidden="true">
                                {initialChar}
                            </span>
                            <span className="web-locked-account-meta">
                                <strong>{displayName}</strong>
                                <span>{planLabel}</span>
                            </span>
                        </button>

                        {accountMenuOpen ? (
                            <div className="web-locked-account-popover app-menu-surface app-menu-dark workspace-popup-enter" role="menu">
                                <div className="web-locked-popover-head">
                                    <strong>{displayName}</strong>
                                    <span className="web-auth-user-tier">{planLabel}</span>
                                </div>
                                <button type="button" className="app-menu-row web-locked-popover-item is-highlight" onClick={openUpgrade}>
                                    <Sparkles size={14} />
                                    <span>{l("升级解锁网页版", "Upgrade for Web Studio")}</span>
                                </button>
                                <button
                                    type="button"
                                    className="app-menu-row web-locked-popover-item"
                                    disabled={busy}
                                    onClick={() => {
                                        setAccountMenuOpen(false);
                                        void onRefreshMembership();
                                    }}
                                >
                                    <RefreshCw size={14} />
                                    <span>{busy ? l("刷新中…", "Refreshing…") : l("刷新会员权益", "Refresh plan status")}</span>
                                </button>
                                <button
                                    type="button"
                                    className="app-menu-row web-locked-popover-item"
                                    disabled={busy}
                                    onClick={() => void onLogout()}
                                >
                                    <LogOut size={14} />
                                    <span>{l("退出登录", "Sign out")}</span>
                                </button>
                            </div>
                        ) : null}
                    </div>
                </div>
            </aside>

            <div className="web-guest-main">
                <header className="web-guest-topbar">
                    <span className="web-locked-top-tier">
                        <Lock size={12} />
                        <span>{planLabel}</span>
                    </span>
                    <a className="web-guest-topbar-link" href={downloadUrl} target="_blank" rel="noopener noreferrer">
                        <Monitor size={14} />
                        <span>{l("桌面端", "Desktop")}</span>
                    </a>
                    <button type="button" className="web-guest-topbar-cta" onClick={openUpgrade}>
                        {l("升级云空间", "Upgrade")}
                    </button>
                </header>

                <main className="web-locked-stage">
                    <h1 className="web-guest-hero-title">
                        {l(<>和 <em>BeefTV Agent</em> 一起搞创作</>, <>Create films with <em>BeefTV Agent</em></>)}
                    </h1>

                    <div className="web-locked-composer-group">
                        <div className="web-locked-upgrade-dock" role="region" aria-label={l("网页版会员升级提示", "Web Studio upgrade notice")}>
                            <div className="web-locked-upgrade-copy">
                                <span className="web-locked-upgrade-icon" aria-hidden="true">
                                    <Lock size={14} />
                                </span>
                                <div>
                                    <strong>{l(`${planLabel}暂未开通网页版`, `Web Studio is not included in ${planLabel}`)}</strong>
                                    <span>{l("升级已包含网页版权益的套餐后即可解锁云端画布、模型生成与云剪辑导出", "Upgrade to unlock the browser canvas, multi-model generation, and cloud timeline export")}</span>
                                </div>
                            </div>
                            <button type="button" className="web-locked-upgrade-btn" onClick={openUpgrade}>
                                {l("立即升级", "Upgrade Now")}
                            </button>
                        </div>

                        <button
                            type="button"
                            className="web-locked-composer"
                            aria-label={l("输入框已锁定，点击升级解锁网页版", "Composer locked — click to upgrade")}
                            onClick={openUpgrade}
                        >
                            <div className="web-locked-composer-placeholder">
                                {l(
                                    "升级已包含网页版权益的套餐后，可在此输入创意脚本、短剧分镜或上传参考视频…",
                                    "Upgrade to enter your script, storyboard, or reference clips right in the browser…",
                                )}
                            </div>
                            <div className="web-guest-composer-bar">
                                <span className="web-locked-status-pill">
                                    <Lock size={12} />
                                    <span>{l("工作区已锁定 · 点击升级", "Workspace locked · Click to upgrade")}</span>
                                </span>
                                <span className="web-locked-send-disabled" aria-hidden="true">
                                    <ArrowUp size={15} />
                                </span>
                            </div>
                        </button>
                    </div>

                    <div className="web-guest-pills">
                        {previewWorkflows.map((label) => (
                            <button key={label} type="button" className="web-guest-pill is-locked" onClick={openUpgrade}>
                                / {label}
                            </button>
                        ))}
                    </div>

                    <div className="web-locked-footnote">
                        <a href={downloadUrl} target="_blank" rel="noopener noreferrer">
                            {l("暂不升级？免费下载桌面端继续本地创作", "Prefer local? Download the free Desktop app")}
                        </a>
                        <span>·</span>
                        <button type="button" onClick={() => void onRefreshMembership()} disabled={busy}>
                            {busy ? l("刷新权限中…", "Refreshing…") : l("我已开通，刷新权限", "Already upgraded? Refresh")}
                        </button>
                    </div>
                </main>
            </div>

            {upgradeOpen ? (
                <div
                    className="web-guest-modal-backdrop"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="web-upgrade-modal-title"
                    onClick={(event) => {
                        if (event.target === event.currentTarget) setUpgradeOpen(false);
                    }}
                >
                    <div className="web-upgrade-modal" data-testid="web-upgrade-modal">
                        <button
                            type="button"
                            className="web-guest-modal-close"
                            aria-label={l("关闭升级弹窗", "Close upgrade dialog")}
                            onClick={() => setUpgradeOpen(false)}
                        >
                            <X size={16} />
                        </button>

                        <div className="web-auth-brand-row web-login-brand-compact">
                            <BrandLogo
                                theme="dark"
                                fallback={<span className="font-bold text-white">B</span>}
                                alt="BeefTV"
                            />
                            <span id="web-upgrade-modal-title" className="web-auth-brand-name">{l("升级 BeefTV 网页版", "Upgrade to BeefTV Web Studio")}</span>
                        </div>

                        <div className="web-auth-user-pill" style={{ marginTop: 8 }}>
                            <span>{displayName}</span>
                            <span className="web-auth-user-tier">{planLabel}</span>
                        </div>

                        <div className="web-auth-plan-grid">
                            {eligiblePlans.map((plan) => (
                                <div
                                    key={plan.code}
                                    className={`web-auth-plan-card${plan.code === "studio" ? " is-featured" : ""}`}
                                >
                                    <div className="web-auth-plan-head">
                                        <strong>{plan.name}</strong>
                                        {plan.highlight ? <span className="web-upgrade-badge">{plan.highlight}</span> : null}
                                    </div>
                                    <div className="web-auth-plan-price">
                                        <strong>{plan.price}</strong>
                                        <span>{plan.period}</span>
                                    </div>
                                    <p className="web-auth-plan-meta">
                                        <Check size={12} className="inline mr-1 opacity-75" />
                                        {plan.storage}
                                    </p>
                                    <p className="web-auth-plan-meta">
                                        <Check size={12} className="inline mr-1 opacity-75" />
                                        {plan.cloudMinutes}
                                    </p>
                                </div>
                            ))}
                        </div>

                        {notice ? <div className="web-auth-error">{notice}</div> : null}

                        <div className="web-auth-actions" style={{ marginTop: 20 }}>
                            <button
                                type="button"
                                className="web-auth-cta-primary"
                                onClick={() => window.open(membershipUrl, "_blank", "noopener,noreferrer")}
                            >
                                {l("前往 BeefTV 升级会员", "Upgrade Plan on BeefTV")}
                            </button>
                            <div className="web-auth-actions-row">
                                <button
                                    type="button"
                                    className="web-auth-cta-secondary"
                                    disabled={busy}
                                    onClick={() => void onRefreshMembership()}
                                >
                                    {busy ? l("刷新中…", "Refreshing…") : l("我已开通，刷新进入", "Already upgraded? Enter")}
                                </button>
                                <a
                                    className="web-auth-cta-secondary"
                                    href={downloadUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    {l("免费下载桌面端", "Download Desktop App")}
                                </a>
                            </div>
                        </div>

                        <div className="web-login-footer" style={{ marginTop: 18 }}>
                            <button type="button" className="web-login-footer-btn" disabled={busy} onClick={() => void onLogout()}>
                                {l("切换其他账号", "Switch account")}
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
