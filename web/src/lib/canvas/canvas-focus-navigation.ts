import { CANVAS_COMPACT_DOCK_CLEARANCE, CANVAS_MAIN_DOCK_CLEARANCE, type CanvasViewportSize } from "@/lib/canvas/canvas-viewport";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";

export type CanvasReturnAnchor = {
    viewport: ViewportTransform;
    nodeId: string | null;
    nodeTitle: string | null;
    dialogNodeId: string | null;
    toolbarNodeId: string | null;
    targetNodeId: string;
};

export const MAX_CANVAS_RETURN_STACK = 5;

function cloneViewport(viewport: ViewportTransform): ViewportTransform {
    return { x: viewport.x, y: viewport.y, k: viewport.k };
}

export function pushCanvasReturnAnchor(stack: CanvasReturnAnchor[], anchor: CanvasReturnAnchor): CanvasReturnAnchor[] {
    if (anchor.nodeId && anchor.nodeId === anchor.targetNodeId) return stack;
    const normalized: CanvasReturnAnchor = {
        ...anchor,
        viewport: cloneViewport(anchor.viewport),
        nodeTitle: anchor.nodeTitle?.trim() || null,
    };
    const top = stack[stack.length - 1];
    if (top && top.nodeId === normalized.nodeId && top.targetNodeId === normalized.targetNodeId) {
        return [...stack.slice(0, -1), normalized];
    }
    return [...stack, normalized].slice(-MAX_CANVAS_RETURN_STACK);
}

export function popCanvasReturnAnchor(stack: CanvasReturnAnchor[]): { anchor: CanvasReturnAnchor | null; nextStack: CanvasReturnAnchor[] } {
    if (!stack.length) return { anchor: null, nextStack: stack };
    return {
        anchor: stack[stack.length - 1] ?? null,
        nextStack: stack.slice(0, -1),
    };
}

export function pruneRemovedNodesFromReturnStack(stack: CanvasReturnAnchor[], removedIds: Set<string>): CanvasReturnAnchor[] {
    if (!stack.length || !removedIds.size) return stack;
    let changed = false;
    const next = stack.map((anchor) => {
        const nodeRemoved = Boolean(anchor.nodeId && removedIds.has(anchor.nodeId));
        const dialogRemoved = Boolean(anchor.dialogNodeId && removedIds.has(anchor.dialogNodeId));
        const toolbarRemoved = Boolean(anchor.toolbarNodeId && removedIds.has(anchor.toolbarNodeId));
        if (!nodeRemoved && !dialogRemoved && !toolbarRemoved) return anchor;
        changed = true;
        return {
            ...anchor,
            nodeId: nodeRemoved ? null : anchor.nodeId,
            nodeTitle: nodeRemoved ? null : anchor.nodeTitle,
            dialogNodeId: dialogRemoved ? null : anchor.dialogNodeId,
            toolbarNodeId: toolbarRemoved ? null : anchor.toolbarNodeId,
        };
    });
    return changed ? next : stack;
}

export function formatCanvasReturnAnchorLabel(anchor: CanvasReturnAnchor): string {
    return anchor.nodeTitle ? `返回「${anchor.nodeTitle}」` : "返回上一位置";
}

export function computeFocusedNodeViewport(
    node: Pick<CanvasNodeData, "position" | "width" | "height">,
    viewportSize: CanvasViewportSize,
    currentScale: number,
    options?: { openPromptPanel?: boolean },
): ViewportTransform {
    const scale = Math.min(1.18, Math.max(currentScale, 0.72));
    const centerX = viewportSize.width / 2;
    let centerY = viewportSize.height / 2;

    if (options?.openPromptPanel) {
        const topSafe = 96;
        const minNodeTop = 156;
        const bottomReserve = viewportSize.width <= 920 ? CANVAS_COMPACT_DOCK_CLEARANCE : CANVAS_MAIN_DOCK_CLEARANCE;
        const promptPanelAllowance = 220;
        const nodeScreenHeight = node.height * scale;
        const desiredShiftUp = Math.round((promptPanelAllowance + bottomReserve - topSafe) / 2);
        const maxShiftUp = Math.min(120, Math.max(0, viewportSize.height / 2 - (minNodeTop + nodeScreenHeight / 2)));
        centerY -= Math.max(0, Math.min(desiredShiftUp, maxShiftUp));
    }

    return {
        x: centerX - (node.position.x + node.width / 2) * scale,
        y: centerY - (node.position.y + node.height / 2) * scale,
        k: scale,
    };
}
