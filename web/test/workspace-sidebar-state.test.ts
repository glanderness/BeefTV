import { describe, expect, test } from "bun:test";

import {
    collapseCanvasSidebarForNewCanvas,
    publishCanvasSidebarOpen,
    readCanvasSidebarOpen,
    readWorkspaceSidebarCollapsed,
    subscribeCanvasSidebarOpen,
    WORKSPACE_CANVAS_SIDEBAR_CHANGE_EVENT,
    WORKSPACE_SIDEBAR_STORAGE_KEY,
    writeWorkspaceSidebarCollapsed,
} from "../src/components/layout/workspace-sidebar-state";

function memoryStorage(initial?: string) {
    const values = new Map<string, string>();
    if (initial !== undefined) values.set(WORKSPACE_SIDEBAR_STORAGE_KEY, initial);
    return {
        values,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
    };
}

describe("workspace sidebar state", () => {
    test("restores the persisted collapsed state after refresh", () => {
        expect(readWorkspaceSidebarCollapsed(memoryStorage("1"))).toBe(true);
        expect(readWorkspaceSidebarCollapsed(memoryStorage("0"))).toBe(false);
        expect(readWorkspaceSidebarCollapsed(memoryStorage())).toBe(false);
    });

    test("persists both collapsed and expanded states", () => {
        const storage = memoryStorage();

        writeWorkspaceSidebarCollapsed(true, storage);
        expect(storage.values.get(WORKSPACE_SIDEBAR_STORAGE_KEY)).toBe("1");

        writeWorkspaceSidebarCollapsed(false, storage);
        expect(storage.values.get(WORKSPACE_SIDEBAR_STORAGE_KEY)).toBe("0");
    });

    test("keeps sidebar interaction available when storage is blocked", () => {
        const blockedStorage = {
            getItem: () => {
                throw new Error("blocked");
            },
            setItem: () => {
                throw new Error("blocked");
            },
        };

        expect(readWorkspaceSidebarCollapsed(blockedStorage)).toBe(false);
        expect(() => writeWorkspaceSidebarCollapsed(true, blockedStorage)).not.toThrow();
    });

    test("collapseCanvasSidebarForNewCanvas resets an open canvas sidebar and notifies subscribers", () => {
        const hadWindow = "window" in globalThis;
        const previousWindow = (globalThis as { window?: unknown }).window;
        const target = new EventTarget();
        const storage = memoryStorage();
        const events: boolean[] = [];
        const stubWindow = {
            localStorage: storage,
            addEventListener: target.addEventListener.bind(target),
            removeEventListener: target.removeEventListener.bind(target),
            dispatchEvent: target.dispatchEvent.bind(target),
        };
        (globalThis as { window?: unknown }).window = stubWindow;
        const unsubscribe = subscribeCanvasSidebarOpen((open) => events.push(open));
        const rawEvents: boolean[] = [];
        const onRawEvent = (event: Event) => rawEvents.push(Boolean((event as CustomEvent<{ open?: boolean }>).detail?.open));
        target.addEventListener(WORKSPACE_CANVAS_SIDEBAR_CHANGE_EVENT, onRawEvent);

        try {
            publishCanvasSidebarOpen(true);
            expect(readCanvasSidebarOpen()).toBe(true);

            collapseCanvasSidebarForNewCanvas();
            expect(readCanvasSidebarOpen()).toBe(false);
            expect(events).toEqual([true, false]);
            expect(rawEvents).toEqual([true, false]);
        } finally {
            target.removeEventListener(WORKSPACE_CANVAS_SIDEBAR_CHANGE_EVENT, onRawEvent);
            unsubscribe();
            if (hadWindow) (globalThis as { window?: unknown }).window = previousWindow;
            else delete (globalThis as { window?: unknown }).window;
        }
    });
});
