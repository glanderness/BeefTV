import {
    cloneElement,
    isValidElement,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type CSSProperties,
    type DOMAttributes,
    type ReactNode,
    type Ref,
    type RefCallback,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

/**
 * Tooltip — 气泡提示（自研，portal + 视口感知定位，零 AntD 依赖）。
 *
 * - API 对齐 AntD Tooltip 常用子集（title/placement/delay/closeDelay/open/onOpenChange/trigger/shouldCloseOnPress/children），
 *   title 为空时不渲染浮层，但仍会透传外层 Popover/Popconfirm/Dropdown 注入的 ref 与事件属性。
 * - 不依赖 RAC <Focusable> / TooltipTriggerStateContext，彻底避免对 <span> / 自定义按钮误报 ARIA 告警，
 *   也避免按 Esc 后因 interactionModality 锁死导致悬停不显示。
 * - 禁用原生元素自动补 inline-flex 包装承载悬停/聚焦；非禁用单元素直接克隆挂事件与 ref。
 * - 样式只吃语义 token：bg-surface-strong + text-foreground + border-border + elevation-overlay，
 *   遵守 prefers-reduced-motion 与应用内 .no-motion。
 * 对标：AntD Tooltip、macOS Help Tag。
 */

export type TooltipPlacement = "top" | "topLeft" | "topRight" | "bottom" | "bottomLeft" | "bottomRight" | "left" | "right";

export interface TooltipProps {
    title?: ReactNode;
    placement?: TooltipPlacement;
    /** 悬停延迟 ms（默认 300） */
    delay?: number;
    /** 移出关闭延迟 ms（默认 0） */
    closeDelay?: number;
    /** 受控显隐 */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** 触发方式（默认 hover + focus） */
    trigger?: "hover" | "focus" | Array<"hover" | "focus">;
    /** 按下触发元素时是否立即收起（默认 true，对齐 AntD / macOS Help Tag） */
    shouldCloseOnPress?: boolean;
    className?: string;
    /** 自定义内层内容容器类名（传入时外层浮层不再叠加默认底色与边框） */
    contentClassName?: string;
    children: ReactNode;
    ref?: Ref<unknown>;
    /** 透传来自外层 Popover / Dropdown / Popconfirm 的事件与 ARIA 属性 */
    [key: string]: unknown;
}

const OFFSET = 6;
const VIEWPORT_MARGIN = 8;

function assignRef(ref: Ref<unknown> | undefined, value: unknown) {
    if (!ref) return;
    if (typeof ref === "function") ref(value);
    else if (typeof ref === "object" && "current" in ref) (ref as { current: unknown }).current = value;
}

function mergeRefs(...refs: Array<Ref<unknown> | undefined>): RefCallback<unknown> | undefined {
    const active = refs.filter(Boolean);
    if (active.length === 0) return undefined;
    if (active.length === 1) return (value) => assignRef(active[0], value);
    return (value) => {
        active.forEach((ref) => assignRef(ref, value));
    };
}

function mergeTriggerProps(
    parentProps: Record<string, unknown>,
    childProps: Record<string, unknown>,
    parentRef?: Ref<unknown>,
): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...parentProps };
    for (const [key, childValue] of Object.entries(childProps)) {
        if (childValue === undefined) continue;
        const parentValue = parentProps[key];
        if (key === "className") {
            merged.className = cn(parentValue as string | undefined, childValue as string | undefined) || undefined;
        } else if (key === "style" && parentValue && typeof parentValue === "object" && typeof childValue === "object") {
            merged.style = { ...(parentValue as Record<string, unknown>), ...(childValue as Record<string, unknown>) };
        } else if (/^on[A-Z]/.test(key) && typeof parentValue === "function" && typeof childValue === "function") {
            merged[key] = (...args: unknown[]) => {
                (childValue as (...a: unknown[]) => void)(...args);
                (parentValue as (...a: unknown[]) => void)(...args);
            };
        } else {
            merged[key] = childValue;
        }
    }
    const mergedRef = mergeRefs(parentRef, childProps.ref as Ref<unknown> | undefined);
    if (mergedRef) merged.ref = mergedRef;
    return merged;
}

