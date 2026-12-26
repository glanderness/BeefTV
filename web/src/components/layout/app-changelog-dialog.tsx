import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, Box, ChevronDown, FolderOpen, Images, Sparkles } from "lucide-react";
import { useId, useState } from "react";

import { appChangelogZh, type AppChangelogAction, type AppChangelogHighlight } from "@/components/layout/app-changelog.zh";
import { AppModal } from "@/components/ui/product/app-modal/app-modal";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import { navigateToSettings, navigateWorkspacePath } from "@/lib/settings-navigation";
import { compareAppVersions, normalizeAppVersion, type ChangelogModalMode, type PendingReleasePreview } from "@/stores/use-changelog-modal-store";
import { useThemeStore } from "@/stores/use-theme-store";
import "./app-changelog-dialog.css";
import { Button } from "@/components/ui/base/buttons";

export type AppChangelogDialogProps = {
    open: boolean;
    onClose: () => void;
    mode?: ChangelogModalMode;
    pendingRelease?: PendingReleasePreview | null;
    onRestartUpdate?: () => void;
    restartBusy?: boolean;
};

function parsePlainReleaseNotes(raw: string): string[] {
    return raw
        .split(/\r?\n+/)
        .map((line) => line
            .replace(/^\s*#{1,6}\s+/, "")
            .replace(/^\s*[-*•]\s*/, "")
            .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
            .replace(/(\*\*|__)(.*?)\1/g, "$2")
            .replace(/`([^`]+)`/g, "$1")
            .trim())
        .filter(Boolean);
}

const highlightIcons = { upload: FolderOpen, studio: Box, assets: Images, assistant: Sparkles };

function HighlightRow({ item, onAction }: {
    item: AppChangelogHighlight;
    onAction?: (action: AppChangelogAction) => void;
}) {
    const descriptionId = useId();
    const Icon = item.icon && highlightIcons[item.icon];
    const content = (
        <>
            {Icon && <Icon className="app-changelog-icon" size={18} strokeWidth={1.7} aria-hidden="true" />}
            <span id={descriptionId} className="app-changelog-highlight-main">
                <span className="app-changelog-highlight-title">{item.title}</span>
                <span className="app-changelog-highlight-summary">{item.summary}</span>
            </span>
        </>
    );
    const action = item.action;
    if (!action || !onAction) return <div className="app-changelog-highlight-row">{content}</div>;
    return (
        <button
            type="button"
            className="app-changelog-highlight-row"
            onClick={() => onAction(action)}
            aria-label={action.label}
            aria-describedby={descriptionId}
        >
            {content}
            <span className="app-changelog-highlight-action">
                <span>{action.label}</span>
                <ArrowRight size={15} strokeWidth={1.8} aria-hidden="true" />
            </span>
        </button>
    );
}

function ReleaseNotes({ title, changes, expanded }: { title: string; changes: string[]; expanded?: boolean }) {
    return (
        <details className="app-changelog-release" open={expanded}>
            <summary className="app-changelog-release-summary">
                {title}
                <ChevronDown className="app-changelog-chevron" aria-hidden="true" />
            </summary>
            <ul className="app-changelog-list">
                {changes.map((change, index) => <li key={index}>{change}</li>)}
            </ul>
        </details>
    );
}

export function AppChangelogDialog({
    open,
    onClose,
    mode = "changelog",
    pendingRelease = null,
    onRestartUpdate,
    restartBusy = false,
}: AppChangelogDialogProps) {
    const reducedMotion = useReducedMotion();
    const [showLicenses, setShowLicenses] = useState(false);
    const theme = useThemeStore((state) => state.theme);
    const version = normalizeAppVersion(typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "");
    const publishedNotes = appChangelogZh.filter((entry) => !version || compareAppVersions(entry.version, version) <= 0);
    const notes = publishedNotes[0] && normalizeAppVersion(publishedNotes[0].version) === version
        ? publishedNotes
        : [{ version: version || "v0.0.0", changes: ["当前版本的更新内容将在发布后提供。"] }, ...publishedNotes];

    const latestEntry = notes[0];
    const isPendingUpdate = mode === "pending-update" && Boolean(pendingRelease?.version);
    const pendingVersion = pendingRelease?.version ? normalizeAppVersion(pendingRelease.version) : "";
    const pendingKnownEntry = pendingVersion
        ? appChangelogZh.find((entry) => normalizeAppVersion(entry.version) === pendingVersion)
        : undefined;
    const pendingLines = pendingRelease?.notes ? parsePlainReleaseNotes(pendingRelease.notes) : [];

    const highlights: AppChangelogHighlight[] = isPendingUpdate
        ? (pendingKnownEntry?.highlights ?? [])
        : (latestEntry?.highlights ?? []);
    const hasHighlights = highlights.length > 0;
    const isWhatsNew = mode === "whats-new" && hasHighlights;

    const handleClose = () => {
        setShowLicenses(false);
        onClose();
    };

    const runAction = (action: AppChangelogAction) => {
        handleClose();
        if (action.type === "settings") {
            navigateToSettings({ section: action.section });
            return;
        }
        if (action.type === "navigate") {
            navigateWorkspacePath(action.to);
            return;
        }
        if (window.runtime?.BrowserOpenURL) {
            window.runtime.BrowserOpenURL(action.url);
            return;
        }
        window.open(action.url, "_blank", "noopener,noreferrer");
    };

    const headingTitle = showLicenses
        ? "第三方许可与源码"
        : isPendingUpdate
            ? "新版本已就绪"
            : isWhatsNew
                ? "新版功能速览"
                : "更新日志";

    const headingVersion = showLicenses
        ? version
        : isPendingUpdate
            ? pendingVersion
            : version;

    const footerNode = (
        <div className="app-changelog-footer">
            <button
                type="button"
                className="app-changelog-licenses"
                onClick={() => setShowLicenses(!showLicenses)}
            >
                {showLicenses ? "返回更新内容" : "第三方许可与源码"}
            </button>
            <div className="app-changelog-footer-actions">
                {isPendingUpdate && !showLicenses ? (
                    <>
                        <Button onClick={handleClose}>稍后更新</Button>
                        {onRestartUpdate ? (
                            <Button
                                variant="primary"
                                loading={restartBusy}
                                onClick={() => {
                                    handleClose();
                                    onRestartUpdate();
                                }}
                            >
                                立即重启更新
                            </Button>
                        ) : null}
                    </>
                ) : (
                    <Button variant="primary" onClick={handleClose}>
                        {isWhatsNew ? "开始使用" : "知道了"}
                    </Button>
                )}
            </div>
        </div>
    );

    return (
        <AppModal
            rootClassName="app-spatial-modal app-changelog-modal"
            flush
            title={
                <div className="app-changelog-heading">
                    <span>{headingTitle}</span>
                    {headingVersion && <span className="app-changelog-heading-version">{headingVersion}</span>}
                </div>
            }
            open={open}
            width={600}
            footer={footerNode}
            centered
            onCancel={handleClose}
            modalRender={(node) => (
                <motion.div
                    initial={reducedMotion ? false : { opacity: 0, y: 14, scale: 0.975 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ duration: aceternityMotion.duration.panel, ease: aceternityMotion.easing.enter }}
                >
                    {node}
                </motion.div>
            )}
        >
            {showLicenses ? (
                <iframe
                    title="第三方许可与源码"
                    src={resolveEmbeddedAssetUrl("/licenses/index.html")}
                    className="block h-[min(60vh,560px)] w-full border-0"
                    style={{ colorScheme: theme }}
                />
            ) : (
                <div className="app-changelog-scroll thin-scrollbar">
                    {isPendingUpdate && (
                        <p className="app-changelog-pending-note">
                            更新包已下载并校验。立即重启会先保存当前工作，再打开新版本。
                        </p>
                    )}
                    {hasHighlights && (
                        <section className="app-changelog-highlights" aria-label="本次更新亮点">
                            {highlights.map((item) => (
                                <HighlightRow key={item.title} item={item} onAction={isPendingUpdate ? undefined : runAction} />
                            ))}
                        </section>
                    )}
                    {isPendingUpdate ? (
                        !hasHighlights && (
                            <ul className="app-changelog-list">
                                {pendingLines.length > 0
                                    ? pendingLines.map((line, index) => <li key={index}>{line}</li>)
                                    : <li>包含最新功能优化与稳定性修复，重启后即可查看完整更新说明。</li>}
                            </ul>
                        )
                    ) : (
                        <>
                            <ReleaseNotes
                                title={hasHighlights ? "本次完整更新记录" : "本次更新"}
                                changes={latestEntry.changes}
                                expanded={!hasHighlights}
                            />
                            {notes.length > 1 && (
                                <details className="app-changelog-release app-changelog-history">
                                    <summary className="app-changelog-release-summary">
                                        历史版本
                                        <ChevronDown className="app-changelog-chevron" aria-hidden="true" />
                                    </summary>
                                    {notes.slice(1).map((entry) => (
                                        <ReleaseNotes key={entry.version} title={entry.version} changes={entry.changes} />
                                    ))}
                                </details>
                            )}
                        </>
                    )}
                </div>
            )}
        </AppModal>
    );
}
