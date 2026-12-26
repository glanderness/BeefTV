import { Modal, type ModalProps } from "antd";
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import "./app-modal.css";

// App.useApp().modal 直接创建的确认框也通过 ConfigProvider 共享按钮与弹窗样式。
export const appModalDefaults = {
    centered: true,
    className: "app-modal-host",
    okButtonProps: { autoInsertSpace: false },
    cancelButtonProps: { autoInsertSpace: false },
};

const dialogWidths = { prompt: 400, confirm: 360, form: 480 };

import { normalizeStageDockedModalWidth, useCanvasStagePortal } from "@/components/canvas/canvas-stage-portal";

// 用途：产品弹窗壳。消费 token 由内容自己负责。接管 AntD Modal 的重复 flush 内边距与画布左舞台同屏挂载。
const FLUSH_STYLES = {
    container: { padding: 0, overflow: "hidden" },
    body: { padding: 0 },
} as const;

const STAGE_DOCKED_LAYER_STYLE: CSSProperties = {
    position: "absolute",
    inset: 0,
    pointerEvents: "auto",
};

export type AppModalProps = ModalProps & {
    variant?: keyof typeof dialogWidths;
    /** 内容自带外壳时去掉 AntD 默认内边距，避免每个业务弹窗复制同一套 styles。 */
    flush?: boolean;
    /** 普通详情/表单由壳负责滚动；自带布局的浮层保持原行为。 */
    scrollBody?: boolean;
    /**
     * 在画布内且窗口宽度允许左右并排时，挂载到左侧画布舞台而不是全局 body，
     * 保持右侧 BeefTV Agent 始终可看、可点、可同屏协作。
     */
    stageDocked?: boolean;
    /** 弹窗级内联错误提示槽（固定展示在底部操作区上方，不被全局提示条吞没；`footer={null}` 的自定义底栏弹窗需自行渲染错误条）。 */
    error?: ReactNode;
};

