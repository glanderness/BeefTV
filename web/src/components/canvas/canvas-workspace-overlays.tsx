import { motion, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useMemo } from "react";

import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { useCanvasOverlayLayer } from "@/components/canvas/canvas-overlay-layer";
import { canvasThemes } from "@/lib/canvas-theme";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview, subscribeCanvasViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import { getNodePanelPosition } from "@/lib/canvas/canvas-viewport";
import { getNodeIcon } from "@/lib/canvas/node-registry";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { CanvasNodeType, type CanvasNodeData, type ConnectionHandle, type Position, type ViewportTransform } from "@/types/canvas";

export type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
    quick?: boolean;
    batchSourceNodeIds?: string[];
};

export function CanvasSelectionToolbar({
    anchorRef,
    containerRef,
    bounds,
    viewport,
    count,
    children,
}: {
    anchorRef: RefObject<HTMLDivElement | null>;
    containerRef: RefObject<HTMLDivElement | null>;
    bounds?: { left: number; top: number; width: number; height: number } | null;
    viewport?: ViewportTransform;
    count: number;
    children: ReactNode;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const reducedMotion = useReducedMotion();
    const toolbarRef = useRef<HTMLDivElement>(null);
    const [anchor, setAnchor] = useState<{ left: number; top: number; placement: "above" | "below" } | null>(null);
    const hasAnchor = Boolean(anchor);

    useLayoutEffect(() => {
        const element = anchorRef.current;
        const container = containerRef.current;
        if ((!element && !bounds) || !container) {
            setAnchor(null);
            return;
        }

        let liveViewport: ViewportTransform | undefined = viewport;
        let liveDragOffset: Position | null = null;
        let containerSize = { width: container.clientWidth, height: container.clientHeight };
        let toolbarSize = { width: toolbarRef.current?.offsetWidth || 320, height: toolbarRef.current?.offsetHeight || 38 };
        let lastLeft = NaN;
        let lastTop = NaN;
        let lastPlacement: "above" | "below" | null = null;

        const applyPosition = (boundsLeft: number, boundsTop: number, boundsWidth: number, boundsBottom: number) => {
            const halfWidth = Math.min(toolbarSize.width / 2, Math.max(0, containerSize.width / 2 - 12));
            const center = boundsLeft + boundsWidth / 2;
            const left = Math.min(Math.max(center, 12 + halfWidth), Math.max(12 + halfWidth, containerSize.width - 12 - halfWidth));
            const placement: "above" | "below" = boundsTop - toolbarSize.height - 8 >= 68 ? "above" : "below";
            const top = placement === "above" ? boundsTop - 8 : Math.min(boundsBottom + 8, containerSize.height - toolbarSize.height - 12);
            if (toolbarRef.current) {
                if (left !== lastLeft) {
                    toolbarRef.current.style.left = `${left}px`;
                    lastLeft = left;
                }
                if (top !== lastTop) {
                    toolbarRef.current.style.top = `${top}px`;
                    lastTop = top;
                }
                if (placement !== lastPlacement) {
                    toolbarRef.current.classList.toggle("-translate-y-full", placement === "above");
                    lastPlacement = placement;
                }
                return;
            }
            setAnchor((current) => current?.left === left && current.top === top && current.placement === placement ? current : { left, top, placement });
        };

        const updateFromCamera = () => {
            if (bounds && liveViewport) {
                const pad = 12;
                const dx = liveDragOffset?.x || 0;
                const dy = liveDragOffset?.y || 0;
                const k = liveViewport.k;
                const boundsLeft = liveViewport.x + (bounds.left + dx) * k - pad;
                const boundsTop = liveViewport.y + (bounds.top + dy) * k - pad;
                const boundsWidth = bounds.width * k + pad * 2;
                const boundsBottom = boundsTop + bounds.height * k + pad * 2;
                applyPosition(boundsLeft, boundsTop, boundsWidth, boundsBottom);
                return;
            }
            if (!element) return;
            const rect = element.getBoundingClientRect();
            const containerRect = container.getBoundingClientRect();
            containerSize = { width: containerRect.width, height: containerRect.height };
            applyPosition(rect.left - containerRect.left, rect.top - containerRect.top, rect.width, rect.bottom - containerRect.top);
        };

        const measureAndSync = () => {
            containerSize = { width: container.clientWidth, height: container.clientHeight };
            if (toolbarRef.current) {
                toolbarSize = {
                    width: toolbarRef.current.offsetWidth || 320,
                    height: toolbarRef.current.offsetHeight || 38,
                };
            }
            updateFromCamera();
        };

        measureAndSync();
        const resizeObserver = new ResizeObserver(measureAndSync);
        resizeObserver.observe(container);
        if (toolbarRef.current) resizeObserver.observe(toolbarRef.current);
        if (!(bounds && viewport) && element) resizeObserver.observe(element);
        const unsubscribeViewport = subscribeCanvasViewportPreview(container, (next) => {
            liveViewport = next;
            updateFromCamera();
        });
        const unsubscribeDrag = subscribeCanvasNodeDragPreview(container, (preview) => {
            liveDragOffset = preview ? { x: preview.x, y: preview.y } : null;
            updateFromCamera();
        });
        window.addEventListener("resize", measureAndSync);
        return () => {
            resizeObserver.disconnect();
            unsubscribeViewport();
            unsubscribeDrag();
            window.removeEventListener("resize", measureAndSync);
        };
    }, [anchorRef, bounds?.height, bounds?.left, bounds?.top, bounds?.width, containerRef, count, hasAnchor, viewport?.k, viewport?.x, viewport?.y]);

    if (!anchor) return null;
    return (
        <div
            ref={toolbarRef}
            data-canvas-no-zoom
            className={`absolute z-[var(--z-popover)] max-w-[calc(100%_-_24px)] -translate-x-1/2 ${anchor.placement === "above" ? "-translate-y-full" : ""}`}
            style={{ left: anchor.left, top: anchor.top, color: theme.node.text, transformOrigin: anchor.placement === "above" ? "bottom center" : "top center" }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <motion.div initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: anchor.placement === "above" ? 8 : -8 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={aceternityMotion.spring.panel} className="flex items-center gap-2">
                <span className="aceternity-floating-panel flex h-9 shrink-0 items-center rounded-full border px-3 text-xs font-semibold tabular-nums shadow-lg" style={{ background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text }}>已选 {count}</span>
                <div>{children}</div>
            </motion.div>
        </div>
    );
}

export function CanvasNodePanelOverlay({ node, viewport, containerRef, panelWidth, panelMinWidth = 660, panelMaxWidth = 920, panelWidthScale = 1.5, panelHeight = 190, dragOffset, isDragging = false, allowOverflow = false, keepBelowNode = false, avoidBottomDock = false, flipAboveOnOverlap = false, aboveTopClearance = 0, preventNodeOverlap = false, topClearance, className, children }: { node: CanvasNodeData; viewport: ViewportTransform; containerRef: RefObject<HTMLDivElement | null>; panelWidth?: number; panelMinWidth?: number; panelMaxWidth?: number; panelWidthScale?: number; panelHeight?: number; dragOffset?: Position | null; isDragging?: boolean; allowOverflow?: boolean; keepBelowNode?: boolean; avoidBottomDock?: boolean; flipAboveOnOverlap?: boolean; aboveTopClearance?: number; preventNodeOverlap?: boolean; topClearance?: number; className?: string; children: ReactNode }) {
    const panelRef = useRef<HTMLDivElement>(null);
    const { bringToFront, zIndex } = useCanvasOverlayLayer(`node-panel:${node.id}`, "var(--z-modal-overlay)");
    const resolveTopClearance = (container: HTMLDivElement | null) => {
        if (topClearance !== undefined) return topClearance;
        if (!flipAboveOnOverlap) return undefined;
        if (!container) return 64;
        const editorRoot = container.closest<HTMLElement>("[data-canvas-editor]") ?? document;
        const topbar = editorRoot.querySelector<HTMLElement>(".canvas-topbar");
        const topbarHeight = topbar?.getBoundingClientRect().height ?? 0;
        if (topbarHeight > 0) return Math.ceil(topbarHeight) + 6;
        return 64;
    };
    const initialWidth = resolveNodePanelWidth(node, viewport, panelWidth, panelMinWidth, panelMaxWidth, panelWidthScale);
    const initialPosition = getNodePanelPosition(
        node,
        viewport,
        { width: containerRef.current?.clientWidth || 0, height: containerRef.current?.clientHeight || 0 },
        initialWidth,
        panelHeight,
        dragOffset,
        keepBelowNode,
        avoidBottomDock,
        { flipAboveOnOverlap, aboveTopClearance, preventNodeOverlap, topClearance: resolveTopClearance(containerRef.current) },
    );

    useLayoutEffect(() => {
        bringToFront();
    }, [bringToFront]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const panel = panelRef.current;
        if (!container || !panel) return;
        let liveViewport = viewport;
        let liveDragOffset = dragOffset;
        let viewportSize = { width: container.clientWidth, height: container.clientHeight };
        let measuredHeight = panel.offsetHeight || panelHeight;
        let lastWidth = -1;
        const update = (nextViewport: ViewportTransform) => {
            liveViewport = nextViewport;
            const nextWidth = resolveNodePanelWidth(node, nextViewport, panelWidth, panelMinWidth, panelMaxWidth, panelWidthScale);
            const opts = { flipAboveOnOverlap, aboveTopClearance, preventNodeOverlap, topClearance: resolveTopClearance(container) };
            const position = getNodePanelPosition(node, nextViewport, viewportSize, nextWidth, measuredHeight, liveDragOffset, keepBelowNode, avoidBottomDock, opts);
            const resolvedWidth = position.width ?? nextWidth;
            if (resolvedWidth !== lastWidth) {
                panel.style.width = `${resolvedWidth}px`;
                lastWidth = resolvedWidth;
            }
            panel.style.transform = `translate3d(${position.left}px, ${position.top}px, 0)`;
            panel.setAttribute("data-panel-placement", position.placement);
        };
        update(viewport);
        const resizeObserver = new ResizeObserver(() => {
            viewportSize = { width: container.clientWidth, height: container.clientHeight };
            measuredHeight = panel.offsetHeight || panelHeight;
            update(liveViewport);
        });
        resizeObserver.observe(container);
        resizeObserver.observe(panel);
        const unsubscribeViewport = subscribeCanvasGraphicsViewportPreview(container, update);
        const unsubscribeDrag = subscribeCanvasNodeDragPreview(container, (preview) => {
            liveDragOffset = preview?.nodeIds.has(node.id) ? { x: preview.x, y: preview.y } : null;
            update(liveViewport);
        });
        return () => {
            resizeObserver.disconnect();
            unsubscribeViewport();
            unsubscribeDrag();
        };
    }, [aboveTopClearance, avoidBottomDock, containerRef, dragOffset?.x, dragOffset?.y, flipAboveOnOverlap, isDragging, keepBelowNode, node.height, node.id, node.position.x, node.position.y, node.width, panelHeight, panelMaxWidth, panelMinWidth, panelWidth, panelWidthScale, preventNodeOverlap, topClearance, viewport]);

    return (
        <div
            ref={panelRef}
            data-canvas-no-zoom
            data-canvas-node-panel
            data-canvas-panel-node-id={node.id}
            data-panel-placement={initialPosition.placement}
            className={`thin-scrollbar absolute max-w-[calc(100%_-_24px)] ${allowOverflow ? "overflow-visible" : "overflow-y-auto"}${className ? ` ${className}` : ""}`}
            style={{ left: 0, top: 0, transform: `translate3d(${initialPosition.left}px, ${initialPosition.top}px, 0)`, width: initialPosition.width ?? initialWidth, maxHeight: allowOverflow ? "none" : "calc(100% - 84px)", zIndex }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDownCapture={bringToFront}
            onFocusCapture={bringToFront}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="canvas-node-panel-enter">{children}</div>
        </div>
    );
}

function resolveNodePanelWidth(node: CanvasNodeData, viewport: ViewportTransform, requestedWidth?: number, minWidth = 660, maxWidth = 920, widthScale = 1.5) {
    if (requestedWidth) return requestedWidth;
    return clamp(Math.round(node.width * viewport.k * widthScale), minWidth, maxWidth);
}

export type ConnectionCreateNodeType =
    | CanvasNodeType.Image
    | CanvasNodeType.Text
    | CanvasNodeType.Script
    | CanvasNodeType.BatchTable
    | CanvasNodeType.Video
    | CanvasNodeType.Audio
    | CanvasNodeType.Drawing
    | CanvasNodeType.Config;

export function buildConnectionCreateMenuSpec(
    pending: PendingConnectionCreate,
    getDisabledReason: (type: ConnectionCreateNodeType) => string,
    onCreate: (type: ConnectionCreateNodeType) => void,
    onClose: () => void,
): { title: string; commands: CanvasCreateCommand[] } {
    const create = (type: ConnectionCreateNodeType) => () => {
        onCreate(type);
        onClose();
    };
    const command = (id: string, label: string, type: ConnectionCreateNodeType, disabledReason?: string): CanvasCreateCommand => ({
        id,
        label,
        icon: getNodeIcon(type),
        section: "node",
        disabledReason,
        onClick: create(type),
    });
    const baseCommands = [
        command("text", "文本", CanvasNodeType.Text, getDisabledReason(CanvasNodeType.Text)),
        command("image", "图片", CanvasNodeType.Image, getDisabledReason(CanvasNodeType.Image)),
        command("video", "视频", CanvasNodeType.Video, getDisabledReason(CanvasNodeType.Video)),
        command("audio", "音频", CanvasNodeType.Audio, getDisabledReason(CanvasNodeType.Audio)),
    ];
    if (pending.connection.handleType === "target") {
        return { title: "添加上游输入", commands: baseCommands };
    }
    const isBatch = Boolean(pending.batchSourceNodeIds && pending.batchSourceNodeIds.length > 1);
    return {
        title: isBatch ? "引用所选节点生成" : "引用该节点生成",
        commands: [
            ...baseCommands,
            command("script", "脚本", CanvasNodeType.Script, "暂不可用"),
        ],
    };
}

export function CanvasConnectionCreateMenu({ pending, viewport, viewportSize, containerRef, canCreateDrawing: _canCreateDrawing, getDisabledReason, onCreate, onClose }: { pending: PendingConnectionCreate; viewport: ViewportTransform; viewportSize: { width: number; height: number }; containerRef: RefObject<HTMLDivElement | null>; canCreateDrawing?: boolean; getDisabledReason: (type: ConnectionCreateNodeType) => string; onCreate: (type: ConnectionCreateNodeType) => void; onClose: () => void }) {
    const theme = canvasThemes[useActiveTheme()];
    const menuRef = useRef<HTMLDivElement>(null);
    const { bringToFront, zIndex } = useCanvasOverlayLayer("connection-create-menu", "var(--z-modal-overlay)");
    const menuWidth = Math.min(216, viewportSize.width - 24);
    const menuHeight = pending.connection.handleType === "target" ? 248 : 350;
    const gap = 12;
    const initialPosition = getConnectionMenuPosition(pending.position, viewport, viewportSize, menuWidth, menuHeight, gap);
    const { title, commands } = useMemo(
        () => buildConnectionCreateMenuSpec(pending, getDisabledReason, onCreate, onClose),
        [getDisabledReason, onClose, onCreate, pending],
    );

    useLayoutEffect(() => {
        bringToFront();
    }, [bringToFront]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const menu = menuRef.current;
        if (!container || !menu) return;
        let liveViewport = viewport;
        let cachedContainer = { width: container.clientWidth, height: container.clientHeight };
        let cachedMenu = { width: menu.offsetWidth || menuWidth, height: menu.offsetHeight || menuHeight };
        const update = (nextViewport: ViewportTransform) => {
            liveViewport = nextViewport;
            const position = getConnectionMenuPosition(pending.position, nextViewport, cachedContainer, cachedMenu.width, cachedMenu.height, gap);
            menu.style.left = `${position.left}px`;
            menu.style.top = `${position.top}px`;
        };
        const measure = () => {
            cachedContainer = { width: container.clientWidth, height: container.clientHeight };
            cachedMenu = { width: menu.offsetWidth || menuWidth, height: menu.offsetHeight || menuHeight };
            update(liveViewport);
        };
        measure();
        const resizeObserver = new ResizeObserver(measure);
        resizeObserver.observe(container);
        resizeObserver.observe(menu);
        const unsubscribe = subscribeCanvasViewportPreview(container, update);
        return () => {
            resizeObserver.disconnect();
            unsubscribe();
        };
    }, [containerRef, menuHeight, menuWidth, pending.position, viewport, viewportSize.height, viewportSize.width]);

    return (
        <div
            ref={menuRef}
            className="workspace-popup-enter thin-scrollbar absolute overflow-x-hidden overflow-y-auto rounded-[var(--r-2xl)] border p-2"
            data-canvas-no-zoom
            data-connection-create-menu
            aria-label={title}
            onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}
            style={{ width: menuWidth, maxHeight: Math.max(120, viewportSize.height - 84), left: initialPosition.left, top: initialPosition.top, zIndex, background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDownCapture={bringToFront}
            onFocusCapture={bringToFront}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <CanvasCreateMenu commands={commands} layout="list" title={title} showSectionTitles={false} showResources={false} />
        </div>
    );
}

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}

function getConnectionMenuPosition(position: Position, viewport: ViewportTransform, viewportSize: { width: number; height: number }, menuWidth: number, menuHeight: number, gap: number) {
    const screenX = viewport.x + position.x * viewport.k;
    const screenY = viewport.y + position.y * viewport.k;
    return {
        left: clamp(screenX, gap, Math.max(gap, viewportSize.width - menuWidth - gap)),
        top: clamp(screenY, 72, Math.max(72, viewportSize.height - menuHeight - gap)),
    };
}
