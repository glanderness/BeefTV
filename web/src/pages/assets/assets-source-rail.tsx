import { useContext, type ReactNode } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { Dropdown } from "antd";
import { FolderOpen, HardDrive, History, LibraryBig, MoreHorizontal, PencilLine, Plus, RefreshCw, Trash2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { AssetsSourceModals } from "./assets-source-modals";
import { triggerAddLocalMountAction, useConnectedAssetsSources, type AssetsSourceTab } from "./use-assets-sources";
import "@/styles/local-mounts.css";

export { triggerAddLocalMountAction };

type AssetsSourceRailProps = {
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

function BuiltInRailButtons({
    activeTab,
    generationHistoryCount,
    libraryTotal,
    onSelectHistory,
    onSelectPersonal,
}: Pick<AssetsSourceRailProps, "activeTab" | "generationHistoryCount" | "libraryTotal" | "onSelectHistory" | "onSelectPersonal">) {
    return (
        <>
            <button
                type="button"
                className={cn("assets-library-source-rail-item", activeTab === "history" && "is-active")}
                aria-current={activeTab === "history" ? "page" : undefined}
                onClick={onSelectHistory}
            >
                <span className="assets-library-source-rail-icon"><History className="size-3.5" aria-hidden="true" /></span>
                <span>生成历史</span>
                <span className="assets-filter-count">{generationHistoryCount}</span>
            </button>
            <button
                type="button"
                className={cn("assets-library-source-rail-item", activeTab === "personal" && "is-active")}
                aria-current={activeTab === "personal" ? "page" : undefined}
                onClick={onSelectPersonal}
            >
                <span className="assets-library-source-rail-icon"><FolderOpen className="size-3.5" aria-hidden="true" /></span>
                <span>个人资产库</span>
                <span className="assets-filter-count">{libraryTotal}</span>
            </button>
        </>
    );
}

function AssetSourceGroup({
    label,
    icon,
    action,
    children,
}: {
    label: string;
    icon: ReactNode;
    action?: ReactNode;
    children?: ReactNode;
}) {
    return (
        <div className="assets-source-group" role="group" aria-label={label}>
            <div className="assets-library-source-rail-item assets-source-group-heading">
                <span className="assets-library-source-rail-icon" aria-hidden="true">{icon}</span>
                <span className="local-mount-rail-name">{label}</span>
                {action}
            </div>
            {children}
        </div>
    );
}

export function AssetsSourceRail(props: AssetsSourceRailProps) {
    const queryClient = useContext(QueryClientContext);
    if (!queryClient) {
        return (
            <aside className="assets-library-source-rail" aria-label="资产来源导航">
                <div className="assets-library-source-rail-inner">
                    <BuiltInRailButtons {...props} />
                </div>
            </aside>
        );
    }
    return <ConnectedAssetsSourceRail {...props} queryClient={queryClient} />;
}

function ConnectedAssetsSourceRail({
    activeTab,
    activeMountId = "",
    activeExternalSourceId = "",
    generationHistoryCount,
    libraryTotal,
    onSelectHistory,
    onSelectPersonal,
    onSelectMount,
    onSelectExternalSource,
    queryClient,
}: AssetsSourceRailProps & { queryClient: QueryClient }) {
    const sources = useConnectedAssetsSources({ activeTab, activeMountId, onSelectPersonal, onSelectMount, queryClient });

    return (
        <>
            <aside className="assets-library-source-rail" aria-label="资产来源导航">
                <div className="assets-library-source-rail-inner">
                    <BuiltInRailButtons
                        activeTab={activeTab}
                        generationHistoryCount={generationHistoryCount}
                        libraryTotal={libraryTotal}
                        onSelectHistory={onSelectHistory}
                        onSelectPersonal={onSelectPersonal}
                    />

                    {sources.localAssets ? (
                        <AssetSourceGroup
                            label="本地目录"
                            icon={<HardDrive className="size-3.5" />}
                            action={
                                <button
                                    type="button"
                                    className="local-mount-rail-add"
                                    aria-label="挂载本地目录"
                                    title="只读挂载本地文件夹或 NAS 目录"
                                    disabled={sources.pickingMount}
                                    onClick={() => void sources.handleAddMountClick()}
                                >
                                    <Plus className="size-3" aria-hidden="true" />
                                    <span>挂载</span>
                                </button>
                            }
                        >
                            {sources.mounts.map((mount) => {
                                const isActive = activeTab === "mount" && activeMountId === mount.id;
                                const statusClass = mount.scanning ? "is-scanning" : mount.online ? "is-online" : "is-offline";
                                const statusLabel = mount.scanning ? "扫描中" : mount.online ? "在线" : "离线";
                                return (
                                    <div key={mount.id} className="local-mount-rail-row">
                                        <button
                                            type="button"
                                            className={cn("assets-library-source-rail-item", isActive && "is-active")}
                                            aria-current={isActive ? "page" : undefined}
                                            title={`${mount.name}（${statusLabel}）\n${mount.rootPath}`}
                                            onClick={() => onSelectMount(mount.id)}
                                        >
                                            <span className="assets-library-source-rail-icon"><FolderOpen className="size-3.5" aria-hidden="true" /></span>
                                            <span className="local-mount-rail-name">{mount.name}</span>
                                            <span className="assets-source-mount-meta">
                                                <span className={cn("local-mount-status-dot", statusClass)} aria-label={statusLabel} role="img" />
                                                <span className="assets-filter-count">{mount.itemCount}</span>
                                            </span>
                                        </button>
                                        <Dropdown
                                            trigger={["click"]}
                                            placement="bottomRight"
                                            menu={{
                                                items: [
                                                    { key: "rescan", icon: <RefreshCw className="size-3.5" />, label: "重新扫描", onClick: () => void sources.handleRescanMount(mount) },
                                                    {
                                                        key: "rename",
                                                        icon: <PencilLine className="size-3.5" />,
                                                        label: "重命名",
                                                        onClick: () => {
                                                            sources.modals.setRenamingMount(mount);
                                                            sources.modals.setRenameDraft(mount.name);
                                                        },
                                                    },
                                                    { type: "divider" },
                                                    { key: "unmount", danger: true, icon: <Trash2 className="size-3.5" />, label: "移除挂载", onClick: () => sources.modals.setUnmountingMount(mount) },
                                                ],
                                            }}
                                        >
                                            <button
                                                type="button"
                                                className="local-mount-rail-more"
                                                aria-label={`管理挂载目录 ${mount.name}`}
                                                title="管理挂载目录"
                                            >
                                                <MoreHorizontal className="size-3.5" />
                                            </button>
                                        </Dropdown>
                                    </div>
                                );
                            })}
                        </AssetSourceGroup>
                    ) : null}

                    {sources.localAssets ? (
                        <AssetSourceGroup
                        label="外部素材库"
                        icon={<LibraryBig className="size-3.5" />}
                        action={
                            sources.pluginCenterEnabled ? (
                                <button
                                    type="button"
                                    className="local-mount-rail-add"
                                    aria-label="管理外部素材库插件"
                                    title="前往插件中心管理 Eagle 与外部素材库插件"
                                    onClick={() => {
                                        window.dispatchEvent(new CustomEvent("workspace:navigate", { detail: { to: "/plugins" } }));
                                    }}
                                >
                                    <Plus className="size-3" aria-hidden="true" />
                                    <span>插件</span>
                                </button>
                            ) : null
                        }
                    >
                        {sources.externalSources.map((source) => {
                            const isActive = activeTab === "external" && activeExternalSourceId === source.id;
                            return (
                                <button
                                    key={source.id}
                                    type="button"
                                    className={cn("assets-library-source-rail-item", isActive && "is-active")}
                                    aria-current={isActive ? "page" : undefined}
                                    title={source.description || source.name}
                                    onClick={() => onSelectExternalSource?.(source.id)}
                                >
                                    <span className="assets-library-source-rail-icon"><LibraryBig className="size-3.5" /></span>
                                    <span className="local-mount-rail-name">{source.name}</span>
                                </button>
                            );
                        })}
                    </AssetSourceGroup>
                    ) : null}
                </div>
            </aside>
            <AssetsSourceModals state={sources.modals} />
        </>
    );
}
