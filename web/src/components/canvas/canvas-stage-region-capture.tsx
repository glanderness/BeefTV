import { Scan } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { isTextEditableTarget } from "@/lib/backspace-navigation-guard";
import {
    clampNormalizedRegion,
    compositeStageRegionToPngFile,
    computeContainedMediaRect,
    computeRectIntersectionArea,
    cropMediaRegionToPngFile,
    type AssistantComposerQuote,
    type NormalizedMediaRegion,
    type StageRect,
} from "@/lib/canvas/canvas-agent-quote";
import { useFeedback } from "@/components/ui/product/feedback";
import { formatShortcutLabel, useShortcutCombo } from "@/stores/use-shortcuts-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { MediaRegionQuotePayload } from "./image-viewer/canvas-media-region-selector";
import { RegionInlineCommentPopover } from "./region-inline-comment-popover";

type StageActiveTrigger = () => Promise<boolean> | boolean;
let activeStageCaptureTrigger: StageActiveTrigger | null = null;

/** Invoked by global Cmd+L when the stage-wide capture overlay has a drawn selection ready. */
export async function triggerActiveStageRegionCapture(): Promise<boolean> {
    if (!activeStageCaptureTrigger) return false;
    return Boolean(await activeStageCaptureTrigger());
}

type Props = {
    active: boolean;
    stageRootRef: { current: HTMLElement | null };
    nodeById: Map<string, CanvasNodeData>;
    onQuoteRegion: (payload: MediaRegionQuotePayload) => void;
    onExit: () => void;
};

type ResolvedTarget = {
    surfaceRoot: HTMLElement;
    sourceLabel: string;
    kind: AssistantComposerQuote["kind"];
    nodeId?: string;
    nodeIds?: string[];
    entityId?: string;
    timestampSec?: number;
    excerpt?: string;
    singleMedia?: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
    singleRegion?: NormalizedMediaRegion;
    boxVp: StageRect;
};

type HoverHint = {
    rectLocal: StageRect;
    label: string;
    element: HTMLElement;
};

const MIN_BOX_PX = 12;

function isElementVisible(el: Element): boolean {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0;
}

/** Finds the topmost visible docked modal / workbench covering `(cx, cy)`, or falls back to `stageRoot`. */
function resolveTopSurfaceRoot(stageRoot: HTMLElement, cx: number, cy: number): HTMLElement {
    const candidates = Array.from(
        stageRoot.querySelectorAll<HTMLElement>(
            "[data-canvas-media-viewer], [data-director-workbench='true'], .app-modal-stage-docked [data-slot='modal-container']",
        ),
    ).filter(isElementVisible);
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
        const el = candidates[i]!;
        const r = el.getBoundingClientRect();
        if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) {
            return el;
        }
    }
    return stageRoot;
}

function resolveSemanticAnchor(
    el: Element | null,
    nodeById: Map<string, CanvasNodeData>,
    allowDescendantLookup = false,
): { sourceLabel?: string; kind?: AssistantComposerQuote["kind"]; nodeId?: string; entityId?: string } {
    if (!el) return {};
    const nodeEl = el.closest<HTMLElement>("[data-node-id]");
    if (nodeEl?.dataset.nodeId) {
        const node = nodeById.get(nodeEl.dataset.nodeId);
        return {
            sourceLabel: node?.title || "画布节点",
            kind: node?.type === "video" ? "video-frame" : node?.type === "image" ? "image-region" : "node",
            nodeId: nodeEl.dataset.nodeId,
            entityId: node?.metadata?.characterAssetId,
        };
    }
    const annotated =
        el.closest<HTMLElement>("[data-agent-quote-source]") ||
        (allowDescendantLookup ? el.querySelector<HTMLElement>("[data-agent-quote-source]") : null);
    if (annotated) {
        return {
            sourceLabel: annotated.dataset.agentQuoteSource?.trim() || undefined,
            kind: (annotated.dataset.agentQuoteKind as AssistantComposerQuote["kind"] | undefined) || undefined,
            nodeId: annotated.dataset.agentQuoteNodeId?.trim() || undefined,
            entityId: annotated.dataset.agentQuoteEntityId?.trim() || undefined,
        };
    }
    const dialogTitle = el
        .closest<HTMLElement>("[data-slot='modal-container'], [role='dialog']")
        ?.querySelector<HTMLElement>("[data-slot='modal-title'], .viewer-heading")
        ?.textContent?.trim();
    if (dialogTitle) return { sourceLabel: dialogTitle };
    return {};
}

