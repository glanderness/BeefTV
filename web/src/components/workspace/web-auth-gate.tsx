import { useEffect, useState } from "react";
import { Cloud, Film, Layers, Monitor } from "lucide-react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { logoutWebAuth, webAuthLoginUrl } from "@/services/api/web-edition";
import type { LocalUser, WebMembershipSummary } from "@/stores/use-user-store";
import {
    BEEFTV_CONSOLE_MEMBERSHIP_URL,
    BEEFTV_DOWNLOAD_URL,
    WEB_AUTH_SHOWCASE_REELS,
    WEB_ELIGIBLE_PLAN_SPECS,
} from "./web-auth-showcase";
import { WebGuestPreviewShell } from "./web-guest-preview";
import "./web-auth-gate.css";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
    web_membership_required: "当前账号所在套餐暂未开通网页版权限，请升级已包含网页版权益的套餐或下载桌面端免费使用。",
    invalid_grant: "登录授权已过期或失效，请重新发起 BeefTV 登录。",
    invalid_state: "登录会话校验已失效，请重新登录。",
    user_disabled: "当前 BeefTV 账号已被停用，请联系客服或切换其他账号。",
    oauth_callback_failed: "BeefTV 登录未能完成，请重试。",
};

function readInitialAuthPreview(): { mode: "a" | "b"; showSwitcher: boolean; modalOpen: boolean } {
    if (typeof window === "undefined") {
        return { mode: "a", showSwitcher: false, modalOpen: false };
    }
    const params = new URLSearchParams(window.location.search);
    const value = params.get("auth_preview")?.trim().toLowerCase();
    const modalOpen = params.get("modal") === "1";
    if (value === "b") return { mode: "b", showSwitcher: true, modalOpen };
    if (value === "a") return { mode: "a", showSwitcher: true, modalOpen: false };
    return { mode: "a", showSwitcher: false, modalOpen: false };
}

