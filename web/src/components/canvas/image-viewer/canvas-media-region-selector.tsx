import { Crop, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import {
    clampNormalizedRegion,
    computeContainedMediaRect,
    cropMediaRegionToPngFile,
    formatNormalizedRegionLabel,
    type AssistantComposerQuote,
    type NormalizedMediaRegion,
} from "@/lib/canvas/canvas-agent-quote";

export type MediaRegionQuotePayload = {
    quote: AssistantComposerQuote;
    file: File | null;
};

type ActiveRegionTrigger = () => Promise<boolean> | boolean;
let activeRegionTrigger: ActiveRegionTrigger | null = null;

/** Invoked by global Cmd+L when a media viewer has a drawn region box ready to quote. */
export async function triggerActiveMediaRegionQuote(): Promise<boolean> {
    if (!activeRegionTrigger) return false;
    return Boolean(await activeRegionTrigger());
}

type RectPx = { left: number; top: number; width: number; height: number };

type Props = {
    active: boolean;
    mediaKind: "image" | "video";
    nodeId?: string;
    sourceLabel: string;
    timestampSec?: number;
    /** Changing this key clears any drawn box (e.g. when switching images or zooming/panning). */
    resetKey?: string;
    /** Returns the live `<img>` or `<video>` DOM element inside the stage. */
    getMediaElement: () => HTMLImageElement | HTMLVideoElement | null;
    onQuoteRegion: (payload: MediaRegionQuotePayload) => void;
    onExitMode?: () => void;
};

export function MediaRegionToggleButton({
    active,
    borderColor,
    activeBg,
    hoverBg,
    textColor,
    testId,
    onClick,
}: {
    active: boolean;
    borderColor: string;
    activeBg: string;
    hoverBg: string;
    textColor: string;
    testId: string;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            data-testid={testId}
            aria-pressed={active}
            title="在画面上拉框引用局部区域到右侧 BeefTV Agent（⌘L）"
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--r-md)] border px-2.5 text-xs font-medium transition-colors"
            style={{
                borderColor: active ? "var(--primary)" : borderColor,
                background: active ? activeBg : hoverBg,
                color: textColor,
            }}
            onClick={onClick}
        >
            <Crop className="size-3.5" />
            <span>{active ? "取消框选" : "框选问助手"}</span>
        </button>
    );
}

const MIN_BOX_PX = 12;

