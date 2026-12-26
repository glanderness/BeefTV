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
import type { LocalUser, WebMembershipSummary } from "@/stores/use-user-store";
import {
    BEEFTV_CONSOLE_MEMBERSHIP_URL,
    BEEFTV_DOWNLOAD_URL,
    WEB_ELIGIBLE_PLAN_SPECS,
    WEB_PREVIEW_WORKFLOWS,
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

    const displayName = user?.displayName || user?.username || "BeefTV 用户";
    const planLabel = membership?.planName || membership?.planCode || "Free 体验版";
    const initialChar = displayName.trim().slice(0, 1).toUpperCase() || "B";

    const openUpgrade = () => {
        setAccountMenuOpen(false);
        setUpgradeOpen(true);
    };

    return (
        <div className="web-guest-shell web-locked-shell" data-testid="web-locked-workspace">
            <aside className="web-guest-sidebar" aria-label="BeefTV 工作区导航">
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
                            <span>开始创作</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={openUpgrade}>
                            <FolderKanban size={15} />
                            <span>云端项目</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={openUpgrade}>
                            <Image size={15} />
                            <span>个人与团队资产</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={openUpgrade}>
                            <Sparkles size={15} />
                            <span>导演技能</span>
                        </button>
                    </nav>
                </div>

                <div className="web-locked-sidebar-footer">
                    <a className="web-guest-desktop-pill" href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                        <span className="flex items-center gap-2">
                            <Monitor size={14} />
                            <span>免费下载桌面端</span>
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
                                    <span>升级解锁网页版</span>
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
                                    <span>{busy ? "刷新中…" : "刷新会员权益"}</span>
                                </button>
                                <button
                                    type="button"
                                    className="app-menu-row web-locked-popover-item"
                                    disabled={busy}
                                    onClick={() => void onLogout()}
                                >
                                    <LogOut size={14} />
                                    <span>退出登录</span>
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
                    <a className="web-guest-topbar-link" href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                        <Monitor size={14} />
                        <span>桌面端</span>
                    </a>
                    <button type="button" className="web-guest-topbar-cta" onClick={openUpgrade}>
                        升级云空间
                    </button>
                </header>

                <main className="web-locked-stage">
                    <h1 className="web-guest-hero-title">
                        和 <em>BeefTV Agent</em> 一起搞创作
                    </h1>

                    <div className="web-locked-composer-group">
                        <div className="web-locked-upgrade-dock" role="region" aria-label="网页版会员升级提示">
                            <div className="web-locked-upgrade-copy">
                                <span className="web-locked-upgrade-icon" aria-hidden="true">
                                    <Lock size={14} />
                                </span>
                                <div>
                                    <strong>{planLabel}暂未开通网页版</strong>
                                    <span>升级已包含网页版权益的套餐后即可解锁云端画布、模型生成与云剪辑导出</span>
                                </div>
                            </div>
                            <button type="button" className="web-locked-upgrade-btn" onClick={openUpgrade}>
                                立即升级
                            </button>
                        </div>

                        <button
                            type="button"
                            className="web-locked-composer"
                            aria-label="输入框已锁定，点击升级解锁网页版"
                            onClick={openUpgrade}
                        >
                            <div className="web-locked-composer-placeholder">
                                升级已包含网页版权益的套餐后，可在此输入创意脚本、短剧分镜或上传参考视频…
                            </div>
                            <div className="web-guest-composer-bar">
                                <span className="web-locked-status-pill">
                                    <Lock size={12} />
                                    <span>工作区已锁定 · 点击升级</span>
                                </span>
                                <span className="web-locked-send-disabled" aria-hidden="true">
                                    <ArrowUp size={15} />
                                </span>
                            </div>
                        </button>
                    </div>

                    <div className="web-guest-pills">
                        {WEB_PREVIEW_WORKFLOWS.map((label) => (
                            <button key={label} type="button" className="web-guest-pill is-locked" onClick={openUpgrade}>
                                / {label}
                            </button>
                        ))}
                    </div>

                    <div className="web-locked-footnote">
                        <a href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                            暂不升级？免费下载桌面端继续本地创作
                        </a>
                        <span>·</span>
                        <button type="button" onClick={() => void onRefreshMembership()} disabled={busy}>
                            {busy ? "刷新权限中…" : "我已开通，刷新权限"}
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
                            aria-label="关闭升级弹窗"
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
                            <span id="web-upgrade-modal-title" className="web-auth-brand-name">升级 BeefTV 网页版</span>
                        </div>

                        <div className="web-auth-user-pill" style={{ marginTop: 8 }}>
                            <span>{displayName}</span>
                            <span className="web-auth-user-tier">{planLabel}</span>
                        </div>

                        <div className="web-auth-plan-grid">
                            {WEB_ELIGIBLE_PLAN_SPECS.map((plan) => (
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
                                onClick={() => window.open(BEEFTV_CONSOLE_MEMBERSHIP_URL, "_blank", "noopener,noreferrer")}
                            >
                                前往 BeefTV 升级会员
                            </button>
                            <div className="web-auth-actions-row">
                                <button
                                    type="button"
                                    className="web-auth-cta-secondary"
                                    disabled={busy}
                                    onClick={() => void onRefreshMembership()}
                                >
                                    {busy ? "刷新中…" : "我已开通，刷新进入"}
                                </button>
                                <a
                                    className="web-auth-cta-secondary"
                                    href={BEEFTV_DOWNLOAD_URL}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    免费下载桌面端
                                </a>
                            </div>
                        </div>

                        <div className="web-login-footer" style={{ marginTop: 18 }}>
                            <button type="button" className="web-login-footer-btn" disabled={busy} onClick={() => void onLogout()}>
                                切换其他账号
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
