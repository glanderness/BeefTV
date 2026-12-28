import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { useContext } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";

import { ChevronDown, FolderOpen, FolderPlus, HardDrive, History, LibraryBig, PencilLine, RefreshCw, Trash2 } from "lucide-react";

import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { AssetsSourceModals } from "./assets-source-modals";
import { useConnectedAssetsSources, type AssetsSourceTab } from "./use-assets-sources";
import "@/styles/local-mounts.css";

type AssetsSourceSwitcherProps = {
    activeTab: AssetsSourceTab;
    activeMountId?: string;
    activeExternalSourceId?: string;
    generationHistoryCount: number;
    libraryTotal: number;
    onSelectHistory: () => void;
    onSelectPersonal: () => void;
    onSelectMount: (mountId: string) => void;
    onSelectExternalSource?: (sourceId: string) => void;
};

function PrimarySourcePills({
    activeTab,
    onSelectHistory,
    onSelectPersonal,
}: Pick<AssetsSourceSwitcherProps, "activeTab" | "onSelectHistory" | "onSelectPersonal">) {
    const { l } = useI18n();
    return (
        <>
            <button
                type="button"
                className={cn("assets-source-pill", activeTab === "personal" && "is-active")}
                aria-current={activeTab === "personal" ? "page" : undefined}
                onClick={onSelectPersonal}
            >
                <FolderOpen className="size-3.5" aria-hidden="true" />
                <span>{l("个人资产库", "My Library")}</span>
            </button>
            <button
                type="button"
                className={cn("assets-source-pill", activeTab === "history" && "is-active")}
                aria-current={activeTab === "history" ? "page" : undefined}
                onClick={onSelectHistory}
            >
                <History className="size-3.5" aria-hidden="true" />
                <span>{l("生成历史", "History")}</span>
            </button>
        </>
    );
}

export function AssetsSourceSwitcher(props: AssetsSourceSwitcherProps) {
    const { l } = useI18n();
    const queryClient = useContext(QueryClientContext);
    if (!queryClient) {
        return (
            <nav className="assets-source-switcher" aria-label={l("资产来源切换", "Asset source switcher")}>
                <PrimarySourcePills {...props} />
            </nav>
        );
    }
    return <ConnectedAssetsSourceSwitcher {...props} queryClient={queryClient} />;
}

