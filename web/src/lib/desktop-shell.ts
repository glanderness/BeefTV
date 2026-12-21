export type DesktopLocationLike = {
    protocol?: string;
    hostname?: string;
    host?: string;
};

function readWindowLocation(): DesktopLocationLike | undefined {
    return typeof window !== "undefined" ? window.location : undefined;
}

export function isDesktopShellOrigin(location: DesktopLocationLike | null | undefined = readWindowLocation()): boolean {
    if (!location) return false;
    const protocol = String(location.protocol || "").toLowerCase();
    if (protocol === "wails:") return true;
    const hostname = String(location.hostname || "").toLowerCase();
    if (hostname === "wails.localhost") return true;
    const host = String(location.host || "").toLowerCase();
    return host === "wails.localhost" || host.startsWith("wails.localhost:");
}

let secondaryDesktopWindowFlag = false;
const desktopTitlebarListeners = new Set<() => void>();

function notifyDesktopTitlebarListeners() {
    for (const listener of desktopTitlebarListeners) listener();
}

export function subscribeDesktopTitlebar(listener: () => void): () => void {
    desktopTitlebarListeners.add(listener);
    return () => {
        desktopTitlebarListeners.delete(listener);
    };
}

export function isMacDesktopInsetTitlebarActive(): boolean {
    if (typeof document !== "undefined" && document.documentElement.dataset.desktopTitlebar === "mac-inset") {
        return true;
    }
    return isMacDesktopInsetTitlebar();
}

export function markSecondaryDesktopWindow(active: boolean) {
    secondaryDesktopWindowFlag = Boolean(active);
    syncDesktopTitlebarDocumentAttr();
}

export function isSecondaryDesktopWindowRuntime(): boolean {
    return secondaryDesktopWindowFlag;
}

export function isManagedDesktopWindowOrigin(location: DesktopLocationLike | null | undefined = readWindowLocation()): boolean {
    return isDesktopShellOrigin(location) || secondaryDesktopWindowFlag;
}

export function hasDesktopAppBinding(desktopApp: unknown = typeof window !== "undefined" ? window.go?.main?.DesktopApp : undefined): boolean {
    return desktopApp != null && typeof desktopApp === "object";
}

export function isDesktopShellRuntime(options?: {
    location?: DesktopLocationLike | null;
    desktopApp?: unknown;
    basePath?: string;
}): boolean {
    if (options?.basePath) return false;
    const location = options && "location" in options ? options.location : readWindowLocation();
    const desktopApp = options && "desktopApp" in options ? options.desktopApp : typeof window !== "undefined" ? window.go?.main?.DesktopApp : undefined;
    return isDesktopShellOrigin(location) || hasDesktopAppBinding(desktopApp);
}

export function isMacDesktopInsetTitlebar(options?: {
    location?: DesktopLocationLike | null;
    desktopApp?: unknown;
    platform?: string;
    userAgent?: string;
}): boolean {
    const location = options && "location" in options ? options.location : readWindowLocation();
    const desktopApp = options && "desktopApp" in options ? options.desktopApp : typeof window !== "undefined" ? window.go?.main?.DesktopApp : undefined;
    const isDesktopWindow = isManagedDesktopWindowOrigin(location) || hasDesktopAppBinding(desktopApp);
    if (!isDesktopWindow) return false;
    const platform = options && "platform" in options ? options.platform : typeof navigator !== "undefined" ? navigator.platform : "";
    const userAgent = options && "userAgent" in options ? options.userAgent : typeof navigator !== "undefined" ? navigator.userAgent : "";
    return /mac/i.test(`${platform || ""} ${userAgent || ""}`);
}

export function syncDesktopTitlebarDocumentAttr(): boolean {
    if (typeof document === "undefined") return false;
    const prev = document.documentElement.dataset.desktopTitlebar === "mac-inset";
    const inset = isMacDesktopInsetTitlebar();
    if (inset) {
        document.documentElement.dataset.desktopTitlebar = "mac-inset";
    } else {
        delete document.documentElement.dataset.desktopTitlebar;
        delete document.documentElement.dataset.desktopFullscreen;
    }
    if (prev !== inset) notifyDesktopTitlebarListeners();
    return inset;
}

function applyDesktopFullscreenAttr(fullscreen: boolean): void {
    if (typeof document === "undefined") return;
    if (fullscreen) {
        document.documentElement.dataset.desktopFullscreen = "true";
    } else {
        delete document.documentElement.dataset.desktopFullscreen;
    }
}

export async function syncDesktopFullscreenDocumentAttr(options?: {
    isActive?: () => boolean;
    queryFullscreen?: () => Promise<boolean> | boolean;
}): Promise<boolean> {
    if (typeof document === "undefined") return false;
    if (!isMacDesktopInsetTitlebar()) {
        delete document.documentElement.dataset.desktopFullscreen;
        return false;
    }
    const query = options?.queryFullscreen
        ?? (typeof window !== "undefined" && typeof window.runtime?.WindowIsFullscreen === "function"
            ? () => window.runtime!.WindowIsFullscreen!()
            : () => Boolean(document.fullscreenElement));
    let fullscreen = false;
    try {
        fullscreen = Boolean(await query());
    } catch {
        fullscreen = Boolean(document.fullscreenElement);
    }
    if (options?.isActive && !options.isActive()) {
        return fullscreen;
    }
    applyDesktopFullscreenAttr(fullscreen);
    return fullscreen;
}

export function observeDesktopFullscreen(options?: {
    recheckDelayMs?: number;
    queryFullscreen?: () => Promise<boolean> | boolean;
}): () => void {
    if (typeof window === "undefined" || typeof document === "undefined") {
        return () => undefined;
    }
    const recheckDelayMs = options?.recheckDelayMs ?? 450;
    let mounted = true;
    let seq = 0;
    let recheckTimer: ReturnType<typeof setTimeout> | null = null;
    const clearRecheck = () => {
        if (recheckTimer !== null) {
            clearTimeout(recheckTimer);
            recheckTimer = null;
        }
    };
    const refresh = () => {
        const current = ++seq;
        void syncDesktopFullscreenDocumentAttr({
            isActive: () => mounted && current === seq,
            queryFullscreen: options?.queryFullscreen,
        });
    };
    const handleViewportChange = () => {
        refresh();
        clearRecheck();
        if (recheckDelayMs > 0) {
            recheckTimer = setTimeout(() => {
                recheckTimer = null;
                if (mounted) refresh();
            }, recheckDelayMs);
        }
    };
    refresh();
    window.addEventListener("resize", handleViewportChange);
    document.addEventListener("fullscreenchange", handleViewportChange);
    return () => {
        mounted = false;
        seq += 1;
        clearRecheck();
        window.removeEventListener("resize", handleViewportChange);
        document.removeEventListener("fullscreenchange", handleViewportChange);
    };
}

export function isTrustedLocalOriginUrl(rawUrl: string): boolean {
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
    try {
        const parsed = new URL(trimmed, "http://127.0.0.1");
        if (parsed.protocol === "wails:") return true;
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, "");
        return hostname === "wails.localhost" || hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
    } catch {
        return false;
    }
}
