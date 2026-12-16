import { describe, expect, test } from "bun:test";

import {
    installDesktopFilePickerGuard,
    isInterceptableFileInputTarget,
    isWindowsDesktopFilePickerEnvironment,
    triggerNativeDesktopFilePicker,
    uninstallDesktopFilePickerGuard,
    type DesktopFilePickerDependencies,
} from "../src/lib/desktop-file-picker";
import type { DesktopFilePickerOptions, DesktopPickedFilesResult } from "../src/services/desktop-runtime";

class MockDataTransfer {
    readonly items: File[] & { add: (file: File) => void };
    constructor() {
        const list: File[] = [];
        this.items = Object.assign(list, {
            add(file: File) {
                list.push(file);
            },
        });
    }
    get files(): FileList {
        return this.items as unknown as FileList;
    }
}

type MockInputOptions = {
    tagName?: string;
    type?: string;
    accept?: string;
    multiple?: boolean;
    disabled?: boolean;
    webkitdirectory?: boolean;
    ariaLabel?: string;
    bypass?: boolean;
    isConnected?: boolean;
};

function createMockInput(opts: MockInputOptions = {}) {
    const dispatched: string[] = [];
    let trackerValue = "C:\\fakepath\\previous.png";
    const attrs = new Map<string, string>();
    if (opts.type !== undefined) attrs.set("type", opts.type);
    if (opts.ariaLabel) attrs.set("aria-label", opts.ariaLabel);
    if (opts.webkitdirectory) attrs.set("webkitdirectory", "");

    const input = {
        tagName: opts.tagName ?? "INPUT",
        type: opts.type ?? "file",
        accept: opts.accept ?? "",
        multiple: Boolean(opts.multiple),
        disabled: Boolean(opts.disabled),
        webkitdirectory: Boolean(opts.webkitdirectory),
        isConnected: opts.isConnected ?? true,
        dataset: opts.bypass ? { nativeFilePicker: "bypass" } : {},
        files: null as FileList | null,
        _valueTracker: {
            setValue(value: string) {
                trackerValue = value;
            },
            getValue() {
                return trackerValue;
            },
        },
        getAttribute(name: string) {
            return attrs.get(name) ?? null;
        },
        hasAttribute(name: string) {
            return attrs.has(name);
        },
        dispatchEvent(event: Event) {
            dispatched.push(event.type);
            return true;
        },
        dispatched,
        getTrackerValue: () => trackerValue,
    };
    return input;
}

describe("Windows desktop file picker environment & target predicate", () => {
    test("only activates on Windows desktop primary or secondary windows", () => {
        const winBinding = { PickLocalFiles: async () => ({ cancelled: true }) };
        expect(isWindowsDesktopFilePickerEnvironment({ platform: "Win32", userAgent: "Edg/159", getBinding: () => winBinding })).toBe(true);
        expect(isWindowsDesktopFilePickerEnvironment({ platform: "Win32", userAgent: "Edg/159", isSecondaryWindow: () => true, getBinding: () => undefined })).toBe(true);

        expect(isWindowsDesktopFilePickerEnvironment({ platform: "MacIntel", userAgent: "Safari", getBinding: () => winBinding })).toBe(false);
        expect(isWindowsDesktopFilePickerEnvironment({ platform: "Linux x86_64", userAgent: "Chrome", getBinding: () => winBinding })).toBe(false);
        expect(isWindowsDesktopFilePickerEnvironment({ platform: "Win32", userAgent: "Chrome/159", getBinding: () => undefined, isSecondaryWindow: () => false })).toBe(false);
    });

    test("skips disabled, webkitdirectory, bypass, and non-file targets", () => {
        expect(isInterceptableFileInputTarget(createMockInput())).toBe(true);
        expect(isInterceptableFileInputTarget(createMockInput({ disabled: true }))).toBe(false);
        expect(isInterceptableFileInputTarget(createMockInput({ webkitdirectory: true }))).toBe(false);
        expect(isInterceptableFileInputTarget(createMockInput({ bypass: true }))).toBe(false);
        expect(isInterceptableFileInputTarget(createMockInput({ type: "text" }))).toBe(false);
        expect(isInterceptableFileInputTarget(createMockInput({ tagName: "BUTTON", type: "" }))).toBe(false);
    });
});

