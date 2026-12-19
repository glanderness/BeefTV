export type RetiredPluginNotice = {
    label: string;
    guidance: string;
};

/**
 * 官方目录已下架、但用户本地可能仍安装有旧包的插件提示。
 * 已安装的本地版本不会被强制删除；这里只负责把状态和替代入口说清楚。
 */
export const RETIRED_PLUGIN_NOTICES: Readonly<Record<string, RetiredPluginNotice>> = {
    "beeftv-plugin-character-replacement": {
        label: "官方目录已下架",
        guidance: "已安装版本仍可使用；如需同类能力，请打开 画布 → 工作流 →「单人物替换工作流」。",
    },
};

export function retiredPluginNotice(pluginId: string | undefined): RetiredPluginNotice | undefined {
    const raw = pluginId?.trim().replace(/^npm:/i, "") || "";
    if (!raw) return undefined;
    const exact = RETIRED_PLUGIN_NOTICES[raw];
    if (exact) return exact;
    const versionAt = raw.indexOf("@", raw.startsWith("@") ? 1 : 0);
    const base = versionAt > 0 ? raw.slice(0, versionAt) : raw;
    return RETIRED_PLUGIN_NOTICES[base];
}