function computePosition(triggerRect: DOMRect, tipRect: DOMRect, placement: TooltipPlacement): { top: number; left: number; resolvedPlacement: TooltipPlacement } {
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let resolved = placement;
    if (placement.startsWith("top") && triggerRect.top - tipRect.height - OFFSET < VIEWPORT_MARGIN && triggerRect.bottom + tipRect.height + OFFSET <= vh - VIEWPORT_MARGIN) {
        resolved = placement.replace("top", "bottom") as TooltipPlacement;
    } else if (placement.startsWith("bottom") && triggerRect.bottom + tipRect.height + OFFSET > vh - VIEWPORT_MARGIN && triggerRect.top - tipRect.height - OFFSET >= VIEWPORT_MARGIN) {
        resolved = placement.replace("bottom", "top") as TooltipPlacement;
    } else if (placement === "left" && triggerRect.left - tipRect.width - OFFSET < VIEWPORT_MARGIN && triggerRect.right + tipRect.width + OFFSET <= vw - VIEWPORT_MARGIN) {
        resolved = "right";
    } else if (placement === "right" && triggerRect.right + tipRect.width + OFFSET > vw - VIEWPORT_MARGIN && triggerRect.left - tipRect.width - OFFSET >= VIEWPORT_MARGIN) {
        resolved = "left";
    }

    let top = 0;
    let left = 0;

    if (resolved.startsWith("top")) {
        top = triggerRect.top - tipRect.height - OFFSET;
        left = resolved === "topLeft"
            ? triggerRect.left
            : resolved === "topRight"
                ? triggerRect.right - tipRect.width
                : triggerRect.left + (triggerRect.width - tipRect.width) / 2;
    } else if (resolved.startsWith("bottom")) {
        top = triggerRect.bottom + OFFSET;
        left = resolved === "bottomLeft"
            ? triggerRect.left
            : resolved === "bottomRight"
                ? triggerRect.right - tipRect.width
                : triggerRect.left + (triggerRect.width - tipRect.width) / 2;
    } else if (resolved === "left") {
        top = triggerRect.top + (triggerRect.height - tipRect.height) / 2;
        left = triggerRect.left - tipRect.width - OFFSET;
    } else {
        top = triggerRect.top + (triggerRect.height - tipRect.height) / 2;
        left = triggerRect.right + OFFSET;
    }

    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - tipRect.width - VIEWPORT_MARGIN));
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - tipRect.height - VIEWPORT_MARGIN));

    return { top, left, resolvedPlacement: resolved };
}

