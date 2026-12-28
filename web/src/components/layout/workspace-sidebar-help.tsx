import { Popover } from "@/components/ui/base/popover";
import { BookOpen, CircleHelp, Compass, Globe, MessageSquare, QrCode, ScrollText, Stethoscope, Star, Tv } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";

import { APP_VERSION, formatAppVersionLabel, isChangelogHostMounted } from "@/components/layout/app-changelog-modal";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { useI18n } from "@/i18n";
import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import { officialDiscordUrl, officialDocsUrl, officialHelpVideosUrl, resolveOfficialSiteOrigin } from "@/lib/official-site-urls";
import { navigateToSettings } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useChangelogModalStore } from "@/stores/use-changelog-modal-store";
import { WorkspaceSidebarTooltip } from "./workspace-sidebar-tooltip";

const AppChangelogDialog = lazy(() => import("@/components/layout/app-changelog-dialog").then((module) => ({ default: module.AppChangelogDialog })));

const GITHUB_ICON_PATH = "M12 0c6.63 0 12 5.276 12 11.79-.001 5.067-3.29 9.567-8.175 11.187-.6.118-.825-.25-.825-.56 0-.398.015-1.665.015-3.242 0-1.105-.375-1.813-.81-2.181 2.67-.295 5.475-1.297 5.475-5.822 0-1.297-.465-2.344-1.23-3.169.12-.295.54-1.503-.12-3.125 0 0-1.005-.324-3.3 1.209a11.32 11.32 0 00-3-.398c-1.02 0-2.04.133-3 .398-2.295-1.518-3.3-1.209-3.3-1.209-.66 1.622-.24 2.83-.12 3.125-.765.825-1.23 1.887-1.23 3.169 0 4.51 2.79 5.527 5.46 5.822-.345.294-.66.81-.765 1.577-.69.31-2.415.81-3.495-.973-.225-.354-.9-1.223-1.845-1.209-1.005.015-.405.56.015.781.51.28 1.095 1.327 1.23 1.666.24.663 1.02 1.93 4.035 1.385 0 .988.015 1.916.015 2.196 0 .31-.225.664-.825.56C3.303 21.374-.003 16.867 0 11.791 0 5.276 5.37 0 12 0z";
const X_ICON_PATH = "M18.901 2H22l-6.77 7.737L23.196 22h-6.238l-4.886-7.434L5.567 22H2.465l7.241-8.277L1.804 2h6.396l4.417 6.743L18.901 2Zm-1.087 18h1.716L7.266 3.895H5.425L17.814 20Z";