describe("installDesktopFilePickerGuard & native handoff", () => {
    test("intercepts capture-phase click, streams picked files, resets React tracker, and notifies change", async () => {
        const listeners: Array<{ type: string; listener: (event: MouseEvent) => void; capture: unknown }> = [];
        const doc = {
            addEventListener: (type: string, listener: (event: MouseEvent) => void, capture: unknown) => listeners.push({ type, listener, capture }),
            removeEventListener: (type: string, listener: (event: MouseEvent) => void) => {
                const idx = listeners.findIndex((item) => item.type === type && item.listener === listener);
                if (idx >= 0) listeners.splice(idx, 1);
            },
        } as unknown as Document;

        const seenOptions: DesktopFilePickerOptions[] = [];
        const fetchedUrls: string[] = [];
        const deps: DesktopFilePickerDependencies = {
            platform: "Win32",
            userAgent: "Edg/159.0.0.0",
            getBinding: () => ({
                PickLocalFiles: async (opts) => {
                    seenOptions.push(opts);
                    return {
                        cancelled: false,
                        files: [
                            { token: "tok-1", name: "clip.mp4", mimeType: "video/mp4", size: 9, lastModified: 1700000000000 },
                            { token: "tok-2", name: "ref.png", mimeType: "image/png", size: 4, lastModified: 1700000001000 },
                        ],
                    };
                },
            }),
            fetchFn: (async (url: string) => {
                fetchedUrls.push(String(url));
                const body = String(url).includes("tok-1") ? "mp4-bytes" : "png!";
                return new Response(body, { status: 200 });
            }) as unknown as typeof fetch,
            createDataTransfer: () => new MockDataTransfer() as unknown as DataTransfer,
        };

        try {
            installDesktopFilePickerGuard(doc, deps);
            expect(listeners).toHaveLength(1);
            expect(listeners[0]!.type).toBe("click");
            expect(listeners[0]!.capture).toBe(true);

            const input = createMockInput({
                ariaLabel: "选择文件：原视频",
                accept: "video/*,image/*",
                multiple: true,
            });
            let defaultPrevented = false;
            listeners[0]!.listener({
                defaultPrevented: false,
                target: input,
                preventDefault() {
                    defaultPrevented = true;
                },
            } as unknown as MouseEvent);
            expect(defaultPrevented).toBe(true);

            // Wait for async PickLocalFiles + fetch loop
            await new Promise((r) => setTimeout(r, 20));

            expect(seenOptions).toEqual([{ title: "选择文件：原视频", accept: "video/*,image/*", multiple: true }]);
            expect(fetchedUrls).toEqual(["/__desktop/picked-file/tok-1", "/__desktop/picked-file/tok-2"]);
            expect(Array.from(input.files || []).map((f) => [f.name, f.type, f.size])).toEqual([
                ["clip.mp4", "video/mp4", 9],
                ["ref.png", "image/png", 4],
            ]);
            expect(input.getTrackerValue()).toBe("");
            expect(input.dispatched).toEqual(["input", "change"]);
        } finally {
            uninstallDesktopFilePickerGuard();
        }
        expect(listeners).toHaveLength(0);
    });

    test("cancel dispatches cancel event without fetching or changing files", async () => {
        const input = createMockInput();
        let fetches = 0;
        await triggerNativeDesktopFilePicker(input as unknown as HTMLInputElement, {
            platform: "Win32",
            getBinding: () => ({ PickLocalFiles: async () => ({ cancelled: true }) }),
            fetchFn: (async () => {
                fetches += 1;
                return new Response("", { status: 404 });
            }) as unknown as typeof fetch,
        });
        expect(fetches).toBe(0);
        expect(input.files).toBeNull();
        expect(input.dispatched).toEqual(["cancel"]);
    });

    test("unmounted input after picker completion exits cleanly without dispatching change", async () => {
        const input = createMockInput();
        await triggerNativeDesktopFilePicker(input as unknown as HTMLInputElement, {
            platform: "Win32",
            getBinding: () => ({
                PickLocalFiles: async () => {
                    input.isConnected = false;
                    return {
                        cancelled: false,
                        files: [{ token: "tok-unmount", name: "a.png", mimeType: "image/png", size: 3, lastModified: 1 }],
                    };
                },
            }),
            fetchFn: (async () => new Response("img", { status: 200 })) as unknown as typeof fetch,
            createDataTransfer: () => new MockDataTransfer() as unknown as DataTransfer,
        });
        expect(input.files).toBeNull();
        expect(input.dispatched).toEqual([]);
    });

    test("re-entrant click while picker is open is ignored", async () => {
        let calls = 0;
        let resolvePick!: (value: DesktopPickedFilesResult) => void;
        const deps: DesktopFilePickerDependencies = {
            platform: "Win32",
            getBinding: () => ({
                PickLocalFiles: () => {
                    calls += 1;
                    return new Promise<DesktopPickedFilesResult>((resolve) => {
                        resolvePick = resolve;
                    });
                },
            }),
        };
        const first = triggerNativeDesktopFilePicker(createMockInput() as unknown as HTMLInputElement, deps);
        const second = triggerNativeDesktopFilePicker(createMockInput() as unknown as HTMLInputElement, deps);
        await second;
        expect(calls).toBe(1);
        resolvePick({ cancelled: true });
        await first;
    });

    test("secondary desktop window uses /__window/pick-local-files and /__window/picked-file endpoints", async () => {
        const input = createMockInput({ accept: "image/*" });
        const seenRequests: Array<{ url: string; method: string; bridgeHeader: string | null }> = [];
        await triggerNativeDesktopFilePicker(input as unknown as HTMLInputElement, {
            platform: "Win32",
            getBinding: () => undefined,
            isSecondaryWindow: () => true,
            fetchFn: (async (url: string, init?: RequestInit) => {
                const headers = new Headers(init?.headers);
                seenRequests.push({
                    url: String(url),
                    method: init?.method || "GET",
                    bridgeHeader: headers.get("X-Beeftv-Window-Bridge"),
                });
                if (String(url) === "/__window/pick-local-files") {
                    return Response.json({
                        cancelled: false,
                        files: [{ token: "sec-tok", name: "photo.jpg", mimeType: "image/jpeg", size: 5, lastModified: 123 }],
                    });
                }
                return new Response("hello", { status: 200 });
            }) as unknown as typeof fetch,
            createDataTransfer: () => new MockDataTransfer() as unknown as DataTransfer,
        });
        expect(seenRequests).toEqual([
            { url: "/__window/pick-local-files", method: "POST", bridgeHeader: "1" },
            { url: "/__window/picked-file/sec-tok", method: "GET", bridgeHeader: null },
        ]);
        expect(Array.from(input.files || []).map((f) => f.name)).toEqual(["photo.jpg"]);
        expect(input.dispatched).toEqual(["input", "change"]);
    });
});