export function Tooltip({
    title,
    placement = "top",
    delay = 300,
    closeDelay = 0,
    open: controlledOpen,
    onOpenChange,
    trigger,
    shouldCloseOnPress = true,
    className,
    contentClassName,
    children,
    ref,
    ...restProps
}: TooltipProps) {
    const tooltipId = useId();
    const triggerRef = useRef<Element | null>(null);
    const tipRef = useRef<HTMLDivElement | null>(null);
    const openTimerRef = useRef<number | null>(null);
    const closeTimerRef = useRef<number | null>(null);
    const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
    const [coords, setCoords] = useState<{ top: number; left: number; resolvedPlacement: TooltipPlacement } | null>(null);

    const hasTitle = !(title === null || title === undefined || title === false || title === "");
    const isControlled = controlledOpen !== undefined;
    const isOpen = hasTitle && (isControlled ? controlledOpen : uncontrolledOpen);

    const clearTimers = useCallback(() => {
        if (openTimerRef.current !== null) {
            window.clearTimeout(openTimerRef.current);
            openTimerRef.current = null;
        }
        if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }, []);

    const setOpenState = useCallback((next: boolean) => {
        if (!isControlled) setUncontrolledOpen(next);
        onOpenChange?.(next);
    }, [isControlled, onOpenChange]);

    useEffect(() => clearTimers, [clearTimers]);

    useEffect(() => {
        if (!hasTitle) {
            clearTimers();
            if (!isControlled) setUncontrolledOpen(false);
        }
    }, [clearTimers, hasTitle, isControlled]);

    useEffect(() => {
        if (!isOpen || isControlled) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                clearTimers();
                setOpenState(false);
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [clearTimers, isControlled, isOpen, setOpenState]);

    useLayoutEffect(() => {
        if (!isOpen) {
            setCoords(null);
            return;
        }
        const update = () => {
            const triggerEl = triggerRef.current;
            const tipEl = tipRef.current;
            if (!triggerEl || !tipEl) return;
            setCoords(computePosition(triggerEl.getBoundingClientRect(), tipEl.getBoundingClientRect(), placement));
        };
        update();
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        return () => {
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
        };
    }, [isOpen, placement, title]);

    const triggerList = trigger ? (Array.isArray(trigger) ? trigger : [trigger]) : ["hover", "focus"];
    const enableHover = triggerList.includes("hover");
    const enableFocus = triggerList.includes("focus");

    const scheduleOpen = useCallback((immediate = false) => {
        if (!hasTitle) return;
        if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
        if (openTimerRef.current !== null) {
            window.clearTimeout(openTimerRef.current);
            openTimerRef.current = null;
        }
        if (immediate || delay <= 0) {
            setOpenState(true);
            return;
        }
        openTimerRef.current = window.setTimeout(() => {
            openTimerRef.current = null;
            setOpenState(true);
        }, delay);
    }, [delay, hasTitle, setOpenState]);

    const scheduleClose = useCallback((immediate = false) => {
        if (openTimerRef.current !== null) {
            window.clearTimeout(openTimerRef.current);
            openTimerRef.current = null;
        }
        if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
        if (immediate || closeDelay <= 0) {
            setOpenState(false);
            return;
        }
        closeTimerRef.current = window.setTimeout(() => {
            closeTimerRef.current = null;
            setOpenState(false);
        }, closeDelay);
    }, [closeDelay, setOpenState]);

    const hasForwardedProps = ref !== undefined || Object.keys(restProps).length > 0;
    const singleValid = isValidElement<Record<string, unknown> & { disabled?: boolean }>(children);
    const isDisabledChild = singleValid && Boolean(children.props?.disabled);

    if (!hasTitle) {
        return (
            <>
                {singleValid && hasForwardedProps
                    ? cloneElement(children, mergeTriggerProps(restProps, children.props, ref))
                    : children}
                {null}
            </>
        );
    }

    const tooltipTriggerEvents: Record<string, unknown> = {
        "aria-describedby": isOpen ? tooltipId : undefined,
        ...(enableHover ? {
            onPointerEnter: () => scheduleOpen(false),
            onPointerLeave: () => scheduleClose(false),
        } : {}),
        ...(enableFocus ? {
            onFocus: (event: FocusEvent) => {
                const target = event.target as HTMLElement | null;
                if (target && typeof target.matches === "function") {
                    try {
                        if (!target.matches(":focus-visible")) return;
                    } catch {
                        // Ignore selector errors on older WebViews
                    }
                }
                scheduleOpen(true);
            },
            onBlur: () => scheduleClose(true),
        } : {}),
        ...(shouldCloseOnPress ? {
            onPointerDown: () => scheduleClose(true),
            onKeyDown: (event: KeyboardEvent) => {
                if (event.key === "Enter" || event.key === " ") scheduleClose(true);
            },
        } : {}),
    };

    const setTriggerEl = (node: unknown) => {
        triggerRef.current = node instanceof Element ? node : null;
    };

    const target = singleValid && !isDisabledChild ? (
        cloneElement(
            children,
            mergeTriggerProps(
                mergeTriggerProps(restProps, tooltipTriggerEvents),
                children.props,
                mergeRefs(ref, setTriggerEl),
            ),
        )
    ) : (
        <span
            {...(mergeTriggerProps(restProps, tooltipTriggerEvents) as DOMAttributes<HTMLSpanElement>)}
            ref={mergeRefs(ref, setTriggerEl) as RefCallback<HTMLSpanElement>}
            tabIndex={isDisabledChild ? 0 : undefined}
            className={cn("inline-flex", restProps.className as string | undefined)}
        >
            {children}
        </span>
    );

    const tipStyle: CSSProperties = coords
        ? {
            position: "fixed",
            pointerEvents: "none",
            zIndex: "var(--z-max, 2000)",
            top: coords.top,
            left: coords.left,
        }
        : {
            position: "fixed",
            pointerEvents: "none",
            zIndex: "var(--z-max, 2000)",
            top: -9999,
            left: -9999,
            visibility: "hidden",
        };

    return (
        <>
            {target}
            {isOpen && typeof document !== "undefined" ? createPortal(
                <div
                    ref={tipRef}
                    id={tooltipId}
                    role="tooltip"
                    data-slot="tooltip"
                    data-placement={coords?.resolvedPlacement ?? placement}
                    style={tipStyle}
                    className={cn(
                        contentClassName
                            ? undefined
                            : "max-w-64 rounded-md border border-border bg-surface-strong px-2 py-1 text-xs leading-[18px] text-foreground shadow-[var(--elevation-overlay)]",
                        "ra-pop-in motion-reduce:animate-none [.no-motion_&]:animate-none",
                        className,
                    )}
                >
                    {contentClassName ? <div className={contentClassName}>{title}</div> : title}
                </div>,
                document.body,
            ) : null}
        </>
    );
}