function inspectStageSelection(
    stageRoot: HTMLElement,
    boxVp: StageRect,
    nodeById: Map<string, CanvasNodeData>,
): ResolvedTarget {
    const cx = boxVp.left + boxVp.width / 2;
    const cy = boxVp.top + boxVp.height / 2;
    const surfaceRoot = resolveTopSurfaceRoot(stageRoot, cx, cy);
    const boxArea = Math.max(1, boxVp.width * boxVp.height);

    // 0. Multi-track timeline preview output frame: preserve composite frame (video + overlays + subtitle),
    // exact playhead timestamp, normalized output coordinates, and active clip/overlay/subtitle metadata.
    const timelineFrame = surfaceRoot.querySelector<HTMLElement>("[data-timeline-output-frame]");
    if (timelineFrame && isElementVisible(timelineFrame)) {
        const frameRect = timelineFrame.getBoundingClientRect();
        const frameOverlap = computeRectIntersectionArea(frameRect, boxVp);
        if (frameRect.width > 0 && frameRect.height > 0 && frameOverlap / boxArea >= 0.45) {
            const ix1 = Math.max(frameRect.left, boxVp.left);
            const iy1 = Math.max(frameRect.top, boxVp.top);
            const ix2 = Math.min(frameRect.left + frameRect.width, boxVp.left + boxVp.width);
            const iy2 = Math.min(frameRect.top + frameRect.height, boxVp.top + boxVp.height);
            const singleRegion = clampNormalizedRegion({
                x: (ix1 - frameRect.left) / frameRect.width,
                y: (iy1 - frameRect.top) / frameRect.height,
                width: Math.max(1, ix2 - ix1) / frameRect.width,
                height: Math.max(1, iy2 - iy1) / frameRect.height,
            });
            const playheadMsRaw = Number(timelineFrame.dataset.timelinePlayheadMs);
            const timestampSec = Number.isFinite(playheadMsRaw) ? playheadMsRaw / 1000 : undefined;
            const clipId = timelineFrame.dataset.timelineActiveClipId?.trim() || "";
            const clipNodeId = timelineFrame.dataset.timelineActiveClipNodeId?.trim() || "";
            const clipTitle = timelineFrame.dataset.timelineActiveClipTitle?.trim() || "";
            const overlaySummary = timelineFrame.dataset.timelineActiveOverlays?.trim() || "";
            const subtitleText = timelineFrame.dataset.timelineActiveSubtitleText?.trim() || "";
            const surfaceAnchor = resolveSemanticAnchor(timelineFrame, nodeById);
            const excerptParts: string[] = [];
            if (clipId || clipTitle) {
                excerptParts.push(`主画面：${clipTitle || "视频片段"}${clipId ? ` (${clipId})` : ""}`);
            }
            if (overlaySummary) excerptParts.push(`叠画层：${overlaySummary}`);
            if (subtitleText) excerptParts.push(`当前字幕：「${subtitleText.slice(0, 60)}」`);
            let matchedOverlayTitle = "";
            let bestOverlayOverlap = 0;
            for (const ovEl of Array.from(timelineFrame.querySelectorAll<HTMLElement>("[data-timeline-overlay-clip-id]"))) {
                const ovOverlap = computeRectIntersectionArea(ovEl.getBoundingClientRect(), boxVp);
                if (ovOverlap > bestOverlayOverlap) {
                    bestOverlayOverlap = ovOverlap;
                    matchedOverlayTitle = ovEl.dataset.timelineOverlayTitle?.trim() || "";
                }
            }
            const resolvedNodeId = (clipNodeId && nodeById.has(clipNodeId) ? clipNodeId : undefined) || surfaceAnchor.nodeId;
            const friendlyLabel = matchedOverlayTitle || clipTitle || "剪辑画面";
            return {
                surfaceRoot: timelineFrame,
                sourceLabel: friendlyLabel,
                kind: "timeline",
                nodeId: resolvedNodeId,
                timestampSec,
                excerpt: excerptParts.length ? excerptParts.join("；") : undefined,
                singleRegion,
                boxVp,
            };
        }
    }

    // 1. Collect visible canvas nodes intersecting the box (only when on main canvas).
    const intersectingNodeIds: string[] = [];
    if (surfaceRoot === stageRoot) {
        for (const nodeEl of Array.from(surfaceRoot.querySelectorAll<HTMLElement>("[data-node-id]"))) {
            const id = nodeEl.dataset.nodeId;
            if (!id || !isElementVisible(nodeEl)) continue;
            if (computeRectIntersectionArea(nodeEl.getBoundingClientRect(), boxVp) > 0) {
                intersectingNodeIds.push(id);
            }
        }
    }

    // 2. Collect visible media surfaces (img / video / canvas) intersecting the box.
    // Ignore stage-wide decorative/background canvases (grid, minimap) and deduplicate
    // overlapping layers inside the same canvas node so single-node crops preserve full-res media + maskRegion.
    type MediaHit = {
        el: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
        rendered: StageRect;
        overlap: number;
        nodeId?: string;
        natPixels: number;
        priority: number;
    };
    const rawMediaHits: MediaHit[] = [];
    const mediaEls = Array.from(
        surfaceRoot.querySelectorAll<HTMLImageElement | HTMLVideoElement | HTMLCanvasElement>("img, video, canvas"),
    );
    for (const el of mediaEls) {
        if (el.closest("[data-stage-region-capture='true']") || !isElementVisible(el)) continue;
        const tag = el.tagName.toUpperCase();
        const nodeId = el.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
        if (tag === "CANVAS" && !nodeId && !el.closest("[data-director-workbench='true'], [data-canvas-media-viewer], [data-agent-quote-source], [data-slot='modal-container']")) {
            continue;
        }
        const elemRect = el.getBoundingClientRect();
        const natW = tag === "VIDEO" ? (el as HTMLVideoElement).videoWidth : tag === "CANVAS" ? (el as HTMLCanvasElement).width : (el as HTMLImageElement).naturalWidth;
        const natH = tag === "VIDEO" ? (el as HTMLVideoElement).videoHeight : tag === "CANVAS" ? (el as HTMLCanvasElement).height : (el as HTMLImageElement).naturalHeight;
        if (!natW || !natH) continue;
        const rendered = getComputedStyle(el).objectFit === "contain" ? computeContainedMediaRect(elemRect, natW, natH) : elemRect;
        const overlap = computeRectIntersectionArea(rendered, boxVp);
        if (overlap > 0) {
            rawMediaHits.push({
                el,
                rendered,
                overlap,
                nodeId,
                natPixels: natW * natH,
                priority: tag === "IMG" || tag === "VIDEO" ? 2 : 1,
            });
        }
    }
    const perNodeBest = new Map<string, MediaHit>();
    const mediaHits: MediaHit[] = [];
    for (const hit of rawMediaHits) {
        if (!hit.nodeId) {
            mediaHits.push(hit);
            continue;
        }
        const prev = perNodeBest.get(hit.nodeId);
        if (
            !prev ||
            hit.priority > prev.priority ||
            (hit.priority === prev.priority && (hit.overlap > prev.overlap * 1.05 || (Math.abs(hit.overlap - prev.overlap) <= prev.overlap * 0.05 && hit.natPixels > prev.natPixels)))
        ) {
            perNodeBest.set(hit.nodeId, hit);
        }
    }
    mediaHits.push(...perNodeBest.values());
    mediaHits.sort((a, b) => b.overlap - a.overlap);

    const dominant = mediaHits[0];
    const isSingleDominantMedia =
        Boolean(dominant) &&
        intersectingNodeIds.length <= 1 &&
        dominant.overlap / boxArea >= 0.45 &&
        (mediaHits.length === 1 || dominant.overlap >= (mediaHits[1]?.overlap || 0) * 3);

    if (isSingleDominantMedia && dominant) {
        const anchor = resolveSemanticAnchor(dominant.el, nodeById);
        const tag = dominant.el.tagName.toUpperCase();
        const ix1 = Math.max(dominant.rendered.left, boxVp.left);
        const iy1 = Math.max(dominant.rendered.top, boxVp.top);
        const ix2 = Math.min(dominant.rendered.left + dominant.rendered.width, boxVp.left + boxVp.width);
        const iy2 = Math.min(dominant.rendered.top + dominant.rendered.height, boxVp.top + boxVp.height);
        const singleRegion = clampNormalizedRegion({
            x: (ix1 - dominant.rendered.left) / dominant.rendered.width,
            y: (iy1 - dominant.rendered.top) / dominant.rendered.height,
            width: Math.max(1, ix2 - ix1) / dominant.rendered.width,
            height: Math.max(1, iy2 - iy1) / dominant.rendered.height,
        });
        const liveSec = tag === "VIDEO" ? (dominant.el as HTMLVideoElement).currentTime : undefined;
        const fallbackLabel = tag === "VIDEO" ? "视频画面" : tag === "CANVAS" ? "实时画布" : "图片";
        const baseLabel = anchor.sourceLabel || fallbackLabel;
        return {
            surfaceRoot,
            sourceLabel: `${baseLabel} · 局部框选`,
            kind: anchor.kind || (tag === "VIDEO" ? "video-frame" : "image-region"),
            nodeId: anchor.nodeId || intersectingNodeIds[0],
            entityId: anchor.entityId,
            timestampSec: typeof liveSec === "number" && Number.isFinite(liveSec) ? liveSec : undefined,
            singleMedia: dominant.el,
            singleRegion,
            boxVp,
        };
    }

    // 3. Multi-node canvas selection or docked workbench / text area.
    const surfaceAnchor = resolveSemanticAnchor(surfaceRoot, nodeById, surfaceRoot !== stageRoot);
    let sourceLabel = surfaceAnchor.sourceLabel || "画布框选区域";
    let kind: AssistantComposerQuote["kind"] = surfaceAnchor.kind || "image-region";
    let nodeId = surfaceAnchor.nodeId;
    let nodeIds: string[] | undefined;

    if (intersectingNodeIds.length === 1) {
        const onlyNode = nodeById.get(intersectingNodeIds[0]!);
        nodeId = intersectingNodeIds[0];
        sourceLabel = `${onlyNode?.title || "画布节点"} · 框选`;
        kind = onlyNode?.type === "video" ? "video-frame" : onlyNode?.type === "image" ? "image-region" : "node";
    } else if (intersectingNodeIds.length > 1) {
        nodeIds = intersectingNodeIds;
        sourceLabel = `画布框选 · ${intersectingNodeIds.length} 个节点`;
        kind = "node";
    } else {
        sourceLabel = `${sourceLabel} · 框选`;
    }

    // Collect concise text excerpt if there are text/script nodes or non-media text blocks inside the box.
    let excerpt: string | undefined;
    if (intersectingNodeIds.length > 0) {
        const parts = intersectingNodeIds
            .slice(0, 4)
            .map((id) => {
                const n = nodeById.get(id);
                if (!n) return "";
                const body = n.type === "text" ? String(n.metadata?.content || "").trim().slice(0, 80) : "";
                return body ? `${n.title || "文本"}：${body}` : (n.title || id);
            })
            .filter(Boolean);
        if (parts.length) excerpt = parts.join(" / ");
    }

    return {
        surfaceRoot,
        sourceLabel,
        kind,
        nodeId,
        nodeIds,
        entityId: surfaceAnchor.entityId,
        excerpt,
        boxVp,
    };
}

