import { describe, expect, test } from "bun:test";

import {
    filterVisiblePluginSlotEntries,
    isPluginSlotVisible,
    type PluginSurfaceVisibilityMap,
} from "../src/lib/plugins/plugin-surface-visibility";
import { filterDefaultCapabilityModels } from "../src/pages/settings/model-default-grid";
import { createModelChannel, defaultConfig, normalizeConfigSnapshot } from "../src/stores/use-config-store";
import { useCreatorModeStore } from "../src/stores/use-creator-mode-store";
import { usePluginStore } from "../src/stores/use-plugin-store";

describe("P0 UX simplification & plugin surface visibility", () => {
    test("plugins do not auto-pin into app.sidebar unless user pins them or developer global toggle is enabled", () => {
        const emptyOverrides: PluginSurfaceVisibilityMap = {};
        const eagleId = "beeftv-plugin-eagle-asset-connector";
        const swapId = "beeftv-plugin-character-replacement";

        // Default creator behavior: hidden from left sidebar, visible on sidePanel / assets.source / toolbar
        expect(isPluginSlotVisible(eagleId, "app.sidebar", emptyOverrides, false)).toBe(false);
        expect(isPluginSlotVisible(swapId, "app.sidebar", emptyOverrides, false)).toBe(false);
        expect(isPluginSlotVisible(eagleId, "assets.source", emptyOverrides, false)).toBe(true);
        expect(isPluginSlotVisible(swapId, "canvas.sidePanel", emptyOverrides, false)).toBe(true);
        expect(isPluginSlotVisible(swapId, "canvas.toolbar.main", emptyOverrides, false)).toBe(true);

        // User pins one plugin onto sidebar
        const userPinned: PluginSurfaceVisibilityMap = {
            [swapId]: { "app.sidebar": true, "canvas.sidePanel": false },
        };
        expect(isPluginSlotVisible(swapId, "app.sidebar", userPinned, false)).toBe(true);
        expect(isPluginSlotVisible(swapId, "canvas.sidePanel", userPinned, false)).toBe(false);
        expect(isPluginSlotVisible(eagleId, "app.sidebar", userPinned, false)).toBe(false);

        // Developer global setting shows sidebar entries unless explicitly hidden per plugin
        const explicitHidden: PluginSurfaceVisibilityMap = {
            [eagleId]: { "app.sidebar": false },
        };
        expect(isPluginSlotVisible(swapId, "app.sidebar", explicitHidden, true)).toBe(true);
        expect(isPluginSlotVisible(eagleId, "app.sidebar", explicitHidden, true)).toBe(false);

        const entries = [
            { entryId: "1", pluginId: eagleId, slot: "app.sidebar" as const, order: 1, payload: { id: eagleId, label: "Eagle", path: "/p/eagle" } },
            { entryId: "2", pluginId: swapId, slot: "app.sidebar" as const, order: 2, payload: { id: swapId, label: "角色替换工作室", path: "/p/swap" } },
        ];
        expect(filterVisiblePluginSlotEntries(entries, "app.sidebar", emptyOverrides, false)).toHaveLength(0);
        expect(filterVisiblePluginSlotEntries(entries, "app.sidebar", userPinned, false).map((e) => e.pluginId)).toEqual([swapId]);
    });

    test("usePluginStore persists per-surface visibility overrides cleanly and cleans them on removePlugin", () => {
        const store = usePluginStore.getState();
        const pluginId = "test-plugin-surface";
        store.ensurePlugin({
            apiVersion: "beeftv.plugin/v1",
            id: pluginId,
            name: "测试插件",
            version: "1.0.0",
            description: "desc",
            permissions: [],
            contributes: {},
        });
        store.setPluginSurfaceVisibility(pluginId, "app.sidebar", true);
        expect(usePluginStore.getState().surfaceVisibility[pluginId]?.["app.sidebar"]).toBe(true);

        store.removePlugin(pluginId);
        expect(usePluginStore.getState().surfaceVisibility[pluginId]).toBeUndefined();
    });

    test("useCreatorModeStore defaults to creator-friendly minimal mode and updates cleanly", () => {
        const state = useCreatorModeStore.getState();
        state.setDeveloperMode(false);
        state.setAllowPluginSidebarByDefault(false);
        expect(useCreatorModeStore.getState().developerMode).toBe(false);
        expect(useCreatorModeStore.getState().allowPluginSidebarByDefault).toBe(false);

        state.setDeveloperMode(true);
        state.setAllowPluginSidebarByDefault(true);
        expect(useCreatorModeStore.getState().developerMode).toBe(true);
        expect(useCreatorModeStore.getState().allowPluginSidebarByDefault).toBe(true);

        // Reset back to clean defaults
        state.setDeveloperMode(false);
        state.setAllowPluginSidebarByDefault(false);
    });

    test("filterDefaultCapabilityModels keeps generative image models and strips utility cutout models like BiRefNet", () => {
        const channel = createModelChannel({
            id: "beeftv",
            name: "BeefTV",
            baseUrl: "https://beeftv.cn/v1",
            apiKey: "k",
            models: ["birefnet", "gpt-image-2.5", "seedream-5.5", "flashvsr-plus"],
            modelProfiles: [
                { model: "birefnet", displayName: "BiRefNet 图片抠图", capability: "image", protocol: "image-gen" },
                { model: "gpt-image-2.5", displayName: "GPT Image 2.5", capability: "image", protocol: "image-gen" },
                { model: "seedream-5.5", displayName: "Seedream 5.5", capability: "image", protocol: "image-gen" },
                { model: "flashvsr-plus", displayName: "FlashVSR 超分", capability: "image", protocol: "image-gen" },
            ],
        });
        const config = normalizeConfigSnapshot({ config: { ...defaultConfig, channels: [channel] } }).config;
        const filtered = filterDefaultCapabilityModels(
            ["beeftv::birefnet", "beeftv::gpt-image-2.5", "beeftv::seedream-5.5", "beeftv::flashvsr-plus"],
            "image",
            config,
        );
        expect(filtered).toEqual(["beeftv::gpt-image-2.5", "beeftv::seedream-5.5"]);

        // Graceful fallback if only utility models are present
        expect(filterDefaultCapabilityModels(["beeftv::birefnet"], "image", config)).toEqual(["beeftv::birefnet"]);
        // Other capabilities remain untouched
        expect(filterDefaultCapabilityModels(["beeftv::birefnet"], "video", config)).toEqual(["beeftv::birefnet"]);
    });
});
