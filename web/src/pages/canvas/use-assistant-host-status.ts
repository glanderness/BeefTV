import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "@/services/api/request";
import { getAgentHostStatus, restartAgentHost, type AgentHostStatus } from "@/services/api/agent-assistant";
import {
    isAssistantTransientReason,
    resolveAssistantRestartError,
    resolveAssistantStatusPollError,
} from "./canvas-assistant-recovery";

/**
 * 助手宿主状态轮询与手动重启。
 * 状态只在面板打开时复查：关着的面板不该一直问后端；正在启动或等待切换时节奏更快。
 */
export function useAssistantHostStatus(open: boolean) {
    const [status, setStatus] = useState<AgentHostStatus | null>(null);
    const [statusBusy, setStatusBusy] = useState(false);
    const statusRef = useRef(status);
    statusRef.current = status;

    const consecutiveErrorsRef = useRef(0);
    const rescheduleRef = useRef<(() => void) | null>(null);

    useEffect(() => {
        if (!open) {
            consecutiveErrorsRef.current = 0;
            rescheduleRef.current = null;
            return;
        }
        let cancelled = false;
        let inFlight = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let activeController: AbortController | null = null;
        const clearTimer = () => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        };
        const scheduleNext = (nextStatus: AgentHostStatus | null) => {
            if (cancelled) return;
            clearTimer();
            const delay = isAssistantTransientReason(nextStatus?.reason)
                ? 2000
                : nextStatus?.available
                    ? 30000
                    : 15000;
            timer = setTimeout(refresh, delay);
        };
        const refresh = () => {
            if (cancelled || inFlight) return;
            clearTimer();
            if (typeof document !== "undefined" && document.hidden) {
                return;
            }
            inFlight = true;
            const controller = new AbortController();
            activeController = controller;
            let settledStatus: AgentHostStatus | null = statusRef.current;
            getAgentHostStatus({ signal: controller.signal })
                .then((value) => {
                    if (cancelled) return;
                    consecutiveErrorsRef.current = 0;
                    settledStatus = value;
                    statusRef.current = value;
                    setStatus(value);
                })
                .catch((error) => {
                    if (cancelled) return;
                    if (error instanceof DOMException && error.name === "AbortError") return;
                    consecutiveErrorsRef.current += 1;
                    const reason = error instanceof ApiError ? error.reason : undefined;
                    settledStatus = resolveAssistantStatusPollError(statusRef.current, reason, consecutiveErrorsRef.current);
                    statusRef.current = settledStatus;
                    setStatus(settledStatus);
                })
                .finally(() => {
                    inFlight = false;
                    if (activeController === controller) activeController = null;
                    scheduleNext(settledStatus);
                });
        };
        const onVisibilityChange = () => {
            if (!cancelled && typeof document !== "undefined" && !document.hidden) {
                refresh();
            }
        };
        rescheduleRef.current = () => scheduleNext(statusRef.current);
        if (typeof document !== "undefined") {
            document.addEventListener("visibilitychange", onVisibilityChange);
        }
        refresh();
        return () => {
            cancelled = true;
            rescheduleRef.current = null;
            if (typeof document !== "undefined") {
                document.removeEventListener("visibilitychange", onVisibilityChange);
            }
            activeController?.abort();
            clearTimer();
        };
    }, [open]);

    const restartHost = useCallback(async () => {
        setStatusBusy(true);
        try {
            await restartAgentHost();
            const nextStatus = await getAgentHostStatus();
            consecutiveErrorsRef.current = 0;
            statusRef.current = nextStatus;
            setStatus(nextStatus);
            rescheduleRef.current?.();
        } catch (error) {
            const failed = resolveAssistantRestartError(error);
            statusRef.current = failed;
            setStatus(failed);
            rescheduleRef.current?.();
        } finally {
            setStatusBusy(false);
        }
    }, []);

    const refreshStatus = useCallback(async () => {
        try {
            const nextStatus = await getAgentHostStatus();
            consecutiveErrorsRef.current = 0;
            statusRef.current = nextStatus;
            setStatus(nextStatus);
            rescheduleRef.current?.();
            return nextStatus;
        } catch (error) {
            consecutiveErrorsRef.current += 1;
            const reason = error instanceof ApiError ? error.reason : undefined;
            const failed = resolveAssistantStatusPollError(statusRef.current, reason, consecutiveErrorsRef.current);
            statusRef.current = failed;
            setStatus(failed);
            rescheduleRef.current?.();
            return failed;
        }
    }, []);

    return {
        status,
        setStatus,
        statusRef,
        statusBusy,
        refreshStatus,
        restartHost,
    };
}

/** 停靠宽度以下改成覆盖式抽屉：适配 1280px 常见桌面视口直接停靠右侧栏。 */
export const ASSISTANT_DOCK_MIN_SHELL_WIDTH = 920;

const DESKTOP_MEDIA_QUERY = "(min-width: 992px)";

function isDesktopViewportWidth(): boolean {
    if (typeof window === "undefined") return true;
    if (typeof window.matchMedia === "function") {
        return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
    }
    return window.innerWidth >= 992;
}

function estimateInitialShellWide(shellEl: HTMLElement | null): boolean {
    if (shellEl && shellEl.clientWidth > 0) {
        return shellEl.clientWidth >= ASSISTANT_DOCK_MIN_SHELL_WIDTH;
    }
    if (typeof window === "undefined") return false;
    const sidebarEl = typeof document !== "undefined" ? document.getElementById("app-workspace-sidebar") : null;
    const sidebarWidth = sidebarEl ? sidebarEl.getBoundingClientRect().width : 0;
    return window.innerWidth - sidebarWidth >= ASSISTANT_DOCK_MIN_SHELL_WIDTH;
}

/** 编辑器外壳够宽才做停靠栏；窄了改成覆盖式抽屉，不把画布挤到不能用。 */
export function useCanvasAssistantDockable(shellRef: { current: HTMLElement | null }, ready = true) {
    const [desktop, setDesktop] = useState<boolean>(isDesktopViewportWidth);
    const [wide, setWide] = useState<boolean>(() => estimateInitialShellWide(shellRef.current));

    useEffect(() => {
        if (typeof window === "undefined") return;
        const update = () => setDesktop(isDesktopViewportWidth());
        update();
        if (typeof window.matchMedia !== "function") {
            window.addEventListener("resize", update);
            return () => window.removeEventListener("resize", update);
        }
        const media = window.matchMedia(DESKTOP_MEDIA_QUERY);
        media.addEventListener?.("change", update);
        return () => media.removeEventListener?.("change", update);
    }, []);

    useLayoutEffect(() => {
        const element = shellRef.current;
        if (!ready || !element) return;
        if (element.clientWidth > 0) {
            setWide(element.clientWidth >= ASSISTANT_DOCK_MIN_SHELL_WIDTH);
        } else {
            setWide(estimateInitialShellWide(element));
        }
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver((entries) => {
            const box = entries[0]?.contentRect;
            if (box && box.width > 0) setWide(box.width >= ASSISTANT_DOCK_MIN_SHELL_WIDTH);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [ready, shellRef]);

    return desktop && wide;
}
