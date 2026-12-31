import { GripVertical, LayoutDashboard, RotateCcw } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { useCanvasOverlayLayer } from "./canvas-overlay-layer";
import { useI18n } from "@/i18n";

type Point = { x: number; y: number };
type Drag = { id: number; start: Point; origin: Point; previous: Point | null };

const inset = 8;
const barHeight = 32;
const clamp = (value: number, max: number) => Math.max(inset, Math.min(value, max - inset));

export function CanvasOutlineDock({ open, onOpenChange, panelId, count, children }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    panelId: string;
    count: number;
    children: ReactNode;
}) {
    const { l } = useI18n();
    const dock = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const drag = useRef<Drag | null>(null);
    const moved = useRef(false);
    const [position, setPosition] = useState<Point | null>(null);
    const [bounds, setBounds] = useState({ width: 272, height: 0, left: inset, top: 48, barWidth: 0 });
    const { bringToFront, zIndex } = useCanvasOverlayLayer("outline-panel", "var(--z-panel)");

    useLayoutEffect(() => {
        const element = dock.current;
        const stage = element?.offsetParent;
        if (!element || !stage) return;
        const title = stage.closest("[data-canvas-editor]")?.querySelector(".canvas-topbar-project-cluster");
        const bar = element.querySelector<HTMLElement>(".canvas-outline-bar");
        const measure = () => {
            const area = stage.getBoundingClientRect();
            const box = title?.getBoundingClientRect();
            setBounds({
                width: area.width,
                height: area.height,
                left: box ? box.left - area.left : inset,
                top: box ? box.bottom - area.top + inset : 48,
                barWidth: bar?.offsetWidth ?? element.offsetWidth,
            });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(stage);
        if (bar) observer.observe(bar, { box: "border-box" });
        if (title) {
            observer.observe(title, { box: "border-box" });
            // The macOS titlebar animates its left padding when the sidebar toggles.
            const toolbar = title.closest(".canvas-topbar");
            if (toolbar) observer.observe(toolbar);
        }
        return () => observer.disconnect();
    }, []);

    const left = position ? clamp(position.x, bounds.width - bounds.barWidth) : bounds.left;
    const top = position ? clamp(position.y, bounds.height - barHeight) : bounds.top;
    const panelWidth = Math.min(256, bounds.width - inset * 2);
    const above = position && top > (bounds.height - barHeight) / 2 && bounds.height - top < 320;
    const style: CSSProperties = {
        left,
        "--outline-panel-width": `${panelWidth}px`,
        zIndex: open || position ? zIndex : undefined,
        "--outline-top": `${top}px`,
        "--outline-offset": `${Math.min(0, bounds.width - inset - panelWidth - left)}px`,
        ...(position && {
            top: above ? inset : top,
            bottom: above ? bounds.height - top - barHeight : inset,
            flexDirection: above ? "column-reverse" : "column",
        }),
    } as CSSProperties;

    const reset = () => {
        setPosition(null);
        trigger.current?.focus({ preventScroll: true });
    };

    return (
        <div ref={dock} className="canvas-outline-dock" data-open={open} style={style} onPointerDownCapture={bringToFront}>
            <div className="canvas-outline-bar" data-canvas-no-zoom="true">
                <button
                    ref={trigger}
                    type="button"
                    className="canvas-outline-trigger"
                    aria-label={l("画布总览", "Canvas Outline")}
                    aria-expanded={open}
                    aria-controls={open ? panelId : undefined}
                    aria-description={l("拖动调整位置，按 Home 恢复默认位置", "Drag to reposition, press Home to reset")}
                    onPointerDown={event => {
                        if (!event.isPrimary || event.button !== 0) return;
                        const area = dock.current!.offsetParent!.getBoundingClientRect();
                        const box = event.currentTarget.getBoundingClientRect();
                        drag.current = {
                            id: event.pointerId,
                            start: { x: event.clientX, y: event.clientY },
                            origin: { x: box.left - area.left, y: box.top - area.top },
                            previous: position,
                        };
                        moved.current = false;
                        event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={event => {
                        const active = drag.current;
                        if (!active || active.id !== event.pointerId) return;
                        const dx = event.clientX - active.start.x;
                        const dy = event.clientY - active.start.y;
                        if (!moved.current && Math.hypot(dx, dy) < 4) return;
                        moved.current = true;
                        setPosition({ x: active.origin.x + dx, y: active.origin.y + dy });
                    }}
                    onPointerCancel={event => {
                        if (drag.current?.id === event.pointerId) setPosition(drag.current.previous);
                    }}
                    onLostPointerCapture={event => {
                        if (drag.current?.id === event.pointerId) drag.current = null;
                    }}
                    onKeyDown={event => {
                        if (event.key === "Home") {
                            event.preventDefault();
                            reset();
                        }
                    }}
                    onClick={event => {
                        if (event.detail && moved.current) return;
                        if (!open) bringToFront();
                        onOpenChange(!open);
                    }}
                >
                    {(!position || !count) && <LayoutDashboard size={15} aria-hidden="true" />}
                    <span className="canvas-outline-label">{l("画布总览", "Canvas Outline")}</span>
                    {count > 0 && <span className="canvas-outline-trigger-count" title={l(`${count} 个节点`, `${count} nodes`)}>{count > 99 ? "99+" : count}</span>}
                    {!position && !count && <GripVertical size={14} className="canvas-outline-grip" aria-hidden="true" />}
                </button>
                {position && (
                    <button type="button" className="canvas-outline-reset" aria-label={l("恢复总览位置", "Reset outline position")} title={l("恢复总览位置", "Reset outline position")} onClick={reset}>
                        <RotateCcw size={14} aria-hidden="true" />
                    </button>
                )}
            </div>
            {children}
        </div>
    );
}
