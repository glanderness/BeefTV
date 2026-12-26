import { Popconfirm } from "@/components/ui/base/popconfirm";
import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { ExtensionActions } from "../extensions/extension-header";
import { CatalogEmpty, CatalogLoading, DirectorySearch, SkillLibraryNav } from "../extensions/discovery";
import { ExtensionGrid, ExtensionTile } from "../extensions/skill-tile";
import { PluginArt } from "../extensions/plugin-cards";
import { PluginShelf } from "../extensions/plugin-shelf";
import { scopedExternalAssetSourceId } from "@/hooks/use-external-asset-sources";
import { useSearchParams } from "react-router";
import { Dropdown } from "@/components/ui/base/dropdown";
import { Select } from "@/components/ui/base/select";
import { Switch } from "@/components/ui/base/switch";
import { ExternalLink, MoreHorizontal, Settings2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import { PluginMarkdown } from "./plugin-markdown";
import { PluginCard } from "./plugin-card";

import {
    getBuiltinPresetsVersion,
    isHiddenExpiredPartnerPlugin,
    subscribeBuiltinPresets,
} from "@/lib/builtin-service-presets";
import { listRegisteredPlugins } from "@/lib/plugins/plugin-registry";
import "@/lib/plugins/builtin";
import { isOfficialApplicationPluginId } from "@/lib/plugins/official-applications";
import { deactivateClientPlugin, syncActiveClientPlugins } from "@/lib/plugins/plugin-client-loader";
import { PLUGIN_INSTALL_REQUEST_EVENT } from "@/lib/plugins/plugin-host-runtime";
import type { PluginInstallConfirmRequest, PluginManifest, PluginManifestV2, RegisteredPlugin } from "@/lib/plugins/plugin-types";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { filterVisiblePluginSlotEntries, getPluginConfigurableSurfaces, getPluginEntryPath } from "@/lib/plugins/plugin-surface-visibility";
import { useCreatorModeStore } from "@/stores/use-creator-mode-store";
import {
    fetchPluginUpdates,
    installPluginPackage,
    uninstallPlugin,
    updatePluginPackage,
    type BackendPlugin,
    type PluginUpdateCheck,
} from "@/services/api/plugins";
import { setPluginActivation, syncPartnerCatalogFromBackend, syncPluginsFromBackend } from "@/services/plugin-sync";
import { useConfigStore } from "@/stores/use-config-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import { useUserStore } from "@/stores/use-user-store";
import { isLocalRuntimeMode } from "@/lib/runtime-mode";
import { workspaceCapabilities } from "@/services/workspace-mode";

import { PLUGIN_PERMISSION_LABELS, PLUGIN_ORIGIN_LABELS, pluginOrigin } from "./plugin-documentation";
import { PluginDetailsModal, PluginDevelopmentGuideModal } from "./plugin-documentation-modals";
import { isLocalFolderSource, PluginInstallConfirmModal, pluginUpdateRequest } from "./plugin-install-confirm-modal";
import { retiredPluginNotice } from "@/lib/plugins/retired-plugin-notices";
import { PluginFieldsConfigForm } from "./plugin-fields-config-form";
import { PluginPlacementPopover } from "./plugin-placement-popover";
import { PluginUpdateButton, pluginUpdatePackageSpec } from "./plugin-update-button";
import { groupInstalledPlugins } from "./plugin-sections";
import "./plugins.css";
import { Callout } from "@/components/ui/product/callout";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

const categoryLabels: Record<string, string> = {
    provider: "模型渠道",
    "canvas-node": "画布节点",
    workflow: "工作流",
};

const surfaceLabels: Record<string, string> = {
    node: "画布节点",
    fullscreen: "全屏工作台",
    hybrid: "混合接入",
    "asset-source": "素材库",
};

const permissionLabels = PLUGIN_PERMISSION_LABELS;

export default function PluginsPage({ discover }: { discover: boolean }) {
    const [, setParams] = useSearchParams();
    const sources = usePluginSlot("assets.source");
    const visibility = usePluginStore(state => state.surfaceVisibility);
    const sidebarDefault = useCreatorModeStore(state => state.allowPluginSidebarByDefault);
    const visibleSources = filterVisiblePluginSlotEntries(sources, "assets.source", visibility, sidebarDefault);
    const entryPathFor = (plugin: RegisteredPlugin) => {
        const source = visibleSources.find(item => item.pluginId === plugin.manifest.id);
        if (!source) return getPluginEntryPath(plugin.manifest.id);
        const sourceId = scopedExternalAssetSourceId(source.pluginId, source.payload.id);
        return "/assets?tab=external&sourceId=" + encodeURIComponent(sourceId);
    };
    const { message, modal } = useFeedback();
    const navigate = useNavigate();
    const user = useUserStore((state) => state.user);
    const features = useUserStore((state) => state.features);
    const configuredChannels = useConfigStore((state) => state.config.channels);
    const partnerCatalogRev = useSyncExternalStore(subscribeBuiltinPresets, getBuiltinPresetsVersion, getBuiltinPresetsVersion);
    const localRuntime = isLocalRuntimeMode() || workspaceCapabilities().local;
    const installations = usePluginStore((state) => state.installations);
    const ensurePlugin = usePluginStore((state) => state.ensurePlugin);
    const setEnabled = usePluginStore((state) => state.setEnabled);
    const removePlugin = usePluginStore((state) => state.removePlugin);
    const pluginStates = usePluginStore((state) => state.pluginStates);
    const updateConfig = usePluginStore((state) => state.updateConfig);
    const builtinPlugins = useMemo(() => listRegisteredPlugins(), []);
    const pluginCenterSections = usePluginSlot("pluginCenter.section");
    const appSettingsEntries = usePluginSlot("app.settings");
    const [backendPlugins, setBackendPlugins] = useState<BackendPlugin[]>([]);
    const [backendPluginsLoading, setBackendPluginsLoading] = useState(true);
    const [actionError, setActionError] = useState("");
    const [listError, setListError] = useState(false);
    const [settingsPluginId, setSettingsPluginId] = useState<string | null>(null);
    const [detailsPluginId, setDetailsPluginId] = useState<string | null>(null);
    const [detailsRestoreFocus, setDetailsRestoreFocus] = useState(false);
    const [guideModalOpen, setGuideModalOpen] = useState(false);
    const [installModalOpen, setInstallModalOpen] = useState(false);
    const [installPendingRequest, setInstallPendingRequest] = useState<PluginInstallConfirmRequest | null>(null);
    const [toggling, setToggling] = useState<string[]>([]);
    const [installing, setInstalling] = useState(false);
    const [updatingPluginId, setUpdatingPluginId] = useState<string | null>(null);
    const [updateCheck, setUpdateCheck] = useState<PluginUpdateCheck>();
    const [search, setSearch] = useState("");
    const [sectionKey, setSectionKey] = useState("");

    useEffect(() => {
        for (const plugin of builtinPlugins) ensurePlugin(plugin.manifest);
        syncActiveClientPlugins();
    }, [builtinPlugins, ensurePlugin]);

    useEffect(() => {
        const handleRequest = (event: Event) => {
            const custom = event as CustomEvent<PluginInstallConfirmRequest>;
            if (custom.detail) {
                setInstallPendingRequest(custom.detail);
                setInstallModalOpen(true);
            }
        };
        window.addEventListener(PLUGIN_INSTALL_REQUEST_EVENT, handleRequest);
        return () => window.removeEventListener(PLUGIN_INSTALL_REQUEST_EVENT, handleRequest);
    }, []);

    const reloadBackendPlugins = async () => {
        setBackendPluginsLoading(true);
        void syncPartnerCatalogFromBackend().catch(() => undefined);
        try {
            const result = await syncPluginsFromBackend();
            setBackendPlugins(result.plugins || []);
            setListError(false);
        } catch {
            setListError(true);
        } finally {
            setBackendPluginsLoading(false);
        }
        // 查新版本要问 npm，慢且可能失败；失败时按钮照旧显示「更新」。
        if (!discover) fetchPluginUpdates().then(setUpdateCheck, () => setUpdateCheck(undefined));
    };

    useEffect(() => {
        // Let a cancelled mount (including the StrictMode probe) exit before starting a registry sync.
        const timer = window.setTimeout(() => void reloadBackendPlugins(), 0);
        return () => window.clearTimeout(timer);
    }, [localRuntime, user?.id]);

    const remotePlugins = useMemo(() => backendPlugins.map(toRegisteredPlugin), [backendPlugins]);
    const registeredPlugins = useMemo(() => {
        const byId = new Map(builtinPlugins.map((plugin) => [plugin.manifest.id, plugin]));
        for (const plugin of remotePlugins) byId.set(plugin.manifest.id, plugin);
        return [...byId.values()];
    }, [builtinPlugins, remotePlugins]);
    const backendPluginById = useMemo(() => new Map(backendPlugins.map((plugin) => [plugin.manifest.id, plugin])), [backendPlugins]);

    const visibleRegisteredPlugins = useMemo(() => {
        void partnerCatalogRev;
        return registeredPlugins.filter((plugin) => {
            const remote = backendPluginById.get(plugin.manifest.id);
            if (isBuiltInInterface(remote)) return false;
            if (isHiddenExpiredPartnerPlugin(plugin.manifest.id, {
                source: remote?.source ?? plugin.source,
                providerIds: (plugin.manifest.contributes.providers || []).map((provider) => provider.id),
                channels: configuredChannels,
            })) {
                return false;
            }
            const isApplicationPlugin =
                remote?.management.kind === "application" ||
                isOfficialApplicationPluginId(plugin.manifest.id);
            return user?.role === "admin" || features.systemPluginsVisibleToUsers || isApplicationPlugin;
        });
    }, [backendPluginById, configuredChannels, features.systemPluginsVisibleToUsers, partnerCatalogRev, registeredPlugins, user?.role]);

    const filteredPlugins = useMemo(() => {
        const normalizedSearch = search.trim().toLocaleLowerCase();
        if (!normalizedSearch) return visibleRegisteredPlugins;
        return visibleRegisteredPlugins.filter(({ manifest }) => {
            const contributionKinds = contributionKindsFor(manifest);
            const searchableText = [manifest.name, manifest.description, manifest.author, manifest.id, ...contributionKinds.map((kind) => categoryLabels[kind] || kind)].filter(Boolean).join(" ").toLocaleLowerCase();
            return searchableText.includes(normalizedSearch);
        });
    }, [search, visibleRegisteredPlugins]);

    const pluginSections = useMemo(() => groupInstalledPlugins(filteredPlugins), [filteredPlugins]);

    const scrollContainerRef = useRef<HTMLDivElement>(null);
    useWorkspaceSwitchFade(`${discover}:${sectionKey}`, { ref: scrollContainerRef });

    const selectSection = (key: string) => {
        setSectionKey(key);
        if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollTop = 0;
        }
    };

    const settingsPlugin = settingsPluginId ? registeredPlugins.find((plugin) => plugin.manifest.id === settingsPluginId) : undefined;
    const settingsInstallation = settingsPlugin ? installations.find((item) => item.manifest.id === settingsPlugin.manifest.id) : undefined;
    const detailsPlugin = detailsPluginId ? registeredPlugins.find((plugin) => plugin.manifest.id === detailsPluginId) : undefined;

    const hasCustomAppSettings = (plugin: RegisteredPlugin) =>
        appSettingsEntries.some((entry) => entry.pluginId === plugin.manifest.id);
    const hasPluginConfiguration = (plugin: RegisteredPlugin) =>
        Boolean(plugin.manifest.configuration?.fields?.length) ||
        hasCustomAppSettings(plugin);
    const canConfigurePlugin = (plugin: RegisteredPlugin) =>
        localRuntime || hasCustomAppSettings(plugin)
            ? hasPluginConfiguration(plugin)
            : Boolean(pluginStates[plugin.manifest.id]?.canConfigure) && hasPluginConfiguration(plugin);

    const isPluginEnabled = (plugin: RegisteredPlugin, installation = installations.find((item) => item.manifest.id === plugin.manifest.id)) => pluginStates[plugin.manifest.id]?.effectiveEnabled ?? Boolean(installation?.enabled);

    const togglePlugin = async (plugin: RegisteredPlugin, enabled: boolean) => {
        const { id, name } = plugin.manifest;
        if (toggling.includes(id)) return;
        setActionError("");
        setToggling(ids => [...ids, id]);
        try {
            const remote = backendPluginById.get(id);
            if ((localRuntime || plugin.source === "bundled") && !remote && !(id in pluginStates)) {
                setEnabled(id, enabled);
            } else {
                const state = await setPluginActivation(id, enabled, remote?.management.activationScope);
                if (state.effectiveEnabled !== enabled) {
                    setActionError(`${name}：${state.blockedReason || (state.effectiveEnabled ? "仍处于启用状态" : "仍处于停用状态")}`);
                    return;
                }
            }
            message.success(`${name}${enabled ? "已启用" : "已停用"}`);
        } catch (error) {
            setActionError(`${name}：${error instanceof Error ? error.message : "更新插件状态失败"}`);
        } finally {
            setToggling(ids => ids.filter(value => value !== id));
        }
    };

    const handleInstallConfirm = async (request: PluginInstallConfirmRequest) => {
        setInstalling(true);
        try {
            const installed = await installPluginPackage({ source: request.source, registry: request.registry });
            deactivateClientPlugin(installed.manifest.id);
            setInstallModalOpen(false);
            setInstallPendingRequest(null);
            message.success(`已安装插件「${installed.manifest.name}」`);
            if (discover) setParams({ tab: "installed-plugins" });
            else await reloadBackendPlugins();
        } catch (error) {
            const notice = isLocalFolderSource(request.source) ? undefined : retiredPluginNotice(request.source);
            const detail = error instanceof Error && error.message.trim() ? error.message.trim() : "请检查网络或包地址后重试";
            throw new Error(notice ? `${notice.label}：${notice.guidance}（${detail}）` : detail);
        } finally {
            setInstalling(false);
        }
    };

    const updateInstalledPlugin = async (pluginId: string) => {
        setActionError("");
        setUpdatingPluginId(pluginId);
        try {
            const updated = await updatePluginPackage(pluginId);
            deactivateClientPlugin(updated.manifest.id);
            message.success(
                isLocalFolderSource(updated.packageSpec)
                    ? `已从文件夹重新加载插件「${updated.manifest.name}」`
                    : `插件「${updated.manifest.name}」已更新到 v${updated.manifest.version}`,
            );
            await reloadBackendPlugins();
        } catch (error) {
            const remote = backendPluginById.get(pluginId);
            const notice = isLocalFolderSource(remote?.packageSpec) ? undefined : retiredPluginNotice(pluginId);
            throw new Error(notice ? `${notice.label}：${notice.guidance}` : (error instanceof Error ? error.message : "更新插件失败"));
        } finally {
            setUpdatingPluginId(null);
        }
    };

    // 文件夹里是用户自己的代码，官方内置插件走 SHA-256 校验过的官方源，两者直接更新；其他来源弹确认框。
    const handleUpdatePlugin = (plugin: BackendPlugin) => {
        if (isLocalFolderSource(plugin.packageSpec) || plugin.source === "official") {
            void updateInstalledPlugin(plugin.manifest.id).catch(error => setActionError(error.message));
            return;
        }
        setInstallPendingRequest(pluginUpdateRequest(plugin, updateCheck));
        setInstallModalOpen(true);
    };

    const handleUpdateConfirm = async (request: PluginInstallConfirmRequest) => {
        const target = backendPlugins.find((plugin) => plugin.packageSpec === request.source || plugin.manifest.id === request.source);
        if (!target) throw new Error("这个插件已经不在了，刷新后再试");
        setInstalling(true);
        try {
            await updateInstalledPlugin(target.manifest.id);
            setInstallModalOpen(false);
            setInstallPendingRequest(null);
        } finally {
            setInstalling(false);
        }
    };

    const handleUninstallPlugin = async (plugin: RegisteredPlugin) => {
        setActionError("");
        try {
            if (!localRuntime || backendPluginById.has(plugin.manifest.id)) {
                await uninstallPlugin(plugin.manifest.id);
            }
            deactivateClientPlugin(plugin.manifest.id);
            removePlugin(plugin.manifest.id);
            setDetailsPluginId(null);
            message.success(`已卸载插件「${plugin.manifest.name}」`);
            await reloadBackendPlugins();
        } catch (error) {
            setActionError(error instanceof Error ? error.message : "卸载插件失败");
        }
    };

    const market = pluginCenterSections.find(entry => entry.pluginId === "beeftv-plugin-market" && entry.payload.id === "market");
    const customSections = pluginCenterSections.filter(entry => entry !== market).map(entry => ({
        key: `${entry.pluginId}:${entry.payload.id}`, entry,
    }));
    const activeCustomSection = customSections.find(section => section.key === sectionKey)?.entry;
    const matchedSettingsSlot = settingsPlugin
        ? appSettingsEntries.find((entry) => entry.pluginId === settingsPlugin.manifest.id)
        : undefined;

    const openPath = (plugin: RegisteredPlugin, enabled = isPluginEnabled(plugin)) => {
        if (!enabled) return null;
        return plugin.manifest.id === market?.pluginId ? "/skills?tab=plugins" : entryPathFor(plugin);
    };
    const canUninstall = (remote?: BackendPlugin) => remote && !["bundled", "system", "official"].includes(remote.source);
    const actionWarning = actionError && <Callout tone="warning" title={actionError} role="alert" onClose={() => setActionError("")} />;
    const pluginActions = (plugin: RegisteredPlugin) => {
        const { id, name } = plugin.manifest;
        const remote = backendPluginById.get(id);
        const path = openPath(plugin);
        const placement = isPluginEnabled(plugin) && getPluginConfigurableSurfaces(id).length > 0;
        const uninstall = canUninstall(remote);
        const update = pluginUpdatePackageSpec(id, remote, updateCheck);
        if (!path && !placement && !uninstall && !update && !canConfigurePlugin(plugin)) return null;
        return (
            <div className="flex flex-wrap items-center justify-end gap-2">
                {actionWarning}
                {uninstall && (
                    <Popconfirm title={`卸载「${name}」？`} okText="卸载" cancelText="取消" okButtonProps={{ danger: true, autoInsertSpace: false }} cancelButtonProps={{ autoInsertSpace: false }}
                        onConfirm={() => handleUninstallPlugin(plugin)}>
                        <Button danger icon={<Trash2 size={15} />}>卸载</Button>
                    </Popconfirm>
                )}
                {placement && <PluginPlacementPopover pluginId={id} pluginName={name} />}
                {update && remote && <PluginUpdateButton pluginId={id} packageSpec={update} check={updateCheck}
                    loading={updatingPluginId === id} onUpdate={() => handleUpdatePlugin(remote)} />}
                {canConfigurePlugin(plugin) && (
                    <Button icon={<Settings2 size={16} />} onClick={() => { setDetailsPluginId(null); setSettingsPluginId(id); }}>设置</Button>
                )}
                {path && <Button icon={<ExternalLink size={15} />} onClick={() => navigate(path)}>打开</Button>}
            </div>
        );
    };
    const dialogs = <>
        <AppModal
            className="workspace-modal workspace-modal-wide plugin-settings-modal"
            title={settingsPlugin ? `${settingsPlugin.manifest.name} 设置` : null}
            open={Boolean(settingsPlugin)}
            footer={null}
            onCancel={() => setSettingsPluginId(null)}
            styles={{ body: { maxHeight: "min(72vh, 760px)", overflowY: "auto", overscrollBehavior: "contain" } }}
        >
            {settingsPlugin ? (
                <div className="plugin-settings-panel plugin-settings-modal-panel">
                    <div className="plugin-settings-heading">
                        <div>
                            <p>只展示这个插件实际支持的配置项。</p>
                        </div>
                        <span className="plugin-source-label">{PLUGIN_ORIGIN_LABELS[pluginOrigin(settingsPlugin)]}</span>
                    </div>

                    {matchedSettingsSlot ? (
                        (() => {
                            const SettingsComp = matchedSettingsSlot.payload.component as React.ComponentType<Record<string, unknown>>;
                            const handleSave = async (patch: Record<string, string | number | boolean>) => {
                                updateConfig(settingsPlugin.manifest.id, patch);
                            };
                            return (
                                <SettingsComp
                                    pluginId={settingsPlugin.manifest.id}
                                    config={settingsInstallation?.config || {}}
                                    updateConfig={handleSave}
                                    onChange={handleSave}
                                />
                            );
                        })()
                    ) : settingsPlugin.manifest.configuration?.fields?.length ? (
                        <PluginFieldsConfigForm
                            fields={settingsPlugin.manifest.configuration.fields}
                            initialValues={settingsInstallation?.config || {}}
                            onSave={(values) => {
                                updateConfig(settingsPlugin.manifest.id, values as Record<string, string | number | boolean>);
                                message.success(`${settingsPlugin.manifest.name}配置已保存`);
                            }}
                        />
                    ) : (
                        <div className="plugin-settings-empty">
                            {`贡献能力：${
                                contributionKindsFor(settingsPlugin.manifest)
                                    .map((kind) => categoryLabels[kind] || kind)
                                    .join("、") || "未声明"
                            }。当前接入位置和权限会根据插件清单自动生效。`}
                        </div>
                    )}

                    <div className="plugin-permissions">
                        <div>
                            <span>接入位置</span>
                            {(settingsPlugin.manifest.surfaces || []).map((surface) => surfaceLabels[surface] ?? surface).join("、") || "由贡献点决定"}
                        </div>
                        <div>
                            <span>插件能力</span>
                            {settingsPlugin.manifest.permissions.map((permission) => permissionLabels[permission] ?? permission).join("、")}
                        </div>
                    </div>
                </div>
            ) : null}
        </AppModal>
        <PluginDetailsModal plugin={detailsPlugin} actions={detailsPlugin ? pluginActions(detailsPlugin) : null} management={detailsPluginId ? backendPluginById.get(detailsPluginId)?.management : undefined} restoreFocus={detailsRestoreFocus} onClose={() => setDetailsPluginId(null)} />
        <PluginDevelopmentGuideModal open={guideModalOpen} onClose={() => setGuideModalOpen(false)} />
        <PluginInstallConfirmModal
            open={installModalOpen}
            initialRequest={installPendingRequest}
            loading={installing}
            onCancel={() => {
                setInstallModalOpen(false);
                setInstallPendingRequest(null);
            }}
            onConfirm={req => req.isUpdate ? handleUpdateConfirm(req) : handleInstallConfirm(req)}
        />
    </>;
    const allowToggle = (plugin: RegisteredPlugin) =>
        localRuntime || user?.role === "admin" || (!backendPluginById.has(plugin.manifest.id) && plugin.source === "bundled")
        || Boolean(pluginStates[plugin.manifest.id]?.canToggle);

    const requestInstall = (request: PluginInstallConfirmRequest | null) => {
        setInstallPendingRequest(request);
        setInstallModalOpen(true);
    };
    const readFailure = listError && <Callout tone="warning" title="插件列表加载失败"
        action={<Button loading={backendPluginsLoading} onClick={() => void reloadBackendPlugins()}>重试</Button>} />;
    return (
        <>
            <ExtensionActions
                noun="插件"
                guide={() => setGuideModalOpen(true)}
                primary={localRuntime ? () => requestInstall(null) : undefined}
                showTooltips={!guideModalOpen && !installModalOpen}
            />
            {readFailure}
            {!detailsPlugin && actionWarning}
            {discover ? market ? <PluginShelf plugins={registeredPlugins} onInstall={requestInstall} /> : listError ? null : (
                <div className="sk-blank" role="status">
                    {backendPluginsLoading ? "正在加载插件市场…" : <>
                        插件市场暂不可用，请检查是否已启用。
                        <button type="button" onClick={() => setParams({ tab: "installed-plugins" })}>管理插件</button>
                    </>}
                </div>
            ) : (
                <div ref={scrollContainerRef} className="sk-scroll plugins-page">
                    <section className="sk-section sk-directory">
                        <div className="sk-tools">
                            <SkillLibraryNav view="installed-plugins" change={tab => setParams({ tab })} />
                            {!activeCustomSection && <DirectorySearch query={search} search={setSearch} label="搜索插件" />}
                        </div>
                        {customSections.length > 0 && (
                            <div className="sk-skill-views">
                                <nav aria-label="插件扩展">
                                    <button type="button" aria-pressed={!activeCustomSection} onClick={() => selectSection("")}>已安装</button>
                                    {customSections.map(({ key, entry }) => (
                                        <button key={key} type="button" aria-pressed={entry === activeCustomSection} onClick={() => selectSection(key)}>{entry.payload.label}</button>
                                    ))}
                                </nav>
                            </div>
                        )}
                        {activeCustomSection ? (
                            <section className="plugin-section">
                                <activeCustomSection.payload.component
                                    pluginId={activeCustomSection.pluginId}
                                    DetailsModal={AppModal}
                                    Markdown={PluginMarkdown}
                                    RegistrySelect={Select}
                                    Card={PluginCard}
                                    Button={Button}
                                    installedPlugins={registeredPlugins}
                                    pluginStates={pluginStates}
                                    reloadPlugins={reloadBackendPlugins}
                                    requestInstallPlugin={requestInstall}
                                />
                            </section>
                        ) : filteredPlugins.length ? (
                            pluginSections.map(section => (
                                <section key={section.key} id={`plugin-section-${section.key}`} className="sk-card-group" aria-label={section.label}>
                                    <h2>{section.label}</h2>
                                    <ExtensionGrid>
                                        {section.plugins.map(plugin => {
                                            const { id, name } = plugin.manifest;
                                            const installation = installations.find(item => item.manifest.id === id);
                                            const enabled = isPluginEnabled(plugin, installation);
                                            const state = pluginStates[id];
                                            const path = openPath(plugin, enabled);
                                            const error = installation?.lastError || backendPluginById.get(id)?.error;
                                            const rawBlockedReason = state?.blockedReason?.trim() || "";
                                            const localBlockedReason = rawBlockedReason.includes("管理员")
                                                ? (rawBlockedReason.includes("系统插件") ? "随应用内置" : "已停用")
                                                : rawBlockedReason;
                                            const status = !localRuntime && !state?.platformAvailable && rawBlockedReason ? rawBlockedReason : enabled ? "已启用" : "已停用";
                                            const switchBlockedTitle = !allowToggle(plugin)
                                                ? (localRuntime ? (localBlockedReason || "随应用内置") : rawBlockedReason)
                                                : undefined;
                                            const hasUpdate = updateCheck?.updates.some(item => item.id === id);
                                            const retiredNotice = retiredPluginNotice(id);
                                            const description = plugin.manifest.description?.trim();
                                            return (
                                                <ExtensionTile
                                                    key={id}
                                                    artwork={<PluginArt id={id} />}
                                                    name={name}
                                                    subtitle={<span title={status}>{PLUGIN_ORIGIN_LABELS[pluginOrigin(plugin)]} · {retiredNotice ? retiredNotice.label : status}{!retiredNotice && hasUpdate && " · 可更新"}</span>}
                                                    openLabel={`查看${name}详情`}
                                                    onOpen={event => {
                                                        setActionError("");
                                                        setDetailsRestoreFocus(event.detail === 0);
                                                        setDetailsPluginId(id);
                                                        if (event.detail !== 0) event.currentTarget.blur();
                                                    }}
                                                    actions={<>
                                                        <Switch size="sm" loading={toggling.includes(id)} disabled={!allowToggle(plugin)} checked={enabled}
                                                            aria-label={`${name}，当前${enabled ? "已启用，点击停用" : "已停用，点击启用"}`}
                                                            title={switchBlockedTitle}
                                                            onChange={checked => void togglePlugin(plugin, checked)} />
                                                        <Dropdown disabled={toggling.includes(id)} trigger={["click"]} placement="bottomRight" menu={{ items: [
                                                            path ? { key: "open", label: "打开", onClick: () => navigate(path) } : null,
                                                            canConfigurePlugin(plugin) ? { key: "settings", label: "设置", onClick: () => setSettingsPluginId(id) } : null,
                                                            { key: "details", label: "插件详情", onClick: () => { setActionError(""); setDetailsRestoreFocus(true); setDetailsPluginId(id); } },
                                                            canUninstall(backendPluginById.get(id)) ? {
                                                                key: "remove", label: "卸载插件", danger: true,
                                                                onClick: () => modal.confirm({
                                                                    title: `卸载「${name}」？`, okText: "卸载", cancelText: "取消",
                                                                    okButtonProps: { danger: true }, onOk: () => handleUninstallPlugin(plugin),
                                                                }),
                                                            } : null,
                                                        ] }}>
                                                            <button type="button" aria-label={`管理${name}`}><MoreHorizontal size={16} /></button>
                                                        </Dropdown>
                                                    </>}
                                                >
                                                    {description && <p className="sk-desc" title={description}>{description}</p>}
                                                    {error && <span className="plugin-error" role="alert">{error}</span>}
                                                    {retiredNotice && <span className="plugin-note" role="note">{retiredNotice.guidance}</span>}
                                                </ExtensionTile>
                                            );
                                        })}
                                    </ExtensionGrid>
                                </section>
                            ))
                        ) : listError ? null : backendPluginsLoading ? <CatalogLoading /> : (
                            <CatalogEmpty title={visibleRegisteredPlugins.length ? "没有匹配的插件" : "暂无已安装插件"}>
                                {visibleRegisteredPlugins.length ? <button type="button" onClick={() => setSearch("")}>清空搜索</button>
                                    : market && <button type="button" onClick={() => setParams({ tab: "plugins" })}>发现插件</button>}
                            </CatalogEmpty>
                        )}
                    </section>
                </div>
            )}
            {dialogs}
        </>
    );
}

function toRegisteredPlugin(plugin: BackendPlugin): RegisteredPlugin {
    return { manifest: plugin.manifest, source: plugin.source };
}

function contributionKindsFor(manifest: PluginManifest | PluginManifestV2): string[] {
    const contributions = manifest.contributes;
    const kinds: string[] = [];
    if (contributions.providers?.length) kinds.push("provider");
    if (contributions.workflows?.length) kinds.push("workflow");
    if (contributions.canvasNodes?.length) kinds.push("canvas-node");
    return kinds;
}

function isBuiltInInterface(plugin?: BackendPlugin) {
    return Boolean(plugin?.management.builtInInterface) && plugin?.status === "enabled";
}
