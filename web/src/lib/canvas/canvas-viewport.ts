import type { CanvasNodeData, Position, ViewportTransform } from "@/types/canvas";

export type CanvasBounds = {
    left: number;
    top: number;
    right: number;
    bottom: number;
};

export type CanvasViewportSize = {
    width: number;
    height: number;
};

export function getCanvasNodesBounds(nodes: CanvasNodeData[]): CanvasBounds | null {
    if (!nodes.length) return null;
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;

    nodes.forEach((node) => {
        left = Math.min(left, node.position.x);
        top = Math.min(top, node.position.y);
        right = Math.max(right, node.position.x + node.width);
        bottom = Math.max(bottom, node.position.y + node.height);
    });

    return { left, top, right, bottom };
}

export function viewportForBounds(
    bounds: CanvasBounds,
    viewportSize: CanvasViewportSize,
    options: { padding?: number; paddingTop?: number; paddingRight?: number; paddingBottom?: number; paddingLeft?: number; minScale?: number; maxScale?: number } = {},
): ViewportTransform {
    const padding = options.padding ?? 96;
    const paddingTop = options.paddingTop ?? padding;
    const paddingRight = options.paddingRight ?? padding;
    const paddingBottom = options.paddingBottom ?? padding;
    const paddingLeft = options.paddingLeft ?? padding;
    const minScale = options.minScale ?? 0.05;
    const maxScale = options.maxScale ?? 1;
    const boundsWidth = Math.max(1, bounds.right - bounds.left);
    const boundsHeight = Math.max(1, bounds.bottom - bounds.top);
    const availableWidth = Math.max(1, viewportSize.width - paddingLeft - paddingRight);
    const availableHeight = Math.max(1, viewportSize.height - paddingTop - paddingBottom);
    const k = Math.min(maxScale, Math.max(minScale, Math.min(availableWidth / boundsWidth, availableHeight / boundsHeight)));
    const centerX = (bounds.left + bounds.right) / 2;
    const centerY = (bounds.top + bounds.bottom) / 2;
    const targetCenterX = paddingLeft + availableWidth / 2;
    const targetCenterY = paddingTop + availableHeight / 2;

    return {
        x: targetCenterX - centerX * k,
        y: targetCenterY - centerY * k,
        k,
    };
}

export function viewportAtScale(viewport: ViewportTransform, viewportSize: CanvasViewportSize, scale: number): ViewportTransform {
    const k = Math.min(8, Math.max(0.05, scale));
    const centerWorldX = (viewportSize.width / 2 - viewport.x) / viewport.k;
    const centerWorldY = (viewportSize.height / 2 - viewport.y) / viewport.k;
    return {
        x: viewportSize.width / 2 - centerWorldX * k,
        y: viewportSize.height / 2 - centerWorldY * k,
        k,
    };
}

export function interpolateViewport(from: ViewportTransform, to: ViewportTransform, progress: number): ViewportTransform {
    const t = 1 - Math.pow(1 - Math.min(1, Math.max(0, progress)), 3);
    return {
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t,
        k: from.k + (to.k - from.k) * t,
    };
}

/**
 * 导演跟拍镜头专用插值：在世界坐标中心与对数缩放空间做平滑 easeInOutCubic 过渡；
 * 跨区域远距离移动时叠加轻微抛物线拉远弧线（Fly-To Arc），让连线与节点拓扑自然掠过视野。
 */
export function interpolateViewportFlyTo(
    from: ViewportTransform,
    to: ViewportTransform,
    progress: number,
    viewportSize: CanvasViewportSize,
    options: { arc?: boolean } = {},
): ViewportTransform {
    const clamped = Math.min(1, Math.max(0, progress));
    if (clamped <= 0) return from;
    if (clamped >= 1) return to;

    const e = clamped < 0.5 ? 4 * clamped * clamped * clamped : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
    const width = Math.max(1, viewportSize.width);
    const height = Math.max(1, viewportSize.height);
    const fromK = Math.max(0.05, from.k);
    const toK = Math.max(0.05, to.k);
    const fromCenterX = (width / 2 - from.x) / fromK;
    const fromCenterY = (height / 2 - from.y) / fromK;
    const toCenterX = (width / 2 - to.x) / toK;
    const toCenterY = (height / 2 - to.y) / toK;

    const cx = fromCenterX + (toCenterX - fromCenterX) * e;
    const cy = fromCenterY + (toCenterY - fromCenterY) * e;
    const logK = Math.log(fromK) + (Math.log(toK) - Math.log(fromK)) * e;
    let k = Math.exp(logK);

    if (options.arc) {
        const minK = Math.min(fromK, toK);
        const travelScreenPx = Math.hypot((toCenterX - fromCenterX) * minK, (toCenterY - fromCenterY) * minK);
        const thresholdPx = Math.min(width, height) * 0.36;
        if (travelScreenPx > thresholdPx) {
            const normalized = (travelScreenPx - thresholdPx) / Math.max(width, height);
            const dip = Math.min(0.36, normalized * 0.28);
            k = Math.max(0.05, k * Math.exp(-dip * Math.sin(Math.PI * e)));
        }
    }

    return {
        x: width / 2 - cx * k,
        y: height / 2 - cy * k,
        k,
    };
}

