import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import { canvasConnectionCurve, hitTestCanvasConnection } from "@/components/canvas/canvas-connections";
import { calculateCanvasPreviewTransform, shouldRebaseCanvasRaster } from "@/lib/canvas/canvas-leafer-viewport";
import { canvasNodeDragGeometry, subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview, type CanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasDisplayConnection, ViewportTransform } from "@/types/canvas";

type CanvasConnections2DLayerProps = {
    containerRef: RefObject<HTMLDivElement | null>;
    viewport: ViewportTransform;
    theme: CanvasTheme;
    connections: CanvasDisplayConnection[];
    spotlightConnections?: boolean;
    scriptScrollTopById: Record<string, number>;
    interactive?: boolean;
    onHoverConnectionChange?: (connectionId: string | null) => void;
    onSelectConnection?: (connectionId: string) => void;
    onContextMenuConnection?: (event: { clientX: number; clientY: number }, connectionId: string) => void;
};

const EDGE_INTERACTION_IGNORE_SELECTOR = "[data-canvas-no-zoom],[data-connection-create-menu],[data-slot='modal'],[data-slot='popover'],[data-slot='popconfirm'],[data-slot='dropdown'],[data-slot='dropdown-submenu'],[data-slot='select-dropdown']";
/** Strictly inside ConnectionPath's 8px SVG hit half-width (strokeWidth=16) so hover promotion never oscillates. */
const EDGE_HIT_TOLERANCE_PX = 7.5;
/** Pre-rendered margin around the viewport so short pans shift via pure GPU transform without re-rasterizing 2D paths. */
const CANVAS_2D_EDGE_OVERSCAN_PX = 256;

function canvasPixelRatio() {
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
}

function isCanvasEdgeHitTarget(target: EventTarget | null) {
    if (!(target instanceof Element)) return false;
    if (target.closest(EDGE_INTERACTION_IGNORE_SELECTOR)) return false;
    if (target.closest("[data-connection-id]")) return false;
    // Match pre-existing SVG layer z-order (behind both nodes and frames).
    return !target.closest("[data-node-id]");
}

function setsIntersect(a: ReadonlySet<string>, b: ReadonlySet<string>) {
    if (a.size === 0 || b.size === 0) return false;
    const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
    for (const id of smaller) {
        if (larger.has(id)) return true;
    }
    return false;
}

/**
 * Screen-space Canvas 2D renderer for idle/regular canvas connections.
 * Active, selected, hovered, and agent-spotlighted connections remain in the
 * SVG overlay for animated flow/comet effects and native pointer semantics.
 *
 * Uses a 256px overscan backing store so pan and gentle zoom frames shift via
 * a single GPU transform with zero per-frame 2D path re-rasterization.
 */
