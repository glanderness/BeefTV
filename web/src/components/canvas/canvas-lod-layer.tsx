import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import { isFrameNode } from "@/lib/canvas/canvas-frame";
import {
    CANVAS_LOD_OVERSCAN_PX,
    CANVAS_LOD_WEBGL_MAX_SCREEN_PX,
    CANVAS_LOD_WEBGL_MIN_NODES,
    canvasLodContainRect,
    canvasLodHitTest,
    canvasLodTypicalNodeExtent,
    resolveCanvasLodPreviewTransform,
    type CanvasLodDragOffset,
} from "@/lib/canvas/canvas-lod";
import { acquireHardwareWebGL2, CanvasLodWebGLRenderer } from "@/lib/canvas/canvas-lod-webgl";
import {
    canvasLodThumbnailKey,
    clearCanvasLodThumbnails,
    getCanvasLodThumbnail,
    isEntityCardLodThumbnailNode,
    setCanvasLodRedrawListener,
    type CanvasLodThumbnailMaxSide,
} from "@/lib/canvas/canvas-lod-thumbnails";
import { subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import { sortCanvasNodesByStackOrder, type CanvasNodeStackOrder } from "@/lib/canvas/canvas-node-stack-order";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { canvasNodeSupportsTransparency } from "@/lib/media-transparency";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";

type CanvasLodLayerProps = {
    containerRef: RefObject<HTMLDivElement | null>;
    active: boolean;
    interactive?: boolean;
    viewport: ViewportTransform;
    /** Every displayed regular node; interactive ones are also mounted as DOM cards on top. */
    nodes: CanvasNodeData[];
    nodeStackOrder: CanvasNodeStackOrder;
    selectedNodeIds: ReadonlySet<string>;
    pinnedNodeIds?: ReadonlySet<string>;
    thumbnailMaxSide?: CanvasLodThumbnailMaxSide;
    theme: CanvasTheme;
    onNodePointerDown: (event: PointerEvent, nodeId: string) => void;
    onNodeContextMenu: (event: MouseEvent, nodeId: string) => void;
    onNodeDoubleClick: (node: CanvasNodeData) => void;
    onHoverNodeChange: (nodeId: string | null) => void;
};

// Mirrors InfiniteCanvas: floating UI and explicit no-zoom controls keep their events.
const POINTER_IGNORE_SELECTOR = "[data-canvas-no-zoom],[data-canvas-frame-header],[data-canvas-folder-toolbar],[data-connection-create-menu],[data-connection-id],[data-slot='modal'],[data-slot='popover'],[data-slot='popconfirm'],[data-slot='dropdown'],[data-slot='dropdown-submenu'],[data-slot='select-dropdown']";
const NODE_RADIUS = 12;
const LOD_BACKING_RELEASE_MS = 30_000;

// Paths use the same 24-unit icon grid as the regular node cards.
const DOCUMENT_MARK = "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6";
const NODE_MARKS = new Map<string, string>([
    [CanvasNodeType.Image, "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M10 8.5a1.5 1.5 0 1 0-3 0 1.5 1.5 0 1 0 3 0 M3 17l5-4 3 3 5-5 5 5"],
    [CanvasNodeType.Video, "M6 3l15 9-15 9z"],
    [CanvasNodeType.Audio, "M11 17V4l8 3v3l-8-3 M11 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
    [CanvasNodeType.Text, DOCUMENT_MARK],
    [CanvasNodeType.Markdown, DOCUMENT_MARK],
    [CanvasNodeType.Script, "M4 10h16v10H4z M4 10L3 6l15-4 1 4-15 4 M7 5l2 3 M13 3.5l2 3"],
]);
const DEFAULT_NODE_MARK = "M12 3l9 9-9 9-9-9z";
const nodeMarkPaths = new Map<string, Path2D>();
const alphaCheckerPatternCache = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasPattern | null>>();

function getLodAlphaCheckerPattern(context: CanvasRenderingContext2D, colorA: string, colorB: string): CanvasPattern | null {
    if (typeof document === "undefined" || typeof context.createPattern !== "function") return null;
    const key = `${colorA}|${colorB}`;
    let byKey = alphaCheckerPatternCache.get(context);
    if (!byKey) {
        byKey = new Map();
        alphaCheckerPatternCache.set(context, byKey);
    }
    if (byKey.has(key)) return byKey.get(key) ?? null;
    const tile = document.createElement("canvas");
    tile.width = 16;
    tile.height = 16;
    const tileCtx = tile.getContext("2d");
    if (!tileCtx) {
        byKey.set(key, null);
        return null;
    }
    tileCtx.fillStyle = colorA;
    tileCtx.fillRect(0, 0, 16, 16);
    tileCtx.fillStyle = colorB;
    tileCtx.fillRect(0, 0, 8, 8);
    tileCtx.fillRect(8, 8, 8, 8);
    const pattern = context.createPattern(tile, "repeat");
    byKey.set(key, pattern);
    return pattern;
}

function lodPixelRatio() {
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
}

/**
 * Overview renderer: one screen-space canvas below the DOM world layer. It
 * is redrawn in the same animation frame as the world transform, so it never
 * lags the DOM cards that remain mounted for interaction.
 */
export function CanvasLodLayer(props: CanvasLodLayerProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const glCanvasRef = useRef<HTMLCanvasElement>(null);
    const glRendererRef = useRef<CanvasLodWebGLRenderer | null>(null);
    const glUnavailableRef = useRef(false);
    const glActiveRef = useRef(false);
    const dragAffectedCanvasRef = useRef(false);
    const propsRef = useRef(props);
    propsRef.current = props;
    const viewportRef = useRef(props.viewport);
    const rasterViewportRef = useRef(props.viewport);
    const dragRef = useRef<CanvasLodDragOffset>(null);
    const sizeRef = useRef({ width: 0, height: 0, dpr: 1, left: 0, top: 0 });
    const frameRef = useRef<number | null>(null);
    const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hoverRef = useRef<string | null>(null);
    // Child layout effects run before the viewport's own ref is attached.
    const resolveContainer = useCallback(() => props.containerRef.current || canvasRef.current?.closest<HTMLDivElement>("[data-canvas-viewport]") || null, [props.containerRef]);

    const resetCanvasTransform = useCallback(() => {
        const canvas = canvasRef.current;
        if (canvas && canvas.style.transform) canvas.style.transform = "";
    }, []);

    const ensureCanvasBackingSize = useCallback((canvas: HTMLCanvasElement) => {
        const { width, height, dpr } = sizeRef.current;
        const cssWidth = width > 0 ? width + CANVAS_LOD_OVERSCAN_PX * 2 : 0;
        const cssHeight = height > 0 ? height + CANVAS_LOD_OVERSCAN_PX * 2 : 0;
        const pixelWidth = cssWidth > 0 ? Math.max(1, Math.round(cssWidth * dpr)) : 0;
        const pixelHeight = cssHeight > 0 ? Math.max(1, Math.round(cssHeight * dpr)) : 0;
        if (cssWidth > 0 && cssHeight > 0) {
            const widthStyle = `${cssWidth}px`;
            const heightStyle = `${cssHeight}px`;
            if (canvas.style.width !== widthStyle) canvas.style.width = widthStyle;
            if (canvas.style.height !== heightStyle) canvas.style.height = heightStyle;
        }
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    }, []);

    const { orderedNodes, orderedNodeIds, typicalExtent } = useMemo(() => {
        const frames = props.nodes.filter(isFrameNode);
        const regular = props.nodes.filter((node) => !isFrameNode(node));
        const sorted = sortCanvasNodesByStackOrder(regular, props.nodeStackOrder);
        const ordered = !props.selectedNodeIds.size
            ? [...frames, ...sorted]
            : [...frames, ...sorted.filter((node) => !props.selectedNodeIds.has(node.id)), ...sorted.filter((node) => props.selectedNodeIds.has(node.id))];
        const ids = new Set(ordered.map((node) => node.id));
        return { orderedNodes: ordered, orderedNodeIds: ids, typicalExtent: canvasLodTypicalNodeExtent(regular) };
    }, [props.nodeStackOrder, props.nodes, props.selectedNodeIds]);
    const orderedRef = useRef(orderedNodes);
    orderedRef.current = orderedNodes;
    const orderedIdsRef = useRef(orderedNodeIds);
    orderedIdsRef.current = orderedNodeIds;
    const typicalExtentRef = useRef(typicalExtent);
    typicalExtentRef.current = typicalExtent;

    const shouldUseWebGL2 = useCallback((viewport: ViewportTransform) => {
        if (glUnavailableRef.current || !propsRef.current.active) return false;
        const extent = typicalExtentRef.current;
        return extent > 0
            && orderedRef.current.length >= CANVAS_LOD_WEBGL_MIN_NODES
            && viewport.k * extent < CANVAS_LOD_WEBGL_MAX_SCREEN_PX;
    }, []);

    const draw = useCallback(() => {
        const { active, theme, selectedNodeIds, thumbnailMaxSide = 256 } = propsRef.current;
        const { width, height, dpr } = sizeRef.current;
        if (!active || !width || !height) return;
        const canvas = canvasRef.current;
        const glCanvas = glCanvasRef.current;
        const viewport = viewportRef.current;

        if (glCanvas && shouldUseWebGL2(viewport)) {
            if (!glRendererRef.current) {
                const gl = acquireHardwareWebGL2(glCanvas);
                if (gl) {
                    try {
                        glRendererRef.current = new CanvasLodWebGLRenderer(gl);
                    } catch {
                        glUnavailableRef.current = true;
                    }
                } else {
                    glUnavailableRef.current = true;
                }
            }
            if (glRendererRef.current) {
                const ok = glRendererRef.current.draw({
                    nodes: orderedRef.current,
                    viewport,
                    width,
                    height,
                    dpr,
                    theme,
                    selectedNodeIds,
                    pinnedNodeIds: propsRef.current.pinnedNodeIds,
                    drag: dragRef.current,
                });
                if (ok) {
                    glActiveRef.current = true;
                    glCanvas.style.visibility = "visible";
                    glCanvas.dataset.canvasLodGlLayer = "active";
                    if (canvas) {
                        resetCanvasTransform();
                        canvas.style.visibility = "hidden";
                    }
                    return;
                }
                glRendererRef.current.destroy();
                glRendererRef.current = null;
                glUnavailableRef.current = true;
            }
        }

        if (glActiveRef.current) {
            glActiveRef.current = false;
            if (glCanvas) {
                glCanvas.style.visibility = "hidden";
                glCanvas.dataset.canvasLodGlLayer = glUnavailableRef.current ? "unavailable" : "idle";
            }
        }
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return;
        canvas.style.visibility = "visible";
        rasterViewportRef.current = viewport;
        resetCanvasTransform();
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
        const k = viewport.k;
        const overscan = CANVAS_LOD_OVERSCAN_PX;
        context.setTransform(dpr * k, 0, 0, dpr * k, dpr * (viewport.x + overscan), dpr * (viewport.y + overscan));
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "medium";
        const viewLeft = (-viewport.x - overscan) / k;
        const viewTop = (-viewport.y - overscan) / k;
        const viewRight = (width - viewport.x + overscan) / k;
        const viewBottom = (height - viewport.y + overscan) / k;
        const pixel = 1 / k;
        const radius = NODE_RADIUS * k >= 1.5 ? NODE_RADIUS : 0;
        const drag = dragRef.current;
        const requestRedraw = scheduleDrawRef.current;
        const container = propsRef.current.containerRef.current;
        const allowQueue = container?.dataset.canvasViewportInteracting !== "true" && container?.dataset.canvasNodeDragging !== "true";
        for (const node of orderedRef.current) {
            // Pinned nodes stay mounted as live DOM cards above this canvas, so
            // skip painting them here to prevent ghost copies during drags and
            // avoid double-rasterization.
            if (propsRef.current.pinnedNodeIds?.has(node.id)) continue;
            const moved = drag?.nodeIds.has(node.id);
            const x = node.position.x + (moved ? drag!.x : 0);
            const y = node.position.y + (moved ? drag!.y : 0);
            const w = node.width;
            const h = node.height;
            if (x > viewRight || y > viewBottom || x + w < viewLeft || y + h < viewTop) continue;
            const box = { x, y, width: w, height: h };
            if (isFrameNode(node)) {
                const isSelected = selectedNodeIds.has(node.id);
                // Multi-selected frames are mounted in DOM (with pill headers)
                // even when not in pinnedNodeIds; skip painting their copy.
                if (isSelected) continue;
                context.save();
                context.fillStyle = theme.frame.fill;
                fillBox(context, box, radius);
                context.strokeStyle = theme.frame.stroke;
                context.lineWidth = pixel;
                strokeBox(context, box, radius);
                context.restore();
                drawNodeTitle(context, node.title, box, k, theme.node.label, false);
                continue;
            }
            const isMedia = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || isEntityCardLodThumbnailNode(node);
            if (node.metadata?.isBatchRoot && (node.metadata.batchChildIds?.length || 0) > 1) {
                context.fillStyle = theme.node.panel;
                context.strokeStyle = theme.node.stroke;
                context.lineWidth = pixel;
                for (const offset of [2, 1]) {
                    fillBox(context, { x: x + 18 * offset, y: y + 10 * offset, width: w, height: h }, radius);
                    context.stroke();
                }
            }
            if (isMedia && canvasLodThumbnailKey(node)) {
                const thumbnail = getCanvasLodThumbnail(node, requestRedraw, allowQueue, thumbnailMaxSide);
                if (thumbnail && thumbnail !== "failed") {
                    const rect = canvasLodContainRect(box, thumbnail.width, thumbnail.height, Boolean(node.metadata?.freeResize));
                    if (node.type === CanvasNodeType.Image && canvasNodeSupportsTransparency(node)) {
                        const pattern = getLodAlphaCheckerPattern(context, theme.canvas.alphaCheckerA, theme.canvas.alphaCheckerB);
                        context.fillStyle = pattern || theme.canvas.alphaCheckerA;
                        fillBox(context, rect, radius);
                    }
                    context.drawImage(thumbnail.source, rect.x, rect.y, rect.width, rect.height);
                } else {
                    context.fillStyle = theme.node.stroke;
                    fillBox(context, box, radius);
                }
                if (node.type === CanvasNodeType.Video) drawPlayBadge(context, box, k);
            } else {
                context.fillStyle = theme.node.fill;
                fillBox(context, box, radius);
                drawNodeMark(context, box, k, theme.node.muted, node.type);
            }
            if (node.metadata?.status === "error") {
                context.strokeStyle = theme.accent.danger;
                context.lineWidth = 2 * pixel;
                strokeBox(context, box, radius);
            }
            if (selectedNodeIds.has(node.id)) {
                context.strokeStyle = theme.node.activeStroke;
                context.lineWidth = 2 * pixel;
                strokeBox(context, { x: x - 2 * pixel, y: y - 2 * pixel, width: w + 4 * pixel, height: h + 4 * pixel }, radius);
            }
            if (!propsRef.current.pinnedNodeIds?.has(node.id) && !node.metadata?.reusableWorkflow) {
                const isSelected = selectedNodeIds.has(node.id);
                drawNodeTitle(context, node.title, box, k, isSelected ? theme.node.text : theme.node.label, isSelected);
            }
        }
    }, [resetCanvasTransform, shouldUseWebGL2]);

    const scheduleDraw = useCallback(() => {
        if (frameRef.current !== null) return;
        frameRef.current = requestAnimationFrame(() => {
            frameRef.current = null;
            draw();
        });
    }, [draw]);
    const scheduleDrawRef = useRef(scheduleDraw);
    scheduleDrawRef.current = scheduleDraw;

    useEffect(() => {
        if (!props.active) return;
        setCanvasLodRedrawListener(scheduleDraw);
        return () => setCanvasLodRedrawListener(null);
    }, [props.active, scheduleDraw]);

    useEffect(() => () => {
        if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
        if (releaseTimerRef.current !== null) clearTimeout(releaseTimerRef.current);
    }, []);

    // Size the backing store from observer callbacks only; never read layout
    // while drawing a gesture frame.
    useLayoutEffect(() => {
        const container = resolveContainer();
        const canvas = canvasRef.current;
        if (!container || !canvas) return;
        const resize = () => {
            const rect = container.getBoundingClientRect();
            const dpr = lodPixelRatio();
            sizeRef.current = { width: rect.width, height: rect.height, dpr, left: rect.left, top: rect.top };
            if (propsRef.current.active || canvas.width > 0 || canvas.height > 0) {
                ensureCanvasBackingSize(canvas);
            }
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
    }, [draw, ensureCanvasBackingSize, resolveContainer]);

    useLayoutEffect(() => {
        viewportRef.current = props.viewport;
    }, [props.viewport]);

    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        if (!props.active) {
            resetCanvasTransform();
            glActiveRef.current = false;
            if (glCanvasRef.current) {
                glCanvasRef.current.style.visibility = "hidden";
                glCanvasRef.current.dataset.canvasLodGlLayer = glUnavailableRef.current ? "unavailable" : "idle";
            }
            if ((canvas && canvas.width && canvas.height) || glRendererRef.current) {
                canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
                if (releaseTimerRef.current === null) {
                    releaseTimerRef.current = setTimeout(() => {
                        releaseTimerRef.current = null;
                        if (!propsRef.current.active) {
                            if (canvasRef.current) {
                                canvasRef.current.width = 0;
                                canvasRef.current.height = 0;
                            }
                            glRendererRef.current?.destroy();
                            glRendererRef.current = null;
                            if (glCanvasRef.current) {
                                glCanvasRef.current.width = 0;
                                glCanvasRef.current.height = 0;
                            }
                        }
                    }, LOD_BACKING_RELEASE_MS);
                }
            }
            return;
        }
        if (releaseTimerRef.current !== null) {
            clearTimeout(releaseTimerRef.current);
            releaseTimerRef.current = null;
        }
        if (canvas) {
            if (!sizeRef.current.width || !sizeRef.current.height) {
                const container = resolveContainer();
                if (container) {
                    const rect = container.getBoundingClientRect();
                    sizeRef.current = { width: rect.width, height: rect.height, dpr: lodPixelRatio(), left: rect.left, top: rect.top };
                }
            }
            ensureCanvasBackingSize(canvas);
        }
        draw();
    }, [draw, ensureCanvasBackingSize, orderedNodes, props.active, props.pinnedNodeIds, props.selectedNodeIds, props.theme, props.thumbnailMaxSide, resetCanvasTransform, resolveContainer]);

    useLayoutEffect(() => {
        const container = resolveContainer();
        const glCanvas = glCanvasRef.current;
        if (!container) return;
        const handleContextLost = () => {
            glUnavailableRef.current = true;
            glActiveRef.current = false;
            glRendererRef.current = null;
            if (glCanvas) {
                glCanvas.style.visibility = "hidden";
                glCanvas.dataset.canvasLodGlLayer = "unavailable";
            }
            if (propsRef.current.active) draw();
        };
        glCanvas?.addEventListener("webglcontextlost", handleContextLost);
        const stopViewport = subscribeCanvasGraphicsViewportPreview(container, (next) => {
            viewportRef.current = next;
            if (!propsRef.current.active) return;
            if (glActiveRef.current || shouldUseWebGL2(next)) {
                draw();
                return;
            }
            const canvas = canvasRef.current;
            if (canvas && container.dataset.canvasViewportInteracting === "true") {
                const transform = resolveCanvasLodPreviewTransform({
                    viewport: next,
                    rasterViewport: rasterViewportRef.current,
                    width: sizeRef.current.width,
                    height: sizeRef.current.height,
                });
                if (transform) {
                    canvas.style.transformOrigin = "0px 0px";
                    canvas.style.transform = transform;
                    return;
                }
            }
            draw();
        });
        const stopDrag = subscribeCanvasNodeDragPreview(container, (preview) => {
            dragRef.current = preview ? { x: preview.x, y: preview.y, nodeIds: preview.nodeIds } : null;
            if (!propsRef.current.active) return;
            let affectsCanvas = false;
            if (preview && preview.nodeIds.size > 0) {
                const pinned = propsRef.current.pinnedNodeIds;
                const lodIds = orderedIdsRef.current;
                for (const id of preview.nodeIds) {
                    if (lodIds.has(id) && !pinned?.has(id)) {
                        affectsCanvas = true;
                        break;
                    }
                }
            }
            if (!affectsCanvas && !dragAffectedCanvasRef.current) return;
            dragAffectedCanvasRef.current = affectsCanvas;
            draw();
        });
        return () => {
            glCanvas?.removeEventListener("webglcontextlost", handleContextLost);
            stopViewport();
            stopDrag();
            glRendererRef.current?.destroy();
            glRendererRef.current = null;
            glActiveRef.current = false;
            clearCanvasLodThumbnails();
        };
    }, [draw, resolveContainer, shouldUseWebGL2]);

    useEffect(() => {
        const container = resolveContainer();
        if (!container || !props.active || props.interactive === false) return;
        const worldPoint = (event: MouseEvent) => {
            const viewport = viewportRef.current;
            const { left, top } = sizeRef.current;
            return { x: (event.clientX - left - viewport.x) / viewport.k, y: (event.clientY - top - viewport.y) / viewport.k };
        };
        const hitNode = (event: MouseEvent) => {
            if (!isOverviewTarget(event.target)) return null;
            return canvasLodHitTest(orderedRef.current, worldPoint(event), dragRef.current);
        };
        let hoverTimer: number | null = null;
        let pendingHoverId: string | null = null;
        const clearHoverTimer = () => {
            if (hoverTimer !== null) {
                window.clearTimeout(hoverTimer);
                hoverTimer = null;
            }
            pendingHoverId = null;
        };
        const setHover = (nodeId: string | null) => {
            clearHoverTimer();
            if (hoverRef.current === nodeId) return;
            hoverRef.current = nodeId;
            propsRef.current.onHoverNodeChange(nodeId);
        };
        const scheduleHover = (nodeId: string | null) => {
            if (nodeId === null) {
                setHover(null);
                return;
            }
            if (hoverRef.current === nodeId) {
                clearHoverTimer();
                return;
            }
            if (pendingHoverId === nodeId && hoverTimer !== null) return;
            clearHoverTimer();
            pendingHoverId = nodeId;
            hoverTimer = window.setTimeout(() => {
                hoverTimer = null;
                const nextId = pendingHoverId;
                pendingHoverId = null;
                if (hoverRef.current === nextId) return;
                hoverRef.current = nextId;
                propsRef.current.onHoverNodeChange(nextId);
            }, 80);
        };
        const handlePointerDown = (event: PointerEvent) => {
            if (event.button !== 0 || event.pointerType === "touch") return;
            // InfiniteCanvas owns Space + drag even when the press hits an
            // overview node. Its normal node path also leaves pointerdown free.
            if (container.dataset.canvasSpacePressed === "true") return;
            const node = hitNode(event);
            if (!node) return;
            // The node owns this press; the canvas must not start a pan or box select.
            event.stopPropagation();
            setHover(node.id);
            propsRef.current.onNodePointerDown(event, node.id);
        };
        const handleContextMenu = (event: MouseEvent) => {
            const node = hitNode(event);
            if (!node) return;
            propsRef.current.onNodeContextMenu(event, node.id);
        };
        const handleDoubleClick = (event: MouseEvent) => {
            const node = hitNode(event);
            if (!node) return;
            event.stopPropagation();
            propsRef.current.onNodeDoubleClick(node);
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
                if (container.dataset.canvasViewportInteracting === "true" || container.dataset.canvasNodeDragging === "true") return;
                const target = move.target instanceof Element ? move.target : null;
                // The promoted DOM card handles its own hover state.
                const domNode = target?.closest("[data-node-id]");
                if (domNode && !isFrameNodeType(domNode.getAttribute("data-canvas-node-type"))) {
                    if (domNode.getAttribute("data-node-id") !== hoverRef.current) scheduleHover(null);
                    return;
                }
                scheduleHover(hitNode(move)?.id ?? null);
            });
        };
        const handlePointerLeave = () => setHover(null);
        container.addEventListener("pointerdown", handlePointerDown, { capture: true });
        container.addEventListener("contextmenu", handleContextMenu, { capture: true });
        container.addEventListener("dblclick", handleDoubleClick, { capture: true });
        container.addEventListener("pointermove", handlePointerMove, { passive: true });
        container.addEventListener("pointerleave", handlePointerLeave);
        return () => {
            container.removeEventListener("pointerdown", handlePointerDown, { capture: true });
            container.removeEventListener("contextmenu", handleContextMenu, { capture: true });
            container.removeEventListener("dblclick", handleDoubleClick, { capture: true });
            container.removeEventListener("pointermove", handlePointerMove);
            container.removeEventListener("pointerleave", handlePointerLeave);
            if (moveFrame !== null) cancelAnimationFrame(moveFrame);
            clearHoverTimer();
            setHover(null);
        };
    }, [props.active, props.interactive, resolveContainer]);

    return (
        <>
            <canvas
                ref={canvasRef}
                aria-hidden
                data-canvas-lod-layer={props.active ? "active" : "idle"}
                className="pointer-events-none absolute block will-change-transform"
                style={{
                    left: -CANVAS_LOD_OVERSCAN_PX,
                    top: -CANVAS_LOD_OVERSCAN_PX,
                    right: "auto",
                    bottom: "auto",
                    visibility: props.active ? "visible" : "hidden",
                }}
            />
            <canvas
                ref={glCanvasRef}
                aria-hidden
                data-canvas-lod-gl-layer="idle"
                className="pointer-events-none absolute inset-0"
                style={{ width: "100%", height: "100%", visibility: "hidden" }}
            />
        </>
    );
}

