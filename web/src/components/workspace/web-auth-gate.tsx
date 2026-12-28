import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { useEffect, useState } from "react";
import { Globe, Monitor } from "lucide-react";

import { useI18n, type TranslationKey } from "@/i18n";
import { officialDownloadUrl, officialMembershipUrl } from "@/lib/official-site-urls";
import { logoutWebAuth, webAuthLoginUrl } from "@/services/api/web-edition";
import type { LocalUser, WebMembershipSummary } from "@/stores/use-user-store";
import { getWebAuthShowcaseReels } from "./web-auth-showcase";
import { WebDirectLoginForm } from "./web-direct-login-form";
import { WebGuestPreviewShell } from "./web-guest-preview";
import { WebLockedWorkspaceShell } from "./web-locked-workspace";
import "./web-auth-gate.css";
import "./web-locked-workspace.css";

const AUTH_ERROR_KEYS: Record<string, TranslationKey> = {
    web_beta_invite_only: "auth.error.webBetaInviteOnly",
    web_membership_required: "auth.error.webMembershipRequired",
    invalid_grant: "auth.error.invalidGrant",
    invalid_state: "auth.error.invalidState",
    user_disabled: "auth.error.userDisabled",
    oauth_callback_failed: "auth.error.oauthFailed",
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
    const { t, locale, isEn, setPreference } = useI18n();
    const showcaseReels = getWebAuthShowcaseReels(locale);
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
            setActiveReelIdx((prev) => (prev + 1) % showcaseReels.length);
        }, 6000);
        return () => window.clearInterval(timer);
    }, [showcaseReels.length]);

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
            setNotice(error instanceof Error ? error.message : t("auth.refreshMembershipFailed"));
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
            setNotice(error instanceof Error ? error.message : t("auth.logoutFailed"));
            setBusy(false);
        }
    };

    const mappedErrorKey = authError ? AUTH_ERROR_KEYS[authError] : undefined;
    const errorDetail = authError ? (mappedErrorKey ? t(mappedErrorKey) : t("auth.error.fallback", { code: authError })) : "";
    const isUpgradeGate = mode === "upgrade";
    const activeReel = showcaseReels[activeReelIdx] ?? showcaseReels[0];

    const languageToggle = (
        <button
            type="button"
            className="fixed right-4 top-4 z-50 inline-flex items-center gap-1.5 rounded-full border border-border bg-background/85 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-surface-hover"
            aria-label={isEn ? "Switch to Chinese" : "Switch to English"}
            onClick={() => setPreference(isEn ? "zh-CN" : "en")}
        >
            <Globe size={13} aria-hidden="true" />
            <span>{isEn ? "中文" : "EN"}</span>
        </button>
    );

    const switcherChip = !isUpgradeGate && initialPreview.showSwitcher ? (
        <div className="web-auth-preview-switcher" role="group" aria-label={t("auth.previewSwitcherAria")}>
            <button
                type="button"
                className={previewVariant === "a" ? "is-active" : undefined}
                onClick={() => setPreviewVariant("a")}
            >
                {t("auth.previewVariantA")}
            </button>
            <button
                type="button"
                className={previewVariant === "b" ? "is-active" : undefined}
                onClick={() => setPreviewVariant("b")}
            >
                {t("auth.previewVariantB")}
            </button>
        </div>
    ) : null;

    if (isUpgradeGate) {
        return (
            <>
                {languageToggle}
                <WebLockedWorkspaceShell
                    user={user}
                    membership={membership}
                    busy={busy}
                    notice={notice}
                    onRefreshMembership={handleRefresh}
                    onLogout={handleLogout}
                />
            </>
        );
    }

    if (previewVariant === "b") {
        return (
            <>
                {languageToggle}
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
            {languageToggle}
            <aside className="web-auth-stage" aria-label={t("auth.stageAria")}>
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

                <div className="web-auth-stage-tabs" role="tablist" aria-label={t("auth.stageTabsAria")}>
                    {showcaseReels.map((reel, idx) => (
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
                        {showcaseReels.map((reel, idx) => (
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
                        <a href={officialDownloadUrl()} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5">
                            <Monitor size={13} />
                            <span>{t("auth.downloadDesktopFree")}</span>
                        </a>
                        <span>·</span>
                        <a href={officialMembershipUrl()} target="_blank" rel="noopener noreferrer">
                            {t("auth.viewPlans")}
                        </a>
                    </div>
                </div>
            </main>
            {switcherChip}
        </div>
    );
}