export function CanvasConnections2DLayer(props: CanvasConnections2DLayerProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const propsRef = useRef(props);
    propsRef.current = props;
    const viewportRef = useRef(props.viewport);
    const rasterViewportRef = useRef(props.viewport);
    const dragRef = useRef<CanvasNodeDragPreview | null>(null);
    const dragAffected2DRef = useRef(false);
    const sizeRef = useRef({ width: 0, height: 0, dpr: 1, left: 0, top: 0 });
    const hoveredIdRef = useRef<string | null>(null);
    const hasPaintedRef = useRef(false);
    const resolveContainer = useCallback(
        () => props.containerRef.current || canvasRef.current?.closest<HTMLDivElement>("[data-canvas-viewport]") || null,
        [props.containerRef],
    );

    const connectionNodeIds = useMemo(() => {
        const ids = new Set<string>();
        for (const item of props.connections) {
            ids.add(item.from.id);
            ids.add(item.to.id);
        }
        return ids;
    }, [props.connections]);
    const connectionNodeIdsRef = useRef(connectionNodeIds);
    connectionNodeIdsRef.current = connectionNodeIds;

    const resetCanvasTransform = useCallback(() => {
        const canvas = canvasRef.current;
        if (canvas && canvas.style.transform) canvas.style.transform = "";
    }, []);

    const draw = useCallback((targetViewport?: ViewportTransform) => {
        const canvas = canvasRef.current;
        const { width, height, dpr } = sizeRef.current;
        if (!canvas || !width || !height) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const viewport = targetViewport ?? viewportRef.current;
        rasterViewportRef.current = viewport;
        resetCanvasTransform();

        const { connections, spotlightConnections, scriptScrollTopById, theme } = propsRef.current;
        if (connections.length === 0) {
            if (hasPaintedRef.current) {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                hasPaintedRef.current = false;
            }
            return;
        }

        const scale = Math.max(viewport.k, 0.05);
        const invScale = 1 / scale;
        const overscan = CANVAS_2D_EDGE_OVERSCAN_PX;
        const viewLeft = (-viewport.x - overscan) / scale - 16 * invScale;
        const viewTop = (-viewport.y - overscan) / scale - 16 * invScale;
        const viewRight = (width - viewport.x + overscan) / scale + 16 * invScale;
        const viewBottom = (height - viewport.y + overscan) / scale + 16 * invScale;
        const drag = dragRef.current;

        const normalCurves: ReturnType<typeof canvasConnectionCurve>[] = [];
        const denseCurves: ReturnType<typeof canvasConnectionCurve>[] = [];
        for (const item of connections) {
            const movedFrom = drag ? canvasNodeDragGeometry(item.from, drag) : item.from;
            const movedTo = drag ? canvasNodeDragGeometry(item.to, drag) : item.to;
            const curve = canvasConnectionCurve(
                item.connection,
                movedFrom,
                movedTo,
                scriptScrollTopById[item.from.id] || 0,
                scriptScrollTopById[item.to.id] || 0,
            );
            const minX = Math.min(curve.startX, curve.cp1X, curve.cp2X, curve.endX);
            const maxX = Math.max(curve.startX, curve.cp1X, curve.cp2X, curve.endX);
            if (maxX < viewLeft || minX > viewRight) continue;
            const minY = Math.min(curve.startY, curve.cp1Y, curve.cp2Y, curve.endY);
            const maxY = Math.max(curve.startY, curve.cp1Y, curve.cp2Y, curve.endY);
            if (maxY < viewTop || minY > viewBottom) continue;

            if (item.connection.id.startsWith("libtv-dense-")) denseCurves.push(curve);
            else normalCurves.push(curve);
        }

        if (normalCurves.length === 0 && denseCurves.length === 0) {
            if (hasPaintedRef.current) {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                hasPaintedRef.current = false;
            }
            return;
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        hasPaintedRef.current = true;

        ctx.save();
        ctx.setTransform(scale * dpr, 0, 0, scale * dpr, (viewport.x + overscan) * dpr, (viewport.y + overscan) * dpr);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        if (normalCurves.length > 0) {
            const path = new Path2D();
            for (const c of normalCurves) {
                path.moveTo(c.startX, c.startY);
                path.bezierCurveTo(c.cp1X, c.cp1Y, c.cp2X, c.cp2Y, c.endX, c.endY);
            }
            ctx.strokeStyle = theme.node.muted;
            ctx.globalAlpha = 0.1;
            ctx.lineWidth = 2.5 * invScale;
            ctx.stroke(path);

            const mainColor = spotlightConnections ? theme.accent.primary : theme.node.muted;
            ctx.strokeStyle = mainColor;
            ctx.globalAlpha = spotlightConnections ? 0.52 : 0.62;
            ctx.lineWidth = (spotlightConnections ? 1.8 : 1.5) * invScale;
            ctx.stroke(path);

            const dotRadius = (spotlightConnections ? 2.5 : 2) * invScale;
            const dots = new Path2D();
            for (const c of normalCurves) {
                dots.moveTo(c.startX + dotRadius, c.startY);
                dots.arc(c.startX, c.startY, dotRadius, 0, Math.PI * 2);
                dots.moveTo(c.endX + dotRadius, c.endY);
                dots.arc(c.endX, c.endY, dotRadius, 0, Math.PI * 2);
            }
            ctx.fillStyle = mainColor;
            ctx.globalAlpha = 0.56;
            ctx.fill(dots);
        }

        if (denseCurves.length > 0) {
            const path = new Path2D();
            for (const c of denseCurves) {
                path.moveTo(c.startX, c.startY);
                path.bezierCurveTo(c.cp1X, c.cp1Y, c.cp2X, c.cp2Y, c.endX, c.endY);
            }
            ctx.setLineDash([2 * invScale, 12 * invScale]);
            ctx.strokeStyle = theme.node.muted;
            ctx.lineWidth = 0.75 * invScale;
            ctx.globalAlpha = 0.12;
            ctx.stroke(path);
            ctx.globalAlpha = 0.16;
            ctx.stroke(path);
            ctx.setLineDash([]);

            const dotRadius = 0.35 * invScale;
            const dots = new Path2D();
            for (const c of denseCurves) {
                dots.moveTo(c.startX + dotRadius, c.startY);
                dots.arc(c.startX, c.startY, dotRadius, 0, Math.PI * 2);
                dots.moveTo(c.endX + dotRadius, c.endY);
                dots.arc(c.endX, c.endY, dotRadius, 0, Math.PI * 2);
            }
            ctx.fillStyle = theme.node.muted;
            ctx.globalAlpha = 0.12;
            ctx.fill(dots);
        }

        ctx.restore();
    }, [resetCanvasTransform]);

    useLayoutEffect(() => {
        viewportRef.current = props.viewport;
    }, [props.viewport]);

    useLayoutEffect(() => {
        const container = resolveContainer();
        const canvas = canvasRef.current;
        if (!container || !canvas) return;
        const overscan = CANVAS_2D_EDGE_OVERSCAN_PX;
        const resize = () => {
            const rect = container.getBoundingClientRect();
            const dpr = canvasPixelRatio();
            const width = Math.max(1, Math.round(rect.width));
            const height = Math.max(1, Math.round(rect.height));
            sizeRef.current = { width, height, dpr, left: rect.left, top: rect.top };
            const cssWidth = width + overscan * 2;
            const cssHeight = height + overscan * 2;
            canvas.style.width = `${cssWidth}px`;
            canvas.style.height = `${cssHeight}px`;
            const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
            const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
            if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
            if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
            draw();
        };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(container);
        window.addEventListener("resize", resize);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", resize);
        };
    }, [draw, resolveContainer]);

    useLayoutEffect(() => {
        // Draw at the live viewportRef (not committed props.viewport) so mid-pan
        // virtualization connection updates never snap 2D wires back to stale camera.
        draw();
    }, [draw, props.connections, props.scriptScrollTopById, props.spotlightConnections, props.theme, props.viewport]);

    useLayoutEffect(() => {
        const container = resolveContainer();
        if (!container) return;
        const overscan = CANVAS_2D_EDGE_OVERSCAN_PX;
        const stopViewport = subscribeCanvasGraphicsViewportPreview(container, (next) => {
            viewportRef.current = next;
            const canvas = canvasRef.current;
            if (!canvas || propsRef.current.connections.length === 0) return;
            const { width, height } = sizeRef.current;
            const raster = rasterViewportRef.current;
            const preview = calculateCanvasPreviewTransform(next, raster);
            const tx = preview.x + overscan * (1 - preview.ratio);
            const ty = preview.y + overscan * (1 - preview.ratio);
            const canvasCssWidth = width + overscan * 2;
            const canvasCssHeight = height + overscan * 2;
            const coversViewport =
                !shouldRebaseCanvasRaster(next, raster) &&
                -overscan + tx <= 0 &&
                -overscan + ty <= 0 &&
                -overscan + tx + canvasCssWidth * preview.ratio >= width &&
                -overscan + ty + canvasCssHeight * preview.ratio >= height;
            if (coversViewport && hasPaintedRef.current) {
                canvas.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${preview.ratio})`;
                return;
            }
            draw(next);
        });
        const stopDrag = subscribeCanvasNodeDragPreview(container, (preview) => {
            dragRef.current = preview;
            const affects2D = Boolean(preview && setsIntersect(preview.nodeIds, connectionNodeIdsRef.current));
            if (!affects2D && !dragAffected2DRef.current) return;
            dragAffected2DRef.current = affects2D;
            draw();
        });
        return () => {
            stopViewport();
            stopDrag();
        };
    }, [draw, resolveContainer]);

    useEffect(() => {
        const container = resolveContainer();
        if (!container || props.interactive === false) return;

        const updateHover = (nextId: string | null) => {
            if (hoveredIdRef.current === nextId) return;
            hoveredIdRef.current = nextId;
            propsRef.current.onHoverConnectionChange?.(nextId);
        };

        const hitAt = (event: MouseEvent) => {
            const { connections, scriptScrollTopById } = propsRef.current;
            if (connections.length === 0 || !isCanvasEdgeHitTarget(event.target)) return null;
            const viewport = viewportRef.current;
            const { left, top } = sizeRef.current;
            const scale = Math.max(viewport.k, 0.05);
            const worldX = (event.clientX - left - viewport.x) / scale;
            const worldY = (event.clientY - top - viewport.y) / scale;
            return hitTestCanvasConnection(worldX, worldY, connections, EDGE_HIT_TOLERANCE_PX / scale, scriptScrollTopById, dragRef.current);
        };

        let pendingMove: PointerEvent | null = null;
        let moveFrame: number | null = null;
        const handlePointerMove = (event: PointerEvent) => {
            pendingMove = event;
            if (moveFrame !== null) return;
            moveFrame = requestAnimationFrame(() => {
                moveFrame = null;
                const move = pendingMove;
                pendingMove = null;
                if (!move || move.buttons !== 0) return;
                if (
                    container.dataset.canvasViewportInteracting === "true" ||
                    container.dataset.canvasNodeDragging === "true" ||
                    container.dataset.canvasSpacePressed === "true"
                ) return;
                const target = move.target instanceof Element ? move.target : null;
                // Keep a hover-promoted SVG edge mounted while the cursor remains on it;
                // ignore already-selected/related SVG edges so CSS :hover handles them with 0 React work.
                const svgHitId = target?.closest<Element>("[data-connection-id]")?.getAttribute("data-connection-id");
                if (svgHitId) {
                    if (hoveredIdRef.current !== svgHitId) updateHover(null);
                    return;
                }
                updateHover(hitAt(move)?.connection.id ?? null);
            });
        };

        const handlePointerLeave = () => updateHover(null);

        const handlePointerDown = (event: PointerEvent) => {
            if (event.pointerType === "touch" || event.button !== 0 || container.dataset.canvasSpacePressed === "true") return;
            const hit = hitAt(event);
            if (!hit) return;
            event.stopPropagation();
            updateHover(hit.connection.id);
            propsRef.current.onSelectConnection?.(hit.connection.id);
        };

        const handleContextMenu = (event: MouseEvent) => {
            const hit = hitAt(event);
            if (!hit) return;
            event.preventDefault();
            event.stopPropagation();
            updateHover(hit.connection.id);
            propsRef.current.onContextMenuConnection?.(event, hit.connection.id);
        };

        container.addEventListener("pointermove", handlePointerMove, { passive: true });
        container.addEventListener("pointerleave", handlePointerLeave);
        container.addEventListener("pointerdown", handlePointerDown, { capture: true });
        container.addEventListener("contextmenu", handleContextMenu, { capture: true });
        return () => {
            container.removeEventListener("pointermove", handlePointerMove);
            container.removeEventListener("pointerleave", handlePointerLeave);
            container.removeEventListener("pointerdown", handlePointerDown, { capture: true });
            container.removeEventListener("contextmenu", handleContextMenu, { capture: true });
            if (moveFrame !== null) cancelAnimationFrame(moveFrame);
            updateHover(null);
        };
    }, [props.interactive, resolveContainer]);

    return (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
            <canvas
                ref={canvasRef}
                data-canvas-connections-2d-layer
                className="pointer-events-none absolute block will-change-transform"
                style={{ left: -CANVAS_2D_EDGE_OVERSCAN_PX, top: -CANVAS_2D_EDGE_OVERSCAN_PX, transformOrigin: "0 0" }}
            />
        </div>
    );
}
