import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { wheelDeltaToPixels } from "@/lib/canvas/canvas-wheel";
import { assetSupportsTransparency } from "@/lib/media-transparency";
import type { ImageAsset } from "@/stores/asset-types";
import { Button } from "@/components/ui/base/buttons";

const FIT = { scale: 1, x: 0, y: 0 };
const MAX_SCALE = 4;
type View = typeof FIT;

function measure(viewer: HTMLElement) {
    const img = viewer.querySelector("img");
    const { clientWidth: width, clientHeight: height } = viewer;
    if (!img?.naturalWidth || !img.naturalHeight || !width || !height) return null;
    // object-fit: contain may leave gutters inside the full-size image element.
    const original = Math.max(img.naturalWidth / width, img.naturalHeight / height);
    return { width, height, original, fittedWidth: img.naturalWidth / original, fittedHeight: img.naturalHeight / original };
}

type Frame = NonNullable<ReturnType<typeof measure>>;

function constrain({ scale, x, y }: View, frame: Frame): View {
    if (scale <= 1) return FIT;
    const dx = Math.max(0, (frame.fittedWidth * scale - frame.width) / 2);
    const dy = Math.max(0, (frame.fittedHeight * scale - frame.height) / 2);
    return { scale, x: Math.min(dx, Math.max(-dx, x)), y: Math.min(dy, Math.max(-dy, y)) };
}

function zoom(view: View, frame: Frame, factor: number, x = 0, y = 0) {
    // A large original may exceed the normal wheel limit. Allow a gradual return from it.
    const scale = Math.min(Math.max(MAX_SCALE, view.scale), Math.max(1, view.scale * factor));
    if (scale === view.scale) return view;
    const ratio = scale / view.scale;
    return constrain({ scale, x: x + (view.x - x) * ratio, y: y + (view.y - y) * ratio }, frame);
}

export function AssetImageZoom({ asset }: { asset: ImageAsset }) {
    const viewerRef = useRef<HTMLDivElement>(null);
    const drag = useRef<{ id: number; x: number; y: number } | null>(null);
    const [view, setView] = useState(FIT);
    const [frame, setFrame] = useState<Frame | null>(null);
    const [retry, setRetry] = useState(0);
    const showAlphaChecker = assetSupportsTransparency(asset);

    useEffect(() => {
        const viewer = viewerRef.current!;
        const update = () => {
            const next = measure(viewer);
            setFrame(next);
            setView(current => next ? constrain(current, next) : FIT);
        };
        const observer = new ResizeObserver(update);
        observer.observe(viewer);
        viewer.addEventListener("load", update, true);
        update();
        return () => {
            observer.disconnect();
            viewer.removeEventListener("load", update, true);
        };
    }, []);

    useEffect(() => {
        const viewer = viewerRef.current!;
        if (!frame) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            if (drag.current || !event.deltaY || (event.target as Element).closest(".asset-zoom-controls")) return;
            const delta = Math.max(-100, Math.min(100, wheelDeltaToPixels(event.deltaY, event.deltaMode)));
            const rect = viewer.getBoundingClientRect();
            const x = event.clientX - rect.left - rect.width / 2;
            const y = event.clientY - rect.top - rect.height / 2;
            setView(current => zoom(current, frame, Math.exp(-delta * 0.00065), x, y));
        };
        viewer.addEventListener("wheel", wheel, { passive: false });
        return () => viewer.removeEventListener("wheel", wheel);
    }, [frame]);

    return (
        <div
            ref={viewerRef}
            className="asset-zoom-viewer"
            data-zoomed={view.scale > 1 || undefined}
            onPointerDown={event => {
                if (!frame || view.scale <= 1 || event.button !== 0 || !event.isPrimary || (event.target as Element).closest(".asset-zoom-controls, button")) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
            }}
            onPointerMove={event => {
                const last = drag.current;
                if (!frame || last?.id !== event.pointerId) return;
                const dx = event.clientX - last.x;
                const dy = event.clientY - last.y;
                last.x = event.clientX;
                last.y = event.clientY;
                setView(current => constrain({ ...current, x: current.x + dx, y: current.y + dy }, frame));
            }}
            onLostPointerCapture={event => {
                if (drag.current?.id === event.pointerId) drag.current = null;
            }}
        >
            <CachedResourceImage
                key={`${asset.id}:${retry}`}
                storageKey={asset.data.storageKey}
                src={asset.data.dataUrl || asset.coverUrl}
                draggable={false}
                alt={asset.title}
                eager
                decoding="async"
                className={showAlphaChecker ? "asset-archive-preview-media asset-zoom-image media-alpha-checker" : "asset-archive-preview-media asset-zoom-image"}
                style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
                loadingFallback={<span className="text-sm text-white/65">正在加载图片…</span>}
                fallback={<div className="grid justify-items-center gap-3 text-sm text-white/75"><span>图片加载失败，请重试。</span><Button size="sm" onClick={() => setRetry((value) => value + 1)}>重试</Button></div>}
            />
            <div className="asset-zoom-controls" data-canvas-no-zoom>
                <button type="button" title="缩小" aria-label="缩小" disabled={!frame || view.scale <= 1}
                    onClick={() => frame && setView(current => zoom(current, frame, 1 / 1.25))}><ZoomOut className="size-4" /></button>
                <button type="button" title="恢复适应" aria-label="恢复适应" onClick={() => setView(FIT)}>{Math.round(view.scale * 100)}%</button>
                <button type="button" title="放大" aria-label="放大" disabled={!frame || view.scale >= MAX_SCALE}
                    onClick={() => frame && setView(current => zoom(current, frame, 1.25))}><ZoomIn className="size-4" /></button>
                <button type="button" title="查看原图尺寸" aria-label="查看原图尺寸" disabled={!frame || frame.original <= 1}
                    onClick={() => frame && setView({ ...FIT, scale: frame.original })}><Maximize2 className="size-4" /></button>
            </div>
        </div>
    );
}
