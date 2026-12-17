import { PanelRightClose, PanelRightOpen, Sparkles, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useCanvasStagePortal } from "@/components/canvas/canvas-stage-portal";
import type { CanvasTheme } from "@/lib/canvas-theme";
import "./image-viewer.css";

const FOCUSABLE_SELECTOR =
    "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

type Props = {
    kind: "图片" | "视频";
    testIdPrefix: "canvas-image" | "canvas-video";
    title: string;
    theme: CanvasTheme;
    titleDetails?: ReactNode;
    controls?: ReactNode;
    actions?: ReactNode;
    sidebar?: ReactNode;
    sidebarOpen: boolean;
    onToggleSidebar: () => void;
    onClose: () => void;
    children: ReactNode;
};

export function CanvasMediaViewer({ kind, testIdPrefix, title, theme, titleDetails, controls, actions, sidebar, sidebarOpen, onToggleSidebar, onClose, children }: Props) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const stagePortal = useCanvasStagePortal();
    const dockedToStage = Boolean(stagePortal.docked && stagePortal.container);

    useEffect(() => {
        const dialog = dialogRef.current;
        const previousFocus = document.activeElement;
        dialog?.focus({ preventScroll: true });
        return () => {
            if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
                previousFocus.focus({ preventScroll: true });
            }
        };
    }, []);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const dialog = dialogRef.current;
            if (!dialog || event.defaultPrevented) return;
            const active = document.activeElement;
            const focusOutsideDialog = Boolean(dockedToStage && active && active !== document.body && !dialog.contains(active));
            if (focusOutsideDialog) return;
            if (event.key === "Escape" && !document.fullscreenElement && !dialog.querySelector("[data-fullscreen]")) {
                event.preventDefault();
                onClose();
            } else if (event.key === "Tab" && !dockedToStage) {
                const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
                    .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible");
                const first = focusables[0];
                const last = focusables.at(-1);
                if (!dialog.contains(active) || active === dialog || active === (event.shiftKey ? first : last)) {
                    event.preventDefault();
                    ((event.shiftKey ? last : first) ?? dialog).focus({ preventScroll: true });
                }
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [dockedToStage, onClose]);

    const overlayRoot = dockedToStage ? stagePortal.container : (typeof document !== "undefined" ? document.body : null);
    if (!overlayRoot) return null;

    return createPortal(
        <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal={!dockedToStage} aria-label={`查看${kind}：${title}`}
            data-canvas-no-zoom data-canvas-media-viewer data-canvas-keyboard-scope="media-viewer"
            data-stage-docked={dockedToStage ? "true" : undefined}
            data-testid={`${testIdPrefix}-viewer-modal`}
            className={`${dockedToStage ? "pointer-events-auto absolute" : "fixed"} inset-0 flex flex-col outline-none`}
            style={{ background: theme.canvas.background, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <header className="media-viewer-header flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4" style={{ background: theme.node.panel, borderColor: theme.toolbar.border }}>
                <div className="flex min-w-0 items-center gap-2.5">
                    <span title={title} className="viewer-heading truncate">{title}</span>
                    {titleDetails}
                </div>
                {controls}
                <div className="flex shrink-0 items-center gap-1.5">
                    {actions}
                    {dockedToStage && stagePortal.onToggleAssistant ? (
                        <button
                            type="button"
                            data-testid={`${testIdPrefix}-toggle-assistant`}
                            aria-pressed={Boolean(stagePortal.assistantOpen)}
                            onClick={stagePortal.onToggleAssistant}
                            title="在右侧同屏展开 BeefTV Agent，边看画面边对话协作（⌘J）"
                            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--r-md)] border px-2.5 text-xs font-medium transition-colors"
                            style={{
                                borderColor: stagePortal.assistantOpen ? "var(--primary)" : theme.toolbar.border,
                                background: stagePortal.assistantOpen ? theme.toolbar.activeBg : theme.toolbar.itemHover,
                                color: theme.node.text,
                            }}
                        >
                            <Sparkles className="size-3.5 text-[var(--primary)]" />
                            <span>{stagePortal.assistantOpen ? "助手同屏" : "AI 助手"}</span>
                        </button>
                    ) : null}
                    <button type="button" data-testid={`${testIdPrefix}-toggle-sidebar`} aria-pressed={sidebarOpen}
                        aria-label={sidebarOpen ? "收起生成信息栏" : "展开生成信息栏"}
                        title={sidebarOpen ? "收起生成信息" : "展开生成信息"}
                        className="grid size-8 place-items-center rounded-[var(--r-md)] border"
                        style={{ borderColor: theme.toolbar.border, background: sidebarOpen ? theme.toolbar.activeBg : theme.toolbar.itemHover }}
                        onClick={onToggleSidebar}
                    >
                        {sidebarOpen ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
                    </button>
                    <button type="button" data-testid={`${testIdPrefix}-viewer-close`} aria-label={`关闭${kind}预览`}
                        className="grid size-8 place-items-center rounded-[var(--r-md)] hover:bg-black/6 dark:hover:bg-white/8"
                        onClick={onClose}
                    >
                        <X className="size-4" />
                    </button>
                </div>
            </header>
            <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
                {sidebarOpen ? sidebar : null}
            </div>
        </div>,
        overlayRoot,
    );
}
