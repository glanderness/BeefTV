import ZIndexContext from "antd/es/_util/zindexContext";
import { ChevronRight } from "lucide-react";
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
    type KeyboardEvent as ReactKeyboardEvent,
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
} from "../popover/floating-position";
import "./dropdown.css";

/**
 * Dropdown — Celadon 下拉与右键菜单（已完全替代 AntD Dropdown，并锁定 ESLint）。
 *
 * 用途：支持点击/悬停/右键坐标触发、分组/分割线/子菜单、popupRender 自定义包裹、
 *   完整键盘导航（Arrow/Home/End/Enter/Space/Escape）与帧 1 视口贴合定位。
 *   Wave 3A–4 共存期暂留 `antd/es/_util/zindexContext` 桥接，确保与并存的
 *   AntD Select / ColorPicker 层级一致（Wave 5 卸载 AntD 时一并移除）。
 */

export type DropdownTrigger = "click" | "hover" | "contextMenu";

export type MenuClickInfo = {
    key: string;
    keyPath: string[];
    domEvent: MouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>;
};

export type MenuItemType =
    | {
          type: "divider";
          key?: string;
          dashed?: boolean;
          className?: string;
      }
    | {
          type: "group";
          key?: string;
          label?: ReactNode;
          children?: Array<MenuItemType | null | undefined | false>;
          className?: string;
      }
    | {
          type?: "item" | "submenu";
          key: string;
          label?: ReactNode;
          icon?: ReactNode;
          extra?: ReactNode;
          danger?: boolean;
          disabled?: boolean;
          title?: string;
          role?: string;
          "aria-checked"?: boolean;
          "aria-label"?: string;
          className?: string;
          style?: CSSProperties;
          onClick?: (info: MenuClickInfo) => void;
          children?: Array<MenuItemType | null | undefined | false>;
      };

export type MenuProps = {
    id?: string;
    "aria-label"?: string;
    items?: Array<MenuItemType | null | undefined | false>;
    onClick?: (info: MenuClickInfo) => void;
    selectedKeys?: string[];
    selectable?: boolean;
    className?: string;
    style?: CSSProperties;
};

export type DropdownMenuProps = MenuProps;

export type DropdownOpenChangeInfo = {
    source: "trigger" | "menu";
};

export type DropdownProps = {
    menu?: MenuProps;
    popupRender?: (menu: ReactNode) => ReactNode;
    trigger?: DropdownTrigger[];
    placement?: PopupPlacement;
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean, info: DropdownOpenChangeInfo) => void;
    disabled?: boolean;
    autoFocus?: boolean;
    align?: PopupAlign;
    autoAdjustOverflow?: boolean;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    destroyOnHidden?: boolean;
    className?: string;
    rootClassName?: string;
    classNames?: Partial<Record<"root" | "container" | "menu", string>>;
    styles?: Partial<Record<"root" | "container" | "menu", CSSProperties>>;
    transitionName?: string;
    zIndex?: number;
    children?: ReactNode;
    ref?: Ref<unknown>;
};

type SubmenuState = {
    key: string;
    items: Array<MenuItemType | null | undefined | false>;
    anchorEl: HTMLElement;
    keyPath: string[];
};

function isLeafOrSubmenuItem(item: MenuItemType | null | undefined): item is Extract<MenuItemType, { key: string }> {
    return Boolean(item && item.type !== "divider" && item.type !== "group");
}

function getFocusableMenuItems(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>('[data-slot="dropdown-item"]:not([data-disabled="true"])'));
}

