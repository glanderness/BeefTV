import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Info, X, XCircle } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { Button } from "@/components/ui/base/buttons";
import { CELADON_DURATION, CELADON_EASE, isCeladonMotionReduced } from "@/lib/motion";
import { cn } from "@/lib/utils";

export type ConfirmTone = "confirm" | "warning" | "info" | "error";

export type ConfirmButtonProps = {
    danger?: boolean;
    disabled?: boolean;
    className?: string;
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
    if (tone === "error") return <XCircle className="size-5 shrink-0 text-status-error" aria-hidden />;
    if (tone === "warning" || tone === "confirm") return <AlertTriangle className="size-5 shrink-0 text-status-warning" aria-hidden />;
    return <Info className="size-5 shrink-0 text-muted-foreground" aria-hidden />;
}

const FOCUSABLE_SELECTOR = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function ConfirmDialogCard({ instance, isTop, onClose }: { instance: ConfirmInstance; isTop: boolean; onClose: (id: string) => void }) {
    const { id, tone, options, triggerEl } = instance;
    const titleId = useId();
    const dialogRef = useRef<HTMLDivElement | null>(null);
    const okRef = useRef<HTMLButtonElement | null>(null);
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

    const restoreFocus = () => {
        if (triggerEl && triggerEl.isConnected) {
            queueMicrotask(() => triggerEl.focus({ preventScroll: true }));
        }
    };

    const handleCancel = () => {
        if (pending) return;
        options.onCancel?.();
        onClose(id);
        restoreFocus();
    };
    const cancelRef = useRef(handleCancel);
    cancelRef.current = handleCancel;

    const handleOk = async () => {
        if (pending) return;
        const result = options.onOk?.();
        if (result && typeof (result as Promise<unknown>).then === "function") {
            setPending(true);
            try {
                await result;
                if (!mountedRef.current) return;
                onClose(id);
                restoreFocus();
            } catch {
                // Keep dialog open so the caller can show an inline/toast error.
                if (mountedRef.current) setPending(false);
            }
            return;
        }
        onClose(id);
        restoreFocus();
    };

    useEffect(() => {
        if (!isTop) return;
        const timer = window.setTimeout(() => okRef.current?.focus({ preventScroll: true }), 0);
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                if (!pendingRef.current) cancelRef.current();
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
    }, [isTop]);

    const resolvedIcon = options.icon === null ? null : (options.icon ?? <DefaultToneIcon tone={tone} />);
    const widthStyle = options.width !== undefined
        ? { width: typeof options.width === "number" ? `min(${options.width}px, calc(100vw - 32px))` : options.width }
        : { width: "min(380px, calc(100vw - 32px))" };

    return (
        <motion.div
            data-slot="confirm-backdrop"
            className="fixed inset-0 z-[calc(var(--z-loader)+100)] flex items-center justify-center bg-black/40 p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={reduced ? { duration: 0.01 } : { duration: 0.16, ease: CELADON_EASE.out }}
            onClick={(event) => {
                if (event.target === event.currentTarget && (options.maskClosable ?? false)) {
                    handleCancel();
                }
            }}
        >
            <motion.div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={options.title ? titleId : undefined}
                data-slot="confirm-dialog"
                data-tone={tone}
                style={widthStyle}
                initial={reduced ? { opacity: 1 } : { opacity: 0, y: 8, scale: 0.975 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }}
                transition={reduced ? { duration: 0.01 } : { duration: CELADON_DURATION.overlayIn, ease: CELADON_EASE.out }}
                className={cn(
                    "relative flex flex-col rounded-[var(--r-2xl)] border border-[var(--ui-line)] bg-[var(--card)] p-5 text-foreground shadow-[var(--elevation-overlay)]",
                    options.className,
                )}
            >
                {options.closable ? (
                    <button
                        type="button"
                        aria-label="关闭"
                        disabled={pending}
                        onClick={handleCancel}
                        className="absolute top-4 right-4 flex size-7 cursor-pointer items-center justify-center rounded-[var(--r-md)] text-muted-foreground hover:bg-surface-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                    >
                        <X className="size-4" aria-hidden />
                    </button>
                ) : null}
                <div className="flex items-start gap-3">
                    {resolvedIcon ? <div className="mt-0.5">{resolvedIcon}</div> : null}
                    <div className="min-w-0 flex-1">
                        {options.title ? (
                            <h2 id={titleId} className="m-0 pr-6 text-heading font-medium leading-6 text-foreground">
                                {options.title}
                            </h2>
                        ) : null}
                        {options.content ? (
                            <div className={cn("max-h-[60dvh] overflow-y-auto text-body leading-[22px] text-muted-foreground break-words", options.title && "mt-2")}>
                                {options.content}
                            </div>
                        ) : null}
                    </div>
                </div>
                <div className="mt-5 flex flex-wrap justify-end gap-2">
                    {showCancel ? (
                        <Button
                            variant="ghost"
                            disabled={pending || options.cancelButtonProps?.disabled}
                            className={options.cancelButtonProps?.className}
                            onClick={handleCancel}
                        >
                            {options.cancelText ?? "取消"}
                        </Button>
                    ) : null}
                    <Button
                        ref={okRef}
                        variant={options.okType === "default" ? "default" : "primary"}
                        danger={isDanger}
                        loading={pending}
                        disabled={options.okButtonProps?.disabled}
                        className={options.okButtonProps?.className}
                        onClick={() => void handleOk()}
                    >
                        {options.okText ?? "确定"}
                    </Button>
                </div>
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