export const CANVAS_MAIN_DOCK_CLEARANCE = 80;
export const CANVAS_COMPACT_DOCK_CLEARANCE = 124;

export type NodePanelPositionOptions = {
    flipAboveOnOverlap?: boolean;
    aboveTopClearance?: number;
    preventNodeOverlap?: boolean;
    topClearance?: number;
    nodeLeft?: number;
    nodeRight?: number;
};

export type NodePanelPositionResult = {
    left: number;
    top: number;
    placement: "below" | "above" | "right" | "left";
    width?: number;
};

function constrainNodePanelPosition(
    left: number,
    top: number,
    viewportSize: { width: number; height: number },
    panelWidth: number,
    panelHeight: number,
    preferredTop: number,
    keepBelowNode = false,
    avoidBottomDock = false,
    options?: NodePanelPositionOptions,
): NodePanelPositionResult {
    const gap = 16;
    const topMargin = Math.max(gap, options?.topClearance ?? gap);
    // Narrow canvas viewports wrap `.canvas-bottom-tools` into two rows (<= 920px).
    const bottomReserve = avoidBottomDock
        ? (viewportSize.width <= 920 ? CANVAS_COMPACT_DOCK_CLEARANCE : CANVAS_MAIN_DOCK_CLEARANCE)
        : 16;
    const maxLeft = Math.max(gap, viewportSize.width - panelWidth - gap);
    const maxTop = Math.max(topMargin, viewportSize.height - panelHeight - bottomReserve);
    const clampedLeft = Math.min(Math.max(left, gap), maxLeft);
    if (!keepBelowNode) {
        return {
            left: clampedLeft,
            top: Math.min(Math.max(top > maxTop ? preferredTop - panelHeight - gap : top, topMargin), maxTop),
            placement: "below",
        };
    }
    if (!avoidBottomDock || top <= maxTop) {
        return { left: clampedLeft, top, placement: "below" };
    }
    const nodeBottom = top - gap;
    const nodeHeight = Math.max(0, nodeBottom - preferredTop);
    const clampedBelowTop = Math.max(gap, Math.min(top, maxTop));
    if (options?.flipAboveOnOverlap) {
        const visibleNodeAboveClamped = clampedBelowTop - preferredTop;
        const clearance = Math.max(0, options.aboveTopClearance ?? 0);
        // Tall 9:16 nodes can afford a minor bottom overlap when preventNodeOverlap
        // is disabled, whereas compact or status/error cards get their center
        // action buttons hidden if the panel is pushed up inside the card bounds.
        if (options.preventNodeOverlap || visibleNodeAboveClamped < Math.min(nodeHeight * 0.72, 220)) {
            const aboveWithClearance = preferredTop - clearance - panelHeight - gap;
            if (aboveWithClearance >= topMargin) {
                return { left: clampedLeft, top: aboveWithClearance, placement: "above" };
            }
            if (clearance === 0) {
                const aboveDirect = preferredTop - panelHeight - gap;
                if (aboveDirect >= topMargin) {
                    return { left: clampedLeft, top: aboveDirect, placement: "above" };
                }
            }
        }
    }
    if (options?.preventNodeOverlap && options.nodeLeft !== undefined && options.nodeRight !== undefined) {
        const rightSpace = viewportSize.width - options.nodeRight - gap * 2;
        const leftSpace = options.nodeLeft - gap * 2;
        const minSideWidth = Math.min(panelWidth, 440);
        const bestSpace = Math.max(rightSpace, leftSpace);
        if (bestSpace >= minSideWidth) {
            const side: "right" | "left" = rightSpace >= leftSpace ? "right" : "left";
            const sideWidth = Math.min(panelWidth, Math.floor(bestSpace));
            const sideLeft = side === "right"
                ? options.nodeRight + gap
                : Math.max(gap, options.nodeLeft - gap - sideWidth);
            const sideTop = Math.min(Math.max(nodeBottom - panelHeight, topMargin), maxTop);
            return { left: sideLeft, top: sideTop, placement: side, width: sideWidth };
        }
    }
    if (options?.preventNodeOverlap) {
        // Last resort when zoomed huge and no side has room: keep anchored below
        // the node instead of sliding up over preview or video pause controls.
        return { left: clampedLeft, top, placement: "below" };
    }
    return {
        left: clampedLeft,
        top: clampedBelowTop,
        placement: "below",
    };
}