export function CanvasStageRegionCapture({ active, stageRootRef, nodeById, onQuoteRegion, onExit }: Props) {
    const { message } = useFeedback();
    const quoteShortcutHint = formatShortcutLabel(useShortcutCombo("assistant-quote"));
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<{ pointerId: number; startX: number; startY: number; overlayRect: DOMRect; moved: boolean } | null>(null);
    const [boxLocal, setBoxLocal] = useState<StageRect | null>(null);
    const [resolved, setResolved] = useState<ResolvedTarget | null>(null);
    const [hoverHint, setHoverHint] = useState<HoverHint | null>(null);
    const [comment, setComment] = useState("");
    const [quoting, setQuoting] = useState(false);

    useEffect(() => {
        if (!active) {
            setBoxLocal(null);
            setResolved(null);
            setHoverHint(null);
            setComment("");
            dragRef.current = null;
        }
    }, [active]);

    useEffect(() => {
        if (!active || typeof ResizeObserver === "undefined") return;
        const overlay = overlayRef.current;
        if (!overlay) return;
        let initialized = false;
        const observer = new ResizeObserver(() => {
            if (!initialized) {
                initialized = true;
                return;
            }
            setBoxLocal(null);
            setResolved(null);
            setHoverHint(null);
            dragRef.current = null;
        });
        observer.observe(overlay);
        return () => observer.disconnect();
    }, [active]);

    const commitTarget = useCallback(async (target: ResolvedTarget, opts?: { comment?: string; autoSend?: boolean }) => {
        if (quoting) return false;
        setQuoting(true);
        try {
            const safeTitle = (target.sourceLabel || "stage-region").replace(/[^\w\u4e00-\u9fa5-]+/g, "_").slice(0, 32);
            const file = target.singleMedia && target.singleRegion
                ? await cropMediaRegionToPngFile(target.singleMedia, target.singleRegion, `${safeTitle}.png`)
                : await compositeStageRegionToPngFile(target.surfaceRoot, target.boxVp, `${safeTitle}.png`);
            const quote: AssistantComposerQuote = {
                id: `quote-stage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                kind: target.kind,
                sourceLabel: target.sourceLabel,
                excerpt: target.excerpt,
                nodeId: target.nodeId,
                nodeIds: target.nodeIds,
                entityId: target.entityId,
                timestampSec: target.timestampSec,
                region: target.singleRegion,
            };
            const trimmedComment = (opts?.comment ?? comment).trim();
            onQuoteRegion({
                quote,
                file,
                ...(trimmedComment ? { comment: trimmedComment } : {}),
                ...(opts?.autoSend && trimmedComment ? { autoSend: true } : {}),
            });
            if (!opts?.autoSend) {
                message.success("已加入右侧助手，可继续框选或按 Enter 发送");
            }
            setBoxLocal(null);
            setResolved(null);
            setHoverHint(null);
            setComment("");
            onExit();
            return true;
        } finally {
            setQuoting(false);
        }
    }, [comment, onExit, onQuoteRegion, quoting]);

    useEffect(() => {
        if (!active || !resolved) return;
        const handler: StageActiveTrigger = () => commitTarget(resolved);
        activeStageCaptureTrigger = handler;
        return () => {
            if (activeStageCaptureTrigger === handler) activeStageCaptureTrigger = null;
        };
    }, [active, commitTarget, resolved]);

    useEffect(() => {
        if (!active) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing) return;
            const blockingSelector = ".canvas-assistant-sidebar, .account-settings-modal, [data-slot='confirm-dialog'], [role='alertdialog']";
            const target = event.target instanceof Element ? event.target : null;
            const activeEl = typeof document !== "undefined" && document.activeElement instanceof Element ? document.activeElement : null;
            if (
                target?.closest(blockingSelector) ||
                activeEl?.closest(blockingSelector) ||
                document.querySelector(".account-settings-modal, [data-slot='confirm-dialog'], [role='alertdialog']")
            ) {
                return;
            }
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (resolved || boxLocal) {
                    setBoxLocal(null);
                    setResolved(null);
                    setComment("");
                    dragRef.current = null;
                } else {
                    onExit();
                }
                return;
            }
            if (event.key === "Enter" && resolved) {
                if (isTextEditableTarget(event.target) || isTextEditableTarget(activeEl)) return;
                event.preventDefault();
                event.stopPropagation();
                void commitTarget(resolved);
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [active, boxLocal, commitTarget, onExit, resolved]);

    if (!active) return null;

    const inspectHoverElement = (clientX: number, clientY: number) => {
        const overlay = overlayRef.current;
        const stageRoot = stageRootRef.current;
        if (!overlay || !stageRoot || dragRef.current || resolved) return;
        const prevPointer = overlay.style.pointerEvents;
        overlay.style.pointerEvents = "none";
        const hit = document.elementFromPoint(clientX, clientY);
        overlay.style.pointerEvents = prevPointer;
        if (!hit || !stageRoot.contains(hit)) {
            setHoverHint(null);
            return;
        }
        const surface =
            hit.closest<HTMLElement>("[data-node-id]") ||
            hit.closest<HTMLElement>("img, video, canvas") ||
            hit.closest<HTMLElement>("[data-agent-quote-source]");
        if (!surface || surface === stageRoot) {
            setHoverHint(null);
            return;
        }
        const anchor = resolveSemanticAnchor(surface, nodeById);
        const sRect = surface.getBoundingClientRect();
        const oRect = overlay.getBoundingClientRect();
        const left = Math.max(0, sRect.left - oRect.left);
        const top = Math.max(0, sRect.top - oRect.top);
        const width = Math.min(oRect.width - left, sRect.right - Math.max(sRect.left, oRect.left));
        const height = Math.min(oRect.height - top, sRect.bottom - Math.max(sRect.top, oRect.top));
        if (width < 12 || height < 12) {
            setHoverHint(null);
            return;
        }
        setHoverHint({
            rectLocal: { left, top, width, height },
            label: anchor.sourceLabel || (surface.tagName === "CANVAS" ? "实时画面" : "画面区域"),
            element: surface,
        });
    };

    const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement).closest("[data-stage-capture-actions='true']")) return;
        const overlay = overlayRef.current;
        if (!overlay) return;
        event.stopPropagation();
        event.preventDefault();
        const overlayRect = overlay.getBoundingClientRect();
        const startX = Math.max(overlayRect.left, Math.min(overlayRect.right, event.clientX));
        const startY = Math.max(overlayRect.top, Math.min(overlayRect.bottom, event.clientY));
        dragRef.current = { pointerId: event.pointerId, startX, startY, overlayRect, moved: false };
        setResolved(null);
        setBoxLocal({ left: startX - overlayRect.left, top: startY - overlayRect.top, width: 0, height: 0 });
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Synthetic events in tests may not support capture.
        }
    };

    const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag) {
            inspectHoverElement(event.clientX, event.clientY);
            return;
        }
        if (drag.pointerId !== event.pointerId) return;
        event.stopPropagation();
        const { overlayRect } = drag;
        const curX = Math.max(overlayRect.left, Math.min(overlayRect.right, event.clientX));
        const curY = Math.max(overlayRect.top, Math.min(overlayRect.bottom, event.clientY));
        const width = Math.abs(curX - drag.startX);
        const height = Math.abs(curY - drag.startY);
        if (width >= 6 || height >= 6) {
            drag.moved = true;
            setHoverHint(null);
        }
        setBoxLocal({
            left: Math.min(drag.startX, curX) - overlayRect.left,
            top: Math.min(drag.startY, curY) - overlayRect.top,
            width,
            height,
        });
    };

    const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        event.stopPropagation();
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
        const stageRoot = stageRootRef.current;
        if (!stageRoot) return;
        const { overlayRect } = drag;
        const curX = Math.max(overlayRect.left, Math.min(overlayRect.right, event.clientX));
        const curY = Math.max(overlayRect.top, Math.min(overlayRect.bottom, event.clientY));
        const leftVp = Math.min(drag.startX, curX);
        const topVp = Math.min(drag.startY, curY);
        const width = Math.abs(curX - drag.startX);
        const height = Math.abs(curY - drag.startY);

        // Quick click on a highlighted node/surface selects that exact element immediately!
        if (!drag.moved && width < MIN_BOX_PX && height < MIN_BOX_PX && hoverHint) {
            const targetRect = hoverHint.element.getBoundingClientRect();
            const target = inspectStageSelection(stageRoot, targetRect, nodeById);
            void commitTarget(target);
            return;
        }
        if (width < MIN_BOX_PX || height < MIN_BOX_PX) {
            setBoxLocal(null);
            setResolved(null);
            return;
        }
        const boxVp: StageRect = { left: leftVp, top: topVp, width, height };
        setBoxLocal({ left: leftVp - overlayRect.left, top: topVp - overlayRect.top, width, height });
        setResolved(inspectStageSelection(stageRoot, boxVp, nodeById));
    };

    const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
        setBoxLocal(null);
        setResolved(null);
    };

    return (
        <div
            ref={overlayRef}
            data-stage-region-capture="true"
            data-testid="canvas-stage-region-capture"
            className="pointer-events-auto absolute inset-0 z-[var(--z-dialog-popover)] cursor-crosshair select-none overflow-hidden"
            style={{ touchAction: "none" }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={handlePointerCancel}
            onPointerLeave={() => { if (!dragRef.current) setHoverHint(null); }}
        >
            {!boxLocal ? (
                <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-2 rounded-full border border-white/15 bg-neutral-950/85 px-3.5 py-1.5 text-xs text-white shadow-xl backdrop-blur-md">
                    <Scan className="size-3.5 text-sky-400" />
                    <span>点击节点或拖框选定画布任意区域发给 Agent · Esc 取消</span>
                </div>
            ) : null}

            {hoverHint && !boxLocal ? (
                <div
                    className="pointer-events-none absolute rounded-md border-2 border-dashed border-sky-400/90 bg-sky-400/10 transition-[left,top,width,height] duration-75"
                    style={{
                        left: hoverHint.rectLocal.left,
                        top: hoverHint.rectLocal.top,
                        width: hoverHint.rectLocal.width,
                        height: hoverHint.rectLocal.height,
                    }}
                >
                    <span className="absolute -top-6 left-0 max-w-[220px] truncate rounded bg-sky-500 px-1.5 py-0.5 text-[11px] font-medium text-white shadow">
                        {hoverHint.label}
                    </span>
                </div>
            ) : null}

            {boxLocal && boxLocal.width > 1 && boxLocal.height > 1 ? (
                <div
                    data-testid="canvas-stage-capture-box"
                    className="pointer-events-none absolute rounded-sm border-2 border-sky-400 bg-sky-400/12 shadow-[0_0_0_9999px_rgba(0,0,0,0.42)]"
                    style={{
                        left: boxLocal.left,
                        top: boxLocal.top,
                        width: boxLocal.width,
                        height: boxLocal.height,
                    }}
                />
            ) : null}

            {boxLocal && resolved ? (() => {
                const overlayRect = overlayRef.current?.getBoundingClientRect();
                const fullW = overlayRef.current?.clientWidth || 640;
                const clampedW = resolved.kind === "timeline" && overlayRect
                    ? Math.max(364, Math.min(fullW, Math.round(resolved.surfaceRoot.getBoundingClientRect().right - overlayRect.left) + 12))
                    : fullW;
                return (
                <RegionInlineCommentPopover
                    sourceLabel={resolved.sourceLabel}
                    timestampSec={resolved.timestampSec}
                    region={resolved.singleRegion}
                    comment={comment}
                    onCommentChange={setComment}
                    busy={quoting}
                    quoteShortcutHint={quoteShortcutHint}
                    box={boxLocal}
                    containerWidth={clampedW}
                    containerHeight={overlayRef.current?.clientHeight || 400}
                    dataAttrName="data-stage-capture-actions"
                    actionsTestId="canvas-stage-capture-actions"
                    submitTestId="canvas-stage-capture-submit"
                    onSubmit={(autoSend) => void commitTarget(resolved, { comment, autoSend })}
                    onClear={() => {
                        setBoxLocal(null);
                        setResolved(null);
                        setComment("");
                    }}
                />
                );
            })() : null}
        </div>
    );
}
