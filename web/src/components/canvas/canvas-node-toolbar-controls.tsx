import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { Tooltip } from "@/components/ui/base/tooltip";
import { l, useI18n } from "@/i18n";
import type { ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import type { CanvasNodeData } from "@/types/canvas";

import { CanvasGridSplitPicker } from "./canvas-grid-split-picker";
import { groupToolbarToolsBySection, type ToolbarTool } from "./canvas-video-toolbar-tools";

export function UpscaleToolbarIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 2H3a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3" />
            <path d="M9 2h5v5M14 2 7 9" />
        </svg>
    );
}

export function NodeDockToolButton({ tool, iconOnly = false, showTooltip = true, badge }: { tool: ToolbarTool; iconOnly?: boolean; showTooltip?: boolean; badge?: string }) {
    useI18n();
    const button = (
        <button
            type="button"
            className={`aceternity-dock-command is-labeled pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[var(--dock-item-radius)] px-2.5 outline-none ${tool.active ? "is-active" : ""} ${tool.danger ? "is-danger" : ""}`}
            aria-label={badge ? l(`${tool.label}（${badge}）`, `${tool.label} (${badge})`) : tool.label}
            aria-pressed={tool.active}
            disabled={tool.disabled}
            onClick={tool.onClick}
        >
            <span className="grid size-3.5 shrink-0 place-items-center">{tool.icon}</span>
            {!iconOnly ? <span className="inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-medium leading-none">{tool.label}</span> : null}
            {!iconOnly && badge ? (
                <span data-testid={`${tool.id}-cost`} className="inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-normal leading-none tabular-nums text-[var(--user-ink-muted)]">
                    {badge}
                </span>
            ) : null}
        </button>
    );
    return showTooltip ? <Tooltip title={tool.description ? l(`${tool.label}：${tool.description}`, `${tool.label}: ${tool.description}`) : tool.label}>{button}</Tooltip> : button;
}

export function compareToolbarTools(left: ToolbarTool, right: ToolbarTool) {
    if (left.danger !== right.danger) return left.danger ? 1 : -1;
    return left.order - right.order;
}

