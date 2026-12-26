import { AlertCircle } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/base/buttons";
import { Popover, type PopupPlacement } from "@/components/ui/base/popover";
import { mapOverlayButtonProps, type OverlayButtonProps } from "@/components/ui/product/app-modal/overlay-scroll-lock";
import "./popconfirm.css";

/**
 * Popconfirm — Celadon 气泡确认框（已完全替代 AntD Popconfirm，并锁定 ESLint）。
 *
 * 用途：在触发控件旁弹出轻量二次确认卡片，支持异步 onConfirm 加载态与失败保留打开。
 */

export type PopconfirmProps = {
    title: ReactNode | (() => ReactNode);
    description?: ReactNode | (() => ReactNode);
    okText?: ReactNode;
    cancelText?: ReactNode;
    okType?: "primary" | "default" | "dashed" | "link" | "text" | "danger";
    okButtonProps?: OverlayButtonProps;
    cancelButtonProps?: OverlayButtonProps;
    icon?: ReactNode;
    onConfirm?: (event?: MouseEvent<HTMLButtonElement>) => unknown;
    onCancel?: (event?: MouseEvent<HTMLButtonElement>) => void;
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
    placement?: PopupPlacement;
    disabled?: boolean;
    classNames?: { root?: string; container?: string; body?: string };
    rootClassName?: string;
    zIndex?: number;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    children?: ReactNode;
};

export function Popconfirm(props: PopconfirmProps) {
    const {
        title,
        description,
        okText = "确定",
        cancelText = "取消",
        okType = "primary",
        okButtonProps,
        cancelButtonProps,
        icon,
        onConfirm,
        onCancel,
        open: controlledOpen,
        defaultOpen = false,
        onOpenChange,
        placement = "top",
        disabled = false,
        classNames,
        rootClassName,
        zIndex,
        getPopupContainer,
        children,
    } = props;

    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const [loading, setLoading] = useState(false);
    const isControlled = controlledOpen !== undefined;
    const isOpen = !disabled && (isControlled ? controlledOpen : uncontrolledOpen);

    const setOpen = (next: boolean) => {
        if (!isControlled) setUncontrolledOpen(next);
        onOpenChange?.(next);
    };

    const handleCancel = (event: MouseEvent<HTMLButtonElement>) => {
        cancelButtonProps?.onClick?.(event);
        if (event.defaultPrevented || loading) return;
        onCancel?.(event);
        setOpen(false);
    };

    const handleConfirm = async (event: MouseEvent<HTMLButtonElement>) => {
        okButtonProps?.onClick?.(event);
        if (event.defaultPrevented || loading) return;
        if (!onConfirm) {
            setOpen(false);
            return;
        }
        try {
            const result = onConfirm(event);
            if (result && typeof (result as PromiseLike<unknown>).then === "function") {
                setLoading(true);
                await result;
            }
            setOpen(false);
        } catch {
            // Keep open on async rejection so the user can retry or inspect feedback.
        } finally {
            setLoading(false);
        }
    };

    const isDanger = okType === "danger" || Boolean(okButtonProps?.danger);
    const resolvedVariant = okType !== "danger" ? okType : "primary";
    const okMapped = mapOverlayButtonProps(okButtonProps, resolvedVariant);
    const cancelMapped = mapOverlayButtonProps(cancelButtonProps, "default");

    const resolvedTitle = typeof title === "function" ? title() : title;
    const resolvedDescription = typeof description === "function" ? description() : description;

    const content = (
        <div data-slot="popconfirm-inner">
            <div data-slot="popconfirm-message">
                {icon !== null ? (
                    <span data-slot="popconfirm-icon" aria-hidden="true">
                        {icon ?? <AlertCircle size={15} />}
                    </span>
                ) : null}
                <div data-slot="popconfirm-text">
                    <div data-slot="popconfirm-title">{resolvedTitle}</div>
                    {resolvedDescription !== null && resolvedDescription !== undefined ? (
                        <div data-slot="popconfirm-description">{resolvedDescription}</div>
                    ) : null}
                </div>
            </div>
            <div data-slot="popconfirm-buttons">
                <Button {...cancelMapped} size={cancelMapped.size ?? "sm"} disabled={loading || cancelMapped.disabled} onClick={handleCancel}>
                    {cancelText}
                </Button>
                <Button
                    {...okMapped}
                    size={okMapped.size ?? "sm"}
                    danger={isDanger}
                    loading={loading || okMapped.loading}
                    onClick={(event) => void handleConfirm(event)}
                >
                    {okText}
                </Button>
            </div>
        </div>
    );

    return (
        <Popover
            rootSlot="popconfirm"
            trigger="click"
            destroyOnHidden
            placement={placement}
            disabled={disabled}
            open={isOpen}
            onOpenChange={(next) => {
                if (!next && loading) return;
                setOpen(next);
            }}
            rootClassName={rootClassName}
            classNames={classNames}
            zIndex={zIndex}
            getPopupContainer={getPopupContainer}
            content={content}
        >
            {children}
        </Popover>
    );
}
