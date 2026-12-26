import ZIndexContext from "antd/es/_util/zindexContext";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from "react";

import { normalizeStageDockedModalWidth, useCanvasStagePortal } from "@/components/canvas/canvas-stage-portal";
import { Button } from "@/components/ui/base/buttons";
import { cn } from "@/lib/utils";
import {
    HIGHER_PORTAL_OVERLAY_SELECTOR,
    OverlayClassContext,
    acquireBodyScrollLock,
    getFocusableElements,
    hasVisibleOverlayAboveOrAt,
    isInsideSiblingPortal,
    isOverlayMotionReduced,
    isTopmostOverlay,
    mapOverlayButtonProps,
    resolveMaskClosable,
    resolvePortalTarget,
    type OverlayButtonProps,
} from "./overlay-scroll-lock";
import "./app-modal.css";

/**
 * AppModal — Celadon 产品弹窗壳（已完全替代 AntD Modal，并锁定 ESLint）。
 *
 * 用途：提供统一动效、焦点锁定与回归、Escape LIFO 栈、画布左舞台同屏挂载（stageDocked）
 *   以及弹窗级内联错误提示槽。Wave 2B–4 共存期暂留 `antd/es/_util/zindexContext` 桥接，
 *   确保与并存的 AntD Select/Dropdown/Popover 层级一致（Wave 5 卸载 AntD 时一并移除）。
 */

const dialogWidths = { prompt: 400, confirm: 360, form: 480 };
const MODAL_EXIT_MS = 130;

const FLUSH_STYLES = {
    container: { padding: 0, overflow: "hidden" } as CSSProperties,
    body: { padding: 0 } as CSSProperties,
} as const;

const STAGE_DOCKED_LAYER_STYLE: CSSProperties = {
    position: "absolute",
    inset: 0,
    pointerEvents: "auto",
};

type ModalClassNames = Partial<Record<"mask" | "wrapper" | "container" | "content" | "header" | "title" | "body" | "footer", string>>;
type ModalStyles = Partial<Record<"mask" | "wrapper" | "container" | "content" | "header" | "title" | "body" | "footer", CSSProperties>>;

export type AppModalProps = {
    variant?: keyof typeof dialogWidths;
    open?: boolean;
    title?: ReactNode;
    children?: ReactNode;
    footer?: ReactNode | null | ((originNode: ReactNode, extra: { OkBtn: React.ComponentType; CancelBtn: React.ComponentType }) => ReactNode);
    okText?: ReactNode;
    cancelText?: ReactNode;
    okType?: "primary" | "default" | "dashed" | "link" | "text" | "danger";
    okButtonProps?: OverlayButtonProps;
    cancelButtonProps?: OverlayButtonProps;
    confirmLoading?: boolean;
    onOk?: (event: MouseEvent<HTMLButtonElement>) => unknown;
    onCancel?: (event: MouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement> | KeyboardEvent) => void;
    afterClose?: () => void;
    afterOpenChange?: (open: boolean) => void;
    destroyOnHidden?: boolean;
    centered?: boolean;
    width?: number | string;
    style?: CSSProperties;
    styles?: ModalStyles | ((info: { props: AppModalProps }) => ModalStyles);
    className?: string;
    rootClassName?: string;
    wrapClassName?: string;
    classNames?: ModalClassNames;
    closable?: boolean | { disabled?: boolean; "aria-label"?: string; closeIcon?: ReactNode };
    closeIcon?: ReactNode;
    keyboard?: boolean;
    mask?: boolean | { closable?: boolean };
    maskClosable?: boolean;
    getContainer?: false | string | HTMLElement | (() => HTMLElement);
    zIndex?: number;
    transitionName?: string;
    maskTransitionName?: string;
    focusable?: { trap?: boolean; focusTriggerAfterClose?: boolean };
    focusTriggerAfterClose?: boolean;
    modalRender?: (node: ReactNode) => ReactNode;
    "aria-label"?: string;
    "data-testid"?: string;
    /** 内容自带外壳时去掉默认内边距，避免业务弹窗重复编写 styles。 */
    flush?: boolean;
    /** 普通详情/表单由壳负责滚动；自带布局的浮层保持原行为。 */
    scrollBody?: boolean;
    /**
     * 在画布内且窗口宽度允许左右并排时，挂载到左侧画布舞台而不是全局 body，
     * 保持右侧 BeefTV Agent 始终可看、可点、可同屏协作。
     */
    stageDocked?: boolean;
    /** 弹窗级内联错误提示槽（固定展示在底部操作区上方；`footer={null}` 的自定义底栏弹窗需自行渲染错误条）。 */
    error?: ReactNode;
};

