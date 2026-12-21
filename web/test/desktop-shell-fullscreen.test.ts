import { afterEach, describe, expect, test } from "bun:test";

import { observeDesktopFullscreen, syncDesktopFullscreenDocumentAttr } from "@/lib/desktop-shell";

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
const originalNavigator = globalThis.navigator;

function installFakeDom({
    hostname = "wails.localhost",
    platform = "MacIntel",
    userAgent = "Macintosh",
    fullscreenElement = null as unknown,
} = {}) {
    const dataset: Record<string, string> = {};
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();
    const addListener = (map: Map<string, Set<() => void>>, event: string, cb: () => void) => {
        const set = map.get(event) ?? new Set<() => void>();
        set.add(cb);
        map.set(event, set);
    };
    const removeListener = (map: Map<string, Set<() => void>>, event: string, cb: () => void) => {
        map.get(event)?.delete(cb);
    };
    const dispatch = (map: Map<string, Set<() => void>>, event: string) => {
        for (const cb of map.get(event) ?? []) cb();
    };
    const doc = {
        documentElement: { dataset },
        fullscreenElement,
        addEventListener: (event: string, cb: () => void) => addListener(docListeners, event, cb),
        removeEventListener: (event: string, cb: () => void) => removeListener(docListeners, event, cb),
    };
    const win = {
        location: { protocol: "http:", hostname, host: hostname },
        runtime: {},
        addEventListener: (event: string, cb: () => void) => addListener(winListeners, event, cb),
        removeEventListener: (event: string, cb: () => void) => removeListener(winListeners, event, cb),
    };
    Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
    Object.defineProperty(globalThis, "window", { value: win, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: { platform, userAgent }, configurable: true });
    return {
        dataset,
        dispatchWindowResize: () => dispatch(winListeners, "resize"),
    };
}

afterEach(() => {
    if (originalDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else Object.defineProperty(globalThis, "document", { value: originalDocument, configurable: true });
    if (originalWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
    if (originalNavigator === undefined) delete (globalThis as Record<string, unknown>).navigator;
    else Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
});

describe("syncDesktopFullscreenDocumentAttr", () => {
    test("sets and clears data-desktop-fullscreen on macOS desktop shell", async () => {
        const { dataset } = installFakeDom();
        await syncDesktopFullscreenDocumentAttr({ queryFullscreen: async () => true });
        expect(dataset.desktopFullscreen).toBe("true");

        await syncDesktopFullscreenDocumentAttr({ queryFullscreen: async () => false });
        expect(dataset.desktopFullscreen).toBeUndefined();
    });

    test("clears data-desktop-fullscreen outside macOS desktop shell", async () => {
        const { dataset } = installFakeDom({ hostname: "beeftv.cn", platform: "Win32", userAgent: "Windows" });
        dataset.desktopFullscreen = "true";
        const result = await syncDesktopFullscreenDocumentAttr({ queryFullscreen: async () => true });
        expect(result).toBe(false);
        expect(dataset.desktopFullscreen).toBeUndefined();
    });

    test("ignores stale async fullscreen resolutions", async () => {
        const { dataset } = installFakeDom();
        let active = true;
        let resolveQuery!: (value: boolean) => void;
        const pending = syncDesktopFullscreenDocumentAttr({
            isActive: () => active,
            queryFullscreen: () => new Promise<boolean>((resolve) => {
                resolveQuery = resolve;
            }),
        });
        active = false;
        resolveQuery(true);
        await pending;
        expect(dataset.desktopFullscreen).toBeUndefined();
    });
});

describe("observeDesktopFullscreen", () => {
    test("rechecks fullscreen after resize settles so exit-fullscreen animation clears stale attr", async () => {
        const { dataset, dispatchWindowResize } = installFakeDom();
        let fullscreen = true;
        const stop = observeDesktopFullscreen({
            recheckDelayMs: 30,
            queryFullscreen: async () => fullscreen,
        });
        try {
            await Promise.resolve();
            expect(dataset.desktopFullscreen).toBe("true");

            // Simulate resize firing before macOS clears NSWindowStyleMaskFullScreen.
            dispatchWindowResize();
            await Promise.resolve();
            expect(dataset.desktopFullscreen).toBe("true");

            // Now native animation finishes and WindowIsFullscreen returns false.
            fullscreen = false;
            await new Promise((resolve) => setTimeout(resolve, 60));
            expect(dataset.desktopFullscreen).toBeUndefined();
        } finally {
            stop();
        }
    });

    test("cancels pending delayed recheck on cleanup", async () => {
        const { dataset, dispatchWindowResize } = installFakeDom();
        let calls = 0;
        const stop = observeDesktopFullscreen({
            recheckDelayMs: 30,
            queryFullscreen: async () => {
                calls += 1;
                return calls === 1;
            },
        });
        await Promise.resolve();
        expect(dataset.desktopFullscreen).toBe("true");
        expect(calls).toBe(1);

        dispatchWindowResize();
        await Promise.resolve();
        expect(calls).toBe(2);

        stop();
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(calls).toBe(2);
    });
});