export type NodeToolbarOccluderRect = { left: number; right: number; top: number; bottom: number };

export function computeNodeToolbarPosition({
    node,
    viewport,
    containerWidth,
    containerHeight,
    toolbarWidth,
    toolbarHeight,
    topSafe,
    occluders,
}: {
    node: Pick<CanvasNodeData, "position" | "width"> & { height?: number };
    viewport: ViewportTransform;
    containerWidth: number;
    containerHeight: number;
    toolbarWidth: number;
    toolbarHeight: number;
    topSafe: number;
    occluders: NodeToolbarOccluderRect[];
}) {
    const nodeLeft = viewport.x + node.position.x * viewport.k;
    const nodeTop = viewport.y + node.position.y * viewport.k;
    const nodeWidth = node.width * viewport.k;
    const nodeHeight = (node.height ?? 0) * viewport.k;
    const nodeBottom = nodeTop + nodeHeight;
    const preferredLeft = nodeLeft + nodeWidth / 2;
    const halfToolbar = toolbarWidth / 2;
    const canClamp = toolbarWidth > 0 && toolbarWidth <= containerWidth - 20;
    let left = toolbarWidth > 0
        ? (canClamp
            ? Math.min(Math.max(preferredLeft, halfToolbar + 10), containerWidth - halfToolbar - 10)
            : containerWidth / 2)
        : preferredLeft;
    const minTop = toolbarHeight + topSafe;
    const above = nodeTop - 30;
    let top: number;
    if (above >= minTop) {
        top = Math.min(above, containerHeight - 8);
    } else if (nodeTop - 8 >= minTop) {
        top = nodeTop - 8;
    } else if (nodeHeight > 0) {
        const belowTop = nodeBottom + 10 + toolbarHeight;
        const hitsOccluderBelow = occluders.some(
            (panel) =>
                !(left + halfToolbar <= panel.left || left - halfToolbar >= panel.right || belowTop <= panel.top || belowTop - toolbarHeight >= panel.bottom),
        );
        top = belowTop <= containerHeight - 16 && !hitsOccluderBelow
            ? belowTop
            : Math.min(minTop, Math.max(toolbarHeight + 8, containerHeight - 8));
    } else {
        top = Math.min(minTop, Math.max(toolbarHeight + 8, containerHeight - 8));
    }
    // Node-specific panels live in the editor overlay layer, while the docked
    // Agent sidebar is a sibling overlay. Treat both as occluders so a toolbar
    // never becomes half-unusable beneath either surface.
    for (const panel of occluders) {
        if (left + halfToolbar <= panel.left || left - halfToolbar >= panel.right || top <= panel.top || top - toolbarHeight >= panel.bottom) continue;
        if (panel.left >= toolbarWidth + 18) left = panel.left - halfToolbar - 8;
        else if (containerWidth - panel.right >= toolbarWidth + 18) left = panel.right + halfToolbar + 8;
        else if (panel.top >= toolbarHeight + topSafe + 8) top = panel.top - 8;
        else if (containerHeight - panel.bottom >= toolbarHeight + 16) top = panel.bottom + toolbarHeight + 8;
    }
    // Final horizontal guard: keep the rightmost controls (e.g. Download)
    // inside the visible canvas strip after occluder avoidance.
    if (canClamp) {
        left = Math.min(Math.max(left, halfToolbar + 10), containerWidth - halfToolbar - 10);
    }
    return { left, top };
}

export function getNodePanelPosition(
    node: CanvasNodeData,
    viewport: ViewportTransform,
    viewportSize: { width: number; height: number },
    panelWidth: number,
    panelHeight: number,
    dragOffset?: Position | null,
    keepBelowNode = false,
    avoidBottomDock = false,
    options?: NodePanelPositionOptions,
): NodePanelPositionResult {
    const gap = 16;
    const offsetX = dragOffset?.x || 0;
    const offsetY = dragOffset?.y || 0;
    const nodeLeft = viewport.x + (node.position.x + offsetX) * viewport.k;
    const nodeRight = nodeLeft + node.width * viewport.k;
    const nodeCenterX = nodeLeft + (node.width * viewport.k) / 2;
    const nodeTop = viewport.y + (node.position.y + offsetY) * viewport.k;
    const nodeBottom = viewport.y + (node.position.y + offsetY + node.height) * viewport.k;
    return constrainNodePanelPosition(
        nodeCenterX - panelWidth / 2,
        nodeBottom + gap,
        viewportSize,
        panelWidth,
        panelHeight,
        nodeTop,
        keepBelowNode,
        avoidBottomDock,
        {
            ...options,
            nodeLeft: options?.nodeLeft ?? nodeLeft,
            nodeRight: options?.nodeRight ?? nodeRight,
        },
    );
}
