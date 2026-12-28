import { useEffect, useState } from "react";
import { ArrowUp, Cloud, FolderKanban, Image, Monitor, Plus, Sparkles, X } from "lucide-react";

import { BrandLockup, BrandLogo } from "@/components/brand/brand-logo";
import { useI18n } from "@/i18n";
import { officialDownloadUrl, officialMembershipUrl } from "@/lib/official-site-urls";
import {
    getWebAuthShowcaseReels,
    getWebPreviewWorkflows,
} from "./web-auth-showcase";
import { WebDirectLoginForm, type LoginMethodTab } from "./web-direct-login-form";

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
    onAuthenticated,
    onLogin,
}: {
    authError?: string;
    errorDetail?: string;
    initialModalOpen?: boolean;
    onAuthenticated?: () => Promise<void> | void;
    onLogin: () => void;
}) {
    const { locale, l } = useI18n();
    const showcaseReels = getWebAuthShowcaseReels(locale);
    const previewWorkflows = getWebPreviewWorkflows(locale);
    const [modalOpen, setModalOpen] = useState(initialModalOpen || Boolean(errorDetail));
    const [activeSlide, setActiveSlide] = useState(0);

    useEffect(() => {
        if (!modalOpen) return;
        const handleKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setModalOpen(false);
        };
        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, [modalOpen]);

    const promptLogin = () => setModalOpen(true);
    const activeReel = showcaseReels[activeSlide] ?? showcaseReels[0];
    const downloadUrl = officialDownloadUrl();
    const membershipUrl = officialMembershipUrl();

    return (
        <div className="web-guest-shell" data-testid="web-auth-guest-preview">
            <aside className="web-guest-sidebar" aria-label={l("创作导航预览", "Workspace navigation preview")}>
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
                        <button type="button" className="web-guest-nav-btn is-primary" onClick={promptLogin}>
                            <Plus size={15} />
                            <span>{l("开始创作", "Create")}</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={promptLogin}>
                            <FolderKanban size={15} />
                            <span>{l("云端项目", "Cloud Projects")}</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={promptLogin}>
                            <Image size={15} />
                            <span>{l("个人与团队资产", "Assets")}</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={promptLogin}>
                            <Sparkles size={15} />
                            <span>{l("导演技能", "Director Skills")}</span>
                        </button>
                    </nav>
                </div>
                <a className="web-guest-desktop-pill" href={downloadUrl} target="_blank" rel="noopener noreferrer">
                    <span className="flex items-center gap-2">
                        <Monitor size={14} />
                        <span>{l("免费下载桌面端", "Download Desktop App")}</span>
                    </span>
                    <span className="text-[11px] text-white/55">Mac / Win</span>
                </a>
            </aside>

            <div className="web-guest-main">
                <header className="web-guest-topbar">
                    <a className="web-guest-topbar-link" href={downloadUrl} target="_blank" rel="noopener noreferrer">
                        <Monitor size={14} />
                        <span>{l("桌面端", "Desktop")}</span>
                    </a>
                    <a className="web-guest-topbar-link" href={membershipUrl} target="_blank" rel="noopener noreferrer">
                        {l("会员方案", "Pricing")}
                    </a>
                    <button type="button" className="web-guest-topbar-cta" onClick={promptLogin}>
                        {l("登录", "Sign in")}
                    </button>
                </header>

                <main className="web-guest-stage">
                    <h1 className="web-guest-hero-title">
                        {l(<>和 <em>BeefTV Agent</em> 一起搞创作</>, <>Create films with <em>BeefTV Agent</em></>)}
                    </h1>
                    <button type="button" className="web-guest-composer" onClick={promptLogin}>
                        <div className="web-guest-composer-placeholder">
                            {l(
                                "输入创意脚本、短剧分镜或上传参考视频，登录后立即在云空间画布开拍…",
                                "Describe your script, storyboard, or upload a reference clip — sign in to launch your cloud canvas…",
                            )}
                        </div>
                        <div className="web-guest-composer-bar">
                            <span className="flex items-center gap-2 text-xs text-white/55">
                                <Cloud size={14} />
                                <span>{l("云空间同源 · 支持多端实时接力", "Cloud-synced across Web & Desktop")}</span>
                            </span>
                            <span className="grid size-8 place-items-center rounded-full bg-white text-black">
                                <ArrowUp size={15} />
                            </span>
                        </div>
                    </button>

                    <div className="web-guest-pills">
                        {previewWorkflows.map((label) => (
                            <button key={label} type="button" className="web-guest-pill" onClick={promptLogin}>
                                / {label}
                            </button>
                        ))}
                    </div>

                    <div className="web-guest-showcase-grid">
                        {showcaseReels.map((item, idx) => (
                            <button
                                key={item.id}
                                type="button"
                                className="web-guest-card"
                                onClick={() => {
                                    setActiveSlide(idx);
                                    setModalOpen(true);
                                }}
                            >
                                <img src={item.posterUrl} alt={item.tabLabel} decoding="async" />
                                <div className="web-guest-card-body">
                                    <strong>{item.tabLabel}</strong>
                                    <span>{item.caption}</span>
                                </div>
                            </button>
                        ))}
                    </div>
                </main>
            </div>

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
                        <button type="button" className="web-guest-modal-close" aria-label={l("关闭登录弹窗", "Close sign-in dialog")} onClick={() => setModalOpen(false)}>
                            <X size={16} />
                        </button>
                        <div className="web-guest-modal-visual">
                            <img src={activeReel.posterUrl} alt={activeReel.tabLabel} />
                            <div className="web-guest-modal-visual-caption">
                                <span>BeefTV Cinema Studio</span>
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
