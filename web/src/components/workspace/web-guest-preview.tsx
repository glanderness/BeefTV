import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Cloud, FolderKanban, Image, Monitor, Moon, Plus, Sparkles, Sun, X } from "lucide-react";

import { BrandLockup, BrandLogo } from "@/components/brand/brand-logo";
import { useI18n } from "@/i18n";
import { officialDownloadUrl, officialMembershipUrl } from "@/lib/official-site-urls";
import { CreateAgentTitle } from "@/pages/create/create-agent-title-reel";
import { buildShowcaseUserDraft, CREATE_SHOWCASE_CASES, localizeShowcaseCase } from "@/pages/create/create-showcase-cases";
import { CreateShowcaseWall } from "@/pages/create/create-showcase-wall";
import { getCommercialWorkflowStarters, savePendingWebGuestDraft } from "@/pages/create/create-workflow-starters";
import { ShowcaseTheaterModal } from "@/pages/create/showcase-theater-modal";
import { useShowcaseCatalog } from "@/services/api/showcase";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { WebDirectLoginForm, type LoginMethodTab } from "./web-direct-login-form";
import "@/styles/workspace-product.css";
import "@/pages/create/create-agent-home.css";
import "./web-guest-preview.css";

function readInitialLoginTab(): LoginMethodTab {
    if (typeof window === "undefined") return "password";
    const tab = new URLSearchParams(window.location.search).get("login_tab")?.trim().toLowerCase();
    if (tab === "phone" || tab === "wechat") return tab;
    return "password";
}

