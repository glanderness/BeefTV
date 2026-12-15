import { useEffect, useState } from "react";
import { ArrowUp, Cloud, FolderKanban, Image, Layers, Monitor, Plus, Sparkles, X } from "lucide-react";

import { BrandLogo } from "@/components/brand/brand-logo";
import {
    BEEFTV_CONSOLE_MEMBERSHIP_URL,
    BEEFTV_DOWNLOAD_URL,
    WEB_AUTH_SHOWCASE_REELS,
} from "./web-auth-showcase";

const PREVIEW_WORKFLOWS = ["爆款复刻", "多语种带货", "口播精剪", "短剧预检"] as const;

export function WebGuestPreviewShell({
    authError = "",
    errorDetail = "",
    initialModalOpen = false,
    onLogin,
}: {
    authError?: string;
    errorDetail?: string;
    initialModalOpen?: boolean;
    onLogin: () => void;
}) {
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
    const activeReel = WEB_AUTH_SHOWCASE_REELS[activeSlide] ?? WEB_AUTH_SHOWCASE_REELS[0];

    return (
        <div className="web-guest-shell" data-testid="web-auth-guest-preview">
            <aside className="web-guest-sidebar" aria-label="创作导航预览">
                <div>
                    <div className="flex items-center gap-2.5 px-2 py-1">
                        <BrandLogo
                            theme="dark"
                            className="size-6 shrink-0"
                            fallback={<span className="font-bold text-white">B</span>}
                            alt="BeefTV"
                        />
                        <span className="text-[15px] font-semibold tracking-tight text-white">BeefTV</span>
                        <span className="web-auth-brand-badge">Web</span>
                    </div>
                    <nav className="web-guest-nav-list">
                        <button type="button" className="web-guest-nav-btn is-primary" onClick={promptLogin}>
                            <Plus size={15} />
                            <span>开始创作</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={promptLogin}>
                            <FolderKanban size={15} />
                            <span>云端项目</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={promptLogin}>
                            <Image size={15} />
                            <span>个人与团队资产</span>
                        </button>
                        <button type="button" className="web-guest-nav-btn" onClick={promptLogin}>
                            <Sparkles size={15} />
                            <span>导演技能</span>
                        </button>
                    </nav>
                </div>
                <a className="web-guest-desktop-pill" href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                    <span className="flex items-center gap-2">
                        <Monitor size={14} />
                        <span>免费下载桌面端</span>
                    </span>
                    <span className="text-[11px] text-white/55">Mac / Win</span>
                </a>
            </aside>

            <div className="web-guest-main">
                <header className="web-guest-topbar">
                    <a className="web-guest-topbar-link" href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                        <Monitor size={14} />
                        <span>桌面端</span>
                    </a>
                    <a className="web-guest-topbar-link" href={BEEFTV_CONSOLE_MEMBERSHIP_URL} target="_blank" rel="noopener noreferrer">
                        会员方案
                    </a>
                    <button type="button" className="web-guest-topbar-cta" onClick={promptLogin}>
                        登录网页版
                    </button>
                </header>

                <main className="web-guest-stage">
                    <h1 className="web-guest-hero-title">
                        和 <em>BeefTV Agent</em> 一起搞创作
                    </h1>
                    <button type="button" className="web-guest-composer" onClick={promptLogin}>
                        <div className="web-guest-composer-placeholder">
                            输入创意脚本、短剧分镜或上传参考视频，登录后立即在云空间画布开拍…
                        </div>
                        <div className="web-guest-composer-bar">
                            <span className="flex items-center gap-2 text-xs text-white/55">
                                <Cloud size={14} />
                                <span>云空间同源 · 支持多端实时接力</span>
                            </span>
                            <span className="grid size-8 place-items-center rounded-full bg-white text-black">
                                <ArrowUp size={15} />
                            </span>
                        </div>
                    </button>

                    <div className="web-guest-pills">
                        {PREVIEW_WORKFLOWS.map((label) => (
                            <button key={label} type="button" className="web-guest-pill" onClick={promptLogin}>
                                / {label}
                            </button>
                        ))}
                    </div>

                    <div className="web-guest-showcase-grid">
                        {WEB_AUTH_SHOWCASE_REELS.map((item, idx) => (
                            <button
                                key={item.id}
                                type="button"
                                className="web-guest-card"
                                onClick={() => {
                                    setActiveSlide(idx);
                                    setModalOpen(true);
                                }}
                            >
                                <img src={item.posterUrl} alt={item.tabLabel} loading="lazy" />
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
                <div className="web-guest-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="web-guest-login-title">
                    <div className="web-guest-modal" data-testid="web-auth-gate-login">
                        <button type="button" className="web-guest-modal-close" aria-label="关闭登录弹窗" onClick={() => setModalOpen(false)}>
                            <X size={16} />
                        </button>
                        <div className="web-guest-modal-visual">
                            <img src={activeReel.posterUrl} alt={activeReel.tabLabel} />
                            <div className="web-guest-modal-visual-caption">
                                <strong>{activeReel.tabLabel}</strong>
                                <span>{activeReel.headline}</span>
                            </div>
                        </div>
                        <div className="web-guest-modal-form">
                            <div className="web-auth-brand-row">
                                <BrandLogo
                                    theme="dark"
                                    className="size-7 shrink-0"
                                    fallback={<span className="font-bold text-white">B</span>}
                                    alt="BeefTV"
                                />
                                <span className="web-auth-brand-name">BeefTV</span>
                                <span className="web-auth-brand-badge">Web</span>
                            </div>
                            <h2 id="web-guest-login-title" className="web-auth-heading" style={{ fontSize: 23 }}>
                                登录 BeefTV 网页版
                            </h2>
                            <p className="web-auth-lead">
                                同步你的云空间画布、个人与团队算力池及历史对话记录，打开浏览器就能接着创作。
                            </p>
                            {errorDetail ? (
                                <div role="alert" className="web-auth-error">
                                    {errorDetail}
                                </div>
                            ) : null}
                            <div className="web-auth-actions">
                                <button type="button" className="web-auth-cta-primary" onClick={onLogin}>
                                    使用 BeefTV 账号登录
                                </button>
                                {authError === "web_membership_required" ? (
                                    <button
                                        type="button"
                                        className="web-auth-cta-secondary"
                                        onClick={() => window.open(BEEFTV_CONSOLE_MEMBERSHIP_URL, "_blank", "noopener,noreferrer")}
                                    >
                                        前往了解会员方案
                                    </button>
                                ) : null}
                            </div>
                            <ul className="web-auth-benefits">
                                <li>
                                    <Layers size={15} />
                                    <span>云端多轨时间线与一键字幕</span>
                                </li>
                                <li>
                                    <Cloud size={15} />
                                    <span>桌面端工程零等待接力</span>
                                </li>
                            </ul>
                            <div className="web-auth-links">
                                <a href={BEEFTV_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                                    免费下载桌面端
                                </a>
                                <span>·</span>
                                <a href={BEEFTV_CONSOLE_MEMBERSHIP_URL} target="_blank" rel="noopener noreferrer">
                                    查看会员方案
                                </a>
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
