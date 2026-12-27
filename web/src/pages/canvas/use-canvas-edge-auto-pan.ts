import { useCallback, useEffect, useRef, type RefObject } from "react";

import type { Position } from "@/types/canvas";

export const CANVAS_EDGE_AUTO_PAN_ZONE_PX = 48;
const MIN_PAN_SPEED_PX = 2;
const MAX_PAN_SPEED_PX = 18;

function edgePanAxis(position: number, start: number, end: number, edgeZone: number): number {
    if (end <= start) return 0;
    const zone = Math.min(edgeZone, (end - start) / 4);
    if (zone <= 0) return 0;
    if (position < start + zone) {
        const ratio = Math.min(1.5, (start + zone - position) / zone);
        return -Math.max(MIN_PAN_SPEED_PX, Math.min(MAX_PAN_SPEED_PX, Math.round(ratio * MAX_PAN_SPEED_PX * 0.75)));
    }
    if (position > end - zone) {
        const ratio = Math.min(1.5, (position - (end - zone)) / zone);
        return Math.max(MIN_PAN_SPEED_PX, Math.min(MAX_PAN_SPEED_PX, Math.round(ratio * MAX_PAN_SPEED_PX * 0.75)));
    }
    return 0;
}

/**
 * Returns the camera travel delta (in screen pixels) when a dragging pointer
 * rests inside or past the edge margin of the canvas viewport.
 * Positive dx pans the view right (viewport.x decreases).
 */
export function computeCanvasEdgePanDelta(
    clientX: number,
    clientY: number,
    rect: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
    edgeZone = CANVAS_EDGE_AUTO_PAN_ZONE_PX,
): Position {
    return {
        x: edgePanAxis(clientX, rect.left, rect.right, edgeZone),
        y: edgePanAxis(clientY, rect.top, rect.bottom, edgeZone),
    };
}

type UseCanvasEdgeAutoPanOptions = {
    containerRef: RefObject<HTMLDivElement | null>;
    panViewportBy?: (dx: number, dy: number) => void;
    commitLiveViewport?: () => void;
    canAutoPanAt?: (clientX: number, clientY: number) => boolean;
    edgeZonePx?: number;
};

/**
 * 拖节点、框选与拖连线共用的边缘连续自动平移（requestAnimationFrame 驱动）：
 * 指针停留在画布边缘或越出边缘时，即使不再触发 pointermove，仍逐帧平滑平移视口
 * 并回调更新拖拽几何；手势结束时统一提交一次视口。
 */
export function useCanvasEdgeAutoPan({
    containerRef,
    panViewportBy,
    commitLiveViewport,
    canAutoPanAt,
    edgeZonePx = CANVAS_EDGE_AUTO_PAN_ZONE_PX,
}: UseCanvasEdgeAutoPanOptions) {
    const frameRef = useRef<number | null>(null);
    const activePointRef = useRef<Position | null>(null);
    const onStepRef = useRef<((clientX: number, clientY: number) => void) | null>(null);
    const didPanRef = useRef(false);
    const panByRef = useRef(panViewportBy);
    const commitRef = useRef(commitLiveViewport);
    const canPanAtRef = useRef(canAutoPanAt);
    panByRef.current = panViewportBy;
    commitRef.current = commitLiveViewport;
    canPanAtRef.current = canAutoPanAt;

    const stopEdgeAutoPan = useCallback((options?: { commit?: boolean }) => {
        if (frameRef.current !== null) {
            cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
        }
        activePointRef.current = null;
        onStepRef.current = null;
        if (didPanRef.current) {
            didPanRef.current = false;
            if (options?.commit !== false) commitRef.current?.();
        }
    }, []);

    const getDeltaAt = useCallback(
        (clientX: number, clientY: number): Position => {
            const container = containerRef.current;
            if (!container || !panByRef.current) return { x: 0, y: 0 };
            if (canPanAtRef.current && !canPanAtRef.current(clientX, clientY)) return { x: 0, y: 0 };
            return computeCanvasEdgePanDelta(clientX, clientY, container.getBoundingClientRect(), edgeZonePx);
        },
        [containerRef, edgeZonePx],
    );

    const updateEdgeAutoPan = useCallback(
        (clientX: number, clientY: number, onStep: (x: number, y: number) => void, allowPan = true) => {
            activePointRef.current = { x: clientX, y: clientY };
            onStepRef.current = onStep;
            if (!allowPan || !panByRef.current) {
                if (frameRef.current !== null) {
                    cancelAnimationFrame(frameRef.current);
                    frameRef.current = null;
                }
                return;
            }
            const delta = getDeltaAt(clientX, clientY);
            if (delta.x === 0 && delta.y === 0) {
                if (frameRef.current !== null) {
                    cancelAnimationFrame(frameRef.current);
                    frameRef.current = null;
                }
                return;
            }
            if (frameRef.current !== null) return;
            const tick = () => {
                frameRef.current = null;
                const point = activePointRef.current;
                const cb = onStepRef.current;
                const panBy = panByRef.current;
                if (!point || !cb || !panBy) return;
                const step = getDeltaAt(point.x, point.y);
                if (step.x === 0 && step.y === 0) return;
                didPanRef.current = true;
                panBy(step.x, step.y);
                cb(point.x, point.y);
                frameRef.current = requestAnimationFrame(tick);
            };
            frameRef.current = requestAnimationFrame(tick);
        },
        [getDeltaAt],
    );

    useEffect(() => () => stopEdgeAutoPan({ commit: false }), [stopEdgeAutoPan]);

    return { updateEdgeAutoPan, stopEdgeAutoPan };
}