export function WorkspaceSidebarHelp({ collapsed }: { collapsed: boolean }) {
    const { t, isEn } = useI18n();
    const connectionOrigin = useOptionalBeefTVConnection()?.connection?.walletUrl;
    const websiteUrl = `${resolveOfficialSiteOrigin(connectionOrigin)}/`;
    const docsUrl = officialDocsUrl(connectionOrigin);
    const videosUrl = officialHelpVideosUrl(connectionOrigin);
    const [open, setOpen] = useState(false);
    const [wechatVisible, setWechatVisible] = useState(false);
    const [localChangelogOpen, setLocalChangelogOpen] = useState(false);
    const changelogUnread = useChangelogModalStore((state) => state.unread);
    const openChangelog = useChangelogModalStore((state) => state.openChangelog);
    const markVersionSeen = useChangelogModalStore((state) => state.markVersionSeen);
    const installedVersion = formatAppVersionLabel(APP_VERSION);

    useEffect(() => {
        if (!open) setWechatVisible(false);
    }, [open]);

    useEffect(() => {
        if (collapsed) {
            setOpen(false);
            setWechatVisible(false);
        }
    }, [collapsed]);

    const openBrowserLink = (event: React.MouseEvent<HTMLAnchorElement>) => {
        setOpen(false);
        if (!window.runtime?.BrowserOpenURL) return;
        event.preventDefault();
        window.runtime.BrowserOpenURL(event.currentTarget.href);
    };

    const openExternal = (method: "OpenBeefTVDocs" | "OpenBeefTVGitHub" | "OpenBeefTVWebsite" | "OpenBeefTVX") => async (event: React.MouseEvent<HTMLAnchorElement>) => {
        setOpen(false);
        const handler = getDesktopAppBinding()?.[method];
        if (!handler) return;
        event.preventDefault();
        try {
            await handler();
        } catch {
            // 忽略桌面外链打开异常，避免未捕获 Promise 拒绝。
        }
    };

    const content = (
        <div className="app-workspace-help-menu" role="menu" aria-label={t("nav.helpAndFeedback")}>
            <button
                type="button"
                role="menuitem"
                className="app-workspace-help-item app-menu-row"
                onClick={() => {
                    setOpen(false);
                    if (isChangelogHostMounted()) {
                        openChangelog(installedVersion || APP_VERSION);
                    } else {
                        if (installedVersion || APP_VERSION) {
                            markVersionSeen(installedVersion || APP_VERSION);
                        }
                        setLocalChangelogOpen(true);
                    }
                }}
            >
                <ScrollText className="size-4" strokeWidth={1.8} aria-hidden="true" />
                <span>{t("nav.changelog")}</span>
                {installedVersion ? (
                    <span className="app-workspace-help-version-badge">{installedVersion}</span>
                ) : null}
            </button>
            <a
                role="menuitem"
                className="app-workspace-help-item app-menu-row"
                href={videosUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={openBrowserLink}
            >
                <Compass className="size-4" strokeWidth={1.8} aria-hidden="true" />
                <span>{t("nav.tutorials")}</span>
            </a>
            <a
                role="menuitem"
                className="app-workspace-help-item app-menu-row"
                href={docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={openExternal("OpenBeefTVDocs")}
            >
                <BookOpen className="size-4" strokeWidth={1.8} aria-hidden="true" />
                <span>{t("nav.docs")}</span>
            </a>
            {!isWebWorkspaceMode() ? (
                <button
                    type="button"
                    role="menuitem"
                    className="app-workspace-help-item app-menu-row"
                    onClick={() => {
                        setOpen(false);
                        navigateToSettings({ section: "diagnostics" });
                    }}
                >
                    <Stethoscope className="size-4" strokeWidth={1.8} aria-hidden="true" />
                    <span>{t("nav.diagnosticsAndLogs")}</span>
                </button>
            ) : null}

            <div className="app-workspace-help-divider" role="separator" />

            <a
                role="menuitem"
                className="app-workspace-help-item app-menu-row"
                href={websiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={openExternal("OpenBeefTVWebsite")}
            >
                <Globe className="size-4" strokeWidth={1.8} aria-hidden="true" />
                <span>{t("nav.officialWebsite")}</span>
            </a>
            <a
                role="menuitem"
                className="app-workspace-help-item app-menu-row"
                href="https://github.com/glanderness/BeefTV"
                target="_blank"
                rel="noopener noreferrer"
                onClick={openExternal("OpenBeefTVGitHub")}
            >
                <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" className="size-4" aria-hidden="true">
                    <path d={GITHUB_ICON_PATH} />
                </svg>
                <span>{t("nav.githubRepo")}</span>
                <span className="app-workspace-help-badge">
                    <Star className="size-3" aria-hidden="true" />
                    Star
                </span>
            </a>
            <a
                role="menuitem"
                className="app-workspace-help-item app-menu-row"
                href="https://x.com/beefnoode"
                target="_blank"
                rel="noopener noreferrer"
                onClick={openExternal("OpenBeefTVX")}
            >
                <svg viewBox="0 0 24 24" fill="currentColor" className="size-4" aria-hidden="true">
                    <path d={X_ICON_PATH} />
                </svg>
                <span>{t("nav.officialX")}</span>
            </a>
            {isEn ? (
                <a
                    role="menuitem"
                    className="app-workspace-help-item app-menu-row"
                    href={officialDiscordUrl()}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={openBrowserLink}
                >
                    <MessageSquare className="size-4" strokeWidth={1.8} aria-hidden="true" />
                    <span>{t("nav.discordCommunity")}</span>
                </a>
            ) : (
                <>
                    <a
                        role="menuitem"
                        className="app-workspace-help-item app-menu-row"
                        href="https://space.bilibili.com/157284102?spm_id_from=333.40164.0.0"
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={openBrowserLink}
                    >
                        <Tv className="size-4" strokeWidth={1.8} aria-hidden="true" />
                        <span>{t("nav.officialBilibili")}</span>
                    </a>
                    <button
                        type="button"
                        role="menuitem"
                        className={cn("app-workspace-help-item", wechatVisible && "is-active")}
                        aria-expanded={wechatVisible}
                        onClick={() => setWechatVisible((current) => !current)}
                    >
                        <QrCode className="size-4" strokeWidth={1.8} aria-hidden="true" />
                        <span>{t("nav.wechatContact")}</span>
                    </button>
                    {wechatVisible ? (
                        <div className="app-workspace-help-wechat-card">
                            <img src={resolveEmbeddedAssetUrl("/beeftv-wechat-qr.png")} width={168} height={168} alt={t("nav.wechatQrAlt")} />
                            <span>{t("nav.wechatQrHintLine1")}<br />{t("nav.wechatQrHintLine2")}</span>
                        </div>
                    ) : null}
                </>
            )}
        </div>
    );

    return (
        <>
        <Popover
            trigger={["click"]}
            open={open}
            onOpenChange={setOpen}
            placement={collapsed ? "rightBottom" : "topRight"}
            arrow={false}
            classNames={{ root: "app-workspace-help-popover app-menu-popup", container: "app-menu-surface" }}
            content={content}
        >
            <span className="app-workspace-help-trigger">
                <WorkspaceSidebarTooltip title={open ? undefined : t("nav.helpAndFeedback")}>
                    <button
                        type="button"
                        className={cn("app-workspace-help-action", open && "is-open")}
                        aria-label={t("nav.helpAndFeedback")}
                        aria-haspopup="menu"
                        aria-expanded={open}
                    >
                        <CircleHelp className="size-4" strokeWidth={1.8} aria-hidden="true" />
                        {changelogUnread ? <span className="app-workspace-help-unread-dot" aria-hidden="true" /> : null}
                    </button>
                </WorkspaceSidebarTooltip>
            </span>
        </Popover>
        {localChangelogOpen ? (
            <Suspense fallback={null}>
                <AppChangelogDialog open onClose={() => setLocalChangelogOpen(false)} />
            </Suspense>
        ) : null}
        </>
    );
}