function ConnectedAssetsSourceSwitcher({
    activeTab,
    activeMountId = "",
    activeExternalSourceId = "",
    onSelectHistory,
    onSelectPersonal,
    onSelectMount,
    onSelectExternalSource,
    queryClient,
}: AssetsSourceSwitcherProps & { queryClient: QueryClient }) {
    const { l } = useI18n();
    const sources = useConnectedAssetsSources({ activeTab, activeMountId, onSelectPersonal, onSelectMount, queryClient });
    const activeMount = activeTab === "mount" ? sources.mounts.find((item) => item.id === activeMountId) ?? null : null;
    const activeExternal = activeTab === "external" ? sources.externalSources.find((item) => item.id === activeExternalSourceId) ?? null : null;

    const menuItems: NonNullable<MenuProps["items"]> = [];
    if (sources.mounts.length > 0) {
        menuItems.push({
            type: "group",
            label: l("已挂载本地目录", "Mounted Folders"),
            children: sources.mounts.map((mount) => {
                const statusClass = mount.scanning ? "is-scanning" : mount.online ? "is-online" : "is-offline";
                const statusLabel = mount.scanning ? l("扫描中", "Scanning") : mount.online ? l("在线", "Online") : l("离线", "Offline");
                return {
                    key: `mount:${mount.id}`,
                    icon: <span className={cn("local-mount-status-dot", statusClass)} aria-label={statusLabel} />,
                    label: mount.name,
                    children: [
                        { key: `mount-open:${mount.id}`, icon: <FolderOpen className="size-3.5" />, label: l("打开目录", "Open Folder"), onClick: () => onSelectMount(mount.id) },
                        { key: `mount-rescan:${mount.id}`, icon: <RefreshCw className="size-3.5" />, label: l("重新扫描", "Rescan"), onClick: () => void sources.handleRescanMount(mount) },
                        {
                            key: `mount-rename:${mount.id}`,
                            icon: <PencilLine className="size-3.5" />,
                            label: l("重命名", "Rename"),
                            onClick: () => {
                                sources.modals.setRenamingMount(mount);
                                sources.modals.setRenameDraft(mount.name);
                            },
                        },
                        { type: "divider" as const },
                        { key: `mount-unmount:${mount.id}`, danger: true, icon: <Trash2 className="size-3.5" />, label: l("移除挂载", "Unmount"), onClick: () => sources.modals.setUnmountingMount(mount) },
                    ],
                };
            }),
        });
    }

    if (sources.externalSources.length > 0) {
        menuItems.push({
            type: "group",
            label: l("外部素材库", "External Sources"),
            children: sources.externalSources.map((source) => ({
                key: `external:${source.id}`,
                icon: <LibraryBig className="size-3.5" />,
                label: source.name,
                onClick: () => onSelectExternalSource?.(source.id),
            })),
        });
    }

    if (menuItems.length > 0) {
        menuItems.push({ type: "divider" });
    }

    menuItems.push({
        key: "mount-add",
        icon: <FolderPlus className="size-3.5" />,
        label: l("挂载本地目录或 NAS", "Mount Local Folder or NAS"),
        disabled: sources.pickingMount,
        onClick: () => void sources.handleAddMountClick(),
    });

    if (sources.pluginCenterEnabled) {
        menuItems.push({
            key: "plugin-sources",
            icon: <LibraryBig className="size-3.5" />,
            label: sources.externalSources.length ? l("管理外部素材库插件", "Manage Asset Source Plugins") : l("发现外部素材库插件", "Browse Asset Source Plugins"),
            onClick: () => {
                window.dispatchEvent(new CustomEvent("workspace:navigate", { detail: { to: sources.externalSources.length ? "/plugins" : "/plugins?tab=discover" } }));
            },
        });
    }

    return (
        <>
            <nav className="assets-source-switcher" aria-label={l("资产来源切换", "Asset source switcher")}>
                <PrimarySourcePills
                    activeTab={activeTab}
                    onSelectHistory={onSelectHistory}
                    onSelectPersonal={onSelectPersonal}
                />
                {activeTab === "mount" ? (
                    <span className="assets-source-pill is-active" aria-current="page">
                        <HardDrive className="size-3.5" aria-hidden="true" />
                        <span className="max-w-36 truncate">{activeMount?.name || l("本地目录", "Local Folder")}</span>
                    </span>
                ) : null}
                {activeTab === "external" ? (
                    <span className="assets-source-pill is-active" aria-current="page">
                        <LibraryBig className="size-3.5" aria-hidden="true" />
                        <span className="max-w-36 truncate">{activeExternal?.name || l("外部素材库", "External Library")}</span>
                    </span>
                ) : null}
                {sources.localAssets ? (
                    <Dropdown trigger={["click"]} placement="bottomLeft" classNames={{ root: "app-menu-popup" }} menu={{ className: "app-menu-surface", items: menuItems }}>
                        <button
                            type="button"
                            className="assets-source-pill assets-source-more-trigger"
                            aria-haspopup="menu"
                            aria-label={l("更多素材来源", "More asset sources")}
                            title={l("本地目录与外部素材库", "Local folders & external libraries")}
                        >
                            <HardDrive className="size-3.5" aria-hidden="true" />
                            <span>{l("外部来源", "External")}</span>
                            <ChevronDown className="size-3 opacity-70" aria-hidden="true" />
                        </button>
                    </Dropdown>
                ) : null}
            </nav>
            <AssetsSourceModals state={sources.modals} />
        </>
    );
}
