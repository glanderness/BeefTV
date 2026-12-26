import { createContext, isValidElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ConfirmHost, type ConfirmInstance, type ConfirmOptions, type ConfirmTone } from "./confirm-host";
import { ToastViewport, type ToastItem, type ToastTone } from "./toast-viewport";

/**
 * FeedbackProvider / useFeedback / feedback — Celadon 全局轻提示与确认框（零 AntD 依赖）。
 *
 * 用途：替代 AntD App.useApp() 的 message 与 modal.confirm，以及静态 message.*。
 * token：Toast 与 Confirm 均消费 `--workspace-surface-strong`、`--card`、`--ui-line`、`--ui-ink`、
 *   `--ui-inverse`、`--elevation-overlay` 与状态色 token，遵守 `.no-motion` 与
 *   `prefers-reduced-motion`。
 * 对标：AntD App.useApp() / Sonner / macOS Sheet Confirm。
 * 明暗：全部颜色走语义 token，深浅双主题自动适配。
 */

export type ToastOpenConfig = {
    key?: string | number;
    type?: ToastTone;
    content: ReactNode;
    duration?: number;
    className?: string;
};

export type ToastAPI = {
    success: (content: ReactNode | ToastOpenConfig, duration?: number, onClose?: () => void) => () => void;
    error: (content: ReactNode | ToastOpenConfig, duration?: number, onClose?: () => void) => () => void;
    warning: (content: ReactNode | ToastOpenConfig, duration?: number, onClose?: () => void) => () => void;
    info: (content: ReactNode | ToastOpenConfig, duration?: number, onClose?: () => void) => () => void;
    loading: (content: ReactNode | ToastOpenConfig, duration?: number, onClose?: () => void) => () => void;
    open: (config: ToastOpenConfig) => () => void;
    destroy: (key?: string | number) => void;
};

export type ConfirmAPI = {
    confirm: (options: ConfirmOptions) => { destroy: () => void; update: (patch: Partial<ConfirmOptions>) => void };
    warning: (options: ConfirmOptions) => { destroy: () => void; update: (patch: Partial<ConfirmOptions>) => void };
    info: (options: ConfirmOptions) => { destroy: () => void; update: (patch: Partial<ConfirmOptions>) => void };
    error: (options: ConfirmOptions) => { destroy: () => void; update: (patch: Partial<ConfirmOptions>) => void };
};

export type FeedbackContextValue = {
    message: ToastAPI;
    toast: ToastAPI;
    modal: ConfirmAPI;
    confirm: ConfirmAPI["confirm"];
};

const MAX_TOASTS = 3;
const DEFAULT_DURATION_SEC = 3;

let nextToastSeq = 1;
let nextConfirmSeq = 1;

function createFallbackToast(): ToastAPI {
    const noop = () => () => {};
    return { success: noop, error: noop, warning: noop, info: noop, loading: noop, open: noop, destroy: () => {} };
}

function createFallbackModal(): ConfirmAPI {
    const noop = () => ({ destroy: () => {}, update: () => {} });
    return { confirm: noop, warning: noop, info: noop, error: noop };
}

const fallbackFeedback: FeedbackContextValue = {
    message: createFallbackToast(),
    toast: createFallbackToast(),
    modal: createFallbackModal(),
    confirm: createFallbackModal().confirm,
};

let activeFeedback: FeedbackContextValue = fallbackFeedback;

/** 供非 React 组件模块（如 stores/services）调用的命令式入口。 */
export const feedback: FeedbackContextValue = {
    get message() { return activeFeedback.message; },
    get toast() { return activeFeedback.toast; },
    get modal() { return activeFeedback.modal; },
    get confirm() { return activeFeedback.confirm; },
};

export const FeedbackContext = createContext<FeedbackContextValue | null>(null);

export function useFeedback(): FeedbackContextValue {
    return useContext(FeedbackContext) ?? activeFeedback;
}

