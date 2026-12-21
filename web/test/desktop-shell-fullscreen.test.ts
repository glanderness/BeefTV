import { afterEach, describe, expect, test } from "bun:test";

import { syncDesktopFullscreenDocumentAttr } from "@/lib/desktop-shell";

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
    const doc = {
        documentElement: { dataset },
        fullscreenElement,
    };
    const win = {
        location: { protocol: "http:", hostname, host: hostname },
        runtime: {},
    };
    Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
    Object.defineProperty(globalThis, "window", { value: win, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: { platform, userAgent }, configurable: true });
    return dataset;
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
        const dataset = installFakeDom();
        await syncDesktopFullscreenDocumentAttr({ queryFullscreen: async () => true });
        expect(dataset.desktopFullscreen).toBe("true");

        await syncDesktopFullscreenDocumentAttr({ queryFullscreen: async () => false });
        expect(dataset.desktopFullscreen).toBeUndefined();
    });

    test("clears data-desktop-fullscreen outside macOS desktop shell", async () => {
        const dataset = installFakeDom({ hostname: "beeftv.cn", platform: "Win32", userAgent: "Windows" });
        dataset.desktopFullscreen = "true";
        const result = await syncDesktopFullscreenDocumentAttr({ queryFullscreen: async () => true });
        expect(result).toBe(false);
        expect(dataset.desktopFullscreen).toBeUndefined();
    });

    test("ignores stale async fullscreen resolutions", async () => {
        const dataset = installFakeDom();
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
