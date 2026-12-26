import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Info, X, XCircle } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { Button, type ButtonProps } from "@/components/ui/base/buttons";
import { CELADON_DURATION, CELADON_EASE, isCeladonMotionReduced } from "@/lib/motion";
import { cn } from "@/lib/utils";
import "./feedback.css";

export type ConfirmTone = "confirm" | "warning" | "info" | "error";

export type ConfirmButtonProps = {
    danger?: boolean;
    disabled?: boolean;
    loading?: boolean;
    type?: ButtonProps["variant"];
    variant?: ButtonProps["variant"];
    autoInsertSpace?: boolean;
    className?: string;
    style?: CSSProperties;
};

export type ConfirmOptions = {
    title?: ReactNode;
    content?: ReactNode;
    icon?: ReactNode;
    okText?: ReactNode;
    cancelText?: ReactNode;
    okType?: "primary" | "default" | "danger";
    okButtonProps?: ConfirmButtonProps;
    cancelButtonProps?: ConfirmButtonProps;
    closable?: boolean;
    maskClosable?: boolean;
    width?: number | string;
    centered?: boolean;
    className?: string;
    kind?: string;
    section?: string;
    footer?: ReactNode | null;
    autoFocusButton?: "ok" | "cancel" | null;
    focusable?: { autoFocusButton?: "ok" | "cancel" | null; focusTriggerAfterClose?: boolean };
    afterClose?: () => void;
    onOk?: () => unknown;
    onCancel?: () => unknown;
};

export type ConfirmInstance = {
    id: string;
    tone: ConfirmTone;
    options: ConfirmOptions;
    triggerEl: HTMLElement | null;
};

function DefaultToneIcon({ tone }: { tone: ConfirmTone }) {
    if (tone === "error") return <XCircle data-slot="confirm-icon" data-tone={tone} className="size-5" aria-hidden />;
    if (tone === "warning" || tone === "confirm") return <AlertTriangle data-slot="confirm-icon" data-tone={tone} className="size-5" aria-hidden />;
    return <Info data-slot="confirm-icon" data-tone={tone} className="size-5" aria-hidden />;
}