export function CanvasMediaRegionSelector({
    active,
    mediaKind,
    nodeId,
    sourceLabel,
    timestampSec,
    resetKey,
    getMediaElement,
    onQuoteRegion,
    onExitMode,
}: Props) {
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<{ pointerId: number; startX: number; startY: number; mediaRect: RectPx; overlayRect: RectPx } | null>(null);
    const [boxPx, setBoxPx] = useState<RectPx | null>(null);
    const [normalizedBox, setNormalizedBox] = useState<NormalizedMediaRegion | null>(null);
    const [quoting, setQuoting] = useState(false);

    useEffect(() => {
        setBoxPx(null);
        setNormalizedBox(null);
        dragRef.current = null;
    }, [active, resetKey]);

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
            setBoxPx(null);
            setNormalizedBox(null);
            dragRef.current = null;
        });
        observer.observe(overlay);
        return () => observer.disconnect();
    }, [active]);

    useEffect(() => {
        if (!active) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            const target = event.target as Element | null;
            if (target?.closest(".canvas-assistant-sidebar")) return;
            event.preventDefault();
            event.stopPropagation();
            if (normalizedBox || boxPx) {
                setBoxPx(null);
                setNormalizedBox(null);
                dragRef.current = null;
            } else {
                onExitMode?.();
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [active, boxPx, normalizedBox, onExitMode]);

    const commitQuote = useCallback(async () => {
        if (!normalizedBox || quoting) return false;
        const mediaEl = getMediaElement();
        if (!mediaEl) return false;
        setQuoting(true);
        try {
            const safeTitle = (sourceLabel || (mediaKind === "video" ? "video-frame" : "image-region"))
                .replace(/[^\w\u4e00-\u9fa5-]+/g, "_")
                .slice(0, 32);
            const liveVideoSec = mediaKind === "video" && mediaEl.tagName?.toUpperCase() === "VIDEO"
                ? (mediaEl as HTMLVideoElement).currentTime
                : undefined;
            const exactTimestampSec = mediaKind === "video"
                ? (typeof liveVideoSec === "number" && Number.isFinite(liveVideoSec) ? liveVideoSec : timestampSec)
                : undefined;
            const file = await cropMediaRegionToPngFile(mediaEl, normalizedBox, `${safeTitle}-region.png`);
            const quote: AssistantComposerQuote = {
                id: `quote-region-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                kind: mediaKind === "video" ? "video-frame" : "image-region",
                sourceLabel: `${sourceLabel || (mediaKind === "video" ? "视频画面" : "图片")} · 局部框选`,
                nodeId,
                timestampSec: exactTimestampSec,
                region: normalizedBox,
            };
            onQuoteRegion({ quote, file });
            setBoxPx(null);
            setNormalizedBox(null);
            onExitMode?.();
            return true;
        } finally {
            setQuoting(false);
        }
    }, [getMediaElement, mediaKind, nodeId, normalizedBox, onExitMode, onQuoteRegion, quoting, sourceLabel, timestampSec]);

    useEffect(() => {
        if (!active || !normalizedBox) return;
        const handler: ActiveRegionTrigger = () => commitQuote();
        activeRegionTrigger = handler;
        return () => {
            if (activeRegionTrigger === handler) activeRegionTrigger = null;
        };
    }, [active, commitQuote, normalizedBox]);

    if (!active) return null;

    const resolveMediaRectInViewport = (): RectPx | null => {
        const el = getMediaElement();
        if (!el) return null;
        const elemRect = el.getBoundingClientRect();
        const isVideo = el.tagName?.toUpperCase() === "VIDEO";
        const natW = isVideo ? (el as HTMLVideoElement).videoWidth : (el as HTMLImageElement).naturalWidth;
        const natH = isVideo ? (el as HTMLVideoElement).videoHeight : (el as HTMLImageElement).naturalHeight;
        return computeContainedMediaRect(elemRect, natW, natH);
    };

    const clampPointToVisibleMedia = (clientX: number, clientY: number, mediaRect: RectPx, overlayRect: RectPx) => {
        const minX = Math.max(mediaRect.left, overlayRect.left);
        const maxX = Math.min(mediaRect.left + mediaRect.width, overlayRect.left + overlayRect.width);
        const minY = Math.max(mediaRect.top, overlayRect.top);
        const maxY = Math.min(mediaRect.top + mediaRect.height, overlayRect.top + overlayRect.height);
        return {
            x: maxX >= minX ? Math.max(minX, Math.min(maxX, clientX)) : minX,
            y: maxY >= minY ? Math.max(minY, Math.min(maxY, clientY)) : minY,
        };
    };

    const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement).closest("[data-region-actions='true']")) return;
        const overlay = overlayRef.current;
        const mediaRect = resolveMediaRectInViewport();
        if (!overlay || !mediaRect || mediaRect.width <= 0 || mediaRect.height <= 0) return;
        event.stopPropagation();
        event.preventDefault();
        const overlayRect = overlay.getBoundingClientRect();
        const { x: clampedX, y: clampedY } = clampPointToVisibleMedia(event.clientX, event.clientY, mediaRect, overlayRect);
        dragRef.current = {
            pointerId: event.pointerId,
            startX: clampedX,
            startY: clampedY,
            mediaRect,
            overlayRect,
        };
        setBoxPx({ left: clampedX - overlayRect.left, top: clampedY - overlayRect.top, width: 0, height: 0 });
        setNormalizedBox(null);
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Synthetic pointer events in tests may not support capture.
        }
    };

    const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        event.stopPropagation();
        const { mediaRect, overlayRect } = drag;
        const { x: curX, y: curY } = clampPointToVisibleMedia(event.clientX, event.clientY, mediaRect, overlayRect);
        const leftVp = Math.min(drag.startX, curX);
        const topVp = Math.min(drag.startY, curY);
        const width = Math.abs(curX - drag.startX);
        const height = Math.abs(curY - drag.startY);
        setBoxPx({
            left: leftVp - overlayRect.left,
            top: topVp - overlayRect.top,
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
        const { mediaRect, overlayRect } = drag;
        const { x: curX, y: curY } = clampPointToVisibleMedia(event.clientX, event.clientY, mediaRect, overlayRect);
        const leftVp = Math.min(drag.startX, curX);
        const topVp = Math.min(drag.startY, curY);
        const width = Math.abs(curX - drag.startX);
        const height = Math.abs(curY - drag.startY);
        if (width < MIN_BOX_PX || height < MIN_BOX_PX) {
            setBoxPx(null);
            setNormalizedBox(null);
            return;
        }
        setBoxPx({
            left: leftVp - overlayRect.left,
            top: topVp - overlayRect.top,
            width,
            height,
        });
        setNormalizedBox(
            clampNormalizedRegion({
                x: (leftVp - mediaRect.left) / mediaRect.width,
                y: (topVp - mediaRect.top) / mediaRect.height,
                width: width / mediaRect.width,
                height: height / mediaRect.height,
            }),
        );
    };

    return (
        <div
            ref={overlayRef}
            data-testid="media-region-selector-overlay"
            className="absolute inset-0 z-30 cursor-crosshair select-none overflow-hidden"
            style={{ touchAction: "none" }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
        >
            {!boxPx ? (
                <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full bg-black/75 px-3 py-1 text-xs text-white shadow-md backdrop-blur-sm">
                    <Crop className="size-3.5 text-sky-400" />
                    <span>在画面上拖框选定局部区域，松开即可引用到 BeefTV Agent（⌘L）</span>
                </div>
            ) : null}

            {boxPx && boxPx.width > 1 && boxPx.height > 1 ? (
                <div
                    data-testid="media-region-selection-box"
                    className="pointer-events-none absolute rounded-sm border-2 border-sky-400 bg-sky-400/12 shadow-[0_0_0_9999px_rgba(0,0,0,0.42)]"
                    style={{
                        left: boxPx.left,
                        top: boxPx.top,
                        width: boxPx.width,
                        height: boxPx.height,
                    }}
                />
            ) : null}

            {boxPx && normalizedBox ? (
                <div
                    data-region-actions="true"
                    data-testid="media-region-actions"
                    className="absolute z-40 flex items-center gap-1.5 rounded-lg border border-white/15 bg-neutral-900/95 px-2 py-1.5 text-xs text-white shadow-xl backdrop-blur-md"
                    style={{
                        left: Math.max(12, Math.min(boxPx.left, (overlayRef.current?.clientWidth || 600) - 270)),
                        top: Math.max(8, Math.min(boxPx.top + boxPx.height + 8, (overlayRef.current?.clientHeight || 400) - 44)),
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                >
                    <span className="px-1 text-[11px] text-white/75" style={{ fontVariantNumeric: "tabular-nums" }}>
                        {formatNormalizedRegionLabel(normalizedBox)}
                    </span>
                    <button
                        type="button"
                        data-testid="media-region-quote-submit"
                        disabled={quoting}
                        onClick={() => void commitQuote()}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-sky-500 px-2.5 text-xs font-medium text-white transition hover:bg-sky-400 disabled:opacity-50"
                    >
                        <Sparkles className="size-3.5" />
                        <span>{quoting ? "截取中…" : "引用到助手 ⌘L"}</span>
                    </button>
                    <button
                        type="button"
                        aria-label="清除框选"
                        onClick={() => {
                            setBoxPx(null);
                            setNormalizedBox(null);
                        }}
                        className="grid size-7 place-items-center rounded-md text-white/75 hover:bg-white/10 hover:text-white"
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            ) : null}
        </div>
    );
}
