import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, MousePointerClick, MoveHorizontal, Sparkles, Type, X } from "lucide-react";

import { isTextEditableTarget } from "@/lib/backspace-navigation-guard";
import type { InteractiveTourDefinition, InteractiveTourGesture, InteractiveTourPlacement } from "./tour-catalog";
import { useInteractiveTourStore } from "./tour-store";
import "./interactive-tour.css";

type SpotlightRect = {
    top: number;
    left: number;
    width: number;
    height: number;
};

const CARD_WIDTH = 344;
const CARD_HEIGHT_FALLBACK = 186;
const VIEWPORT_MARGIN = 16;
const SPOTLIGHT_PAD = 6;

function findVisibleTargetElement(targetId: string): HTMLElement | null {
    if (typeof document === "undefined" || !targetId) return null;
    try {
        const escaped =
            typeof CSS !== "undefined" && typeof CSS.escape === "function"
                ? CSS.escape(targetId)
                : targetId.replace(/["\\\r\n\f]/g, "\\$&");
        const candidates = document.querySelectorAll<HTMLElement>(`[data-tour-id="${escaped}"]`);
        for (let i = candidates.length - 1; i >= 0; i -= 1) {
            const el = candidates[i];
            const rect = el.getBoundingClientRect();
            if (rect.width > 4 && rect.height > 4) {
                return el;
            }
        }
    } catch {
        return null;
    }
    return null;
}

function measureSpotlight(el: HTMLElement | null): SpotlightRect | null {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 4 || rect.height <= 4) return null;
    return {
        top: Math.max(4, Math.round(rect.top - SPOTLIGHT_PAD)),
        left: Math.max(4, Math.round(rect.left - SPOTLIGHT_PAD)),
        width: Math.round(rect.width + SPOTLIGHT_PAD * 2),
        height: Math.round(rect.height + SPOTLIGHT_PAD * 2),
    };
}

function rectsEqual(a: SpotlightRect | null, b: SpotlightRect | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

function computeCardPosition(
    spot: SpotlightRect | null,
    placement: InteractiveTourPlacement,
    vw: number,
    vh: number,
    cardHeight: number,
    gesture: InteractiveTourGesture = "click",
): { top: number; left: number } {
    const cardW = Math.min(CARD_WIDTH, vw - VIEWPORT_MARGIN * 2);
    const cardH = Math.max(120, cardHeight || CARD_HEIGHT_FALLBACK);
    if (!spot) {
        return {
            top: Math.max(VIEWPORT_MARGIN, Math.round((vh - cardH) / 2)),
            left: Math.max(VIEWPORT_MARGIN, Math.round((vw - cardW) / 2)),
        };
    }

    const gap = gesture === "drag" ? 44 : 18;
    const clampX = (x: number) => Math.max(VIEWPORT_MARGIN, Math.min(vw - cardW - VIEWPORT_MARGIN, Math.round(x)));
    const clampY = (y: number) => Math.max(VIEWPORT_MARGIN, Math.min(vh - cardH - VIEWPORT_MARGIN, Math.round(y)));
    const centerX = spot.left + spot.width / 2 - cardW / 2;
    const centerY = spot.top + spot.height / 2 - cardH / 2;

    const spaceBelow = vh - (spot.top + spot.height);
    const spaceAbove = spot.top;
    const spaceLeft = spot.left;
    const spaceRight = vw - (spot.left + spot.width);

    const resolved: Exclude<InteractiveTourPlacement, "auto"> =
        placement !== "auto"
            ? placement
            : spaceBelow >= cardH + gap + 12
              ? "bottom"
              : spaceAbove >= cardH + gap + 12
                ? "top"
                : spaceLeft >= cardW + gap + 12
                  ? "left"
                  : spaceRight >= cardW + gap + 12
                    ? "right"
                    : spaceBelow >= spaceAbove
                      ? "bottom"
                      : "top";

    switch (resolved) {
        case "top":
            return { top: clampY(spot.top - cardH - gap), left: clampX(centerX) };
        case "bottom":
            return { top: clampY(spot.top + spot.height + gap), left: clampX(centerX) };
        case "left":
            return { top: clampY(centerY), left: clampX(spot.left - cardW - gap) };
        case "right":
            return { top: clampY(centerY), left: clampX(spot.left + spot.width + gap) };
    }
}

export function InteractiveTourOverlay({
    previewState,
}: {
    previewState?: {
        activeTour: InteractiveTourDefinition;
        stepIndex: number;
        source?: "user" | "agent";
    };
} = {}) {
    const maskId = useId();
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const cardRef = useRef<HTMLDivElement | null>(null);
    const storeActiveTour = useInteractiveTourStore((s) => s.activeTour);
    const storeStepIndex = useInteractiveTourStore((s) => s.stepIndex);
    const storeSource = useInteractiveTourStore((s) => s.source);
    const nextStep = useInteractiveTourStore((s) => s.nextStep);
    const prevStep = useInteractiveTourStore((s) => s.prevStep);
    const stopTour = useInteractiveTourStore((s) => s.stopTour);

    const activeTour = previewState?.activeTour ?? storeActiveTour;
    const stepIndex = previewState ? previewState.stepIndex : storeStepIndex;
    const source = previewState?.source ?? storeSource;

    const step = activeTour?.steps[stepIndex] ?? null;
    const [spot, setSpot] = useState<SpotlightRect | null>(null);
    const [cardHeight, setCardHeight] = useState<number>(CARD_HEIGHT_FALLBACK);
    const [viewport, setViewport] = useState(() => ({
        w: typeof window !== "undefined" ? window.innerWidth : 1280,
        h: typeof window !== "undefined" ? window.innerHeight : 800,
    }));

    // Clean up global tour state when leaving the canvas route.
    useEffect(() => {
        if (previewState) return;
        return () => {
            useInteractiveTourStore.getState().stopTour();
        };
    }, [previewState]);

    const syncGeometry = useCallback(() => {
        if (!step) {
            setSpot((prev) => (prev === null ? prev : null));
            return;
        }
        const nextSpot = measureSpotlight(findVisibleTargetElement(step.target));
        setSpot((prev) => (rectsEqual(prev, nextSpot) ? prev : nextSpot));

        const nextW = window.innerWidth;
        const nextH = window.innerHeight;
        setViewport((prev) => (prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH }));

        const measuredCardH = Math.round(cardRef.current?.getBoundingClientRect().height || 0);
        if (measuredCardH > 80) {
            setCardHeight((prev) => (prev === measuredCardH ? prev : measuredCardH));
        }
    }, [step]);

    useLayoutEffect(() => {
        syncGeometry();
    }, [syncGeometry]);

    // Live track target position across layout changes while ignoring mutations inside our own overlay.
    useEffect(() => {
        if (!step || previewState) return;
        let rafId = 0;
        const schedule = () => {
            if (rafId) return;
            rafId = requestAnimationFrame(() => {
                rafId = 0;
                syncGeometry();
            });
        };
        const observer = new MutationObserver((records) => {
            const root = overlayRef.current;
            const external = records.some((r) => !root || !root.contains(r.target));
            if (external) schedule();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        window.addEventListener("resize", schedule, { passive: true });
        window.addEventListener("scroll", schedule, true);
        const settleTimer = window.setInterval(syncGeometry, 400);

        return () => {
            if (rafId) cancelAnimationFrame(rafId);
            observer.disconnect();
            window.removeEventListener("resize", schedule);
            window.removeEventListener("scroll", schedule, true);
            window.clearInterval(settleTimer);
        };
    }, [previewState, step, syncGeometry]);

    // Document-level capture delegation so async-mounted targets (e.g. lazy 3D Director Stage) auto-advance cleanly.
    useEffect(() => {
        if (!step || previewState) return;
        if (step.gesture === "type" || step.gesture === "drag") return;
        let advanceTimer: number | null = null;
        const onDocumentClick = (event: MouseEvent) => {
            if (!(event.target instanceof Element)) return;
            if (overlayRef.current?.contains(event.target)) return;
            const matched = event.target.closest("[data-tour-id]");
            if (matched?.getAttribute("data-tour-id") !== step.target) return;
            if (advanceTimer !== null) window.clearTimeout(advanceTimer);
            advanceTimer = window.setTimeout(() => {
                useInteractiveTourStore.getState().nextStep();
            }, 220);
        };
        document.addEventListener("click", onDocumentClick, true);
        return () => {
            document.removeEventListener("click", onDocumentClick, true);
            if (advanceTimer !== null) window.clearTimeout(advanceTimer);
        };
    }, [previewState, step, stepIndex]);

    // Escape closes ONLY the tour; ArrowLeft/ArrowRight skip when editing text or IME composing.
    useEffect(() => {
        if (!activeTour || previewState) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                stopTour();
                return;
            }
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (isTextEditableTarget(event.target) || isTextEditableTarget(document.activeElement)) return;
            if (event.key === "ArrowRight") {
                event.preventDefault();
                nextStep();
            } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                prevStep();
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [activeTour, nextStep, prevStep, previewState, stopTour]);

    if (!activeTour || !step) return null;

    const total = activeTour.steps.length;
    const isFirst = stepIndex === 0;
    const isLast = stepIndex === total - 1;
    const gesture = step.gesture || "click";
    const cardPos = computeCardPosition(spot, step.placement || "auto", viewport.w, viewport.h, cardHeight, gesture);

    const content = (
        <div
            ref={overlayRef}
            data-testid="interactive-tour-overlay"
            data-tour-active-id={activeTour.id}
            data-tour-step-index={stepIndex}
            className="beeftv-tour-root"
            role="dialog"
            aria-label={activeTour.title}
        >
            {/* Soft dimmed backdrop with live rounded spotlight cutout */}
            <svg
                className="beeftv-tour-backdrop"
                viewBox={`0 0 ${viewport.w} ${viewport.h}`}
                preserveAspectRatio="none"
                aria-hidden="true"
            >
                <defs>
                    <mask id={maskId}>
                        <rect x="0" y="0" width={viewport.w} height={viewport.h} fill="white" />
                        {spot ? (
                            <rect
                                x={spot.left}
                                y={spot.top}
                                width={spot.width}
                                height={spot.height}
                                rx="14"
                                ry="14"
                                fill="black"
                            />
                        ) : null}
                    </mask>
                </defs>
                <rect
                    x="0"
                    y="0"
                    width={viewport.w}
                    height={viewport.h}
                    fill="rgba(6, 9, 14, 0.56)"
                    mask={`url(#${maskId})`}
                />
            </svg>

            {/* Glowing spotlight ring + animated gesture cue */}
            {spot ? (
                <>
                    <div
                        data-testid="interactive-tour-spotlight"
                        className="beeftv-tour-ring"
                        style={{
                            top: spot.top,
                            left: spot.left,
                            width: spot.width,
                            height: spot.height,
                        }}
                    />

                    {gesture === "click" ? (
                        <div
                            className="beeftv-tour-gesture-click"
                            style={{
                                top: spot.top + spot.height - 8,
                                left: spot.left + spot.width - 10,
                            }}
                            aria-hidden="true"
                        >
                            <span className="beeftv-tour-gesture-ripple" />
                            <span className="grid size-7 place-items-center rounded-full bg-sky-500 text-white">
                                <MousePointerClick className="size-4" />
                            </span>
                        </div>
                    ) : null}

                    {gesture === "drag" ? (
                        <div
                            className="beeftv-tour-gesture-drag-track"
                            style={{
                                top: spot.top + spot.height + 10,
                                left: Math.max(16, Math.min(viewport.w - 120, spot.left + spot.width / 2 - 48)),
                            }}
                            aria-hidden="true"
                        >
                            <svg width="96" height="12" viewBox="0 0 96 12" fill="none">
                                <path
                                    d="M6 6H90"
                                    stroke="var(--status-loading, currentColor)"
                                    strokeWidth="2"
                                    strokeDasharray="4 4"
                                    strokeLinecap="round"
                                />
                            </svg>
                            <span className="beeftv-tour-gesture-drag-dot grid size-6 place-items-center rounded-full bg-sky-500 text-white">
                                <MoveHorizontal className="size-3.5" />
                            </span>
                        </div>
                    ) : null}

                    {gesture === "type" ? (
                        <div
                            className="beeftv-tour-gesture-click"
                            style={{
                                top: spot.top - 10,
                                left: spot.left + 12,
                            }}
                            aria-hidden="true"
                        >
                            <span className="grid size-6 place-items-center rounded-full bg-sky-500 text-white">
                                <Type className="size-3.5" />
                            </span>
                        </div>
                    ) : null}
                </>
            ) : null}

            {/* Floating Coach Card */}
            <div
                ref={cardRef}
                data-testid="interactive-tour-card"
                data-canvas-no-zoom="true"
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                className="beeftv-tour-card flex flex-col gap-2.5 p-3.5 text-[12px]"
                style={{ top: cardPos.top, left: cardPos.left }}
                aria-live="polite"
            >
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sky-600 dark:text-sky-300">
                        <Sparkles className="size-3.5" />
                        <span>{source === "agent" ? `助手指引 · ${activeTour.title}` : activeTour.title}</span>
                    </span>
                    <button
                        type="button"
                        aria-label="关闭互动教程"
                        onClick={stopTour}
                        className="grid size-6 place-items-center rounded-full opacity-70 transition-opacity hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500"
                    >
                        <X className="size-3.5" />
                    </button>
                </div>

                <div className="flex flex-col gap-1">
                    <div className="text-[14px] font-semibold tracking-tight">{step.title}</div>
                    <p className="text-[12px] leading-relaxed opacity-80">
                        {spot ? step.body : step.fallbackHint || step.body}
                    </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-1.5" aria-label={`第 ${stepIndex + 1} 步，共 ${total} 步`}>
                        {activeTour.steps.map((item, idx) => (
                            <span
                                key={`${item.target}-${idx}`}
                                className="h-1.5 rounded-full transition-all"
                                style={{
                                    width: idx === stepIndex ? 18 : 6,
                                    background:
                                        idx === stepIndex
                                            ? "var(--status-loading, currentColor)"
                                            : "var(--border)",
                                }}
                            />
                        ))}
                        <span className="ml-1 text-[11px] tabular-nums opacity-65">
                            {stepIndex + 1}/{total}
                        </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                        {!isFirst ? (
                            <button
                                type="button"
                                onClick={prevStep}
                                className="inline-flex h-7 items-center gap-0.5 rounded-lg border px-2 text-[11px] font-medium transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500"
                                style={{ borderColor: "var(--border)" }}
                            >
                                <ChevronLeft className="size-3.5" />
                                <span>上一步</span>
                            </button>
                        ) : null}
                        <button
                            type="button"
                            onClick={nextStep}
                            className="inline-flex h-7 items-center gap-0.5 rounded-lg bg-sky-500 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-sky-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500"
                        >
                            <span>{isLast ? "完成" : "下一步"}</span>
                            {!isLast ? <ChevronRight className="size-3.5" /> : null}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );

    if (!previewState && typeof document !== "undefined" && document.body) {
        return createPortal(content, document.body);
    }
    return content;
}