export function WebGuestPreviewShell({
    authError = "",
    errorDetail = "",
    initialModalOpen = false,
    languageToggle,
    onAuthenticated,
    onLogin,
}: {
    authError?: string;
    errorDetail?: string;
    initialModalOpen?: boolean;
    languageToggle?: ReactNode;
    onAuthenticated?: () => Promise<void> | void;
    onLogin: () => void;
}) {
    const { isEn, l, t } = useI18n();
    const brandName = useAppearanceStore((state) => state.appearance.brandName) || "BeefTV";
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const isDark = theme === "dark";
    const { data: showcaseCases = CREATE_SHOWCASE_CASES } = useShowcaseCatalog();
    const starters = useMemo(() => getCommercialWorkflowStarters(isEn, true), [isEn]);

    const [draft, setDraft] = useState("");
    const [activeStarterId, setActiveStarterId] = useState<string | null>(null);
    const [modalOpen, setModalOpen] = useState(initialModalOpen || Boolean(errorDetail));
    const [previewCaseId, setPreviewCaseId] = useState<string | null>(null);
    const [modalPosterCaseId, setModalPosterCaseId] = useState<string | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);

    useEffect(() => {
        if (!modalOpen) return;
        const handleKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setModalOpen(false);
        };
        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, [modalOpen]);

    useLayoutEffect(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.style.height = "auto";
        const nextHeight = Math.min(168, Math.max(72, el.scrollHeight));
        el.style.height = `${nextHeight}px`;
    }, [draft, isEn]);

    const previewIndex = previewCaseId ? showcaseCases.findIndex((item) => item.id === previewCaseId) : -1;
    const previewCase = previewIndex >= 0 ? (showcaseCases[previewIndex] ?? null) : null;
    const modalPosterRaw = (modalPosterCaseId ? showcaseCases.find((item) => item.id === modalPosterCaseId) : null)
        ?? showcaseCases[0]
        ?? CREATE_SHOWCASE_CASES[0];
    const modalPoster = localizeShowcaseCase(modalPosterRaw, isEn);

    const downloadUrl = officialDownloadUrl();
    const membershipUrl = officialMembershipUrl();

    const promptLogin = (caseId?: string, pendingDraftOverride?: string) => {
        const effectiveDraft = (pendingDraftOverride ?? draft).trim();
        if (effectiveDraft) {
            savePendingWebGuestDraft(effectiveDraft);
        }
        if (caseId) setModalPosterCaseId(caseId);
        setPreviewCaseId(null);
        setModalOpen(true);
    };

    const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            promptLogin();
        }
    };

    const handleSelectStarter = (starterId: string, promptText: string) => {
        setActiveStarterId(starterId);
        setDraft(promptText);
        textareaRef.current?.focus();
    };

    return (
        <div
            className="app-user-workspace app-product-workspace web-guest-unified-root"
            data-testid="web-auth-guest-preview"
            data-auth-error={authError || undefined}
        >
            <div className="app-workspace-shell web-guest-workspace-shell">
                <aside
                    className="app-workspace-sidebar web-guest-sidebar-unified"
                    aria-label={l("工作区导航", "Workspace navigation")}
                >
                    <div className="web-guest-sidebar-top">
                        <div className="app-workspace-sidebar-brand-row web-guest-brand-row">
                            <div className="flex items-center gap-2">
                                <BrandLockup theme={isDark ? "dark" : "light"} width={98}>
                                    <BrandLogo
                                        theme={isDark ? "dark" : "light"}
                                        className="size-6 shrink-0"
                                        fallback={<span className="font-bold">B</span>}
                                        alt="BeefTV"
                                    />
                                    <span className="text-[15px] font-semibold tracking-tight">{brandName}</span>
                                </BrandLockup>
                                <span className="web-guest-brand-badge">Web</span>
                            </div>
                        </div>

                        <nav className="web-guest-nav-stack" aria-label={l("主导航", "Primary navigation")}>
                            <button
                                type="button"
                                className="app-workspace-nav-link is-active web-guest-nav-item"
                                aria-current="page"
                                onClick={() => textareaRef.current?.focus()}
                            >
                                <span className="app-workspace-nav-main flex min-w-0 items-center gap-2.5">
                                    <span className="app-workspace-nav-icon" aria-hidden="true">
                                        <Plus className="size-4 shrink-0" strokeWidth={1.8} />
                                    </span>
                                    <span className="app-workspace-nav-title truncate">{t("nav.create")}</span>
                                </span>
                            </button>

                            <div className="web-guest-nav-group">
                                <button
                                    type="button"
                                    className="app-workspace-nav-link web-guest-nav-item"
                                    onClick={() => promptLogin()}
                                >
                                    <span className="app-workspace-nav-main flex min-w-0 items-center gap-2.5">
                                        <span className="app-workspace-nav-icon" aria-hidden="true">
                                            <FolderKanban className="size-4 shrink-0" strokeWidth={1.8} />
                                        </span>
                                        <span className="app-workspace-nav-title truncate">{t("nav.projects")}</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    className="app-workspace-nav-link web-guest-nav-item"
                                    onClick={() => promptLogin()}
                                >
                                    <span className="app-workspace-nav-main flex min-w-0 items-center gap-2.5">
                                        <span className="app-workspace-nav-icon" aria-hidden="true">
                                            <Image className="size-4 shrink-0" strokeWidth={1.8} />
                                        </span>
                                        <span className="app-workspace-nav-title truncate">{t("nav.assets")}</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    className="app-workspace-nav-link web-guest-nav-item"
                                    onClick={() => promptLogin()}
                                >
                                    <span className="app-workspace-nav-main flex min-w-0 items-center gap-2.5">
                                        <span className="app-workspace-nav-icon" aria-hidden="true">
                                            <Sparkles className="size-4 shrink-0" strokeWidth={1.8} />
                                        </span>
                                        <span className="app-workspace-nav-title truncate">{t("nav.skills")}</span>
                                    </span>
                                </button>
                            </div>
                        </nav>
                    </div>

                    <div className="app-workspace-sidebar-footer web-guest-sidebar-footer">
                        <a className="web-guest-desktop-pill" href={downloadUrl} target="_blank" rel="noopener noreferrer">
                            <span className="flex items-center gap-2 min-w-0">
                                <Monitor size={14} className="shrink-0" aria-hidden="true" />
                                <span className="truncate">{l("下载桌面端", "Desktop App")}</span>
                            </span>
                            <span className="web-guest-desktop-meta">Mac / Win</span>
                        </a>
                        <div className="web-guest-sidebar-util-row">
                            <button
                                type="button"
                                className="web-guest-theme-btn"
                                aria-label={isDark ? l("切换浅色主题", "Switch to light theme") : l("切换深色主题", "Switch to dark theme")}
                                onClick={() => setTheme(isDark ? "light" : "dark")}
                            >
                                {isDark ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
                                <span>{isDark ? l("浅色", "Light") : l("深色", "Dark")}</span>
                            </button>
                        </div>
                    </div>
                </aside>

                <div className="app-workspace-stage web-guest-stage-wrap">
                    <div className="canvas-assistant-page-shell">
                        <div
                            className="canvas-assistant-panel web-guest-launchpad-panel"
                            data-layout="page"
                            data-launchpad="true"
                        >
                            <header className="web-guest-topbar">
                                <div className="web-guest-mobile-brand">
                                    <BrandLogo
                                        theme={isDark ? "dark" : "light"}
                                        className="size-5 shrink-0"
                                        fallback={<span className="font-bold">B</span>}
                                        alt=""
                                    />
                                    <span className="text-[14px] font-semibold tracking-tight">{brandName}</span>
                                    <span className="web-guest-brand-badge">Web</span>
                                </div>
                                <div className="web-guest-topbar-actions">
                                    <button
                                        type="button"
                                        className="web-guest-topbar-link web-guest-mobile-theme-btn"
                                        data-slot="button"
                                        data-icon-only="true"
                                        aria-label={isDark ? l("切换浅色主题", "Switch to light theme") : l("切换深色主题", "Switch to dark theme")}
                                        onClick={() => setTheme(isDark ? "light" : "dark")}
                                    >
                                        {isDark ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
                                    </button>
                                    {languageToggle}
                                    <a className="web-guest-topbar-link web-guest-topbar-pricing" href={membershipUrl} target="_blank" rel="noopener noreferrer">
                                        {l("方案与额度", "Pricing")}
                                    </a>
                                    <button type="button" className="web-guest-topbar-cta" onClick={() => promptLogin()}>
                                        {l("登录", "Sign in")}
                                    </button>
                                </div>
                            </header>

                            <main className="canvas-assistant-page-launchpad">
                                <div className="canvas-assistant-page-launchpad-inner">
                                    <section className="canvas-assistant-page-hero">
                                        <h1 className="canvas-assistant-page-hero-title">
                                            <CreateAgentTitle brandName={brandName} />
                                        </h1>
                                    </section>

                                    <section className="canvas-assistant-page-composer-stage" aria-label={l("创作输入台", "Creation composer")}>
                                        <div className="web-guest-composer-card">
                                            <textarea
                                                ref={textareaRef}
                                                className="web-guest-composer-input"
                                                rows={2}
                                                value={draft}
                                                onChange={(event) => setDraft(event.target.value)}
                                                onKeyDown={handleComposerKeyDown}
                                                placeholder={l(
                                                    "描述你想拍的画面、短剧剧情，或先浏览下方真实案例，登录后立即在云端画布开拍…",
                                                    "Describe your script, storyboard, or pick a live template below — sign in to launch your cloud canvas…",
                                                )}
                                                aria-label={l("输入创作想法", "Describe what you want to create")}
                                            />
                                            <div className="web-guest-composer-bar">
                                                <span className="web-guest-composer-hint">
                                                    <Cloud size={14} aria-hidden="true" />
                                                    <span>{l("云端与桌面端同源 · 登录后立即在画布生成", "Synced across Web & Desktop · Sign in to generate")}</span>
                                                </span>
                                                <button
                                                    type="button"
                                                    className="web-guest-composer-send"
                                                    data-slot="button"
                                                    data-icon-only="true"
                                                    aria-label={l("登录并开始创作", "Sign in and start creating")}
                                                    onClick={() => promptLogin()}
                                                >
                                                    <ArrowUp size={15} aria-hidden="true" />
                                                </button>
                                            </div>
                                        </div>
                                    </section>

                                    <section className="canvas-assistant-page-starters" aria-label={l("常用创作工作流", "Featured workflows")}>
                                        <div className="canvas-assistant-page-starter-row">
                                            {starters.map((starter) => (
                                                <button
                                                    key={starter.id}
                                                    type="button"
                                                    className="canvas-assistant-page-starter-pill"
                                                    aria-pressed={activeStarterId === starter.id}
                                                    title={starter.description}
                                                    onClick={() => handleSelectStarter(starter.id, starter.prompt)}
                                                >
                                                    <span>{starter.shortTitle || starter.title}</span>
                                                </button>
                                            ))}
                                        </div>
                                    </section>

                                    <CreateShowcaseWall
                                        cases={showcaseCases}
                                        activeCaseId={previewCaseId}
                                        onSelectCase={(item) => setPreviewCaseId(item.id)}
                                    />

                                    <footer className="web-guest-mobile-footer" aria-label={l("桌面端与方案入口", "Desktop app and pricing links")}>
                                        <a className="web-guest-desktop-pill" href={downloadUrl} target="_blank" rel="noopener noreferrer">
                                            <span className="flex items-center gap-2 min-w-0">
                                                <Monitor size={14} className="shrink-0" aria-hidden="true" />
                                                <span className="truncate">{l("下载桌面端", "Desktop App")}</span>
                                            </span>
                                            <span className="web-guest-desktop-meta">Mac / Win</span>
                                        </a>
                                        <a className="web-guest-topbar-link" href={membershipUrl} target="_blank" rel="noopener noreferrer">
                                            {l("方案与额度", "Pricing")}
                                        </a>
                                    </footer>
                                </div>
                            </main>
                        </div>
                    </div>
                </div>
            </div>

            <ShowcaseTheaterModal
                open={Boolean(previewCase)}
                item={previewCase}
                canPrev={previewIndex > 0}
                canNext={previewIndex >= 0 && previewIndex < showcaseCases.length - 1}
                onPrev={() => {
                    if (previewIndex > 0) setPreviewCaseId(showcaseCases[previewIndex - 1]?.id ?? null);
                }}
                onNext={() => {
                    if (previewIndex >= 0 && previewIndex < showcaseCases.length - 1) {
                        setPreviewCaseId(showcaseCases[previewIndex + 1]?.id ?? null);
                    }
                }}
                onClose={() => setPreviewCaseId(null)}
                onTrySameStyle={({ item, hint }) => {
                    const nextDraft = buildShowcaseUserDraft(item, hint, isEn);
                    setDraft(nextDraft);
                    promptLogin(item.id, nextDraft);
                }}
                onFillComposer={({ item, hint }) => {
                    const nextDraft = buildShowcaseUserDraft(item, hint, isEn);
                    setDraft(nextDraft);
                    setPreviewCaseId(null);
                    requestAnimationFrame(() => textareaRef.current?.focus());
                }}
                onImportTemplateBundle={(item) => {
                    const nextDraft = buildShowcaseUserDraft(item, null, isEn);
                    setDraft(nextDraft);
                    promptLogin(item.id, nextDraft);
                }}
            />

            {modalOpen ? (
                <div
                    className="web-guest-modal-backdrop"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="web-guest-login-title"
                    onClick={(event) => {
                        if (event.target === event.currentTarget) setModalOpen(false);
                    }}
                >
                    <div className="web-guest-modal" data-testid="web-auth-gate-login">
                        <button
                            type="button"
                            className="web-guest-modal-close"
                            data-slot="modal-close"
                            aria-label={l("关闭登录弹窗", "Close sign-in dialog")}
                            onClick={() => setModalOpen(false)}
                        >
                            <X size={16} aria-hidden="true" />
                        </button>
                        <div className="web-guest-modal-visual">
                            <img src={modalPoster.posterUrl} alt={modalPoster.title} />
                            <div className="web-guest-modal-visual-caption">
                                <strong>{modalPoster.title}</strong>
                                <span>{modalPoster.subtitle}</span>
                            </div>
                        </div>
                        <div className="web-guest-modal-form">
                            <WebDirectLoginForm
                                initialError={errorDetail}
                                initialTab={readInitialLoginTab()}
                                onAuthenticated={onAuthenticated}
                                onOAuthLogin={onLogin}
                            />
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