function isFrameNodeType(type: string | null) {
    return type === CanvasNodeType.Frame || type === CanvasNodeType.Workflow;
}

function isOverviewTarget(target: EventTarget | null) {
    if (!(target instanceof Element)) return false;
    if (target.closest(POINTER_IGNORE_SELECTOR)) return false;
    const domNode = target.closest("[data-node-id]");
    // Frames paint beneath regular nodes, so an overview node over a frame wins.
    return !domNode || isFrameNodeType(domNode.getAttribute("data-canvas-node-type"));
}

function fillBox(context: CanvasRenderingContext2D, box: { x: number; y: number; width: number; height: number }, radius: number) {
    if (!radius || typeof context.roundRect !== "function") {
        context.beginPath();
        context.rect(box.x, box.y, box.width, box.height);
        context.fill();
        return;
    }
    context.beginPath();
    context.roundRect(box.x, box.y, box.width, box.height, radius);
    context.fill();
}

function strokeBox(context: CanvasRenderingContext2D, box: { x: number; y: number; width: number; height: number }, radius: number) {
    context.beginPath();
    if (radius && typeof context.roundRect === "function") context.roundRect(box.x, box.y, box.width, box.height, radius);
    else context.rect(box.x, box.y, box.width, box.height);
    context.stroke();
}

