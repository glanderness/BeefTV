import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Clapperboard, Cloud, CopyPlus, Focus, FolderKanban, History, Sparkles, Users } from "lucide-react";

import { WorkspaceBrandLink } from "@/components/layout/workspace-brand-link";
import { AccountSettingsModal } from "@/components/account-settings/account-settings-modal";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import {
    WorkspaceAccountBalancePopover,
    formatCompactBalancePill,
} from "@/components/layout/workspace-account-balance-popover";
import { publishCanvasSidebarOpen, readCanvasSidebarOpen, subscribeCanvasSidebarOpen } from "@/components/layout/workspace-sidebar-state";
import { WorkspaceSidebarToggle } from "@/components/layout/workspace-sidebar-toggle";
import type { CanvasCloudSyncIndicator } from "@/components/cloud-sync/use-cloud-sync-indicator";
import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import { l as pickLocale, useI18n } from "@/i18n";
import type { CanvasContextSummary } from "@/lib/canvas/canvas-context-summary";
import { canvasThemes } from "@/lib/canvas-theme";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { cn } from "@/lib/utils";
import { useCanvasThemeStore } from "@/stores/canvas/use-canvas-theme-store";
import { useSettingsModalStore } from "@/stores/use-settings-modal-store";
import { CanvasProjectSwitcher, type CanvasTopBarProjectGroup } from "./canvas-project-switcher";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Button } from "@/components/ui/base/buttons";

type CanvasTopBarProps = {
    syncStatus?: ReactNode;
    versionsOpen: boolean;
    onToggleVersions: () => void;
    onOpenCloudSync?: () => void;
    cloudSyncOpen?: boolean;
    cloudSyncIndicator?: CanvasCloudSyncIndicator;
    onOpenTimeline?: () => void;
    timelineOpen?: boolean;
    assistantOpen?: boolean;
    onToggleAssistant?: () => void;
    title: string;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    onOpenSearch?: () => void;
    projectGroup?: CanvasTopBarProjectGroup;
    projectContext?: CanvasContextSummary & { projectId: string; projectName: string };
    onEnterFocusMode: () => void;
    readOnly?: boolean;
    onDuplicateProject?: () => void | Promise<void>;
};

const defaultCanvasTitle = "未命名工作区";

/** 画布顶栏展示标题：将默认占位名「未命名项目 / 未命名画布」映射为「未命名工作区」。 */
export function formatCanvasTopBarTitle(title: string | null | undefined): string {
    const trimmed = title?.trim() || "";
    return !trimmed || trimmed === "未命名项目" || trimmed === "未命名画布" || trimmed === "Untitled Canvas" || trimmed === "Untitled Project"
        ? pickLocale(defaultCanvasTitle, "Untitled Workspace")
        : trimmed;
}

