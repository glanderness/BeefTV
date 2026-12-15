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

    test("filterDefaultCapabilityModels uses declared imageCapabilities on official channels and keeps generative models", () => {
        const refOnlyCapability = {
            references: { maxImages: 1, maxCharacters: 0, promptMaxChars: 0 },
            size: { parameter: "none" as const, values: [], default: "" },
            quality: { supported: false, values: [], default: "" },
            count: { supported: false, values: [1], default: 1, min: 1, max: 1 },
            transparentBackground: { supported: true, default: false },
        };
        const genCapability = {
            references: { maxImages: 4, maxCharacters: 0, promptMaxChars: 2000 },
            size: { parameter: "aspect_ratio" as const, values: ["1:1", "16:9"], default: "1:1" },
            quality: { supported: true, values: ["medium", "high"], default: "medium" },
            count: { supported: true, values: [1, 2], default: 1, min: 1, max: 2 },
            transparentBackground: { supported: false, default: false },
        };

        const officialChannel = createModelChannel({
            id: "beeftv",
            scope: "system",
            name: "BeefTV",
            baseUrl: "https://beeftv.cn/v1",
            apiKey: "k",
            models: ["birefnet", "gpt-image-2.5", "seedream-upscale-gen"],
            modelProfiles: [
                { model: "birefnet", displayName: "BiRefNet 图片抠图", capability: "image", protocol: "image-gen", imageCapabilitiesVersion: "v1", capabilityConfig: { image: refOnlyCapability } },
                { model: "gpt-image-2.5", displayName: "GPT Image 2.5", capability: "image", protocol: "image-gen", imageCapabilitiesVersion: "v1", capabilityConfig: { image: genCapability } },
                // Even if an official generative model name contains "upscale", declared capabilities must keep it.
                { model: "seedream-upscale-gen", displayName: "Seedream Gen", capability: "image", protocol: "image-gen", imageCapabilitiesVersion: "v1", capabilityConfig: { image: genCapability } },
            ],
        });
        const officialConfig = normalizeConfigSnapshot({ config: { ...defaultConfig, imageModel: "", channels: [officialChannel] } }).config;
        expect(officialConfig.imageModel).toBe("beeftv::gpt-image-2.5");
        expect(
            filterDefaultCapabilityModels(
                ["beeftv::birefnet", "beeftv::gpt-image-2.5", "beeftv::seedream-upscale-gen"],
                "image",
                officialConfig,
            ),
        ).toEqual(["beeftv::gpt-image-2.5", "beeftv::seedream-upscale-gen"]);

        // Undeclared custom BYOK fallback still filters obvious utility names cleanly.
        const customChannel = createModelChannel({
            id: "byok",
            name: "Custom",
            baseUrl: "https://example.com/v1",
            apiKey: "k",
            models: ["birefnet", "flux-pro"],
        });
        const customConfig = normalizeConfigSnapshot({ config: { ...defaultConfig, channels: [customChannel] } }).config;
        expect(filterDefaultCapabilityModels(["byok::birefnet", "byok::flux-pro"], "image", customConfig)).toEqual(["byok::flux-pro"]);

        // Graceful fallback if only utility models are present
        expect(filterDefaultCapabilityModels(["beeftv::birefnet"], "image", officialConfig)).toEqual(["beeftv::birefnet"]);
        // Other capabilities remain untouched
        expect(filterDefaultCapabilityModels(["beeftv::birefnet"], "video", officialConfig)).toEqual(["beeftv::birefnet"]);
    });
});
