import { getPluginSlotEntries, type SlotContributionEntry } from "@/lib/plugins/slot-registry";

export const LEGACY_PLUGIN_ID_MAP: Readonly<Record<string, string>> = Object.freeze({
    "eagle-asset-connector": "beeftv-plugin-eagle-asset-connector",
    "prompt-optimizer": "beeftv-plugin-prompt-optimizer",
    "ai-art-critique": "beeftv-plugin-ai-art-critique",
    "media-conversion": "beeftv-plugin-media-conversion",
});

export function normalizePluginIdForVisibility(pluginId: string): string {
    return LEGACY_PLUGIN_ID_MAP[pluginId] ?? pluginId;
}

export const CONFIGURABLE_PLUGIN_SURFACES = [
    "app.sidebar",
    "canvas.sidePanel",
    "assets.source",
    "canvas.toolbar.main",
] as const;

export type ConfigurablePluginSurface = (typeof CONFIGURABLE_PLUGIN_SURFACES)[number];

export type PluginSurfaceVisibilityMap = Record<
    string,
    Partial<Record<ConfigurablePluginSurface, boolean>>
>;

export const PLUGIN_SURFACE_META: Readonly<
    Record<ConfigurablePluginSurface, { label: string; description: string }>
> = {
    "app.sidebar": {
        label: "左侧导航栏",
        description: "固定到主界面左侧导航栏",
    },
    "canvas.sidePanel": {
        label: "画布右侧面板",
        description: "在画布右侧助手区显示插件标签",
    },
    "assets.source": {
        label: "资产来源栏",
        description: "在资产库中作为外部素材来源显示",
    },
    "canvas.toolbar.main": {
        label: "画布工具栏",
        description: "在画布工具栏中展示快捷按钮",
    },
};

/**
 * Resolves whether a plugin contribution is visible on a UI surface.
 * Plugins never auto-pin into the primary left sidebar unless explicitly
 * pinned by the user or enabled by the sidebar plugin preference.
 */
export function isPluginSlotVisible(
    pluginId: string,
    surface: ConfigurablePluginSurface,
    surfaceVisibility: PluginSurfaceVisibilityMap,
    allowPluginSidebarByDefault: boolean,
): boolean {
    const canonicalId = normalizePluginIdForVisibility(pluginId);
    const explicit = surfaceVisibility[canonicalId]?.[surface] ?? surfaceVisibility[pluginId]?.[surface];
    if (typeof explicit === "boolean") return explicit;
    if (surface === "app.sidebar") return Boolean(allowPluginSidebarByDefault);
    return true;
}

/** Filters slot contributions according to user placement overrides and global sidebar policy. */
export function filterVisiblePluginSlotEntries<K extends ConfigurablePluginSurface>(
    entries: ReadonlyArray<SlotContributionEntry<K>>,
    surface: K,
    surfaceVisibility: PluginSurfaceVisibilityMap,
    allowPluginSidebarByDefault: boolean,
): SlotContributionEntry<K>[] {
    return entries.filter((entry) =>
        isPluginSlotVisible(entry.pluginId, surface, surfaceVisibility, allowPluginSidebarByDefault),
    );
}

/** Returns all configurable UI surfaces declared by an active plugin. */
export function getPluginConfigurableSurfaces(pluginId: string): ConfigurablePluginSurface[] {
    return CONFIGURABLE_PLUGIN_SURFACES.filter((surface) =>
        getPluginSlotEntries(surface).some((entry) => entry.pluginId === pluginId),
    );
}

/** Resolves a navigable standalone route registered by an active plugin, if any. */
export function getPluginEntryPath(pluginId: string): string | null {
    const sidebarMatch = getPluginSlotEntries("app.sidebar").find(
        (entry) => entry.pluginId === pluginId && Boolean(entry.payload.path),
    );
    if (sidebarMatch?.payload.path) return sidebarMatch.payload.path;

    const pageMatch = getPluginSlotEntries("app.page").find(
        (entry) => entry.pluginId === pluginId,
    );
    if (pageMatch) {
        const sub = pageMatch.payload.path?.trim().replace(/^\/+/, "");
        return sub ? `/p/${encodeURIComponent(pluginId)}/${sub}` : `/p/${encodeURIComponent(pluginId)}`;
    }
    return null;
}
