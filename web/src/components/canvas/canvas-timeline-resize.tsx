import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { l } from "@/i18n";

type SplitBounds = { value: number; min: number; max: number };

export function TimelineResizeHandle({ className, label, axis, measure, onResize }: {
    className: string;
    label: string;
    axis: "horizontal" | "vertical";
    measure: () => SplitBounds | null;
    onResize: (size: number | null) => void;
}) {
    const [bounds, setBounds] = useState<SplitBounds | null>(null);
    const drag = useRef<{ pointerId: number; start: number; size: number } | null>(null);
    const columns = axis === "horizontal";
    const update = (value: number, limits: SplitBounds) => {
        const size = Math.max(limits.min, Math.min(limits.max, Math.round(value)));
        setBounds({ ...limits, value: size });
        onResize(size);
    };

    return (
        <button type="button" role="separator" className={`timeline-resize-handle ${className}`}
            aria-label={label} title={l(`${label}，双击恢复`, `${label} (double-click to reset)`)}
            aria-orientation={columns ? "vertical" : "horizontal"}
            aria-valuemin={bounds?.min}
            aria-valuemax={bounds?.max}
            aria-valuenow={bounds ? Math.round(bounds.value) : undefined}
            onFocus={() => setBounds(measure())}
            onDoubleClick={() => {
                onResize(null);
                requestAnimationFrame(() => setBounds(measure()));
            }}
            onKeyDown={(event) => {
                const limits = measure();
                if (!limits) return;
                const lower = columns ? "ArrowLeft" : "ArrowDown";
                const higher = columns ? "ArrowRight" : "ArrowUp";
                if (![lower, higher, "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const step = event.shiftKey ? 32 : 8;
                const next = event.key === "Home" ? limits.min : event.key === "End" ? limits.max
                    : limits.value + (event.key === higher ? step : -step);
                update(next, limits);
            }}
            onPointerDown={(event) => {
                if (event.button !== 0) return;
                const limits = measure();
                if (!limits) return;
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                drag.current = { pointerId: event.pointerId, start: columns ? event.clientX : -event.clientY, size: limits.value };
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
                const start = drag.current;
                if (!start || start.pointerId !== event.pointerId) return;
                const limits = measure();
                if (limits) update(start.size + (columns ? event.clientX : -event.clientY) - start.start, limits);
            }}
            onLostPointerCapture={() => { drag.current = null; }}
        >
            <span aria-hidden="true" />
        </button>
    );
}

export function CanvasTimelineWorkspace({ preview, children }: { preview: ReactNode; children: ReactNode }) {
    const areaRef = useRef<HTMLDivElement>(null);
    const [trackHeight, setTrackHeight] = useState<number | null>(null);
    return (
        <div ref={areaRef} className="timeline-editor-scroll flex min-h-0 flex-1 flex-col overflow-y-auto"
            data-sized={trackHeight !== null}
            style={trackHeight === null ? undefined : { "--tl-track-height": `${trackHeight}px` } as CSSProperties}>
            {preview}
            <TimelineResizeHandle className="timeline-height-divider" axis="vertical" label={l("调整轨道区高度", "Resize track area height")}
                measure={() => {
                    const area = areaRef.current;
                    const tracks = area?.querySelector<HTMLElement>(".timeline-editor-tracks");
                    const player = area?.querySelector<HTMLElement>(".timeline-player");
                    if (!tracks || !player) return null;
                    const value = tracks.offsetHeight;
                    const min = 120;
                    const room = window.innerWidth > 767
                        ? value + Math.max(0, player.offsetHeight - 154)
                        : Number.POSITIVE_INFINITY;
                    const max = Math.max(min, Math.floor(Math.min(420, window.innerHeight * 0.55, room)));
                    return { value, min, max };
                }}
                onResize={setTrackHeight}
            />
            {children}
        </div>
    );
}
