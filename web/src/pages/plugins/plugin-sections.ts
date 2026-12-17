import type { RegisteredPlugin } from "@/lib/plugins/plugin-types";

export function groupInstalledPlugins(plugins: RegisteredPlugin[]) {
    const services: RegisteredPlugin[] = [];
    const apps: RegisteredPlugin[] = [];
    for (const plugin of plugins) {
        const providesModels = plugin.manifest.contributes.providers?.some(provider => provider.capabilities.length > 0);
        (providesModels ? services : apps).push(plugin);
    }
    return [
        { key: "interface", label: "模型服务", plugins: services },
        { key: "other", label: "应用插件", plugins: apps },
    ].filter(section => section.plugins.length > 0);
}
