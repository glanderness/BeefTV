import { MoveHorizontal, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { CanvasMediaRegionSelector, type MediaRegionQuotePayload } from "./canvas-media-region-selector";

export type CanvasImageViewerMode = "single" | "slider" | "side-by-side";
export type CanvasImageBackdropMode = "checkerboard" | "dark" | "light";

export function viewerBackdropClassName(backdrop: CanvasImageBackdropMode): string {
    if (backdrop === "checkerboard") return "media-alpha-checker";
    if (backdrop === "light") return "media-alpha-stage-light";
    return "media-alpha-stage-dark";
}

export type ResolvedViewerImage = {
    id: string;
    url: string;
    label: string;
    isPrimary?: boolean;
    isPreview?: boolean;
    failed?: boolean;
};

type CanvasImageCompareStageProps = {
    mode: CanvasImageViewerMode;
    activeImage: ResolvedViewerImage;
    primaryImage: ResolvedViewerImage;
    compareImage: ResolvedViewerImage | null;
    peekingPrimary: boolean;
    zoom: number;
    pan: { x: number; y: number };
    onZoomPanChange: (zoom: number, pan: { x: number; y: number }) => void;
    onMeasuredSize?: (id: string, width: number, height: number) => void;
    onImageError?: (id: string) => void;
    onRetryImage?: (id: string) => void;
    theme: CanvasTheme;
    fillBackdrop?: boolean;
    backdropMode?: CanvasImageBackdropMode;
    regionSelectMode?: boolean;
    regionSourceNodeId?: string;
    regionSourceLabel?: string;
    onQuoteMediaRegion?: (payload: MediaRegionQuotePayload) => void;
    onExitRegionSelectMode?: () => void;
};

const MIN_STAGE_ZOOM = 0.25;
const MAX_STAGE_ZOOM = 12;

function wheelZoomFactor(event: WheelEvent) {
    // Normalize wheel notches and fine trackpad deltas, limiting each event to one step.
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 100 : 1;
    const steps = Math.max(-1, Math.min(1, event.deltaY * unit / 100));
    return 1.5 ** -steps;
}

export function CanvasImageCompareStage({
    mode,
    activeImage,
    primaryImage,
    compareImage,
    peekingPrimary,
    zoom,
    pan,
    onZoomPanChange,
    onMeasuredSize,
    onImageError,
    onRetryImage,
    theme,
    fillBackdrop = false,
    backdropMode = "dark",
    regionSelectMode = false,
    regionSourceNodeId,
    regionSourceLabel,
    onQuoteMediaRegion,
    onExitRegionSelectMode,
}: CanvasImageCompareStageProps) {
    // Automatic transparency hints stay under the pixels. A user-selected backdrop
    // belongs to the viewport so it also surrounds opaque images and stays still on zoom.
    const surface = viewerBackdropClassName(backdropMode);
    const backdropClass = fillBackdrop ? "" : surface;
    const stageClass = fillBackdrop ? surface : "";

    const [splitPercent, setSplitPercent] = useState(50);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const singleImageRef = useRef<HTMLImageElement | null>(null);
    const sliderBoxRef = useRef<HTMLDivElement | null>(null);
    const panDragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);
    const splitDragRef = useRef(false);

    const clampZoom = (next: number) => Math.max(MIN_STAGE_ZOOM, Math.min(MAX_STAGE_ZOOM, next));
    const zoomPanRef = useRef({ zoom, pan, onZoomPanChange, regionSelectMode: Boolean(regionSelectMode) });
    zoomPanRef.current = { zoom, pan, onZoomPanChange, regionSelectMode: Boolean(regionSelectMode) };

    useEffect(() => {
        const stageEl = stageRef.current;
        if (!stageEl) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            event.stopPropagation();
            const { zoom: currentZoom, pan: currentPan, onZoomPanChange: commit, regionSelectMode: lockZoom } = zoomPanRef.current;
            if (lockZoom) return;
            const rect = stageEl.getBoundingClientRect();
            const nextZoom = clampZoom(currentZoom * wheelZoomFactor(event));
            if (!rect.width || !rect.height || nextZoom === currentZoom) return;
            const cursorX = event.clientX - (rect.left + rect.width / 2);
            const cursorY = event.clientY - (rect.top + rect.height / 2);
            const ratio = nextZoom / currentZoom;
            const nextPan = {
                x: cursorX - (cursorX - currentPan.x) * ratio,
                y: cursorY - (cursorY - currentPan.y) * ratio,
            };
            zoomPanRef.current = { ...zoomPanRef.current, zoom: nextZoom, pan: nextPan };
            commit(nextZoom, nextPan);
        };
        stageEl.addEventListener("wheel", onWheel, { passive: false });
        return () => stageEl.removeEventListener("wheel", onWheel);
    }, [mode, Boolean(compareImage)]);

    const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || splitDragRef.current || regionSelectMode) return;
        if ((event.target as HTMLElement).closest("[data-slider-handle='true']")) return;
        panDragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            originX: pan.x,
            originY: pan.y,
        };
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Synthetic or already-cancelled pointer ids cannot be captured.
        }
    };

    const movePan = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = panDragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        onZoomPanChange(zoom, {
            x: drag.originX + (event.clientX - drag.startX),
            y: drag.originY + (event.clientY - drag.startY),
        });
    };

    const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (panDragRef.current?.pointerId === event.pointerId) {
            panDragRef.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
            }
        }
    };

    const releaseSplitDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
        splitDragRef.current = false;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    const updateSplitFromClientX = (clientX: number) => {
        const rect = sliderBoxRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return;
        const pct = ((clientX - rect.left) / rect.width) * 100;
        setSplitPercent(Math.max(2, Math.min(98, pct)));
    };

    const transformStyle = {
        transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
        transformOrigin: "center center",
    } as const;

    const displayedSingle = peekingPrimary ? primaryImage : activeImage;
    const leftImage = primaryImage;
    const rightImage = compareImage || activeImage;

    if (mode === "side-by-side" && compareImage) {
        return (
            <div
                ref={stageRef}
                data-testid="canvas-image-stage-side-by-side"
                className="grid min-h-0 flex-1 grid-cols-2 gap-3 overflow-hidden overscroll-contain p-4 select-none"
                style={{ cursor: panDragRef.current ? "grabbing" : "grab" }}
                onPointerDown={startPan}
                onPointerMove={movePan}
                onPointerUp={endPan}
                onPointerCancel={endPan}
                onLostPointerCapture={() => { panDragRef.current = null; }}
                onDoubleClick={() => onZoomPanChange(zoom > 1.05 ? 1 : 2, { x: 0, y: 0 })}
            >
                {[
                    { tag: "A", item: leftImage },
                    { tag: "B", item: rightImage },
                ].map(({ tag, item }) => (
                    <div
                        key={`${tag}:${item.id}`}
                        className={`relative flex min-h-0 items-center justify-center overflow-hidden rounded-[var(--r-lg)] ${stageClass || "viewer-compare-panel"}`}
                    >
                        <div className="relative flex h-full w-full items-center justify-center p-4" style={transformStyle}>
                            <StageImageSurface
                                item={item}
                                theme={theme}
                                backdropClass={backdropClass}
                                backdropMode={backdropMode}
                                onMeasuredSize={onMeasuredSize}
                                onImageError={onImageError}
                            />
                        </div>
                        {item.failed ? (
                            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4">
                                <StageFailureCard label="原图读取失败，请检查网络或重试" itemId={item.id} theme={theme} onRetryImage={onRetryImage} />
                            </div>
                        ) : null}
                        <StageCornerTag tag={tag} label={item.label} isPrimary={item.isPrimary} position="left" />
                    </div>
                ))}
            </div>
        );
    }

    if (mode === "slider" && compareImage) {
        return (
            <div
                ref={stageRef}
                data-testid="canvas-image-stage-slider"
                className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden overscroll-contain p-6 select-none ${stageClass}`}
                style={{ cursor: panDragRef.current ? "grabbing" : "grab" }}
                onPointerDown={startPan}
                onPointerMove={movePan}
                onPointerUp={endPan}
                onPointerCancel={endPan}
                onLostPointerCapture={() => { panDragRef.current = null; }}
            >
                <div
                    ref={sliderBoxRef}
                    className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-[var(--r-lg)]"
                    style={transformStyle}
                >
                    <div
                        data-testid="canvas-image-slider-right-clip"
                        className="pointer-events-none absolute inset-0 flex items-center justify-center"
                        style={{ clipPath: `inset(0 0 0 ${splitPercent}%)` }}
                    >
                        {rightImage.url ? (
                            <img
                                src={rightImage.url}
                                alt={rightImage.label}
                                draggable={false}
                                data-viewer-backdrop={backdropMode}
                                className={`max-h-full max-w-full object-contain select-none ${backdropClass} ${rightImage.failed ? "opacity-35" : ""}`}
                                onLoad={(e) => {
                                    if (!rightImage.isPreview) {
                                        onMeasuredSize?.(rightImage.id, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
                                    }
                                }}
                                onError={() => onImageError?.(rightImage.id)}
                            />
                        ) : !rightImage.failed ? (
                            <span role="status" className="viewer-stage-message" style={{ color: theme.node.muted }}>
                                正在加载图片…
                            </span>
                        ) : null}
                    </div>
                    <div
                        data-testid="canvas-image-slider-left-clip"
                        className="pointer-events-none absolute inset-0 flex items-center justify-center"
                        style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
                    >
                        {leftImage.url ? (
                            <img
                                src={leftImage.url}
                                alt={leftImage.label}
                                draggable={false}
                                data-viewer-backdrop={backdropMode}
                                className={`max-h-full max-w-full object-contain select-none ${backdropClass} ${leftImage.failed ? "opacity-35" : ""}`}
                                onLoad={(e) => {
                                    if (!leftImage.isPreview) {
                                        onMeasuredSize?.(leftImage.id, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
                                    }
                                }}
                                onError={() => onImageError?.(leftImage.id)}
                            />
                        ) : !leftImage.failed ? (
                            <span role="status" className="viewer-stage-message" style={{ color: theme.node.muted }}>
                                正在加载图片…
                            </span>
                        ) : null}
                    </div>
                    <div
                        data-slider-handle="true"
                        role="slider"
                        tabIndex={0}
                        aria-label="左右拖动对比滑杆"
                        aria-valuemin={2}
                        aria-valuemax={98}
                        aria-valuenow={Math.round(splitPercent)}
                        className="absolute inset-y-0 z-10 flex w-7 -translate-x-1/2 cursor-ew-resize items-center justify-center outline-none focus-visible:ring-2"
                        style={{ left: `${splitPercent}%`, touchAction: "none" }}
                        onPointerDown={(event) => {
                            event.stopPropagation();
                            splitDragRef.current = true;
                            try {
                                event.currentTarget.setPointerCapture(event.pointerId);
                            } catch {
                                // Synthetic or already-cancelled pointer ids cannot be captured.
                            }
                            updateSplitFromClientX(event.clientX);
                        }}
                        onPointerMove={(event) => {
                            if (splitDragRef.current) {
                                event.stopPropagation();
                                updateSplitFromClientX(event.clientX);
                            }
                        }}
                        onPointerUp={releaseSplitDrag}
                        onPointerCancel={releaseSplitDrag}
                        onLostPointerCapture={() => { splitDragRef.current = false; }}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowLeft") {
                                event.preventDefault();
                                setSplitPercent((v) => Math.max(2, v - 4));
                            } else if (event.key === "ArrowRight") {
                                event.preventDefault();
                                setSplitPercent((v) => Math.min(98, v + 4));
                            }
                        }}
                    >
                        <span className="h-full w-0.5 bg-white/95 shadow-[0_0_0_1px_rgba(0,0,0,0.38)]" />
                        <span className="absolute grid size-8 place-items-center rounded-full bg-white text-neutral-900 shadow-[0_4px_14px_rgba(0,0,0,0.35)]">
                            <MoveHorizontal className="size-4" />
                        </span>
                    </div>
                </div>
                <StageCornerTag tag="A" label={leftImage.label} isPrimary={leftImage.isPrimary} position="left" />
                <StageCornerTag tag="B" label={rightImage.label} isPrimary={rightImage.isPrimary} position="right" />
                {leftImage.failed || rightImage.failed ? (
                    <div className="pointer-events-none absolute inset-x-6 bottom-6 z-20 flex flex-wrap items-center justify-center gap-3">
                        {leftImage.failed ? (
                            <StageFailureCard label={`图 A（${leftImage.label}）原图读取失败`} itemId={leftImage.id} theme={theme} onRetryImage={onRetryImage} />
                        ) : null}
                        {rightImage.failed && rightImage.id !== leftImage.id ? (
                            <StageFailureCard label={`图 B（${rightImage.label}）原图读取失败`} itemId={rightImage.id} theme={theme} onRetryImage={onRetryImage} />
                        ) : null}
                    </div>
                ) : null}
            </div>
        );
    }

    return (
        <div
            ref={stageRef}
            data-testid="canvas-image-stage-single"
            className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden overscroll-contain p-6 select-none ${stageClass}`}
            style={{ cursor: panDragRef.current ? "grabbing" : "grab" }}
            onPointerDown={startPan}
            onPointerMove={movePan}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onLostPointerCapture={() => { panDragRef.current = null; }}
            onDoubleClick={() => { if (!regionSelectMode) onZoomPanChange(zoom > 1.05 ? 1 : 2, { x: 0, y: 0 }); }}
        >
            <div className="relative flex h-full w-full items-center justify-center" style={transformStyle}>
                <StageImageSurface
                    item={displayedSingle}
                    theme={theme}
                    backdropClass={backdropClass}
                    backdropMode={backdropMode}
                    imageRef={singleImageRef}
                    onMeasuredSize={onMeasuredSize}
                    onImageError={onImageError}
                />
            </div>
            {regionSelectMode && onQuoteMediaRegion ? (
                <CanvasMediaRegionSelector
                    active
                    mediaKind="image"
                    nodeId={regionSourceNodeId}
                    sourceLabel={regionSourceLabel || displayedSingle.label}
                    resetKey={`${displayedSingle.id}:${peekingPrimary ? 1 : 0}:${zoom}:${pan.x}:${pan.y}`}
                    getMediaElement={() => singleImageRef.current}
                    onQuoteRegion={onQuoteMediaRegion}
                    onExitMode={onExitRegionSelectMode}
                />
            ) : null}
            {displayedSingle.failed ? (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4">
                    <StageFailureCard label="原图读取失败，请检查网络或重试" itemId={displayedSingle.id} theme={theme} onRetryImage={onRetryImage} />
                </div>
            ) : null}
            {peekingPrimary ? (
                <div className="pointer-events-none absolute left-4 top-4 rounded-md bg-black/70 px-2.5 py-1 text-white backdrop-blur-md">
                    正在查看当前主图（松开恢复）
                </div>
            ) : null}
        </div>
    );
}

