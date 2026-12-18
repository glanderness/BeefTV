import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";

import { logoutWebAuth, webAuthLoginUrl } from "@/services/api/web-edition";
import type { LocalUser, WebMembershipSummary } from "@/stores/use-user-store";
import {
    BEEFTV_CONSOLE_MEMBERSHIP_URL,
    BEEFTV_DOWNLOAD_URL,
    WEB_AUTH_SHOWCASE_REELS,
} from "./web-auth-showcase";
import { WebDirectLoginForm } from "./web-direct-login-form";
import { WebGuestPreviewShell } from "./web-guest-preview";
import { WebLockedWorkspaceShell } from "./web-locked-workspace";
import "./web-auth-gate.css";
import "./web-locked-workspace.css";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
    web_beta_invite_only: "当前为网页版内测环境，仅限受邀账号使用。",
    web_membership_required: "当前账号所在套餐暂未开通网页版权限，请升级已包含网页版权益的套餐或下载桌面端免费使用。",
    invalid_grant: "登录授权已过期或失效，请重新发起 BeefTV 登录。",
    invalid_state: "登录会话校验已失效，请重新登录。",
    user_disabled: "当前 BeefTV 账号已被停用，请联系客服或切换其他账号。",
    oauth_callback_failed: "BeefTV 登录未能完成，请重试。",
};

function readInitialAuthPreview(): { mode: "a" | "b"; showSwitcher: boolean; modalOpen: boolean } {
    if (typeof window === "undefined") {
        return { mode: "b", showSwitcher: false, modalOpen: false };
    }
    const params = new URLSearchParams(window.location.search);
    const value = params.get("auth_preview")?.trim().toLowerCase();
    const modalOpen = params.get("modal") === "1";
    if (value === "a") return { mode: "a", showSwitcher: true, modalOpen: false };
    if (value === "b") return { mode: "b", showSwitcher: true, modalOpen };
    return { mode: "b", showSwitcher: false, modalOpen };
}

export function WebAuthGate({
    mode,
    authError = "",
    membership = null,
    user = null,
    onAuthenticated,
    onRefreshMembership,
}: {
    mode: "login" | "upgrade";
    authError?: string;
    membership?: WebMembershipSummary | null;
    user?: LocalUser | null;
    onAuthenticated?: () => Promise<void> | void;
    onRefreshMembership?: () => Promise<void> | void;
}) {
    const initialPreview = readInitialAuthPreview();
    const [previewVariant, setPreviewVariant] = useState<"a" | "b">(initialPreview.mode);
    const [activeReelIdx, setActiveReelIdx] = useState(0);
    const switchRef = useWorkspaceSwitchFade(String(activeReelIdx));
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

    if (isUpgradeGate) {
        return (
            <WebLockedWorkspaceShell
                user={user}
                membership={membership}
                busy={busy}
                notice={notice}
                onRefreshMembership={handleRefresh}
                onLogout={handleLogout}
            />
        );
    }

    if (previewVariant === "b") {
        return (
            <>
                <WebGuestPreviewShell
                    authError={authError}
                    errorDetail={errorDetail}
                    initialModalOpen={initialPreview.modalOpen}
                    onAuthenticated={onAuthenticated}
                    onLogin={handleLogin}
                />
                {switcherChip}
            </>
        );
    }

    return (
        <div
            data-testid="web-auth-gate-login"
            className="web-auth-split"
        >
            <aside className="web-auth-stage" aria-label="BeefTV 网页版功能展示">
                <div ref={switchRef} className="web-auth-stage-media">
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
                    <WebDirectLoginForm
                        initialError={errorDetail}
                        onAuthenticated={onAuthenticated}
                        onOAuthLogin={handleLogin}
                    />
                    <div className="web-auth-links" style={{ marginTop: 18 }}>
                        <a href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5">
                            <Monitor size={13} />
                            <span>免费下载桌面端</span>
                        </a>
                        <span>·</span>
                        <a href={BEEFTV_CONSOLE_MEMBERSHIP_URL} target="_blank" rel="noopener noreferrer">
                            查看会员方案
                        </a>
                    </div>
                </div>
            </main>
            {switcherChip}
        </div>
    );
}
