import { afterEach, describe, expect, test } from "bun:test";
import { applyWebDefaultModelOverrides, readWebDefaultModelOverrides, saveWebDefaultModelOverride } from "@/services/web-default-models";
import { defaultConfig } from "@/stores/use-config-store";

describe("web default model overrides", () => {
    const previousWindow = globalThis.window;

    afterEach(() => {
        if (previousWindow === undefined) {
            delete (globalThis as { window?: unknown }).window;
        } else {
            globalThis.window = previousWindow;
        }
    });

    test("persists valid overrides and ignores unavailable or missing models", () => {
        const storage = new Map<string, string>();
        globalThis.window = {
            localStorage: {
                getItem: (key: string) => storage.get(key) ?? null,
                setItem: (key: string, val: string) => {
                    storage.set(key, val);
                },
            },
        } as unknown as Window & typeof globalThis;

        saveWebDefaultModelOverride("imageModel", "beeftv:nano-banana-2", "u-web-1");
        saveWebDefaultModelOverride("videoModel", "beeftv:stale-removed-model", "u-web-1");
        saveWebDefaultModelOverride("assistantModel", "", "u-web-1");

        const saved = readWebDefaultModelOverrides("u-web-1");
        expect(saved.imageModel).toBe("beeftv:nano-banana-2");
        expect(saved.assistantModel).toBe("");

        const base = {
            ...defaultConfig,
            models: ["beeftv:nano-banana-1", "beeftv:nano-banana-2", "beeftv:kling-3.0"],
            imageModel: "beeftv:nano-banana-1",
            videoModel: "beeftv:kling-3.0",
            assistantModel: "beeftv:nano-banana-1",
        };
        const merged = applyWebDefaultModelOverrides(base, "u-web-1");
        expect(merged.imageModel).toBe("beeftv:nano-banana-2");
        expect(merged.videoModel).toBe("beeftv:kling-3.0");
        expect(merged.assistantModel).toBe("");
    });
});
