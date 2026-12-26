import { Popover } from "@/components/ui/base/popover";
import { MapPin } from "lucide-react";

import { Switch } from "@/components/ui/base/switch";
import {
    PLUGIN_SURFACE_META,
    getPluginConfigurableSurfaces,
    isPluginSlotVisible,
} from "@/lib/plugins/plugin-surface-visibility";
import { useCreatorModeStore } from "@/stores/use-creator-mode-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import { Button } from "@/components/ui/base/buttons";

type PluginPlacementPopoverProps = {
    pluginId: string;
    pluginName: string;
};

/**
 * Lets creators and plugin developers decide which UI surfaces an enabled plugin
 * appears on (e.g., pinning/unpinning from the left navigation sidebar).
 */
export function PluginPlacementPopover({ pluginId, pluginName }: PluginPlacementPopoverProps) {
    const configurableSurfaces = getPluginConfigurableSurfaces(pluginId);
    const surfaceVisibility = usePluginStore((state) => state.surfaceVisibility);
    const setPluginSurfaceVisibility = usePluginStore((state) => state.setPluginSurfaceVisibility);
    const allowPluginSidebarByDefault = useCreatorModeStore((state) => state.allowPluginSidebarByDefault);

    if (configurableSurfaces.length === 0) return null;

    const content = (
        <div className="w-64 space-y-2.5 py-0.5" role="group" aria-label={`${pluginName}显示位置`}>
            <div className="text-xs font-medium text-foreground">显示位置</div>
            <div className="space-y-2">
                {configurableSurfaces.map((surface) => {
                    const meta = PLUGIN_SURFACE_META[surface];
                    const checked = isPluginSlotVisible(
                        pluginId,
                        surface,
                        surfaceVisibility,
                        allowPluginSidebarByDefault,
                    );
                    return (
                        <label
                            key={surface}
                            className="app-menu-row flex items-center justify-between gap-3"
                        >
                            <div className="min-w-0">
                                <div className="text-xs font-medium text-foreground">{meta.label}</div>
                                <div className="text-[var(--fs-caption)] leading-4 text-[var(--user-ink-muted)]">{meta.description}</div>
                            </div>
                            <Switch
                                size="sm"
                                checked={checked}
                                aria-label={`${pluginName}在${meta.label}显示`}
                                onChange={(next) => setPluginSurfaceVisibility(pluginId, surface, next)}
                            />
                        </label>
                    );
                })}
            </div>
            <p className="border-t border-foreground/10 pt-2 text-[var(--fs-caption)] leading-4 text-[var(--user-ink-muted)]">
                默认不自动占据左侧导航栏；按需开启固定或从插件页直接打开。
            </p>
        </div>
    );

    return (
        <Popover trigger="click" placement="bottomRight" arrow={false} classNames={{ root: "app-menu-popup", container: "app-menu-surface" }} content={content}>
            <Button className="plugin-settings-button" icon={<MapPin className="size-3.5" />}>
                显示位置
            </Button>
        </Popover>
    );
}