export function CanvasTopBar({
    syncStatus,
    versionsOpen,
    onToggleVersions,
    onOpenCloudSync,
    cloudSyncOpen = false,
    cloudSyncIndicator,
    onOpenTimeline,
    timelineOpen = false,
    assistantOpen = false,
    onToggleAssistant,
    title,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    onOpenSearch,
    projectGroup,
    projectContext,
    onEnterFocusMode,
    readOnly = false,
    onDuplicateProject,
}: CanvasTopBarProps) {
    const { l, t } = useI18n();
    const theme = canvasThemes[useCanvasThemeStore((state) => state.theme)];
    const dockStyle = canvasDockStyle(theme, theme.node.text);
    const titleRef = useRef<HTMLDivElement>(null);
    const titleEditSettledRef = useRef(false);
    const [canvasSidebarOpen, setCanvasSidebarOpen] = useState(readCanvasSidebarOpen);
    const [balancePopoverOpen, setBalancePopoverOpen] = useState(false);
    const [localAccountOpen, setLocalAccountOpen] = useState(false);
    const [isWideTopBar, setIsWideTopBar] = useState(() =>
        typeof window === "undefined" || typeof window.matchMedia !== "function"
            ? true
            : window.matchMedia("(min-width: 1024px)").matches,
    );
    const hostMounted = useSettingsModalStore((state) => state.hostMounted);
    const openSettings = useSettingsModalStore((state) => state.openSettings);
    const connection = useOptionalBeefTVConnection()?.connection ?? null;
    const compactBalance = formatCompactBalancePill(connection);
    useEffect(() => subscribeCanvasSidebarOpen(setCanvasSidebarOpen), []);
    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
        const mq = window.matchMedia("(min-width: 1024px)");
        const sync = () => {
            setIsWideTopBar(mq.matches);
            setBalancePopoverOpen(false);
        };
        sync();
        mq.addEventListener("change", sync);
        return () => mq.removeEventListener("change", sync);
    }, []);

    useEffect(() => {
        if (isTitleEditing) titleEditSettledRef.current = false;
    }, [isTitleEditing]);

    const commitTitleEdit = () => {
        if (titleEditSettledRef.current) return;
        titleEditSettledRef.current = true;
        onFinishTitleEditing();
    };

    const cancelTitleEdit = () => {
        if (titleEditSettledRef.current) return;
        titleEditSettledRef.current = true;
        onCancelTitleEditing();
    };

    const multiProjectChromeVisible = !readOnly && !isEmbeddedRuntime();
    const showCollapsedBalancePill = multiProjectChromeVisible && !canvasSidebarOpen && Boolean(compactBalance);

    const openAccountSettings = () => {
        setBalancePopoverOpen(false);
        if (hostMounted) {
            openSettings("account");
            return;
        }
        setLocalAccountOpen(true);
    };

    const collapsedBalancePill = showCollapsedBalancePill && compactBalance ? (
        <>
            <WorkspaceAccountBalancePopover
                open={balancePopoverOpen}
                onOpenChange={setBalancePopoverOpen}
                placement="bottomRight"
                onOpenAccountSettings={openAccountSettings}
            >
                <button
                    type="button"
                    data-low={compactBalance.isLow ? "true" : undefined}
                    className={cn(
                        "canvas-topbar-balance-pill canvas-topbar-action inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium tabular-nums transition-colors",
                    )}
                    style={compactBalance.isLow ? undefined : { color: theme.node.text }}
                    aria-label={t("nav.accountBalanceAria", { balance: compactBalance.text })}
                    aria-haspopup="dialog"
                    aria-expanded={balancePopoverOpen}
                >
                    {compactBalance.isLow ? (
                        <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                    ) : compactBalance.isTeamSpace ? (
                        <Users className="size-3 shrink-0 opacity-75" strokeWidth={1.8} aria-hidden="true" />
                    ) : null}
                    <span>{compactBalance.text}</span>
                </button>
            </WorkspaceAccountBalancePopover>
            <span className="canvas-topbar-balance-divider shrink-0" aria-hidden="true" />
        </>
    ) : null;

    useEffect(() => {
        if (!isTitleEditing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) {
                if (titleEditSettledRef.current) return;
                titleEditSettledRef.current = true;
                onFinishTitleEditing();
            }
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [isTitleEditing, onFinishTitleEditing]);

    const timelineAndWorkflowActions = (
        <>
            {onOpenTimeline ? (
                <CanvasTopBarRevealButton
                    className="canvas-topbar-timeline-button"
                    data-tour-id="canvas-toolbar-timeline"
                    label={l("剪辑", "Timeline")}
                    icon={<Clapperboard className="size-4" aria-hidden="true" />}
                    pressed={timelineOpen}
                    onClick={onOpenTimeline}
                />
            ) : null}
        </>
    );
    const trailingActions = (
        <>
            {onToggleAssistant ? (
                <CanvasTopBarRevealButton
                    className="canvas-topbar-agent-button"
                    data-tour-id="canvas-toolbar-assistant"
                    label="Agent"
                    icon={<Sparkles className="size-4" aria-hidden="true" />}
                    pressed={assistantOpen}
                    onClick={onToggleAssistant}
                    keyShortcuts="Control+J Meta+J"
                />
            ) : null}
            {onOpenCloudSync ? (
                <CanvasTopBarRevealButton
                    className="canvas-topbar-cloud-sync-button"
                    data-tour-id="canvas-header-cloud-sync"
                    label={l("云同步", "Cloud Sync")}
                    accessibleLabel={cloudSyncIndicator?.label}
                    data-cloud-sync-state={cloudSyncIndicator?.state || "idle"}
                    icon={
                        <span className="relative inline-flex" aria-hidden="true">
                            <Cloud className="size-4" />
                            {cloudSyncIndicator?.hasDot ? (
                                <span
                                    data-testid="canvas-topbar-cloud-sync-dot"
                                    className="pointer-events-none absolute -right-0.5 -top-0.5 size-[7px] rounded-full"
                                    style={{
                                        background: cloudSyncIndicator.tone === "warning" ? "var(--status-warning)" : "var(--status-loading)",
                                        boxShadow: `0 0 0 1.5px ${theme.toolbar.panel}`,
                                    }}
                                />
                            ) : null}
                        </span>
                    }
                    pressed={cloudSyncOpen}
                    onClick={onOpenCloudSync}
                />
            ) : null}
            <CanvasTopBarRevealButton
                className="canvas-topbar-version-button"
                label={l("版本记录", "History")}
                icon={<History className="size-4" aria-hidden="true" />}
                pressed={versionsOpen}
                onClick={onToggleVersions}
            />
        </>
    );

    return (
        <div
            className="canvas-topbar pointer-events-none absolute inset-x-0 top-0 z-[var(--z-toolbar)] flex h-[var(--canvas-topbar-h)] items-center justify-between px-2 sm:px-2"
            data-sidebar-open={multiProjectChromeVisible && canvasSidebarOpen ? "true" : "false"}
            data-canvas-theme={theme.mode}
        >
            <div className="pointer-events-none flex min-w-0 items-center gap-2">
                <div
                    className="canvas-topbar-cluster canvas-topbar-project-cluster pointer-events-auto flex min-w-0 items-center gap-1"
                    data-default-title={(title === defaultCanvasTitle || title === "Untitled Workspace") && !isTitleEditing ? "true" : undefined}
                    data-has-project-group={projectGroup && !readOnly ? "true" : undefined}
                    style={dockStyle}
                >
                    {multiProjectChromeVisible && !canvasSidebarOpen ? (
                        <>
                            <WorkspaceSidebarToggle
                                className="canvas-topbar-sidebar-toggle canvas-topbar-action"
                                style={{ color: theme.node.text }}
                                label={l("展开项目侧栏", "Open projects sidebar")}
                                expanded={false}
                                project
                                onToggle={() => publishCanvasSidebarOpen(true)}
                            />
                            <WorkspaceBrandLink className="canvas-topbar-action inline-flex w-8 shrink-0 items-center justify-center rounded-[var(--r-sm)]" />
                        </>
                    ) : null}

                    {projectGroup && !readOnly ? (
                        <CanvasProjectSwitcher group={projectGroup} textColor={theme.node.text} />
                    ) : null}

                    <div ref={titleRef} className="canvas-topbar-title-block flex min-w-0 flex-auto flex-col items-start overflow-hidden">
                        {isTitleEditing && !readOnly ? (
                            <input
                                autoFocus
                                size={canvasTitleInputSize(titleDraft)}
                                value={titleDraft}
                                onFocus={(event) => event.currentTarget.select()}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={commitTitleEdit}
                                onKeyDown={(event) => {
                                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                                    if (event.key === "Enter") {
                                        event.preventDefault();
                                        commitTitleEdit();
                                    }
                                    if (event.key === "Escape") {
                                        event.preventDefault();
                                        cancelTitleEdit();
                                    }
                                }}
                                className="h-8 w-auto min-w-12 max-w-[min(280px,42vw)] appearance-none border-0 bg-transparent px-1.5 text-left text-sm font-semibold tracking-normal outline-none ring-0 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
                                style={{ color: theme.node.text, caretColor: theme.accent.primary, border: 0, boxShadow: "none", outline: "none" }}
                                aria-label={l("画布名称", "Canvas title")}
                            />
                        ) : readOnly ? (
                            <span
                                className="canvas-topbar-title-readonly inline-flex h-7 w-full min-w-0 max-w-[220px] items-center rounded-md px-1.5 text-left text-sm font-semibold tracking-normal"
                                style={{ color: theme.node.text }}
                                title={title}
                            >
                                <span className="min-w-0 truncate">{title}</span>
                            </span>
                        ) : (
                            <button
                                type="button"
                                className="canvas-topbar-title-trigger canvas-topbar-action inline-flex w-full min-w-0 max-w-[220px] items-center rounded-md px-1.5 text-left text-sm font-semibold tracking-normal"
                                style={{ color: theme.node.text }}
                                aria-label={l(`重命名：${title}`, `Rename: ${title}`)}
                                title={l(`${title}（点击修改标题）`, `${title} (click to rename)`)}
                                onClick={onStartTitleEditing}
                            >
                                <span className="min-w-0 truncate">{title}</span>
                            </button>
                        )}
                        {projectContext && !isTitleEditing ? (
                            <div className="canvas-topbar-project-context mt-0.5 flex w-full min-w-0 items-center gap-1.5 overflow-hidden text-[var(--fs-tiny)]" style={{ color: theme.node.muted }}>
                                <Link to="/canvas" className="inline-flex min-w-0 items-center gap-1 hover:underline" title={l(`全部项目：${projectContext.projectName}`, `All Projects: ${projectContext.projectName}`)}>
                                    <FolderKanban className="size-3 shrink-0" />
                                    <span className="max-w-[120px] truncate">{projectContext.projectName}</span>
                                </Link>
                                <span aria-hidden>·</span>
                                <button type="button" className="min-w-0 truncate hover:underline" onClick={onOpenSearch} title={l("搜索并定位章节或镜头", "Search & locate shots")}>
                                    {projectContext.chapterLabel || l(`${projectContext.nodeCount} 个节点`, `${projectContext.nodeCount} nodes`)}
                                    {projectContext.shotLabel ? ` · ${projectContext.shotLabel}` : ""}
                                    {projectContext.selectedCount ? l(` · 已选 ${projectContext.selectedCount}`, ` · ${projectContext.selectedCount} selected`) : ""}
                                </button>
                            </div>
                        ) : null}
                    </div>
                    <span className="canvas-topbar-sync-status">{syncStatus}</span>
                </div>
            </div>

            {readOnly ? (
                <div className="canvas-topbar-readonly-banner pointer-events-auto absolute right-6 flex items-center gap-3 rounded-lg px-2 text-xs" role="status">
                    <span>{l("只读模式，如需创建请点击", "Read-only mode. Duplicate to edit")}</span>
                    {onDuplicateProject ? (
                        <Button variant="primary" size="sm" icon={<CopyPlus className="size-3.5" />} onClick={() => void onDuplicateProject()} aria-label={l("复制项目", "Duplicate Project")}>
                            {l("复制项目", "Duplicate Project")}
                        </Button>
                    ) : null}
                    <Link to="/canvas" className="underline-offset-2 hover:underline">
                        {l("全部项目", "All Projects")}
                    </Link>
                </div>
            ) : null}

            <div className="canvas-topbar-drag-region" aria-hidden="true" />

            <div className="canvas-topbar-cluster canvas-topbar-local-cluster pointer-events-auto hidden items-center gap-1 lg:flex" style={dockStyle}>
                {isWideTopBar ? collapsedBalancePill : null}
                {timelineAndWorkflowActions}
                {trailingActions}
            </div>

            <div className="canvas-topbar-cluster canvas-topbar-tools-cluster pointer-events-auto flex items-center gap-1 lg:hidden" style={dockStyle}>
                {!isWideTopBar ? collapsedBalancePill : null}
                {timelineAndWorkflowActions}
                <CanvasTopBarTooltip label={l("进入专注模式（Shift + Ctrl/Cmd + F）", "Focus Mode (Shift + Ctrl/Cmd + F)")}>
                    <Button variant="text" className="canvas-topbar-action !h-10 !w-10 !min-w-10 !rounded-xl !p-0" style={{ color: theme.node.text }} icon={<Focus className="size-4" />} onClick={onEnterFocusMode} aria-label={l("进入专注模式", "Focus Mode")} />
                </CanvasTopBarTooltip>
                {trailingActions}
            </div>
            {!hostMounted && showCollapsedBalancePill ? (
                <AccountSettingsModal open={localAccountOpen} initialSection="account" onClose={() => setLocalAccountOpen(false)} />
            ) : null}
        </div>
    );
}

