import ZIndexContext from "antd/es/_util/zindexContext";
import {
    cloneElement,
    isValidElement,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type CSSProperties,
    type DOMAttributes,
    type MouseEvent,
    type ReactNode,
    type Ref,
    type RefCallback,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import {
    applyFloatingCoords,
    computeFloatingPosition,
    hasHigherOverlayThan,
    isInsideHigherSiblingPortal,
    isTopmostFloatingPopup,
    mergeRefs,
    mergeTriggerProps,
    pointToRect,
    resolvePopupContainer,
    type PopupAlign,
    type PopupPlacement,
    type VirtualPoint,
} from "./floating-position";
import "./popover.css";

/**
 * Popover — Celadon 气泡浮层（已完全替代 AntD Popover，并锁定 ESLint）。
 *
 * 用途：承载点击/悬停/聚焦/右键触发的富内容浮层，提供视口感知翻转与防溢出定位、
 *   容器相对挂载（getPopupContainer）、外部点击与 Escape LIFO 收起。
 *   Wave 3A–4 共存期暂留 `antd/es/_util/zindexContext` 桥接，确保与并存的
 *   AntD Select / ColorPicker 层级一致（Wave 5 卸载 AntD 时一并移除）。
 */

export type PopoverTrigger = "click" | "hover" | "focus" | "contextMenu";

type PopoverClassNames = Partial<Record<"root" | "container" | "body" | "title" | "content", string>>;
type PopoverStyles = Partial<Record<"root" | "container" | "body" | "title" | "content", CSSProperties>>;

export type PopoverProps = {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
    afterOpenChange?: (open: boolean) => void;
    trigger?: PopoverTrigger | PopoverTrigger[];
    mouseEnterDelay?: number;
    mouseLeaveDelay?: number;
    placement?: PopupPlacement;
    title?: ReactNode | (() => ReactNode);
    content?: ReactNode | (() => ReactNode);
    arrow?: boolean | { pointAtCenter?: boolean };
    align?: PopupAlign;
    autoAdjustOverflow?: boolean;
    destroyOnHidden?: boolean;
    fresh?: boolean;
    zIndex?: number;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    rootClassName?: string;
    className?: string;
    classNames?: PopoverClassNames;
    styles?: PopoverStyles;
    motion?: unknown;
    transitionName?: string;
    disabled?: boolean;
    role?: string;
    /** 内部槽位名（供 Popconfirm 复用渲染 data-slot="popconfirm"）。 */
    rootSlot?: string;
    children?: ReactNode;
    ref?: Ref<unknown>;
    [key: string]: unknown;
};

export function Popover(props: PopoverProps) {
    const {
        open: controlledOpen,
        defaultOpen = false,
        onOpenChange,
        afterOpenChange,
        trigger = "hover",
        mouseEnterDelay = 0.1,
        mouseLeaveDelay = 0.1,
        placement = "top",
        title,
        content,
        arrow = true,
        align,
        autoAdjustOverflow = true,
        destroyOnHidden = false,
        fresh: _fresh,
        zIndex: zIndexProp,
        getPopupContainer,
        rootClassName,
        className,
        classNames,
        styles,
        motion: _motion,
        transitionName: _transitionName,
        disabled = false,
        role,
        rootSlot = "popover",
        children,
        ref,
        ...restProps
    } = props;

    // Temporary Wave 3A–4 bridge with remaining AntD Select/ColorPicker popups until Wave 5.
    const parentZIndex = useContext(ZIndexContext);
    const zIndex = zIndexProp !== undefined ? zIndexProp : parentZIndex ? parentZIndex + 100 : 1030;

    const triggerRef = useRef<Element | null>(null);
    const popupRef = useRef<HTMLDivElement | null>(null);
    const openTimerRef = useRef<number | null>(null);
    const closeTimerRef = useRef<number | null>(null);
    const contextPointRef = useRef<VirtualPoint | null>(null);
    const wasOpenRef = useRef(false);

    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const isControlled = controlledOpen !== undefined;
    const rawOpen = isControlled ? controlledOpen : uncontrolledOpen;
    const hasContent = content !== null && content !== undefined;
    const hasTitle = title !== null && title !== undefined;
    const isOpen = !disabled && rawOpen && (hasContent || hasTitle);

    const onOpenChangeRef = useRef(onOpenChange);
    onOpenChangeRef.current = onOpenChange;
    const afterOpenChangeRef = useRef(afterOpenChange);
    afterOpenChangeRef.current = afterOpenChange;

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

    const setOpenState = useCallback(
        (next: boolean) => {
            if (!isControlled) setUncontrolledOpen(next);
            onOpenChangeRef.current?.(next);
        },
        [isControlled],
    );

    useEffect(() => clearTimers, [clearTimers]);

    useEffect(() => {
        if (isOpen === wasOpenRef.current) return;
        wasOpenRef.current = isOpen;
        afterOpenChangeRef.current?.(isOpen);
    }, [isOpen]);

    const scheduleOpen = useCallback(
        (delayMs: number) => {
            if (disabled) return;
            clearTimers();
            if (delayMs <= 0) {
                setOpenState(true);
                return;
            }
            openTimerRef.current = window.setTimeout(() => {
                openTimerRef.current = null;
                setOpenState(true);
            }, delayMs);
        },
        [clearTimers, disabled, setOpenState],
    );

    const scheduleClose = useCallback(
        (delayMs: number) => {
            clearTimers();
            if (delayMs <= 0) {
                setOpenState(false);
                return;
            }
            closeTimerRef.current = window.setTimeout(() => {
                closeTimerRef.current = null;
                setOpenState(false);
            }, delayMs);
        },
        [clearTimers, setOpenState],
    );

    const triggerList = Array.isArray(trigger) ? trigger : [trigger];
    const hasClick = triggerList.includes("click");
    const hasHover = triggerList.includes("hover");
    const hasFocus = triggerList.includes("focus");
    const hasContextMenu = triggerList.includes("contextMenu");

    const updatePosition = useCallback(() => {
        const popupEl = popupRef.current;
        const triggerEl = triggerRef.current;
        if (!popupEl || !triggerEl) return;
        const container = resolvePopupContainer(getPopupContainer, triggerEl);
        const anchorRect =
            hasContextMenu && contextPointRef.current
                ? pointToRect(contextPointRef.current)
                : triggerEl.getBoundingClientRect();
        const coords = computeFloatingPosition(anchorRect, popupEl.getBoundingClientRect(), {
            placement,
            align,
            autoAdjustOverflow,
            container,
        });
        applyFloatingCoords(popupEl, coords, styles?.root);
    }, [align, autoAdjustOverflow, getPopupContainer, hasContextMenu, placement, styles?.root]);

    // Position synchronously before first paint (frame-1 alignment guarantees).
    useLayoutEffect(() => {
        if (!isOpen) return;
        updatePosition();
        const onScrollOrResize = () => updatePosition();
        window.addEventListener("resize", onScrollOrResize);
        window.addEventListener("scroll", onScrollOrResize, true);
        const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onScrollOrResize) : null;
        if (ro && popupRef.current) ro.observe(popupRef.current);
        if (ro && triggerRef.current) ro.observe(triggerRef.current);
        return () => {
            window.removeEventListener("resize", onScrollOrResize);
            window.removeEventListener("scroll", onScrollOrResize, true);
            ro?.disconnect();
        };
    }, [isOpen, updatePosition]);

    // Outside click dismiss
    useEffect(() => {
        if (!isOpen || (!hasClick && !hasContextMenu)) return;
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node) {
                if (triggerRef.current?.contains(target)) return;
                if (isInsideHigherSiblingPortal(target, popupRef.current, zIndex)) return;
            }
            setOpenState(false);
        };
        window.addEventListener("pointerdown", onPointerDown, true);
        return () => window.removeEventListener("pointerdown", onPointerDown, true);
    }, [hasClick, hasContextMenu, isOpen, setOpenState, zIndex]);

    // Escape LIFO dismiss
    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            if (hasHigherOverlayThan(zIndex)) return;
            if (!isTopmostFloatingPopup(popupRef.current)) return;
            event.preventDefault();
            event.stopPropagation();
            const active = document.activeElement;
            const focusInsidePopup = Boolean(active && popupRef.current?.contains(active));
            clearTimers();
            setOpenState(false);
            if (focusInsidePopup && triggerRef.current instanceof HTMLElement) {
                triggerRef.current.focus({ preventScroll: true });
            }
        };
        window.addEventListener("keydown", onKeyDown, false);
        return () => window.removeEventListener("keydown", onKeyDown, false);
    }, [clearTimers, isOpen, setOpenState, zIndex]);

    const setTriggerEl = (node: unknown) => {
        triggerRef.current = node instanceof Element ? node : null;
    };

    const triggerEvents: Record<string, unknown> = {
        "data-popover-open": isOpen ? "true" : undefined,
        ...(hasClick ? {
            onClick: () => {
                if (disabled) return;
                contextPointRef.current = null;
                clearTimers();
                setOpenState(!isOpen);
            },
        } : {}),
        ...(hasContextMenu ? {
            onContextMenu: (event: MouseEvent<HTMLElement>) => {
                if (disabled) return;
                event.preventDefault();
                event.stopPropagation();
                contextPointRef.current = { x: event.clientX, y: event.clientY };
                clearTimers();
                setOpenState(true);
            },
        } : {}),
        ...(hasHover ? {
            onPointerEnter: () => scheduleOpen(mouseEnterDelay * 1000),
            onPointerLeave: () => scheduleClose(mouseLeaveDelay * 1000),
        } : {}),
        ...(hasFocus ? {
            onFocus: () => scheduleOpen(0),
            onBlur: () => scheduleClose(0),
        } : {}),
    };

    const singleValid = isValidElement<Record<string, unknown>>(children);
    const triggerNode = singleValid ? (
        cloneElement(
            children,
            mergeTriggerProps(
                mergeTriggerProps(restProps, triggerEvents),
                children.props,
                mergeRefs(ref, setTriggerEl),
            ),
        )
    ) : (
        <span
            {...(mergeTriggerProps(restProps, triggerEvents) as DOMAttributes<HTMLSpanElement>)}
            ref={mergeRefs(ref, setTriggerEl) as RefCallback<HTMLSpanElement>}
            className={cn("inline-flex", restProps.className as string | undefined)}
        >
            {children}
        </span>
    );

    const resolvedTitle = typeof title === "function" ? title() : title;
    const resolvedContent = typeof content === "function" ? content() : content;
    const showPopup = isOpen || (!destroyOnHidden && wasOpenRef.current);
    const containerEl =
        typeof document !== "undefined" ? resolvePopupContainer(getPopupContainer, triggerRef.current) : null;

    const rootStyle: CSSProperties = {
        position: showPopup && containerEl && containerEl !== document.body && getComputedStyle(containerEl).position !== "static" ? "absolute" : "fixed",
        zIndex,
        visibility: isOpen ? undefined : "hidden",
        ...styles?.root,
    };

    const popupNode =
        showPopup && containerEl ? (
            <ZIndexContext.Provider value={zIndex}>
                <div
                    ref={popupRef}
                    role={role}
                    data-slot={rootSlot}
                    data-open={isOpen ? "true" : "false"}
                    data-placement={placement}
                    className={cn(rootClassName, classNames?.root, className)}
                    style={rootStyle}
                    onPointerEnter={hasHover ? clearTimers : undefined}
                    onPointerLeave={hasHover ? () => scheduleClose(mouseLeaveDelay * 1000) : undefined}
                    onMouseDown={(event) => event.stopPropagation()}
                >
                    <div
                        data-slot="popover-container"
                        className={cn(classNames?.container, classNames?.body)}
                        style={{ ...styles?.container, ...styles?.body }}
                    >
                        {arrow !== false ? <span data-slot="popover-arrow" aria-hidden="true" /> : null}
                        {resolvedTitle !== null && resolvedTitle !== undefined ? (
                            <div data-slot="popover-title" className={classNames?.title} style={styles?.title}>
                                {resolvedTitle}
                            </div>
                        ) : null}
                        {resolvedContent !== null && resolvedContent !== undefined ? (
                            <div data-slot="popover-content" className={classNames?.content} style={styles?.content}>
                                {resolvedContent}
                            </div>
                        ) : null}
                    </div>
                </div>
            </ZIndexContext.Provider>
        ) : null;

    return (
        <>
            {triggerNode}
            {popupNode && containerEl ? createPortal(popupNode, containerEl) : null}
        </>
    );
}