export function AppModal(props: AppModalProps) {
    const {
        variant,
        open = false,
        title,
        children,
        footer,
        okText = "确定",
        cancelText = "取消",
        okType,
        okButtonProps,
        cancelButtonProps,
        confirmLoading = false,
        onOk,
        onCancel,
        afterClose,
        afterOpenChange,
        destroyOnHidden = true,
        centered = true,
        width = variant && dialogWidths[variant],
        style,
        styles,
        className,
        rootClassName,
        wrapClassName,
        classNames,
        closable = true,
        closeIcon,
        keyboard = true,
        mask = true,
        maskClosable,
        getContainer,
        zIndex: zIndexProp,
        focusable,
        focusTriggerAfterClose,
        modalRender,
        "aria-label": ariaLabel,
        "data-testid": dataTestId,
        flush = Boolean(variant),
        scrollBody = false,
        stageDocked = false,
        error,
    } = props;

    const titleId = useId();
    const inheritedOverlayClass = useContext(OverlayClassContext);
    // Temporary bridge with remaining AntD popups (Select/Dropdown/Popover) until Wave 5 removes AntD:
    // matches AntD useZIndex("Modal") (level 1 = 1100, nested +100, popup children +50).
    const parentZIndex = useContext(ZIndexContext);
    const zIndex = zIndexProp !== undefined ? zIndexProp : parentZIndex ? parentZIndex + 100 : 1100;
    const stagePortal = useCanvasStagePortal();
    const shouldDockToStage = Boolean(stageDocked && stagePortal.docked && stagePortal.container && getContainer === undefined);
    const [mounted, setMounted] = useState(open);
    const [closing, setClosing] = useState(false);
    const wasOpenRef = useRef(false);
    const openerRef = useRef<HTMLElement | null>(null);
    const modalRootRef = useRef<HTMLDivElement | null>(null);
    const modalWrapRef = useRef<HTMLDivElement | null>(null);
    const modalRef = useRef<HTMLDivElement | null>(null);
    const mouseDownOnWrapRef = useRef(false);
    const onCancelRef = useRef(onCancel);
    onCancelRef.current = onCancel;
    const afterCloseRef = useRef(afterClose);
    afterCloseRef.current = afterClose;
    const afterOpenChangeRef = useRef(afterOpenChange);
    afterOpenChangeRef.current = afterOpenChange;

    const shouldTrapFocus = !shouldDockToStage && focusable?.trap !== false;
    const restoreFocus = Boolean(
        variant && mask !== false && focusable?.focusTriggerAfterClose !== false && focusTriggerAfterClose !== false,
    );

    const activeBeforeCommit = restoreFocus && open && typeof document !== "undefined" ? document.activeElement : null;
    useLayoutEffect(() => {
        if (activeBeforeCommit instanceof HTMLElement && activeBeforeCommit !== document.body && !openerRef.current) {
            openerRef.current = activeBeforeCommit;
        }
    }, [activeBeforeCommit]);

    // Mount / exit animation lifecycle with single-fire afterClose & afterOpenChange
    useEffect(() => {
        if (open) {
            const firstOpen = !wasOpenRef.current;
            wasOpenRef.current = true;
            setMounted(true);
            setClosing(false);
            if (!firstOpen) return;
            const raf = window.requestAnimationFrame(() => afterOpenChangeRef.current?.(true));
            return () => window.cancelAnimationFrame(raf);
        }
        if (!wasOpenRef.current) return;
        wasOpenRef.current = false;

        const finishClose = () => {
            setClosing(false);
            if (destroyOnHidden) setMounted(false);
            afterCloseRef.current?.();
            afterOpenChangeRef.current?.(false);
            const trigger = openerRef.current;
            openerRef.current = null;
            if (restoreFocus && trigger) {
                window.requestAnimationFrame(() => {
                    if (trigger.isConnected && document.activeElement === document.body) {
                        trigger.focus({ preventScroll: true });
                    }
                });
            }
        };

        if (isOverlayMotionReduced()) {
            finishClose();
            return;
        }
        setClosing(true);
        const timer = window.setTimeout(finishClose, MODAL_EXIT_MS);
        return () => window.clearTimeout(timer);
    }, [destroyOnHidden, open, restoreFocus]);

    // Body scroll lock for full-screen modal overlays
    useEffect(() => {
        if (!open || mask === false || shouldDockToStage || getContainer === false) return;
        return acquireBodyScrollLock();
    }, [getContainer, mask, open, shouldDockToStage]);

    // Focus dialog on open when focus is not already inside it or a sibling portal
    useEffect(() => {
        if (!open || closing || !mounted) return;
        const modalEl = modalRef.current;
        if (!modalEl) return;
        const active = document.activeElement;
        if (active && (modalEl.contains(active) || isInsideSiblingPortal(active))) return;
        modalEl.focus({ preventScroll: true });
    }, [closing, mounted, open]);

    // Global Escape LIFO stack + Tab focus trap
    useEffect(() => {
        if (!open || typeof window === "undefined") return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Tab" && shouldTrapFocus) {
                const modalEl = modalRef.current;
                if (!modalEl) return;
                const active = document.activeElement;
                if (active && isInsideSiblingPortal(active)) return;
                // Only trap for topmost visible modal/drawer overlay
                if (!isTopmostOverlay(modalRootRef.current)) return;

                const focusables = getFocusableElements(modalEl);
                if (focusables.length === 0) {
                    event.preventDefault();
                    modalEl.focus({ preventScroll: true });
                    return;
                }
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey) {
                    if (!active || !modalEl.contains(active) || active === first || active === modalEl) {
                        event.preventDefault();
                        last.focus({ preventScroll: true });
                    }
                } else if (!active || !modalEl.contains(active) || active === last) {
                    event.preventDefault();
                    first.focus({ preventScroll: true });
                }
                return;
            }

            if (event.key !== "Escape" || keyboard === false || !onCancelRef.current || event.defaultPrevented || event.isComposing) return;
            if (hasVisibleOverlayAboveOrAt(HIGHER_PORTAL_OVERLAY_SELECTOR, zIndex)) {
                return;
            }
            if (!isTopmostOverlay(modalRootRef.current)) return;
            if (shouldDockToStage) {
                const active = document.activeElement;
                if (
                    active &&
                    active !== document.body &&
                    active !== document.documentElement &&
                    stagePortal.container &&
                    !stagePortal.container.contains(active)
                ) {
                    return;
                }
            }
            event.preventDefault();
            onCancelRef.current?.(event);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [keyboard, open, shouldDockToStage, shouldTrapFocus, stagePortal.container, zIndex]);

    if (!mounted && destroyOnHidden) return null;
    if (!mounted && !open) return null;

    const isVisible = open || closing;
    const state = open && !closing ? "open" : "closing";
    const resolvedClosable =
        closable === false
            ? null
            : typeof closable === "object"
                ? { disabled: closable.disabled, ariaLabel: closable["aria-label"] ?? "关闭", icon: closable.closeIcon ?? closeIcon }
                : { disabled: false, ariaLabel: "关闭", icon: closeIcon };
    const canMaskClose = resolveMaskClosable(mask, maskClosable);

    const rawStyles = typeof styles === "function" ? styles({ props }) : (styles ?? {});
    const scrollStyles: CSSProperties = scrollBody ? { maxHeight: "70dvh", overflowY: "auto", overscrollBehavior: "contain" } : {};
    const maskStyle: CSSProperties = {
        zIndex,
        ...(shouldDockToStage ? STAGE_DOCKED_LAYER_STYLE : undefined),
        ...rawStyles.mask,
    };
    const wrapStyle: CSSProperties = {
        zIndex,
        ...(shouldDockToStage ? { ...STAGE_DOCKED_LAYER_STYLE, overflow: "auto" } : undefined),
        ...rawStyles.wrapper,
    };
    const containerStyle: CSSProperties = {
        ...rawStyles.content,
        ...rawStyles.container,
        ...(flush ? FLUSH_STYLES.container : undefined),
    };
    const bodyStyle: CSSProperties = {
        ...scrollStyles,
        ...rawStyles.body,
        ...(flush ? FLUSH_STYLES.body : undefined),
    };
    const resolvedWidth = shouldDockToStage ? normalizeStageDockedModalWidth(width) : (width ?? 520);
    const dialogStyle: CSSProperties = {
        width: typeof resolvedWidth === "number" ? `${resolvedWidth}px` : typeof resolvedWidth === "string" ? resolvedWidth : undefined,
        ...(shouldDockToStage ? { maxWidth: "calc(100% - 24px)" } : undefined),
        ...style,
    };

    const CancelBtn = () => {
        const mapped = mapOverlayButtonProps(cancelButtonProps, variant ? "text" : "default");
        return (
            <Button
                {...mapped}
                onClick={(event) => {
                    mapped.onClick?.(event);
                    if (!event.defaultPrevented) onCancel?.(event);
                }}
            >
                {cancelText}
            </Button>
        );
    };
    const OkBtn = () => {
        const isDanger = okType === "danger" || Boolean(okButtonProps?.danger);
        const mappedVariant = okType && okType !== "danger" ? okType : "primary";
        const mapped = mapOverlayButtonProps(okButtonProps, mappedVariant);
        return (
            <Button
                {...mapped}
                danger={isDanger}
                loading={confirmLoading || mapped.loading}
                onClick={(event) => {
                    mapped.onClick?.(event);
                    if (!event.defaultPrevented) onOk?.(event);
                }}
            >
                {okText}
            </Button>
        );
    };

    const defaultButtons = (
        <>
            <CancelBtn />
            <OkBtn />
        </>
    );
    const errorBanner = error ? (
        <div className="app-dialog-error-banner" role="alert" aria-live="assertive">
            {error}
        </div>
    ) : null;

    let footerContent: ReactNode = null;
    if (footer !== null) {
        if (footer === undefined) {
            footerContent = (
                <>
                    {errorBanner}
                    {defaultButtons}
                </>
            );
        } else if (typeof footer === "function") {
            footerContent = (
                <>
                    {errorBanner}
                    {footer(defaultButtons, { OkBtn, CancelBtn })}
                </>
            );
        } else {
            footerContent = (
                <>
                    {errorBanner}
                    {footer}
                </>
            );
        }
    }

    const showHeader = title !== null && title !== undefined;
    const containerNode = (
        <div
            data-slot="modal-container"
            className={cn(classNames?.content, classNames?.container)}
            style={containerStyle}
        >
            {resolvedClosable ? (
                <button
                    type="button"
                    data-slot="modal-close"
                    aria-label={resolvedClosable.ariaLabel}
                    disabled={resolvedClosable.disabled}
                    onClick={(event) => onCancel?.(event)}
                >
                    {resolvedClosable.icon ?? <X size={16} aria-hidden />}
                </button>
            ) : null}
            {showHeader ? (
                <div data-slot="modal-header" className={classNames?.header} style={rawStyles.header}>
                    <div data-slot="modal-title" id={titleId} className={classNames?.title} style={rawStyles.title}>
                        {title}
                    </div>
                </div>
            ) : null}
            <div data-slot="modal-body" className={classNames?.body} style={bodyStyle}>
                {children}
            </div>
            {footer !== null ? (
                <div data-slot="modal-footer" className={classNames?.footer} style={rawStyles.footer}>
                    {footerContent}
                </div>
            ) : null}
        </div>
    );

    const dialogContent = (
        <div
            ref={modalRootRef}
            data-slot="modal-root"
            data-open={open ? "true" : "false"}
            data-state={state}
            data-inline={getContainer === false ? "true" : undefined}
            data-stage-docked={shouldDockToStage ? "true" : undefined}
            className={cn(inheritedOverlayClass, rootClassName)}
            style={{ zIndex, display: isVisible ? undefined : "none" }}
        >
            {mask !== false ? (
                <div
                    data-slot="modal-mask"
                    data-state={state}
                    className={classNames?.mask}
                    style={maskStyle}
                    aria-hidden="true"
                />
            ) : null}
            <div
                ref={modalWrapRef}
                data-slot="modal-wrap"
                data-centered={centered ? "true" : undefined}
                className={cn(wrapClassName, classNames?.wrapper)}
                style={wrapStyle}
                onMouseDown={(event) => {
                    mouseDownOnWrapRef.current = event.target === event.currentTarget;
                }}
                onClick={(event) => {
                    const startedOnWrap = mouseDownOnWrapRef.current;
                    mouseDownOnWrapRef.current = false;
                    if (startedOnWrap && event.target === event.currentTarget && canMaskClose) {
                        onCancel?.(event);
                    }
                }}
            >
                <div
                    ref={modalRef}
                    role="dialog"
                    aria-modal={!shouldDockToStage}
                    aria-label={ariaLabel}
                    aria-labelledby={!ariaLabel && showHeader ? titleId : undefined}
                    tabIndex={-1}
                    data-slot="modal"
                    data-state={state}
                    data-testid={dataTestId}
                    className={cn(
                        className,
                        variant && "app-dialog",
                        variant && `app-dialog-${variant}`,
                        scrollBody && "workspace-dialog",
                        shouldDockToStage && "app-modal-stage-docked",
                    )}
                    style={dialogStyle}
                >
                    {modalRender ? modalRender(containerNode) : containerNode}
                </div>
            </div>
        </div>
    );

    const wrappedDialogContent = <ZIndexContext.Provider value={zIndex}>{dialogContent}</ZIndexContext.Provider>;
    const portalTarget = shouldDockToStage ? stagePortal.container! : resolvePortalTarget(getContainer);
    if (portalTarget === false || !portalTarget) return wrappedDialogContent;
    return createPortal(wrappedDialogContent, portalTarget);
}