function CanvasTopBarRevealButton({
    className,
    label,
    icon,
    pressed,
    onClick,
    keyShortcuts,
    accessibleLabel = label,
    ...attributes
}: {
    className: string;
    label: string;
    icon: ReactNode;
    pressed: boolean;
    onClick: () => void;
    keyShortcuts?: string;
    accessibleLabel?: string;
    "data-cloud-sync-state"?: string;
    "data-tour-id"?: string;
}) {
    return (
        <button
            type="button"
            className={`canvas-topbar-action canvas-topbar-reveal-action ${className}`}
            {...attributes}
            aria-label={accessibleLabel}
            aria-pressed={pressed}
            aria-keyshortcuts={keyShortcuts}
            onClick={onClick}
        >
            {icon}
            <span className="canvas-topbar-reveal-label" aria-hidden="true">
                <span>{label}</span>
            </span>
        </button>
    );
}

// 顶栏是 --z-toolbar 上的绝对定位浮层，会为子元素建立层叠上下文。行内绝对定位的提示
// 无论 z-index 多高都无法越过它，会被顶栏下方 --z-panel-floating 的生成任务面板盖住，
// 因此提示必须走 portal 的浮层层级。
function CanvasTopBarTooltip({ label, children }: { label: string; children: ReactNode }) {
    return (
        <Tooltip title={label} placement="bottom">
            <span className="relative inline-flex shrink-0">{children}</span>
        </Tooltip>
    );
}

function canvasTitleInputSize(value: string) {
    const visualLength = Array.from(value || "画布名称").reduce((length, character) => length + (character.codePointAt(0)! > 0xff ? 2 : 1), 0);
    return Math.min(30, Math.max(5, visualLength));
}
