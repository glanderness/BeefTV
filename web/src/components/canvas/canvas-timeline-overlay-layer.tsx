import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { l } from "@/i18n";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { effectiveClipSpeed } from "@/lib/timeline/timeline-canonical-plan";
import {
    computeOverlayPreviewStyle,
    normalizeOverlayLayout,
    OVERLAY_PRESETS,
} from "@/lib/timeline/timeline-overlay";
import { getTimelinePreviewMediaSource } from "@/lib/timeline/timeline-view";
import { acquireCanvasVideoSource } from "@/services/canvas-video-source";
import { resolveImageUrl } from "@/services/image-storage";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip, TimelineOverlayLayout, TimelineOverlayShape } from "@/types/timeline";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { InputNumber } from "@/components/ui/base/input";

function matchesPreset(layout: TimelineOverlayLayout, presetLayout: TimelineOverlayLayout): boolean {
    if ((layout.shape || "rect") !== (presetLayout.shape || "rect")) return false;
    return (
        Math.abs(layout.x - presetLayout.x) <= 0.025
        && Math.abs(layout.y - presetLayout.y) <= 0.025
        && Math.abs(layout.width - presetLayout.width) <= 0.025
        && Math.abs(layout.height - presetLayout.height) <= 0.025
    );
}

