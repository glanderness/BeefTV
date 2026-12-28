import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { getCanvasNodesBounds, viewportForBounds, type CanvasViewportSize } from "@/lib/canvas/canvas-viewport";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";

function visibleBoundsRatio(
    bounds: { left: number; top: number; right: number; bottom: number },
    viewport: ViewportTransform,
    size: CanvasViewportSize,
): number {
    const sx1 = bounds.left * viewport.k + viewport.x;
    const sy1 = bounds.top * viewport.k + viewport.y;
    const sx2 = bounds.right * viewport.k + viewport.x;
    const sy2 = bounds.bottom * viewport.k + viewport.y;
    const area = Math.max(1, (sx2 - sx1) * (sy2 - sy1));
    const ix1 = Math.max(0, sx1);
    const iy1 = Math.max(0, sy1);
    const ix2 = Math.min(size.width, sx2);
    const iy2 = Math.min(size.height, sy2);
    if (ix2 <= ix1 || iy2 <= iy1) return 0;
    return ((ix2 - ix1) * (iy2 - iy1)) / area;
}

export function resolveInitialCanvasViewport(
    current: ViewportTransform,
    nodes: readonly CanvasNodeData[],
    size: CanvasViewportSize,
): ViewportTransform | null {
    if (size.width <= 0 || size.height <= 0) return null;
    const isDefaultOrigin = current.x === 0 && current.y === 0 && current.k === 1;
    if (!nodes.length) {
        return isDefaultOrigin ? { x: size.width / 2, y: size.height / 2, k: 1 } : null;
    }
    const bounds = getCanvasNodesBounds(nodes as CanvasNodeData[]);
    if (!bounds) return null;
    if (isDefaultOrigin || visibleBoundsRatio(bounds, current, size) < 0.25) {
        return viewportForBounds(bounds, size, { padding: 80, maxScale: 1 });
    }
    return null;
}

export function useCanvasViewportState(
    projectId: string,
    projectLoaded: boolean,
    getNodes?: () => readonly CanvasNodeData[],
) {
    const containerRef = useRef<HTMLDivElement>(null);
    const containerRectRef = useRef<DOMRect | null>(null);
    const getNodesRef = useRef(getNodes);
    getNodesRef.current = getNodes;
    const didInitialCenter = useRef(false);
    const [viewport, setCommittedViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const viewportRef = useRef(viewport);
    const [virtualizationViewport, setVirtualizationViewport] = useState<ViewportTransform | null>(null);
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const setViewport = useCallback<Dispatch<SetStateAction<ViewportTransform>>>((next) => {
        setVirtualizationViewport(null);
        setCommittedViewport(next);
    }, []);
    useLayoutEffect(() => { viewportRef.current = viewport; }, [viewport]);
    useEffect(() => { didInitialCenter.current = false; }, [projectId]);
    useEffect(() => {
        if (!projectLoaded || !containerRef.current) return;
        const element = containerRef.current;
        const updateSize = () => {
            const rect = element.getBoundingClientRect();
            containerRectRef.current = rect;
            const nextSize = { width: rect.width, height: rect.height };
            setSize(current => current.width === nextSize.width && current.height === nextSize.height ? current : nextSize);
            if (didInitialCenter.current || nextSize.width <= 0 || nextSize.height <= 0) return;
            didInitialCenter.current = true;
            const target = resolveInitialCanvasViewport(
                viewportRef.current,
                getNodesRef.current?.() ?? [],
                nextSize,
            );
            if (target) {
                viewportRef.current = target;
                setViewport(target);
            }
        };
        updateSize();
        const observer = new ResizeObserver(updateSize);
        observer.observe(element);
        window.addEventListener("resize", updateSize);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", updateSize);
            containerRectRef.current = null;
        };
    }, [projectLoaded, setViewport]);
    return { containerRef, containerRectRef, viewport, viewportRef, setViewport, virtualizationViewport, setVirtualizationViewport, size };
}

export function useCanvasDockedViewport(width: number, viewport: Pick<ReturnType<typeof useCanvasViewportState>, "viewportRef" | "setViewport">) {
    const previousWidth = useRef(width);
    const { viewportRef, setViewport } = viewport;
    useEffect(() => {
        const delta = width - previousWidth.current;
        previousWidth.current = width;
        if (!delta) return;
        const next = { ...viewportRef.current, x: viewportRef.current.x - delta / 2 };
        viewportRef.current = next;
        setViewport(next);
    }, [width, viewportRef, setViewport]);
}