export function WebAuthGate({
    mode,
    authError = "",
    membership = null,
    user = null,
    onRefreshMembership,
}: {
    mode: "login" | "upgrade";
    authError?: string;
    membership?: WebMembershipSummary | null;
    user?: LocalUser | null;
    onRefreshMembership?: () => Promise<void> | void;
}) {
    const initialPreview = readInitialAuthPreview();
    const [previewVariant, setPreviewVariant] = useState<"a" | "b">(initialPreview.mode);
    const [activeReelIdx, setActiveReelIdx] = useState(0);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");

    useEffect(() => {
        if (typeof window === "undefined") return;
        const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        if (reducedMotion) return;
        const timer = window.setInterval(() => {
            setActiveReelIdx((prev) => (prev + 1) % WEB_AUTH_SHOWCASE_REELS.length);
        }, 6000);
        return () => window.clearInterval(timer);
    }, []);

    const handleLogin = () => {
        window.location.assign(webAuthLoginUrl());
    };

    const handleRefresh = async () => {
        if (!onRefreshMembership) {
            window.location.reload();
            return;
        }
        setBusy(true);
        setNotice("");
        try {
            await onRefreshMembership();
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "刷新会员状态失败，请稍后重试");
        } finally {
            setBusy(false);
        }
    };

    const handleLogout = async () => {
        setBusy(true);
        setNotice("");
        try {
            await logoutWebAuth();
            window.location.assign("/");
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "退出登录失败，请稍后重试");
            setBusy(false);
        }
    };

    const errorDetail = authError ? (AUTH_ERROR_MESSAGES[authError] || `登录未完成（${authError}），请重试。`) : "";
    const isUpgradeGate = mode === "upgrade";
    const activeReel = WEB_AUTH_SHOWCASE_REELS[activeReelIdx] ?? WEB_AUTH_SHOWCASE_REELS[0];

    const switcherChip = !isUpgradeGate && initialPreview.showSwitcher ? (
        <div className="web-auth-preview-switcher" role="group" aria-label="登录形态预览切换">
            <button
                type="button"
                className={previewVariant === "a" ? "is-active" : undefined}
                onClick={() => setPreviewVariant("a")}
            >
                方案 A 双栏门户
            </button>
            <button
                type="button"
                className={previewVariant === "b" ? "is-active" : undefined}
                onClick={() => setPreviewVariant("b")}
            >
                方案 B 预览工作台
            </button>
        </div>
    ) : null;

    if (!isUpgradeGate && previewVariant === "b") {
        return (
            <>
                <WebGuestPreviewShell
                    authError={authError}
                    errorDetail={errorDetail}
                    initialModalOpen={initialPreview.modalOpen}
                    onLogin={handleLogin}
                />
                {switcherChip}
            </>
        );
    }

    return (
        <div
            data-testid={isUpgradeGate ? "web-auth-gate-upgrade" : "web-auth-gate-login"}
            className="web-auth-split"
        >
            <aside className="web-auth-stage" aria-label="BeefTV 网页版功能展示">
                <div className="web-auth-stage-media">
                    {activeReel.videoUrl ? (
                        <video
                            key={activeReel.videoUrl}
                            className="web-auth-stage-video"
                            src={activeReel.videoUrl}
                            poster={activeReel.posterUrl}
                            autoPlay
                            muted
                            loop
                            playsInline
                        />
                    ) : (
                        <img
                            key={activeReel.posterUrl}
                            className="web-auth-stage-img"
                            src={activeReel.posterUrl}
                            alt={activeReel.tabLabel}
                        />
                    )}
                    <div className="web-auth-stage-scrim" />
                </div>

                <div className="web-auth-stage-tabs" role="tablist" aria-label="产品亮点切换">
                    {WEB_AUTH_SHOWCASE_REELS.map((reel, idx) => (
                        <button
                            key={reel.id}
                            type="button"
                            role="tab"
                            aria-selected={idx === activeReelIdx}
                            className={`web-auth-stage-tab${idx === activeReelIdx ? " is-active" : ""}`}
                            onClick={() => setActiveReelIdx(idx)}
                        >
                            {reel.tabLabel}
                        </button>
                    ))}
                </div>

                <div className="web-auth-stage-footer">
                    <div className="web-auth-stage-kicker">BeefTV Cinema Studio</div>
                    <h2>{activeReel.headline}</h2>
                    <p>{activeReel.caption}</p>
                    <div className="web-auth-stage-bars" aria-hidden="true">
                        {WEB_AUTH_SHOWCASE_REELS.map((reel, idx) => (
                            <button
                                key={reel.id}
                                type="button"
                                tabIndex={-1}
                                className={`web-auth-stage-bar${idx === activeReelIdx ? " is-active" : ""}`}
                                onClick={() => setActiveReelIdx(idx)}
                            />
                        ))}
                    </div>
                </div>
            </aside>

            <main className="web-auth-panel">
                <div className="web-auth-panel-inner">
                    <div className="web-auth-brand-row">
                        <BrandLogo
                            theme="dark"
                            className="size-8 shrink-0"
                            fallback={<span className="font-bold text-white">B</span>}
                            alt="BeefTV"
                        />
                        <span className="web-auth-brand-name">BeefTV</span>
                        <span className="web-auth-brand-badge">Web</span>
                    </div>

                    {isUpgradeGate ? (
                        <>
                            <h1 className="web-auth-heading">解锁 BeefTV 网页版</h1>
                            <p className="web-auth-lead">
                                当前账号所属套餐暂未开通网页版在线创作权限；升级后立即同步云空间画布与云端影音成片引擎。
                            </p>

                            <div className="web-auth-user-pill">
                                <span>{user?.displayName || user?.username || "BeefTV 用户"}</span>
                                <span className="web-auth-user-tier">
                                    {membership?.planName || membership?.planCode || "Free 免费版"}
                                </span>
                            </div>

                            <div className="web-auth-plan-grid">
                                {WEB_ELIGIBLE_PLAN_SPECS.map((plan) => (
                                    <div
                                        key={plan.code}
                                        className={`web-auth-plan-card${plan.code === "studio" ? " is-featured" : ""}`}
                                    >
                                        <div className="web-auth-plan-head">
                                            <strong>{plan.name}</strong>
                                        </div>
                                        <div className="web-auth-plan-price">
                                            <strong>{plan.price}</strong>
                                            <span>{plan.period}</span>
                                        </div>
                                        <p className="web-auth-plan-meta">{plan.storage}</p>
                                        <p className="web-auth-plan-meta">{plan.cloudMinutes}</p>
                                    </div>
                                ))}
                            </div>

                            {notice ? <div className="web-auth-error">{notice}</div> : null}

                            <div className="web-auth-actions">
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
                                        onClick={() => void handleRefresh()}
                                    >
                                        {busy ? "刷新中…" : "我已开通，刷新进入"}
                                    </button>
                                    <button
                                        type="button"
                                        className="web-auth-cta-secondary"
                                        disabled={busy}
                                        onClick={() => void handleLogout()}
                                    >
                                        切换其他账号
                                    </button>
                                </div>
                            </div>

                            <div className="web-auth-links">
                                <a href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                                    暂不升级？免费下载桌面端继续本地创作
                                </a>
                            </div>
                        </>
                    ) : (
                        <>
                            <h1 className="web-auth-heading">打开浏览器，接着上一帧创作</h1>
                            <p className="web-auth-lead">
                                登录后直连你的 BeefTV 云空间画布、个人与团队算力池、以及创作助手对话记忆，无需等待本地工程搬运。
                            </p>

                            {errorDetail ? (
                                <div role="alert" className="web-auth-error">
                                    {errorDetail}
                                </div>
                            ) : null}

                            <div className="web-auth-actions">
                                <button type="button" className="web-auth-cta-primary" onClick={handleLogin}>
                                    使用 BeefTV 账号登录
                                </button>
                                {authError === "web_membership_required" ? (
                                    <button
                                        type="button"
                                        className="web-auth-cta-secondary"
                                        onClick={() => window.open(BEEFTV_CONSOLE_MEMBERSHIP_URL, "_blank", "noopener,noreferrer")}
                                    >
                                        了解会员与网页版权益
                                    </button>
                                ) : null}
                            </div>

                            <ul className="web-auth-benefits">
                                <li>
                                    <Cloud size={16} />
                                    <span>与桌面端同一份云空间项目与历史版本，实时双向衔接</span>
                                </li>
                                <li>
                                    <Film size={16} />
                                    <span>云端多轨合成导出、视频裁剪、音轨分离与智能转字幕</span>
                                </li>
                                <li>
                                    <Layers size={16} />
                                    <span>支持个人空间与 Studio 团队共享算力池一键切换</span>
                                </li>
                            </ul>

                            <div className="web-auth-links">
                                <a href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5">
                                    <Monitor size={13} />
                                    <span>免费下载桌面端</span>
                                </a>
                                <span>·</span>
                                <a href={BEEFTV_CONSOLE_MEMBERSHIP_URL} target="_blank" rel="noopener noreferrer">
                                    查看会员方案
                                </a>
                            </div>
                        </>
                    )}
                </div>
            </main>
            {switcherChip}
        </div>
    );
}