const FOCUSABLE_SELECTOR = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function ConfirmDialogCard({ instance, isTop, onClose }: { instance: ConfirmInstance; isTop: boolean; onClose: (id: string) => void }) {
    const { id, tone, options } = instance;
    const titleId = useId();
    const dialogRef = useRef<HTMLDivElement | null>(null);
    const okRef = useRef<HTMLButtonElement | null>(null);
    const cancelRef = useRef<HTMLButtonElement | null>(null);
    const mountedRef = useRef(true);
    const [pending, setPending] = useState(false);
    const pendingRef = useRef(false);
    pendingRef.current = pending;
    const reduced = isCeladonMotionReduced();

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const isInfoOnly = tone === "info" && options.cancelText === null;
    const showCancel = options.cancelText !== null && !isInfoOnly;
    const isDanger = Boolean(options.okButtonProps?.danger || options.okType === "danger" || tone === "error");
    const autoFocusTarget = options.focusable?.autoFocusButton !== undefined
        ? options.focusable.autoFocusButton
        : options.autoFocusButton !== undefined
            ? options.autoFocusButton
            : "ok";

    const handleCancel = () => {
        if (pending) return;
        options.onCancel?.();
        onClose(id);
    };
    const cancelRefFn = useRef(handleCancel);
    cancelRefFn.current = handleCancel;

    const handleOk = async () => {
        if (pending) return;
        const result = options.onOk?.();
        if (result && typeof (result as Promise<unknown>).then === "function") {
            setPending(true);
            try {
                await result;
                if (!mountedRef.current) return;
                onClose(id);
            } catch {
                // Keep dialog open so the caller can show an inline/toast error.
                if (mountedRef.current) setPending(false);
            }
            return;
        }
        onClose(id);
    };

    useEffect(() => {
        if (!isTop) return;
        const timer = window.setTimeout(() => {
            if (autoFocusTarget === null) {
                dialogRef.current?.focus({ preventScroll: true });
            } else if (autoFocusTarget === "cancel") {
                (cancelRef.current ?? okRef.current ?? dialogRef.current)?.focus({ preventScroll: true });
            } else {
                (okRef.current ?? cancelRef.current ?? dialogRef.current)?.focus({ preventScroll: true });
            }
        }, 0);
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                if (!pendingRef.current) cancelRefFn.current();
                return;
            }
            if (event.key === "Tab" && dialogRef.current) {
                const focusables = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
                    .filter((el) => el.getClientRects().length > 0);
                if (focusables.length === 0) {
                    event.preventDefault();
                    return;
                }
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                const active = document.activeElement as HTMLElement | null;
                if (event.shiftKey) {
                    if (!active || active === first || !dialogRef.current.contains(active)) {
                        event.preventDefault();
                        last.focus({ preventScroll: true });
                    }
                } else if (!active || active === last || !dialogRef.current.contains(active)) {
                    event.preventDefault();
                    first.focus({ preventScroll: true });
                }
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [autoFocusTarget, isTop]);

    const resolvedIcon = options.icon === null ? null : (options.icon ?? <DefaultToneIcon tone={tone} />);
    const widthStyle = options.width !== undefined
        ? { width: typeof options.width === "number" ? `min(${options.width}px, calc(100vw - 32px))` : options.width }
        : { width: "min(380px, calc(100vw - 32px))" };

    const okVariant: ButtonProps["variant"] = options.okButtonProps?.variant
        ?? options.okButtonProps?.type
        ?? (options.okType === "default" ? "default" : "primary");
    const cancelVariant: ButtonProps["variant"] = options.cancelButtonProps?.variant
        ?? options.cancelButtonProps?.type
        ?? "ghost";

    return (
        <motion.div
            data-slot="confirm-backdrop"
            style={{ position: "fixed", inset: 0, zIndex: "calc(var(--z-loader, 1200) + 100)" }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reduced ? undefined : { opacity: 0 }}
            transition={reduced ? { duration: 0 } : { duration: 0.16, ease: CELADON_EASE.out }}
            onClick={(event) => {
                if (event.target === event.currentTarget && (options.maskClosable ?? false)) {
                    handleCancel();
                }
            }}
        >
            <motion.div
                ref={dialogRef}
                role="dialog"
                tabIndex={-1}
                aria-modal="true"
                aria-labelledby={options.title ? titleId : undefined}
                data-slot="confirm-dialog"
                data-tone={tone}
                style={widthStyle}
                initial={reduced ? { opacity: 1 } : { opacity: 0, y: 8, scale: 0.975 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={reduced ? undefined : { opacity: 0, y: 6, scale: 0.98 }}
                transition={reduced ? { duration: 0 } : { duration: CELADON_DURATION.overlayIn, ease: CELADON_EASE.out }}
                className={cn(options.className)}
            >
                {options.closable ? (
                    <button
                        type="button"
                        data-slot="confirm-close"
                        aria-label="关闭"
                        disabled={pending}
                        onClick={handleCancel}
                    >
                        <X className="size-4" aria-hidden />
                    </button>
                ) : null}
                <div data-slot="confirm-header">
                    {resolvedIcon ? <div>{resolvedIcon}</div> : null}
                    <div data-slot="confirm-main">
                        {options.title ? (
                            <h2 id={titleId} data-slot="confirm-title">
                                {options.title}
                            </h2>
                        ) : null}
                        {options.content ? (
                            <div data-slot="confirm-body">
                                {options.content}
                            </div>
                        ) : null}
                    </div>
                </div>
                {options.footer === null ? null : options.footer !== undefined ? (
                    <div data-slot="confirm-actions">{options.footer}</div>
                ) : (
                    <div data-slot="confirm-actions">
                        {showCancel ? (
                            <Button
                                ref={cancelRef}
                                variant={cancelVariant}
                                danger={options.cancelButtonProps?.danger}
                                loading={options.cancelButtonProps?.loading}
                                disabled={pending || options.cancelButtonProps?.disabled}
                                className={options.cancelButtonProps?.className}
                                style={options.cancelButtonProps?.style}
                                onClick={handleCancel}
                            >
                                {options.cancelText ?? "取消"}
                            </Button>
                        ) : null}
                        <Button
                            ref={okRef}
                            variant={okVariant}
                            danger={isDanger}
                            loading={pending || options.okButtonProps?.loading}
                            disabled={options.okButtonProps?.disabled}
                            className={options.okButtonProps?.className}
                            style={options.okButtonProps?.style}
                            onClick={() => void handleOk()}
                        >
                            {options.okText ?? "确定"}
                        </Button>
                    </div>
                )}
            </motion.div>
        </motion.div>
    );
}

export function ConfirmHost({ items, onClose }: { items: ConfirmInstance[]; onClose: (id: string) => void }) {
    if (typeof document === "undefined") return null;

    return createPortal(
        <AnimatePresence>
            {items.map((item, index) => (
                <ConfirmDialogCard key={item.id} instance={item} isTop={index === items.length - 1} onClose={onClose} />
            ))}
        </AnimatePresence>,
        document.body,
    );
}
