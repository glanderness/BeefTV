import { expect, test } from "bun:test";
import type { RegisteredPlugin } from "@/lib/plugins/plugin-types";
import { groupInstalledPlugins } from "@/pages/plugins/plugin-sections";

test("installed plugins appear in exactly one section, with empty sections omitted after search", () => {
    const service = { manifest: { contributes: { providers: [{ capabilities: ["text", "image"] }] } } } as RegisteredPlugin;
    const app = { manifest: { contributes: {} } } as RegisteredPlugin;
    expect(groupInstalledPlugins([app, service])).toEqual([
        { key: "interface", label: "模型服务", plugins: [service] },
        { key: "other", label: "应用插件", plugins: [app] },
    ]);
    expect(groupInstalledPlugins([app]).map(section => section.key)).toEqual(["other"]);
    expect(groupInstalledPlugins([])).toEqual([]);
});