function OverlayMediaBox({
    clip,
    nodes,
    playheadMs,
    playing,
    outW,
    outH,
    selected,
    onSelect,
    onUpdateOverlay,
}: {
    clip: TimelineClip;
    nodes: readonly CanvasNodeData[];
    playheadMs: number;
    playing: boolean;
    outW: number;
    outH: number;
    selected: boolean;
    onSelect?: () => void;
    onUpdateOverlay?: (next: TimelineOverlayLayout) => void;
}) {
    const { storageKey, fallback } = getTimelinePreviewMediaSource(clip, nodes);
    const key = JSON.stringify([clip.kind, storageKey, fallback]);
    const [url, setUrl] = useState("");
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const dragRef = useRef<{
        mode: "move" | "resize";
        startClientX: number;
        startClientY: number;
        frameW: number;
        frameH: number;
        origin: TimelineOverlayLayout;
    } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        let release: (() => void) | undefined;
        setUrl("");
        if (!storageKey && !fallback) return () => controller.abort();
        if (clip.kind === "video") {
            void acquireCanvasVideoSource(storageKey, fallback, controller.signal).then((source) => {
                if (controller.signal.aborted) {
                    source.release();
                    return;
                }
                release = source.release;
                setUrl(source.url);
            }).catch(() => {});
        } else {
            void resolveImageUrl(storageKey, fallback).then((resolved) => {
                if (!controller.signal.aborted && resolved) setUrl(resolved);
            }).catch(() => {});
        }
        return () => {
            controller.abort();
            release?.();
        };
    }, [clip.kind, fallback, key, storageKey]);

    useEffect(() => {
        const el = videoRef.current;
        if (!el || clip.kind !== "video" || !url) return;
        const speed = effectiveClipSpeed(clip.speed);
        el.playbackRate = speed;
        const localMs = Math.max(0, playheadMs - clip.startMs);
        const targetSec = ((clip.sourceStartMs || 0) + localMs * speed) / 1000;
        if (!playing || Math.abs(el.currentTime - targetSec) > 0.25) {
            try {
                el.currentTime = targetSec;
            } catch {
                // Metadata may still be loading.
            }
        }
        if (playing) {
            void el.play().catch(() => {});
        } else {
            el.pause();
        }
    }, [clip.kind, clip.sourceStartMs, clip.speed, clip.startMs, playing, playheadMs, url]);

    const layout = normalizeOverlayLayout(clip.overlay, clip.kind);
    const localMs = Math.max(0, playheadMs - clip.startMs);
    let fade = 1;
    if (clip.fadeInMs && clip.fadeInMs > 0 && localMs < clip.fadeInMs) {
        fade = Math.min(fade, localMs / clip.fadeInMs);
    }
    const remMs = clip.durationMs - localMs;
    if (clip.fadeOutMs && clip.fadeOutMs > 0 && remMs < clip.fadeOutMs) {
        fade = Math.min(fade, Math.max(0, remMs / clip.fadeOutMs));
    }

    const boxStyle = computeOverlayPreviewStyle(layout, outW, outH, fade);
    const fitClass = layout.shape === "circle" || clip.fitMode === "cover" ? "object-cover" : "object-contain";
    const interactive = !playing && Boolean(onUpdateOverlay);

    const startDrag = (mode: "move" | "resize", event: ReactPointerEvent<HTMLElement>) => {
        if (!interactive || event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        onSelect?.();
        const frameEl = event.currentTarget.closest<HTMLElement>("[data-timeline-output-frame]");
        const rect = frameEl?.getBoundingClientRect();
        if (!rect || rect.width < 20 || rect.height < 20) return;
        dragRef.current = {
            mode,
            startClientX: event.clientX,
            startClientY: event.clientY,
            frameW: rect.width,
            frameH: rect.height,
            origin: layout,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
    };

    const handleDragMove = (event: ReactPointerEvent<HTMLElement>) => {
        const drag = dragRef.current;
        if (!drag || !onUpdateOverlay) return;
        event.stopPropagation();
        const dx = (event.clientX - drag.startClientX) / drag.frameW;
        const dy = (event.clientY - drag.startClientY) / drag.frameH;
        if (drag.mode === "move") {
            const effW = drag.origin.shape === "circle"
                ? Math.min(drag.origin.width * outW, drag.origin.height * outH) / Math.max(1, outW)
                : drag.origin.width;
            const effH = drag.origin.shape === "circle"
                ? Math.min(drag.origin.width * outW, drag.origin.height * outH) / Math.max(1, outH)
                : drag.origin.height;
            const nextX = Math.max(0, Math.min(1 - effW, drag.origin.x + dx));
            const nextY = Math.max(0, Math.min(1 - effH, drag.origin.y + dy));
            onUpdateOverlay(normalizeOverlayLayout({ ...drag.origin, x: nextX, y: nextY }, clip.kind));
            return;
        }
        if (drag.origin.shape === "circle") {
            const basePx = Math.min(drag.origin.width * outW, drag.origin.height * outH);
            const deltaPx = Math.max(dx * outW, dy * outH);
            const nextPx = Math.max(Math.min(outW, outH) * 0.08, Math.min(Math.min(outW, outH) * 0.9, basePx + deltaPx));
            const nextW = Math.min(1 - drag.origin.x, nextPx / Math.max(1, outW));
            const nextH = Math.min(1 - drag.origin.y, nextPx / Math.max(1, outH));
            onUpdateOverlay(normalizeOverlayLayout({ ...drag.origin, width: nextW, height: nextH }, clip.kind));
            return;
        }
        const nextW = Math.max(0.06, Math.min(1 - drag.origin.x, drag.origin.width + dx));
        const nextH = Math.max(0.06, Math.min(1 - drag.origin.y, drag.origin.height + dy));
        onUpdateOverlay(normalizeOverlayLayout({ ...drag.origin, width: nextW, height: nextH }, clip.kind));
    };

    const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
        if (!dragRef.current) return;
        event.stopPropagation();
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    return (
        <div
            data-timeline-overlay-clip-id={clip.id}
            data-timeline-overlay-title={clip.title || ""}
            data-timeline-overlay-shape={layout.shape || "rect"}
            data-timeline-overlay-selected={selected ? "true" : "false"}
            className={interactive ? "pointer-events-auto cursor-move select-none" : "pointer-events-none"}
            style={{
                ...boxStyle,
                overflow: "visible",
                border: undefined,
                boxShadow: undefined,
            }}
            onPointerDown={(e) => startDrag("move", e)}
            onPointerMove={handleDragMove}
            onPointerUp={endDrag}
            onClick={(e) => {
                if (!interactive) return;
                e.stopPropagation();
                onSelect?.();
            }}
            title={interactive ? "直接拖动调整位置，拖拽右下角缩放大小" : undefined}
        >
            <div
                className="relative h-full w-full overflow-hidden"
                style={{
                    borderRadius: boxStyle.borderRadius,
                    border: boxStyle.border,
                    boxShadow: boxStyle.boxShadow,
                }}
            >
                {url && clip.kind === "video" ? (
                    <video
                        ref={videoRef}
                        src={url}
                        muted
                        playsInline
                        preload="auto"
                        className={`block h-full w-full ${fitClass}`}
                    />
                ) : url ? (
                    <img
                        src={url}
                        alt={clip.title || "叠层素材"}
                        className={`block h-full w-full ${fitClass}`}
                    />
                ) : null}
            </div>
            {interactive && selected ? (
                <>
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute -inset-[2px] border border-dashed border-sky-400/95"
                        style={{ borderRadius: layout.shape === "circle" ? "50%" : "6px" }}
                    />
                    <button
                        type="button"
                        data-testid="timeline-overlay-resize-handle"
                        aria-label="拖拽缩放叠层大小"
                        title="拖拽缩放大小"
                        className="absolute -bottom-1.5 -right-1.5 z-20 size-3.5 cursor-nwse-resize rounded-full border-2 border-white bg-sky-500 shadow"
                        onPointerDown={(e) => startDrag("resize", e)}
                        onPointerMove={handleDragMove}
                        onPointerUp={endDrag}
                        onClick={(e) => e.stopPropagation()}
                    />
                </>
            ) : null}
        </div>
    );
}

export function TimelineOverlayPreviewLayer({
    overlays,
    nodes,
    playheadMs,
    playing,
    outW,
    outH,
    selectedIds,
    onSelectClip,
    onUpdateClipOverlay,
}: {
    overlays: readonly TimelineClip[];
    nodes: readonly CanvasNodeData[];
    playheadMs: number;
    playing: boolean;
    outW: number;
    outH: number;
    selectedIds?: ReadonlySet<string>;
    onSelectClip?: (clipId: string) => void;
    onUpdateClipOverlay?: (clipId: string, next: TimelineOverlayLayout) => void;
}) {
    if (!overlays.length) return null;
    return (
        <div
            className={`pointer-events-none absolute inset-0 ${playing ? "z-[5]" : "z-[12]"}`}
            data-timeline-overlay-layer="true"
        >
            {overlays.map((clip) => (
                <OverlayMediaBox
                    key={clip.id}
                    clip={clip}
                    nodes={nodes}
                    playheadMs={playheadMs}
                    playing={playing}
                    outW={outW}
                    outH={outH}
                    selected={Boolean(selectedIds?.has(clip.id))}
                    onSelect={onSelectClip ? () => onSelectClip(clip.id) : undefined}
                    onUpdateOverlay={onUpdateClipOverlay ? (next) => onUpdateClipOverlay(clip.id, next) : undefined}
                />
            ))}
        </div>
    );
}

export function TimelineOverlayControls({
    clip,
    isOverlay,
    theme,
    outW = 1280,
    outH = 720,
    onToggleOverlay,
    onUpdateOverlay,
}: {
    clip: TimelineClip;
    isOverlay: boolean;
    theme: CanvasTheme;
    outW?: number;
    outH?: number;
    onToggleOverlay?: () => void;
    onUpdateOverlay: (next: TimelineOverlayLayout) => void;
}) {
    const layout = normalizeOverlayLayout(clip.overlay, clip.kind);
    const isCircle = layout.shape === "circle";
    const safeW = Math.max(1, outW);
    const safeH = Math.max(1, outH);
    const circleDiameterPct = Math.round((Math.min(layout.width * safeW, layout.height * safeH) / Math.min(safeW, safeH)) * 100);
    const patch = (partial: Partial<TimelineOverlayLayout>) => {
        onUpdateOverlay(normalizeOverlayLayout({ ...layout, ...partial }, clip.kind));
    };

    return (
        <>
            {onToggleOverlay ? (
                <span className="timeline-property col-span-2">
                    <span className="shrink-0 whitespace-nowrap font-medium" style={{ color: theme.node.muted }}>{l("层级", "Layer")}</span>
                    <SegmentedControl<"main" | "overlay">
                        size="sm"
                        aria-label={l("画面层级", "Layer")}
                        value={isOverlay ? "overlay" : "main"}
                        options={[
                            { value: "main", label: l("主画面", "Main") },
                            { value: "overlay", label: l("叠层 / 画中画", "Overlay / PiP") },
                        ]}
                        onChange={(next) => {
                            if ((next === "overlay") !== isOverlay) onToggleOverlay();
                        }}
                    />
                </span>
            ) : null}

            {isOverlay ? (
                <>
                    <span className="timeline-property col-span-2 w-full flex-wrap">
                        <span className="shrink-0 whitespace-nowrap font-medium" style={{ color: theme.node.muted }}>{l("快捷布局", "Layout")}</span>
                        <span className="flex flex-wrap items-center gap-1">
                            {OVERLAY_PRESETS.map((preset) => {
                                const active = matchesPreset(layout, preset.layout);
                                return (
                                    <button
                                        key={preset.id}
                                        type="button"
                                        data-testid={`timeline-overlay-preset-${preset.id}`}
                                        aria-pressed={active}
                                        onClick={() => onUpdateOverlay({ ...preset.layout })}
                                        className="rounded-md border px-2 py-0.5 text-xs font-medium transition hover:opacity-90"
                                        style={{
                                            borderColor: active ? theme.accent.primary : theme.toolbar.border,
                                            background: active ? theme.accent.primarySoft : theme.node.fill,
                                            color: active ? theme.accent.primary : theme.node.text,
                                        }}
                                    >
                                        {preset.label}
                                    </button>
                                );
                            })}
                        </span>
                    </span>

                    <span className="timeline-property col-span-2">
                        <span className="shrink-0 whitespace-nowrap font-medium" style={{ color: theme.node.muted }}>{l("形状", "Shape")}</span>
                        <SegmentedControl<TimelineOverlayShape>
                            size="sm"
                            aria-label={l("叠层形状", "Overlay shape")}
                            value={layout.shape || "rect"}
                            options={[
                                { value: "rect", label: l("矩形", "Rectangle") },
                                { value: "rounded", label: l("圆角", "Rounded") },
                                { value: "circle", label: l("圆形", "Circle") },
                            ]}
                            onChange={(shape) => patch({ shape, ...(shape === "circle" && !layout.borderWidth ? { borderWidth: 4, borderColor: "#FFFFFF" } : {}) })}
                        />
                    </span>

                    <span className="timeline-property">
                        <span className="font-medium" style={{ color: theme.node.muted }}>{l("位置 X", "Pos X")}</span>
                        <InputNumber
                            size="sm"
                            min={0}
                            max={96}
                            step={2}
                            suffix="%"
                            aria-label={l("叠层 X 坐标", "Overlay X position")}
                            className="w-[74px]"
                            value={Math.round(layout.x * 100)}
                            onChange={(v) => patch({ x: (v ?? 0) / 100 })}
                        />
                    </span>
                    <span className="timeline-property">
                        <span className="font-medium" style={{ color: theme.node.muted }}>{l("位置 Y", "Pos Y")}</span>
                        <InputNumber
                            size="sm"
                            min={0}
                            max={96}
                            step={2}
                            suffix="%"
                            aria-label={l("叠层 Y 坐标", "Overlay Y position")}
                            className="w-[74px]"
                            value={Math.round(layout.y * 100)}
                            onChange={(v) => patch({ y: (v ?? 0) / 100 })}
                        />
                    </span>

                    {isCircle ? (
                        <span className="timeline-property">
                            <span className="font-medium" style={{ color: theme.node.muted }}>{l("大小", "Size")}</span>
                            <InputNumber
                                size="sm"
                                min={10}
                                max={90}
                                step={2}
                                suffix="%"
                                aria-label={l("圆形画中画大小", "Circle PiP size")}
                                className="w-[74px]"
                                value={circleDiameterPct}
                                onChange={(v) => {
                                    const pct = Math.max(10, Math.min(90, v ?? 28)) / 100;
                                    const dPx = pct * Math.min(safeW, safeH);
                                    patch({ width: dPx / safeW, height: dPx / safeH });
                                }}
                            />
                        </span>
                    ) : (
                        <>
                            <span className="timeline-property">
                                <span className="font-medium" style={{ color: theme.node.muted }}>{l("宽", "W")}</span>
                                <InputNumber
                                    size="sm"
                                    min={4}
                                    max={100}
                                    step={2}
                                    suffix="%"
                                    aria-label={l("叠层宽度", "Overlay width")}
                                    className="w-[74px]"
                                    value={Math.round(layout.width * 100)}
                                    onChange={(v) => patch({ width: (v ?? 22) / 100 })}
                                />
                            </span>
                            <span className="timeline-property">
                                <span className="font-medium" style={{ color: theme.node.muted }}>{l("高", "H")}</span>
                                <InputNumber
                                    size="sm"
                                    min={4}
                                    max={100}
                                    step={2}
                                    suffix="%"
                                    aria-label={l("叠层高度", "Overlay height")}
                                    className="w-[74px]"
                                    value={Math.round(layout.height * 100)}
                                    onChange={(v) => patch({ height: (v ?? 22) / 100 })}
                                />
                            </span>
                        </>
                    )}

                    <span className="timeline-property">
                        <span className="font-medium" style={{ color: theme.node.muted }}>{l("不透明度", "Opacity")}</span>
                        <InputNumber
                            size="sm"
                            min={10}
                            max={100}
                            step={5}
                            suffix="%"
                            aria-label={l("叠层不透明度", "Overlay opacity")}
                            className="w-[74px]"
                            value={Math.round((layout.opacity ?? 1) * 100)}
                            onChange={(v) => patch({ opacity: (v ?? 100) / 100 })}
                        />
                    </span>
                </>
            ) : null}
        </>
    );
}