export function NodeDockMenuButton({
    menuId,
    label,
    icon,
    tools,
    openMenuId,
    onOpenChange,
    placement = "bottom",
    iconOnly = false,
    split,
}: {
    menuId: string;
    label: string;
    icon?: ReactNode;
    tools: ToolbarTool[];
    openMenuId: string | null;
    onOpenChange: (menuId: string, open: boolean) => void;
    placement?: "top" | "topRight" | "bottom" | "bottomLeft" | "bottomRight";
    iconOnly?: boolean;
    split?: { node: CanvasNodeData; onSplit: (node: CanvasNodeData, params: ImageSplitParams) => void };
}) {
    const open = openMenuId === menuId;
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuStackRef = useRef<HTMLDivElement>(null);
    const [videoSpace, setVideoSpace] = useState<{ above: boolean; height: number }>();
    const [splitPanelOpen, setSplitPanelOpen] = useState(false);
    const [hasMoreBelow, setHasMoreBelow] = useState(false);
    const syncScrollHint = () => {
        const el = menuStackRef.current;
        if (!el) {
            setHasMoreBelow(false);
            return;
        }
        setHasMoreBelow(el.scrollHeight > el.clientHeight + 2 && el.scrollTop + el.clientHeight < el.scrollHeight - 2);
    };
    useLayoutEffect(() => {
        if (!open) {
            setHasMoreBelow(false);
            return;
        }
        const frame = requestAnimationFrame(syncScrollHint);
        return () => cancelAnimationFrame(frame);
    }, [open, tools.length, videoSpace?.height]);
    useEffect(() => {
        if (!open) {
            setSplitPanelOpen(false);
            return;
        }
        const frame = requestAnimationFrame(() => triggerRef.current?.focus());
        return () => cancelAnimationFrame(frame);
    }, [open]);
    const keepSplitMenuOpenRef = useRef(false);
    const splitEntry = split ? tools.find((tool) => tool.id === "split") : undefined;
    const renderItem = (tool: ToolbarTool): NonNullable<MenuProps["items"]>[number] => {
        const isSplit = Boolean(splitEntry && split && tool.id === "split");
        return {
            key: tool.id,
            icon: undefined,
            className: isSplit ? `canvas-grid-split-menu-item${splitPanelOpen ? " is-open" : ""}` : undefined,
            label: (
                <div
                    className={isSplit ? "canvas-grid-split-menu-label" : "flex w-full items-center justify-between gap-3"}
                    title={tool.description}
                    onMouseDown={
                        isSplit
                            ? () => {
                                  keepSplitMenuOpenRef.current = true;
                              }
                            : undefined
                    }
                >
                    <div>
                        <span className="inline-flex items-center gap-2">{tool.label}</span>
                    </div>
                    {isSplit ? <ChevronRight className="canvas-grid-split-chevron" strokeWidth={2} /> : null}
                </div>
            ),
            disabled: tool.disabled,
            danger: tool.danger,
            onClick: (info) => {
                if (isSplit) {
                    info.domEvent.preventDefault();
                    info.domEvent.stopPropagation();
                    keepSplitMenuOpenRef.current = true;
                    setSplitPanelOpen((current) => !current);
                    return;
                }
                onOpenChange(menuId, false);
                tool.onClick();
            },
        };
    };
    const grouped = menuId === "image-settings" || menuId === "image-basic-edit" || menuId === "video-settings" ? null : groupToolbarToolsBySection(tools);
    const items: MenuProps["items"] = grouped
        ? grouped.flatMap<NonNullable<MenuProps["items"]>[number]>((entry) =>
              entry.section
                  ? [
                        {
                            type: "group",
                            key: `group-${entry.section}`,
                            label: <span className="text-[11px] font-medium" style={{ color: "var(--user-ink-muted)" }}>{entry.section}</span>,
                            children: entry.tools.map(renderItem),
                        },
                    ]
                  : entry.tools.map(renderItem),
          )
        : tools.map(renderItem);
    return (
        <Dropdown
            open={open}
            trigger={["click"]}
            placement={videoSpace?.above ? "topLeft" : placement}
            autoAdjustOverflow={!videoSpace}
            onOpenChange={(nextOpen) => {
                if (!nextOpen && (keepSplitMenuOpenRef.current || document.querySelector(".canvas-node-toolbar-menu-split:hover, .canvas-grid-split-picker:hover"))) {
                    keepSplitMenuOpenRef.current = false;
                    return;
                }
                if (nextOpen && menuId === "video-processing" && triggerRef.current) {
                    const rect = triggerRef.current.getBoundingClientRect();
                    const below = window.innerHeight - rect.bottom;
                    const above = below < 592 && rect.top > below;
                    setVideoSpace({ above, height: Math.min(592, (above ? rect.top : below) - 12) });
                }
                onOpenChange(menuId, nextOpen);
                if (!nextOpen) setSplitPanelOpen(false);
            }}
            menu={{ items }}
            autoFocus
            popupRender={(menu) => (
                <div
                    className={`canvas-node-toolbar-menu${splitEntry && split ? " canvas-node-toolbar-menu-split" : ""}`}
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onKeyDownCapture={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            triggerRef.current?.focus();
                            onOpenChange(menuId, false);
                        }
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <div className="canvas-node-toolbar-menu-shell">
                        <div
                            ref={menuStackRef}
                            className="canvas-node-toolbar-menu-stack thin-scrollbar"
                            style={{ maxHeight: videoSpace?.height }}
                            onScroll={syncScrollHint}
                        >
                            {menu}
                        </div>
                        {hasMoreBelow ? (
                            <div className="canvas-node-toolbar-scroll-hint" aria-hidden="true" data-testid="toolbar-menu-scroll-hint">
                                <ChevronDown className="size-3.5" />
                            </div>
                        ) : null}
                    </div>
                    {splitPanelOpen && split ? (
                        <CanvasGridSplitPicker
                            onPick={(params) => {
                                setSplitPanelOpen(false);
                                onOpenChange(menuId, false);
                                split.onSplit(split.node, params);
                            }}
                        />
                    ) : null}
                </div>
            )}
        >
            <Tooltip title={iconOnly && !open ? label : undefined}>
                <button
                    ref={triggerRef}
                    type="button"
                    className={`aceternity-dock-command is-labeled pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[var(--dock-item-radius)] px-2.5 outline-none ${open ? "is-active" : ""}`}
                    aria-label={label}
                    aria-expanded={open}
                    aria-haspopup="menu"
                    onKeyDown={(event) => {
                        if (event.key === "ArrowDown" && open) {
                            event.preventDefault();
                            document.querySelector<HTMLElement>("[data-slot='dropdown'][data-open='true'] .canvas-node-toolbar-menu [role='menuitem']:not([aria-disabled='true'])")?.focus();
                        }
                        if (event.key === "Escape" && open) {
                            event.preventDefault();
                            event.stopPropagation();
                            onOpenChange(menuId, false);
                        }
                    }}
                >
                    {icon ? <span className="grid size-3.5 shrink-0 place-items-center">{icon}</span> : null}
                    {!iconOnly ? (
                        <>
                            <span className="inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-medium leading-none">{label}</span>
                            <ChevronDown className="size-3 shrink-0 opacity-55" />
                        </>
                    ) : null}
                </button>
            </Tooltip>
        </Dropdown>
    );
}