export function Dropdown(props: DropdownProps) {
    const {
        menu,
        popupRender,
        trigger = ["hover"],
        placement = "bottomLeft",
        open: controlledOpen,
        defaultOpen = false,
        onOpenChange,
        disabled = false,
        autoFocus = false,
        align,
        autoAdjustOverflow = true,
        getPopupContainer,
        destroyOnHidden = true,
        className,
        rootClassName,
        classNames,
        styles,
        transitionName: _transitionName,
        zIndex: zIndexProp,
        children,
        ref,
    } = props;

    // Temporary Wave 3A–4 bridge with remaining AntD Select/ColorPicker popups until Wave 5.
    const parentZIndex = useContext(ZIndexContext);
    const zIndex = zIndexProp !== undefined ? zIndexProp : parentZIndex ? parentZIndex + 50 : 1050;

    const triggerRef = useRef<Element | null>(null);
    const popupRef = useRef<HTMLDivElement | null>(null);
    const submenuRef = useRef<HTMLDivElement | null>(null);
    const openTimerRef = useRef<number | null>(null);
    const closeTimerRef = useRef<number | null>(null);
    const submenuCloseTimerRef = useRef<number | null>(null);
    const contextPointRef = useRef<VirtualPoint | null>(null);
    const wasOpenRef = useRef(false);

    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const [submenu, setSubmenu] = useState<SubmenuState | null>(null);
    const isControlled = controlledOpen !== undefined;
    const isOpen = !disabled && (isControlled ? controlledOpen : uncontrolledOpen);

    const onOpenChangeRef = useRef(onOpenChange);
    onOpenChangeRef.current = onOpenChange;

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

    const clearSubmenuTimer = useCallback(() => {
        if (submenuCloseTimerRef.current !== null) {
            window.clearTimeout(submenuCloseTimerRef.current);
            submenuCloseTimerRef.current = null;
        }
    }, []);

    const setOpenState = useCallback(
        (next: boolean, source: DropdownOpenChangeInfo["source"] = "trigger") => {
            if (!next) setSubmenu(null);
            if (!isControlled) setUncontrolledOpen(next);
            onOpenChangeRef.current?.(next, { source });
        },
        [isControlled],
    );

    useEffect(() => {
        if (isOpen) wasOpenRef.current = true;
        else setSubmenu(null);
    }, [isOpen]);

    useEffect(() => () => {
        clearTimers();
        clearSubmenuTimer();
    }, [clearSubmenuTimer, clearTimers]);

    const hasClick = trigger.includes("click");
    const hasHover = trigger.includes("hover");
    const hasContextMenu = trigger.includes("contextMenu");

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
            gap: align?.offset ? 0 : 4,
        });
        applyFloatingCoords(popupEl, coords, styles?.root);
    }, [align, autoAdjustOverflow, getPopupContainer, hasContextMenu, placement, styles?.root]);

    useLayoutEffect(() => {
        if (!isOpen) return;
        updatePosition();
        const onScrollOrResize = () => updatePosition();
        window.addEventListener("resize", onScrollOrResize);
        window.addEventListener("scroll", onScrollOrResize, true);
        const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onScrollOrResize) : null;
        if (ro && popupRef.current) ro.observe(popupRef.current);
        return () => {
            window.removeEventListener("resize", onScrollOrResize);
            window.removeEventListener("scroll", onScrollOrResize, true);
            ro?.disconnect();
        };
    }, [isOpen, updatePosition]);

    useLayoutEffect(() => {
        if (!submenu || !submenuRef.current) return;
        const coords = computeFloatingPosition(
            submenu.anchorEl.getBoundingClientRect(),
            submenuRef.current.getBoundingClientRect(),
            { placement: "rightTop", gap: 4 },
        );
        applyFloatingCoords(submenuRef.current, coords);
    }, [submenu]);

    useEffect(() => {
        if (!isOpen || !autoFocus) return;
        const raf = window.requestAnimationFrame(() => {
            const el = popupRef.current;
            if (!el) return;
            const first = getFocusableMenuItems(el)[0];
            if (first) first.focus({ preventScroll: true });
            else el.focus({ preventScroll: true });
        });
        return () => window.cancelAnimationFrame(raf);
    }, [autoFocus, isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node) {
                if (triggerRef.current?.contains(target)) return;
                if (popupRef.current?.contains(target)) return;
                if (submenuRef.current?.contains(target)) return;
                if (isInsideHigherSiblingPortal(target, popupRef.current, zIndex)) return;
            }
            setOpenState(false);
        };
        window.addEventListener("pointerdown", onPointerDown, true);
        return () => window.removeEventListener("pointerdown", onPointerDown, true);
    }, [isOpen, setOpenState, zIndex]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            if (hasHigherOverlayThan(zIndex)) return;
            if (!isTopmostFloatingPopup(popupRef.current)) return;
            event.preventDefault();
            event.stopPropagation();
            if (submenu) {
                const anchor = submenu.anchorEl;
                setSubmenu(null);
                anchor.focus({ preventScroll: true });
                return;
            }
            setOpenState(false);
            if (triggerRef.current instanceof HTMLElement) {
                triggerRef.current.focus({ preventScroll: true });
            }
        };
        window.addEventListener("keydown", onKeyDown, false);
        return () => window.removeEventListener("keydown", onKeyDown, false);
    }, [isOpen, setOpenState, submenu, zIndex]);

    const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLElement>, inSubmenu = false) => {
        const host = inSubmenu ? submenuRef.current : popupRef.current;
        if (!host) return;
        const items = getFocusableMenuItems(host);
        if (!items.length) return;
        const currentIndex = items.indexOf(document.activeElement as HTMLElement);
        if (event.key === "ArrowDown") {
            event.preventDefault();
            const next = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
            items[next]?.focus({ preventScroll: true });
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            const prev = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
            items[prev]?.focus({ preventScroll: true });
        } else if (event.key === "Home") {
            event.preventDefault();
            items[0]?.focus({ preventScroll: true });
        } else if (event.key === "End") {
            event.preventDefault();
            items[items.length - 1]?.focus({ preventScroll: true });
        } else if (event.key === "ArrowLeft" && inSubmenu) {
            event.preventDefault();
            const anchor = submenu?.anchorEl;
            setSubmenu(null);
            anchor?.focus({ preventScroll: true });
        }
    };

    const handleLeafClick = (
        item: Extract<MenuItemType, { key: string }>,
        keyPath: string[],
        event: MouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>,
    ) => {
        event.stopPropagation();
        if (item.disabled) return;
        const info: MenuClickInfo = { key: item.key, keyPath, domEvent: event };
        item.onClick?.(info);
        menu?.onClick?.(info);
        setOpenState(false, "menu");
    };

    const selectedKeys = menu?.selectedKeys ?? [];

    const renderItems = (items: Array<MenuItemType | null | undefined | false> | undefined, parentPath: string[] = []): ReactNode => {
        if (!items?.length) return null;
        return items.map((raw, index) => {
            if (!raw) return null;
            if (raw.type === "divider") {
                return (
                    <li
                        key={raw.key ?? `divider-${index}`}
                        role="separator"
                        data-slot="dropdown-divider"
                        data-dashed={raw.dashed ? "true" : undefined}
                        className={raw.className}
                    />
                );
            }
            if (raw.type === "group") {
                return (
                    <li key={raw.key ?? `group-${index}`} role="presentation">
                        {raw.label !== undefined && raw.label !== null ? (
                            <div data-slot="dropdown-group-label" className={raw.className}>
                                {raw.label}
                            </div>
                        ) : null}
                        <ul role="group" className="m-0 list-none p-0">
                            {renderItems(raw.children, parentPath)}
                        </ul>
                    </li>
                );
            }
            if (!isLeafOrSubmenuItem(raw)) return null;
            const hasChildren = Boolean(raw.children?.length);
            const keyPath = [raw.key, ...parentPath];
            const isSelected = selectedKeys.includes(raw.key);
            const isSubOpen = hasChildren && submenu?.key === raw.key;

            return (
                <li key={raw.key} role="none">
                    <div
                        role={raw.role ?? "menuitem"}
                        tabIndex={raw.disabled ? -1 : -1}
                        aria-disabled={raw.disabled || undefined}
                        aria-checked={raw["aria-checked"]}
                        aria-label={raw["aria-label"]}
                        aria-haspopup={hasChildren ? "menu" : undefined}
                        aria-expanded={hasChildren ? isSubOpen : undefined}
                        title={raw.title}
                        data-slot="dropdown-item"
                        data-key={raw.key}
                        data-danger={raw.danger ? "true" : undefined}
                        data-selected={isSelected ? "true" : undefined}
                        data-disabled={raw.disabled ? "true" : undefined}
                        data-active={isSubOpen ? "true" : undefined}
                        className={raw.className}
                        style={raw.style}
                        onPointerEnter={(event) => {
                            clearSubmenuTimer();
                            if (hasChildren && !raw.disabled) {
                                setSubmenu({ key: raw.key, items: raw.children!, anchorEl: event.currentTarget, keyPath });
                            } else if (parentPath.length === 0) {
                                submenuCloseTimerRef.current = window.setTimeout(() => setSubmenu(null), 120);
                            }
                        }}
                        onClick={(event) => {
                            if (raw.disabled) return;
                            if (hasChildren) {
                                setSubmenu({ key: raw.key, items: raw.children!, anchorEl: event.currentTarget, keyPath });
                                return;
                            }
                            handleLeafClick(raw, keyPath, event);
                        }}
                        onKeyDown={(event) => {
                            if (raw.disabled) return;
                            if (event.key === "ArrowRight" && hasChildren) {
                                event.preventDefault();
                                setSubmenu({ key: raw.key, items: raw.children!, anchorEl: event.currentTarget, keyPath });
                                window.requestAnimationFrame(() => {
                                    submenuRef.current?.querySelector<HTMLElement>('[data-slot="dropdown-item"]:not([data-disabled="true"])')?.focus({ preventScroll: true });
                                });
                                return;
                            }
                            if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                if (hasChildren) {
                                    setSubmenu({ key: raw.key, items: raw.children!, anchorEl: event.currentTarget, keyPath });
                                } else {
                                    handleLeafClick(raw, keyPath, event);
                                }
                            }
                        }}
                    >
                        {raw.icon ? <span data-slot="dropdown-item-icon" aria-hidden="true">{raw.icon}</span> : null}
                        <span data-slot="dropdown-item-label">{raw.label}</span>
                        {raw.extra !== undefined && raw.extra !== null ? (
                            <span data-slot="dropdown-item-extra">{raw.extra}</span>
                        ) : null}
                        {hasChildren ? (
                            <span data-slot="dropdown-item-chevron" aria-hidden="true">
                                <ChevronRight size={14} />
                            </span>
                        ) : null}
                    </div>
                </li>
            );
        });
    };

    const setTriggerEl = (node: unknown) => {
        triggerRef.current = node instanceof Element ? node : null;
    };

    const triggerEvents: Record<string, unknown> = {
        "data-dropdown-trigger": "true",
        "data-dropdown-open": isOpen ? "true" : undefined,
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
            onPointerEnter: () => {
                if (disabled) return;
                clearTimers();
                openTimerRef.current = window.setTimeout(() => setOpenState(true), 100);
            },
            onPointerLeave: () => {
                clearTimers();
                closeTimerRef.current = window.setTimeout(() => setOpenState(false), 120);
            },
        } : {}),
    };

    const singleValid = isValidElement<Record<string, unknown>>(children);
    const triggerNode = singleValid ? (
        cloneElement(
            children,
            mergeTriggerProps(triggerEvents, children.props, mergeRefs(ref, setTriggerEl)),
        )
    ) : (
        <span
            {...(triggerEvents as DOMAttributes<HTMLSpanElement>)}
            ref={mergeRefs(ref, setTriggerEl) as RefCallback<HTMLSpanElement>}
            className="inline-flex"
        >
            {children}
        </span>
    );

    const menuElement = menu ? (
        <ul
            id={menu.id}
            role="menu"
            aria-label={menu["aria-label"]}
            data-slot="dropdown-menu"
            className={cn(classNames?.menu, menu.className)}
            style={{ ...styles?.menu, ...menu.style }}
            onKeyDown={(event) => handleMenuKeyDown(event, false)}
        >
            {renderItems(menu.items)}
        </ul>
    ) : null;

    const popupContent = popupRender ? popupRender(menuElement) : menuElement;
    const showPopup = isOpen || (!destroyOnHidden && wasOpenRef.current);
    const containerEl =
        typeof document !== "undefined" ? resolvePopupContainer(getPopupContainer, triggerRef.current) : null;

    const rootStyle: CSSProperties = {
        position: containerEl && containerEl !== document.body && getComputedStyle(containerEl).position !== "static" ? "absolute" : "fixed",
        zIndex,
        visibility: isOpen ? undefined : "hidden",
        ...styles?.root,
    };

    const popupNode =
        showPopup && containerEl ? (
            <ZIndexContext.Provider value={zIndex}>
                <div
                    ref={popupRef}
                    tabIndex={-1}
                    data-slot="dropdown"
                    data-open={isOpen ? "true" : "false"}
                    data-placement={placement}
                    className={cn(rootClassName, classNames?.root, classNames?.container, className)}
                    style={rootStyle}
                    onPointerEnter={hasHover ? clearTimers : undefined}
                    onPointerLeave={hasHover ? () => {
                        clearTimers();
                        closeTimerRef.current = window.setTimeout(() => setOpenState(false), 120);
                    } : undefined}
                    onMouseDown={(event) => event.stopPropagation()}
                >
                    {popupContent}
                </div>
            </ZIndexContext.Provider>
        ) : null;

    const submenuNode =
        isOpen && submenu && typeof document !== "undefined" ? (
            <ZIndexContext.Provider value={zIndex + 1}>
                <div
                    ref={submenuRef}
                    data-slot="dropdown-submenu"
                    style={{ position: "fixed", zIndex: zIndex + 1, visibility: "hidden" }}
                    onPointerEnter={() => {
                        clearTimers();
                        clearSubmenuTimer();
                    }}
                    onPointerLeave={() => {
                        clearSubmenuTimer();
                        submenuCloseTimerRef.current = window.setTimeout(() => setSubmenu(null), 120);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                >
                    <ul
                        role="menu"
                        data-slot="dropdown-menu"
                        onKeyDown={(event) => handleMenuKeyDown(event, true)}
                    >
                        {renderItems(submenu.items, submenu.keyPath)}
                    </ul>
                </div>
            </ZIndexContext.Provider>
        ) : null;

    return (
        <>
            {triggerNode}
            {popupNode && containerEl ? createPortal(popupNode, containerEl) : null}
            {submenuNode && typeof document !== "undefined" ? createPortal(submenuNode, document.body) : null}
        </>
    );
}