export function AppModal({
    variant,
    open,
    afterClose,
    flush = Boolean(variant),
    scrollBody = false,
    stageDocked = false,
    error,
    destroyOnHidden = true,
    centered = true,
    styles,
    style,
    width = variant && dialogWidths[variant],
    getContainer,
    className,
    focusable,
    closable,
    onCancel,
    footer,
    ...props
}: AppModalProps) {
    const stagePortal = useCanvasStagePortal();
    const shouldDockToStage = Boolean(stageDocked && stagePortal.docked && stagePortal.container && getContainer === undefined);
    const handleCancel: ModalProps["onCancel"] = onCancel
        ? (event) => {
              if (shouldDockToStage && event && "key" in event && event.key === "Escape") {
                  if (event.defaultPrevented) return;
                  const active = typeof document !== "undefined" ? document.activeElement : null;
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
              onCancel(event);
          }
        : undefined;
    const handleCancelRef = useRef(handleCancel);
    handleCancelRef.current = handleCancel;
    const resolvedClosable: ModalProps["closable"] =
        closable === false
            ? false
            : closable && typeof closable === "object"
                ? { "aria-label": "关闭", ...closable }
                : { "aria-label": "关闭" };
    const hasCancelHandler = Boolean(onCancel);
    const modalWrapRef = useRef<HTMLElement | null>(null);
    useEffect(() => {
        if (!open || props.keyboard === false || !hasCancelHandler || typeof window === "undefined") return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            // Let higher-layer floating overlays (dropdowns, popovers, drawers, command palette, image previews) consume Escape first.
            const overlaySelector = [
                ".ant-select-dropdown:not(.ant-select-dropdown-hidden)",
                ".ant-dropdown:not(.ant-dropdown-hidden)",
                ".ant-popover:not(.ant-popover-hidden)",
                ".ant-picker-dropdown:not(.ant-picker-dropdown-hidden)",
                ".ant-cascader-dropdown:not(.ant-cascader-dropdown-hidden)",
                ".ant-drawer-open",
                '.workspace-palette-backdrop:not([data-state="closing"])',
                ".ant-image-preview-wrap",
            ].join(", ");
            if (Array.from(document.querySelectorAll<HTMLElement>(overlaySelector)).some((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden")) {
                return;
            }
            const visibleWraps = Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-wrap")).filter((el) => {
                const style = getComputedStyle(el);
                return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
            });
            if (!visibleWraps.length) return;
            const topmost = visibleWraps.reduce((best, current) => {
                const bestZ = Number.parseInt(getComputedStyle(best).zIndex || "0", 10) || 0;
                const curZ = Number.parseInt(getComputedStyle(current).zIndex || "0", 10) || 0;
                return curZ >= bestZ ? current : best;
            });
            const ownWrap = modalWrapRef.current;
            if (!ownWrap || topmost !== ownWrap) return;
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
            handleCancelRef.current?.(event as unknown as Parameters<NonNullable<ModalProps["onCancel"]>>[0]);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, props.keyboard, hasCancelHandler, shouldDockToStage, stagePortal.container]);

    const opener = useRef<HTMLElement | null>(null);
    const restoreFocus = Boolean(variant && props.mask !== false && focusable?.focusTriggerAfterClose !== false && props.focusTriggerAfterClose !== false);
    // Read before committing the dialog so autofocus and the focus trap cannot
    // replace the trigger with the input or close button.
    const activeBeforeCommit = restoreFocus && open && typeof document !== "undefined" ? document.activeElement : null;
    useLayoutEffect(() => {
        if (activeBeforeCommit instanceof HTMLElement && activeBeforeCommit !== document.body && !opener.current) {
            opener.current = activeBeforeCommit;
        }
    }, [activeBeforeCommit]);

    const handleAfterClose = () => {
        const trigger = opener.current;
        opener.current = null;
        afterClose?.();
        if (!restoreFocus || !trigger) return;
        requestAnimationFrame(() => {
            if (trigger.isConnected && document.activeElement === document.body) {
                trigger.focus({ preventScroll: true });
            }
        });
    };

    const mergeResolvedStyles = (resolved: unknown) => {
        const base = resolved && typeof resolved === "object" ? (resolved as Record<string, unknown>) : {};
        const suppliedBody = base.body && typeof base.body === "object" ? (base.body as CSSProperties) : {};
        const suppliedMask = base.mask && typeof base.mask === "object" ? (base.mask as CSSProperties) : {};
        const suppliedWrapper = base.wrapper && typeof base.wrapper === "object" ? (base.wrapper as CSSProperties) : {};
        const scrollStyles = scrollBody ? { maxHeight: "70dvh", overflowY: "auto" as const, overscrollBehavior: "contain" as const } : {};
        const dockedLayerPatch = shouldDockToStage
            ? {
                  mask: { ...STAGE_DOCKED_LAYER_STYLE, ...suppliedMask },
                  wrapper: { ...STAGE_DOCKED_LAYER_STYLE, overflow: "auto" as const, ...suppliedWrapper },
              }
            : {};

        if (!flush) {
            return {
                ...base,
                ...dockedLayerPatch,
                body: { ...scrollStyles, ...suppliedBody },
            };
        }
        const container = base.container && typeof base.container === "object" ? (base.container as CSSProperties) : {};
        const body = base.body && typeof base.body === "object" ? (base.body as CSSProperties) : {};
        return {
            ...base,
            ...dockedLayerPatch,
            container: { ...container, ...FLUSH_STYLES.container },
            body: { ...scrollStyles, ...body, ...FLUSH_STYLES.body },
        };
    };
    const mergedStyles =
        typeof styles === "function"
            ? (info: { props: ModalProps }) => mergeResolvedStyles(styles(info))
            : mergeResolvedStyles(styles);
    const resolvedWidth = shouldDockToStage ? normalizeStageDockedModalWidth(width) : width;
    const resolvedStyle: CSSProperties | undefined = shouldDockToStage
        ? { maxWidth: "calc(100% - 24px)", ...style }
        : style;

    const errorBanner = error ? (
        <div className="app-dialog-error-banner" role="alert" aria-live="assertive">
            {error}
        </div>
    ) : null;

    const resolvedFooter: ModalProps["footer"] =
        !error || footer === null
            ? footer
            : footer === undefined
              ? (originNode) => (
                    <>
                        {errorBanner}
                        {originNode}
                    </>
                )
              : typeof footer === "function"
                ? (originNode, extra) => (
                      <>
                          {errorBanner}
                          {footer(originNode, extra)}
                      </>
                  )
                : (
                      <>
                          {errorBanner}
                          {footer}
                      </>
                  );

    return (
        <Modal
            destroyOnHidden={destroyOnHidden}
            centered={centered}
            transitionName={variant && "ant-fade"}
            open={open}
            afterClose={restoreFocus ? handleAfterClose : afterClose}
            cancelButtonProps={{ ...(variant && { type: "text" }), ...props.cancelButtonProps }}
            footer={resolvedFooter}
            {...props}
            closable={resolvedClosable}
            onCancel={handleCancel}
            modalRender={(node) => {
                const rendered = props.modalRender ? props.modalRender(node) : node;
                return (
                    <span
                        style={{ display: "contents" }}
                        ref={(el) => {
                            modalWrapRef.current = el?.closest(".ant-modal-wrap") as HTMLElement | null;
                        }}
                    >
                        {rendered}
                    </span>
                );
            }}
            focusable={shouldDockToStage ? { trap: false, ...focusable } : focusable}
            width={resolvedWidth}
            style={resolvedStyle}
            getContainer={shouldDockToStage ? () => stagePortal.container! : getContainer}
            className={[className, variant && "app-dialog", variant && `app-dialog-${variant}`, scrollBody && "workspace-dialog", shouldDockToStage && "app-modal-stage-docked"].filter(Boolean).join(" ")}
            styles={mergedStyles as ModalProps["styles"]}
        />
    );
}
