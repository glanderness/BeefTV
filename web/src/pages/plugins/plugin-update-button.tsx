import { ArrowUpCircle, RefreshCw } from "lucide-react";
import { retiredPluginNotice } from "@/lib/plugins/retired-plugin-notices";
import type { BackendPlugin, PluginUpdateCheck } from "@/services/api/plugins";
import { isLocalFolderSource } from "./plugin-install-confirm-modal";
import { Button } from "@/components/ui/base/buttons";

/**
 * 计算插件卡片是否提供更新/重新加载入口：
 * 本地目录安装始终可以重新加载；已下架官方插件不再提供在线更新。
 */
export function pluginUpdatePackageSpec(
    pluginId: string,
    remote: Pick<BackendPlugin, "packageSpec" | "source"> | undefined,
    updateCheck?: PluginUpdateCheck,
): string | null {
    const packageSpec = remote?.packageSpec?.trim() || "";
    if (!packageSpec) return null;
    if (isLocalFolderSource(packageSpec)) return packageSpec;
    if (retiredPluginNotice(pluginId)) return null;
    return remote?.source === "package" || updateCheck?.updates.some((item) => item.id === pluginId) ? packageSpec : null;
}

/**
 * 从文件夹装的插件随时可以「重新加载」。从 npm 或精选列表装的插件，有新版本时写明版本号，
 * 确认已是最新时不显示按钮；查不了版本的（GitHub、网址来源或查询失败）照旧给「更新」。
 */
export function PluginUpdateButton({ pluginId, packageSpec, check, loading, onUpdate }: {
    pluginId: string;
    packageSpec: string;
    check?: PluginUpdateCheck;
    loading: boolean;
    onUpdate: () => void;
}) {
    if (isLocalFolderSource(packageSpec)) {
        return <Button className="plugin-settings-button" icon={<RefreshCw className="size-4" />} loading={loading} onClick={onUpdate}>重新加载</Button>;
    }
    if (retiredPluginNotice(pluginId)) return null;
    const notice = check?.updates.find((item) => item.id === pluginId);
    if (!notice && check?.upToDate.includes(pluginId)) return null;
    return (
        <Button className="plugin-settings-button" variant={notice ? "primary" : "default"} icon={<ArrowUpCircle className="size-4" />} loading={loading} onClick={onUpdate}>
            {notice ? `更新到 v${notice.latest}` : "更新"}
        </Button>
    );
}