function drawPlayBadge(context: CanvasRenderingContext2D, box: { x: number; y: number; width: number; height: number }, k: number) {
    // Matches the DOM card's 44px play button, which scales with the card.
    const radius = 22;
    if (radius * k < 3) return;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    context.fillStyle = "rgba(0,0,0,0.62)";
    context.beginPath();
    context.arc(cx, cy, radius, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#ffffff";
    context.beginPath();
    context.moveTo(cx - 6, cy - 9);
    context.lineTo(cx + 10, cy);
    context.lineTo(cx - 6, cy + 9);
    context.closePath();
    context.fill();
}

function drawNodeMark(context: CanvasRenderingContext2D, box: { x: number; y: number; width: number; height: number }, k: number, color: string, type: CanvasNodeData["type"]) {
    const size = Math.min(Math.max(56, 8 / k), box.width * 0.8, box.height * 0.8);
    if (size * k < 4) return;
    const mark = NODE_MARKS.get(type) ?? DEFAULT_NODE_MARK;
    let path = nodeMarkPaths.get(mark);
    if (!path) {
        path = new Path2D(mark);
        nodeMarkPaths.set(mark, path);
    }
    context.save();
    context.translate(box.x + (box.width - size) / 2, box.y + (box.height - size) / 2);
    context.scale(size / 24, size / 24);
    context.globalAlpha = type === CanvasNodeType.Image || type === CanvasNodeType.Video ? 0.3 : 0.75;
    if (type === CanvasNodeType.Video) {
        context.fillStyle = color;
        context.fill(path);
    } else {
        context.strokeStyle = color;
        context.lineWidth = 1.6;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.stroke(path);
    }
    context.restore();
}

function drawNodeTitle(
    context: CanvasRenderingContext2D,
    title: string,
    box: { x: number; y: number; width: number; height: number },
    k: number,
    color: string,
    selected = false,
) {
    const trimmed = title?.trim();
    const screenWidth = box.width * k;
    if (!trimmed || (!selected && screenWidth < 64) || screenWidth < 20 || typeof context.fillText !== "function") return;
    const fontPx = 11 / k;
    const maxWidth = selected
        ? Math.max(box.width, Math.min(200 / k, box.width * 1.45))
        : Math.max(0, box.width - 4 / k);
    if (maxWidth <= 0) return;
    context.save();
    context.font = `500 ${fontPx}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    context.fillStyle = color;
    context.textBaseline = "bottom";
    let label = trimmed;
    if (typeof context.measureText === "function" && context.measureText(label).width > maxWidth) {
        const ellipsisWidth = context.measureText("…").width;
        if (ellipsisWidth >= maxWidth) {
            context.restore();
            return;
        }
        let end = Math.min(
            label.length - 1,
            Math.max(1, Math.floor(((maxWidth - ellipsisWidth) / Math.max(1, context.measureText(label).width)) * label.length)),
        );
        while (end > 1 && context.measureText(`${label.slice(0, end)}…`).width > maxWidth) {
            end -= 1;
        }
        label = `${label.slice(0, end)}…`;
    }
    context.fillText(label, box.x, box.y - 5 / k, maxWidth);
    context.restore();
}