function StageImageSurface({
    item,
    theme,
    backdropClass,
    backdropMode,
    imageRef,
    onMeasuredSize,
    onImageError,
}: {
    item: ResolvedViewerImage;
    theme: CanvasTheme;
    backdropClass: string;
    backdropMode: CanvasImageBackdropMode;
    imageRef?: RefObject<HTMLImageElement | null>;
    onMeasuredSize?: (id: string, width: number, height: number) => void;
    onImageError?: (id: string) => void;
}) {
    return (
        <>
            {item.url ? (
                <img
                    ref={imageRef}
                    src={item.url}
                    alt={item.label}
                    draggable={false}
                    data-viewer-backdrop={backdropMode}
                    className={`max-h-full max-w-full object-contain select-none ${backdropClass} ${item.failed ? "opacity-35" : ""}`}
                    onLoad={(e) => {
                        if (!item.isPreview) {
                            onMeasuredSize?.(item.id, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
                        }
                    }}
                    onError={() => onImageError?.(item.id)}
                />
            ) : !item.failed ? (
                <span role="status" className="viewer-stage-message" style={{ color: theme.node.muted }}>
                    正在加载图片…
                </span>
            ) : null}
        </>
    );
}

function StageFailureCard({
    label,
    itemId,
    theme,
    onRetryImage,
}: {
    label: string;
    itemId: string;
    theme: CanvasTheme;
    onRetryImage?: (id: string) => void;
}) {
    return (
        <div
            data-testid="canvas-image-stage-error"
            className="viewer-stage-message pointer-events-auto flex flex-col items-center gap-2.5 px-5 py-4 text-center"
            onPointerDown={(e) => e.stopPropagation()}
        >
            <span style={{ color: theme.node.muted }}>
                {label}
            </span>
            {onRetryImage ? (
                <button
                    type="button"
                    data-testid="canvas-image-stage-retry"
                    className="viewer-tool viewer-retry"
                    onClick={() => onRetryImage(itemId)}
                >
                    <RefreshCw className="size-3.5" />
                    重新加载
                </button>
            ) : null}
        </div>
    );
}

function StageCornerTag({
    tag,
    label,
    isPrimary,
    position,
}: {
    tag: string;
    label: string;
    isPrimary?: boolean;
    position: "left" | "right";
}) {
    return (
        <div
            className={`pointer-events-none absolute top-3 z-20 inline-flex items-center gap-1.5 rounded-md bg-black/68 px-2.5 py-1 text-white backdrop-blur-md ${position === "left" ? "left-3" : "right-3"}`}
            style={{ fontVariantNumeric: "tabular-nums" }}
        >
            <span className="inline-grid size-4 place-items-center rounded bg-white/20">{tag}</span>
            <span>{label}</span>
            {isPrimary ? <span className="text-white/75">· 主图</span> : null}
        </div>
    );
}
