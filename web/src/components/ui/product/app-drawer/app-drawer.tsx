import ZIndexContext from "antd/es/_util/zindexContext";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { useContext, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import {
    HIGHER_PORTAL_OVERLAY_SELECTOR,
    OverlayClassContext,
    acquireBodyScrollLock,
    getFocusableElements,
    hasVisibleOverlayAboveOrAt,
    isInsideSiblingPortal,
    isOverlayMotionReduced,
    resolveMaskClosable,
    resolvePortalTarget,
} from "../app-modal/overlay-scroll-lock";
import "./app-drawer.css";

/**
 * AppDrawer / DetailDrawer — Celadon 产品侧栏壳（已完全替代 AntD Drawer，并锁定 ESLint）。
 *
 * 用途：支持 260ms 弹簧滑入/滑出、Escape LIFO 优先于底层弹窗、焦点陷阱、body 滚动锁、
 *   reduced-motion 瞬时收起与 flush 去内边距。Wave 2B–4 共存期暂留 `antd/es/_util/zindexContext`
 *   桥接，确保与并存的 AntD Select/Dropdown/Popover 层级一致（Wave 5 卸载 AntD 时一并移除）。
 */

const DRAWER_EXIT_MS = 260;

type DrawerClassNames = Partial<Record<"mask" | "wrapper" | "content" | "section" | "header" | "body" | "footer", string>>;
type DrawerStyles = Partial<Record<"mask" | "wrapper" | "content" | "section" | "header" | "body" | "footer", CSSProperties>>;

export type AppDrawerProps = {
    open?: boolean;
    onClose?: (event: MouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement> | KeyboardEvent) => void;
    afterOpenChange?: (open: boolean) => void;
    title?: ReactNode;
    extra?: ReactNode;
    footer?: ReactNode;
    children?: ReactNode;
    placement?: "right" | "left" | "top" | "bottom";
    size?: "default" | "large" | number | string;
    width?: number | string;
    height?: number | string;
    closable?: boolean | { placement?: "start" | "end"; disabled?: boolean; "aria-label"?: string; closeIcon?: ReactNode };
    closeIcon?: ReactNode;
    mask?: boolean | { closable?: boolean };
    maskClosable?: boolean;
    keyboard?: boolean;
    destroyOnHidden?: boolean;
    focusable?: { trap?: boolean };
    getContainer?: false | string | HTMLElement | (() => HTMLElement);
    zIndex?: number;
    className?: string;
    rootClassName?: string;
    classNames?: DrawerClassNames;
    styles?: DrawerStyles | ((info: { props: AppDrawerProps }) => DrawerStyles);
    style?: CSSProperties;
    "aria-label"?: string;
    "data-testid"?: string;
    flush?: boolean;
};

function resolveDrawerSize(
    placement: "right" | "left" | "top" | "bottom",
    size: AppDrawerProps["size"],
    width: number | string | undefined,
    height: number | string | undefined,
): CSSProperties {
    const isHorizontal = placement === "left" || placement === "right";
    const explicit = isHorizontal ? width : height;
    let raw: number | string = explicit ?? (size === "large" ? 736 : size === "default" || size === undefined ? 378 : size);
    const formatted = typeof raw === "number" ? `${raw}px` : raw;
    return isHorizontal ? { width: formatted, height: "100%" } : { height: formatted, width: "100%" };
}

export function AppDrawer(props: AppDrawerProps) {
    const {
        open = false,
        onClose,
        afterOpenChange,
        title,
        extra,
        footer,
        children,
        placement = "right",
        size = "default",
        width,
        height,
        closable = true,
        closeIcon,
        mask = true,
        maskClosable,
        keyboard = true,
        destroyOnHidden = true,
        focusable,
        getContainer,
        zIndex: zIndexProp,
        className,
        rootClassName,
        classNames,
        styles,
        style,
        "aria-label": ariaLabel,
        "data-testid": dataTestId,
        flush = false,
    } = props;

    const titleId = useId();
    const inheritedOverlayClass = useContext(OverlayClassContext);
    // Temporary bridge with remaining AntD popups (Select/Dropdown/Popover) until Wave 5 removes AntD.
    const parentZIndex = useContext(ZIndexContext);
    const zIndex = zIndexProp !== undefined ? zIndexProp : parentZIndex !== undefined ? parentZIndex + 100 : 1100;
    const [mounted, setMounted] = useState(open);
    const [visible, setVisible] = useState(false);
    const [closing, setClosing] = useState(false);
    const wasOpenRef = useRef(false);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const sectionRef = useRef<HTMLDivElement | null>(null);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const afterOpenChangeRef = useRef(afterOpenChange);
    afterOpenChangeRef.current = afterOpenChange;

    useEffect(() => {
        if (open) {
            wasOpenRef.current = true;
            setMounted(true);
            setClosing(false);
            if (isOverlayMotionReduced()) {
                setVisible(true);
                afterOpenChangeRef.current?.(true);
                return;
            }
            const raf = window.requestAnimationFrame(() => {
                setVisible(true);
                afterOpenChangeRef.current?.(true);
            });
            return () => window.cancelAnimationFrame(raf);
        }
        if (!wasOpenRef.current) return;
        wasOpenRef.current = false;
        setVisible(false);

        const finishClose = () => {
            setClosing(false);
            if (destroyOnHidden) setMounted(false);
            afterOpenChangeRef.current?.(false);
        };
        if (isOverlayMotionReduced()) {
            finishClose();
            return;
        }
        setClosing(true);
        const timer = window.setTimeout(finishClose, DRAWER_EXIT_MS);
        return () => window.clearTimeout(timer);
    }, [destroyOnHidden, open]);

    // Body scroll lock
    useEffect(() => {
        if (!open || mask === false || getContainer === false) return;
        return acquireBodyScrollLock();
    }, [getContainer, mask, open]);

    // Focus drawer panel when opened
    useEffect(() => {
        if (!open || !mounted) return;
        const sectionEl = sectionRef.current;
        if (!sectionEl) return;
        const active = document.activeElement;
        if (active && (sectionEl.contains(active) || isInsideSiblingPortal(active))) return;
        sectionEl.focus({ preventScroll: true });
    }, [mounted, open]);

    // Escape LIFO (capture phase so Drawer consumes Escape BEFORE underlying AppModal) + focus trap
    useEffect(() => {
        if (!open || typeof window === "undefined") return;
        const shouldTrap = focusable?.trap !== false;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Tab" && shouldTrap) {
                const sectionEl = sectionRef.current;
                if (!sectionEl) return;
                const active = document.activeElement;
                if (active && isInsideSiblingPortal(active)) return;
                const openDrawers = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="drawer-root"][data-open="true"]'));
                const ownRoot = sectionEl.closest<HTMLElement>('[data-slot="drawer-root"]');
                if (!ownRoot || openDrawers[openDrawers.length - 1] !== ownRoot) return;
                const focusables = getFocusableElements(sectionEl);
                if (focusables.length === 0) {
                    event.preventDefault();
                    sectionEl.focus({ preventScroll: true });
                    return;
                }
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey) {
                    if (!active || !sectionEl.contains(active) || active === first || active === sectionEl) {
                        event.preventDefault();
                        last.focus({ preventScroll: true });
                    }
                } else if (!active || !sectionEl.contains(active) || active === last) {
                    event.preventDefault();
                    first.focus({ preventScroll: true });
                }
                return;
            }

            if (event.key !== "Escape" || !keyboard || !onCloseRef.current || event.defaultPrevented || event.isComposing) return;
            if (hasVisibleOverlayAboveOrAt(HIGHER_PORTAL_OVERLAY_SELECTOR, zIndex)) return;
            const openDrawers = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="drawer-root"][data-open="true"]'));
            if (!openDrawers.length) return;
            const topmost = openDrawers[openDrawers.length - 1];
            const ownRoot = sectionRef.current?.closest<HTMLElement>('[data-slot="drawer-root"]');
            if (!ownRoot || topmost !== ownRoot) return;
            event.preventDefault();
            event.stopPropagation();
            onCloseRef.current?.(event);
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [focusable?.trap, keyboard, open, zIndex]);

    if (!mounted && destroyOnHidden) return null;
    if (!mounted && !open) return null;

    const rawStyles = typeof styles === "function" ? styles({ props }) : (styles ?? {});
    const resolvedClosable =
        closable === false
            ? null
            : typeof closable === "object"
                ? {
                      placement: closable.placement ?? "start",
                      disabled: Boolean(closable.disabled),
                      ariaLabel: closable["aria-label"] ?? "关闭",
                      icon: closable.closeIcon ?? closeIcon,
                  }
                : { placement: "start" as const, disabled: false, ariaLabel: "关闭", icon: closeIcon };
    const canMaskClose = resolveMaskClosable(mask, maskClosable);
    const showHeader = (title !== null && title !== undefined) || Boolean(extra) || Boolean(resolvedClosable);
    const isVisible = open || closing;
    const sizeStyle = resolveDrawerSize(placement, size, width, height);

    const closeBtn = resolvedClosable ? (
        <button
            type="button"
            data-slot="drawer-close"
            aria-label={resolvedClosable.ariaLabel}
            disabled={resolvedClosable.disabled}
            onClick={(event) => onClose?.(event)}
        >
            {resolvedClosable.icon ?? <X size={16} aria-hidden />}
        </button>
    ) : null;

    const drawerContent = (
        <div
            data-slot="drawer-root"
            data-open={open ? "true" : "false"}
            data-placement={placement}
            data-inline={getContainer === false ? "true" : undefined}
            className={cn(inheritedOverlayClass, rootClassName)}
            style={{ zIndex, display: isVisible ? undefined : "none" }}
        >
            {mask !== false ? (
                <div
                    data-slot="drawer-mask"
                    data-visible={visible ? "true" : "false"}
                    className={classNames?.mask}
                    style={{ zIndex, ...rawStyles.mask }}
                    aria-hidden="true"
                    onClick={(event) => {
                        if (canMaskClose) onClose?.(event);
                    }}
                />
            ) : null}
            <div
                ref={panelRef}
                data-slot="drawer-panel"
                data-placement={placement}
                data-visible={visible ? "true" : "false"}
                className={classNames?.wrapper}
                style={{ zIndex, ...sizeStyle, ...rawStyles.wrapper }}
            >
                <div
                    ref={sectionRef}
                    role="dialog"
                    aria-modal="true"
                    aria-label={ariaLabel}
                    aria-labelledby={!ariaLabel && title !== null && title !== undefined ? titleId : undefined}
                    tabIndex={-1}
                    data-slot="drawer-section"
                    data-testid={dataTestId}
                    className={cn(className, classNames?.content, classNames?.section)}
                    style={{ ...style, ...rawStyles.content, ...rawStyles.section }}
                >
                    {showHeader ? (
                        <div data-slot="drawer-header" className={classNames?.header} style={rawStyles.header}>
                            <div data-slot="drawer-header-title">
                                {resolvedClosable?.placement === "start" ? closeBtn : null}
                                {title !== null && title !== undefined ? (
                                    <div data-slot="drawer-title" id={titleId}>
                                        {title}
                                    </div>
                                ) : null}
                            </div>
                            {extra || resolvedClosable?.placement === "end" ? (
                                <div data-slot="drawer-extra">
                                    {extra}
                                    {resolvedClosable?.placement === "end" ? closeBtn : null}
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                    <div
                        data-slot="drawer-body"
                        className={classNames?.body}
                        style={{ ...(flush ? { padding: 0 } : undefined), ...rawStyles.body }}
                    >
                        {children}
                    </div>
                    {footer !== null && footer !== undefined ? (
                        <div data-slot="drawer-footer" className={classNames?.footer} style={rawStyles.footer}>
                            {footer}
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    );

    const wrappedDrawerContent = <ZIndexContext.Provider value={zIndex}>{drawerContent}</ZIndexContext.Provider>;
    const portalTarget = resolvePortalTarget(getContainer);
    if (portalTarget === false || !portalTarget) return wrappedDrawerContent;
    return createPortal(wrappedDrawerContent, portalTarget);
}

type DetailDrawerProps = {
    title: string;
    icon: ReactNode;
    open: boolean;
    onClose: () => void;
    busy?: boolean;
    keyboard?: boolean;
    focusable?: AppDrawerProps["focusable"];
    rootClassName?: string;
    children: ReactNode;
    footer?: ReactNode;
};

export function DetailDrawer({ title, icon, open, onClose, busy = false, keyboard, focusable, rootClassName = "", children, footer }: DetailDrawerProps) {
    return (
        <AppDrawer
            rootClassName={`workspace-detail-drawer ${rootClassName}`}
            open={open}
            onClose={() => { if (!busy) onClose(); }}
            aria-label={title}
            title={<div className="detail-drawer-title"><span className="detail-drawer-mark" aria-hidden>{icon}</span>{title}</div>}
            closable={{ placement: "end", disabled: busy }}
            closeIcon={<X size={18} aria-hidden />}
            mask={{ closable: !busy }}
            keyboard={(keyboard ?? true) && !busy}
            focusable={focusable}
            size="min(420px, 100vw)"
            footer={footer}
        >
            {children}
        </AppDrawer>
    );
}