export function FeedbackProvider({ children, maxCount = MAX_TOASTS }: { children: ReactNode; maxCount?: number }) {
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const toastsRef = useRef<ToastItem[]>([]);
    const [confirms, setConfirms] = useState<ConfirmInstance[]>([]);
    const confirmsRef = useRef<ConfirmInstance[]>([]);
    const closedConfirmIdsRef = useRef<Set<string>>(new Set());
    const timersRef = useRef<Map<string, number>>(new Map());

    const clearTimer = useCallback((id: string) => {
        const handle = timersRef.current.get(id);
        if (handle !== undefined) {
            window.clearTimeout(handle);
            timersRef.current.delete(id);
        }
    }, []);

    const dismissToast = useCallback((idOrKey?: string | number) => {
        if (idOrKey === undefined) {
            timersRef.current.forEach((handle) => window.clearTimeout(handle));
            timersRef.current.clear();
            const removed = toastsRef.current;
            toastsRef.current = [];
            setToasts([]);
            removed.forEach((item) => item.onClose?.());
            return;
        }
        const keyStr = String(idOrKey);
        const removed = toastsRef.current.filter((item) => item.id === keyStr || item.key === keyStr);
        removed.forEach((item) => clearTimer(item.id));
        const next = toastsRef.current.filter((item) => item.id !== keyStr && item.key !== keyStr);
        toastsRef.current = next;
        setToasts(next);
        removed.forEach((item) => item.onClose?.());
    }, [clearTimer]);

    const openToast = useCallback((config: ToastOpenConfig, onClose?: () => void): (() => void) => {
        const keyStr = config.key !== undefined ? String(config.key) : undefined;
        const tone: ToastTone = config.type ?? "info";
        const id = keyStr ?? `celadon-toast-${nextToastSeq++}`;
        const duration = config.duration ?? (tone === "loading" ? 0 : DEFAULT_DURATION_SEC);

        clearTimer(id);
        const nextItem: ToastItem = {
            id,
            key: keyStr,
            tone,
            content: config.content,
            className: config.className,
            onClose,
        };
        const prev = toastsRef.current;
        const existingIdx = keyStr ? prev.findIndex((item) => item.key === keyStr || item.id === id) : -1;
        let next: ToastItem[];
        let evicted: ToastItem[] = [];
        if (existingIdx >= 0) {
            next = [...prev];
            next[existingIdx] = nextItem;
        } else {
            const appended = [...prev, nextItem];
            if (appended.length > maxCount) {
                evicted = appended.slice(0, appended.length - maxCount);
                evicted.forEach((item) => clearTimer(item.id));
                next = appended.slice(appended.length - maxCount);
            } else {
                next = appended;
            }
        }
        toastsRef.current = next;
        setToasts(next);
        evicted.forEach((item) => item.onClose?.());

        if (duration > 0 && typeof window !== "undefined") {
            const handle = window.setTimeout(() => {
                timersRef.current.delete(id);
                const target = toastsRef.current.find((item) => item.id === id);
                const remaining = toastsRef.current.filter((item) => item.id !== id);
                toastsRef.current = remaining;
                setToasts(remaining);
                target?.onClose?.();
            }, duration * 1000);
            timersRef.current.set(id, handle);
        }

        return () => {
            clearTimer(id);
            const target = toastsRef.current.find((item) => item.id === id);
            const remaining = toastsRef.current.filter((item) => item.id !== id);
            toastsRef.current = remaining;
            setToasts(remaining);
            target?.onClose?.();
        };
    }, [clearTimer, maxCount]);

    const makeToneFn = useCallback((tone: ToastTone) => {
        return (input: ReactNode | ToastOpenConfig, duration?: number, onClose?: () => void) => {
            if (input !== null && typeof input === "object" && !Array.isArray(input) && !isValidElement(input) && "content" in input) {
                const cfg = input as ToastOpenConfig;
                return openToast({ ...cfg, type: tone, duration: cfg.duration ?? duration }, onClose);
            }
            return openToast({ type: tone, content: input as ReactNode, duration }, onClose);
        };
    }, [openToast]);

    const message = useMemo<ToastAPI>(() => ({
        success: makeToneFn("success"),
        error: makeToneFn("error"),
        warning: makeToneFn("warning"),
        info: makeToneFn("info"),
        loading: makeToneFn("loading"),
        open: (config) => openToast(config),
        destroy: dismissToast,
    }), [dismissToast, makeToneFn, openToast]);

    const closeConfirm = useCallback((id: string) => {
        if (closedConfirmIdsRef.current.has(id)) return;
        const target = confirmsRef.current.find((item) => item.id === id);
        if (!target) return;
        closedConfirmIdsRef.current.add(id);
        const next = confirmsRef.current.filter((item) => item.id !== id);
        confirmsRef.current = next;
        setConfirms(next);
        target.options.afterClose?.();
        if (target.options.focusable?.focusTriggerAfterClose !== false && target.triggerEl && target.triggerEl.isConnected) {
            queueMicrotask(() => target.triggerEl?.focus({ preventScroll: true }));
        }
    }, []);

    const createConfirm = useCallback((tone: ConfirmTone, options: ConfirmOptions) => {
        const id = `celadon-confirm-${nextConfirmSeq++}`;
        const triggerEl = typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const instance: ConfirmInstance = { id, tone, options, triggerEl };
        const next = [...confirmsRef.current, instance];
        confirmsRef.current = next;
        setConfirms(next);

        return {
            destroy: () => closeConfirm(id),
            update: (patch: Partial<ConfirmOptions>) => {
                const updated = confirmsRef.current.map((item) => (
                    item.id === id ? { ...item, options: { ...item.options, ...patch } } : item
                ));
                confirmsRef.current = updated;
                setConfirms(updated);
            },
        };
    }, [closeConfirm]);

    const modal = useMemo<ConfirmAPI>(() => ({
        confirm: (options) => createConfirm("confirm", options),
        warning: (options) => createConfirm("warning", options),
        info: (options) => createConfirm("info", options),
        error: (options) => createConfirm("error", options),
    }), [createConfirm]);

    const value = useMemo<FeedbackContextValue>(() => ({
        message,
        toast: message,
        modal,
        confirm: modal.confirm,
    }), [message, modal]);

    useEffect(() => {
        activeFeedback = value;
        const timers = timersRef.current;
        return () => {
            if (activeFeedback === value) {
                activeFeedback = fallbackFeedback;
            }
            timers.forEach((handle) => window.clearTimeout(handle));
            timers.clear();
            const remaining = confirmsRef.current;
            confirmsRef.current = [];
            remaining.forEach((item) => {
                if (!closedConfirmIdsRef.current.has(item.id)) {
                    closedConfirmIdsRef.current.add(item.id);
                    item.options.afterClose?.();
                }
            });
        };
    }, [value]);

    return (
        <FeedbackContext.Provider value={value}>
            {children}
            <ToastViewport items={toasts} onDismiss={(id) => dismissToast(id)} />
            <ConfirmHost items={confirms} onClose={closeConfirm} />
        </FeedbackContext.Provider>
    );
}
