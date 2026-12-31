import { Popconfirm } from "@/components/ui/base/popconfirm";
import { Form } from "@/components/ui/base/form";
import { Select } from "@/components/ui/base/select";
import { Bug, ChevronDown, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { ModelEditorModal } from "@/components/model-editor-modal";
import { ChannelHeadersEditor, validateChannelHeaders } from "@/components/channel-headers-editor";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { PageHeader } from "@/components/layout/workspace-page";
import { applyFetchedChannelModelCatalog } from "@/lib/channel-model-catalog";
import { cleanChannelBaseUrl, isRawChannelBaseUrl, normalizeChannelBaseUrl } from "@/lib/channel-url";
import { ensureModelProfilesWithUiDefaults } from "@/lib/model-protocols";
import { fetchChannelModels } from "@/services/api/image";
import { MANAGED_BEEFTV_CREDENTIAL_REF, channelHasGenerationCredential, channelHasManagedBeefTVCredential, createModelChannel, defaultBaseUrlForApiFormat, isBuiltinBeefTVChannel, normalizeConfigSnapshot, useConfigStore, type ModelChannel } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { ChannelModelSettings } from "./channel-model-settings";
import { ModelServiceEditor } from "./model-service-editor";
import { ChannelRequestAddressLines } from "./channel-request-addresses";
import { currentModelConnectionReceipt, useModelConnectionTests } from "@/stores/use-model-connection-tests";
import { ModelLogo } from "@/components/model-logo";
import beefTVAppIcon from "../../../../assets/app-icon.png";
import { getBuiltinPresetsVersion, getPartnerIndicatorVersion, livePartnerSyncIssues, subscribeBuiltinPresets, subscribePartnerIndicator, unnoticedLivePartners } from "@/lib/builtin-service-presets";
import { MODEL_SERVICE_PRESETS, isTopazUpscaleChannel, channelAllowsEmptyAPIKey, mergeSavedServiceChannel, pluginServices, servicePresetFor } from "@/lib/model-service-presets";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { localWorkspaceConfig } from "@/lib/user-session";
import { getLocalModelConfig } from "@/services/api/workspace";
import { acceptExternalModelConfig, commitModelConfig, flushModelConfig, getModelConfigPersistenceState, subscribeModelConfigPersistence, withoutModelConfigAutosave, type ModelConfigPersistenceState } from "@/services/model-config-repository";
import { createChannelCatalogRequests } from "@/services/channel-catalog-requests";
import { getTransportFailureKind } from "@/services/api/request";
import { fetchPluginProviderCatalog } from "@/services/api/plugin-catalog";
import { beefTVConnectionLabel, canManageCustomChannels, isBizEdition, type BeefTVConnectionSummary } from "@/services/api/beeftv-connection";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { BeefTVConnectionActions } from "@/components/beeftv-connection-actions";
export { BeefTVConnectionActions } from "@/components/beeftv-connection-actions";
import { canAdoptManagedMediaReview, mergeManagedBeefTVCatalog, withChannels } from "@/lib/managed-beeftv-catalog";
export { canAdoptManagedMediaReview, mergeManagedBeefTVCatalog, shouldRefreshBeefTVCatalog, withChannels } from "@/lib/managed-beeftv-catalog";

import "./channel-settings-editor.css";
import { Callout } from "@/components/ui/product/callout";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";
import { Input, PasswordInput } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";
import { l as pickLocale, useI18n } from "@/i18n";

type UserChannelConnection = "openai" | "gemini";
type ChannelSettingsPaneProps = {
    onOpenDiagnostics?: () => void;
    onOpenModels?: () => void;
    embedded?: boolean;
    headerActionsTarget?: HTMLElement | null;
};

export function ChannelSettingsPane({ onOpenDiagnostics, onOpenModels, embedded = false, headerActionsTarget }: ChannelSettingsPaneProps) {
    const { l } = useI18n();
    const { message } = useFeedback();
    const config = useConfigStore((state) => state.config);
    const replaceConfig = useConfigStore((state) => state.replaceConfig);
    const localMode = workspaceCapabilities().local;
    const persistence = useSyncExternalStore(subscribeModelConfigPersistence, getModelConfigPersistenceState, getModelConfigPersistenceState);
    const [loadingChannelIds, setLoadingChannelIds] = useState<string[]>([]);
    const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
    const [newChannelId, setNewChannelId] = useState<string | null>(null);
    const [serviceEditor, setServiceEditor] = useState<ModelChannel | null | undefined>(undefined);
    const [pluginServiceIds, setPluginServiceIds] = useState<ReadonlySet<string>>(() => new Set());
    const { connection: beefConnection, busy: beefBusy, syncing, catalogSyncFailed, connect, cancel, disconnect, retryCatalog, openAccount, noteCatalogConfigRevision } = useBeefTVConnection();
    const customChannelsEnabled = useUserStore((state) => state.features.customChannelsEnabled);
    const allowCustomChannels = canManageCustomChannels(customChannelsEnabled, beefConnection);
    const bizMode = isBizEdition(beefConnection);
    const requests = useRef(createChannelCatalogRequests());
    const deleting = useRef(new Set<string>());
    const [deleteFailures, setDeleteFailures] = useState<Record<string, string>>({});
    useEffect(() => () => requests.current.cancelAll(), []);
    const cancelCatalog = (id: string) => {
        requests.current.cancel(id);
        setLoadingChannelIds((items) => items.filter((item) => item !== id));
    };

    const userChannels = config.channels.filter((channel) => {
        if (channel.scope === "system") return false;
        if (!allowCustomChannels) {
            return isBuiltinBeefTVChannel(channel) || channel.credentialRef === MANAGED_BEEFTV_CREDENTIAL_REF;
        }
        return true;
    });
    useSyncExternalStore(subscribePartnerIndicator, getPartnerIndicatorVersion, getPartnerIndicatorVersion);
    useSyncExternalStore(subscribeBuiltinPresets, getBuiltinPresetsVersion, getBuiltinPresetsVersion);
    const newPartners = allowCustomChannels ? unnoticedLivePartners(userChannels) : [];
    const newPartnerTitle = newPartners.length > 0 ? `合作伙伴新增：${newPartners.map((item) => item.name).join("、")}` : undefined;
    const partnerSyncIssues = livePartnerSyncIssues();
    const partnerSyncWarning = allowCustomChannels && partnerSyncIssues.length > 0
        ? partnerSyncIssues.map((item) => `${item.name}：${item.error}`).join("；")
        : "";
    useEffect(() => {
        if (!allowCustomChannels) {
            setPluginServiceIds(new Set());
            return;
        }
        let cancelled = false;
        void fetchPluginProviderCatalog("user.custom-channel")
            .then((items) => { if (!cancelled) setPluginServiceIds(new Set(pluginServices(items).map((item) => item.value))); })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [allowCustomChannels]);

    const updateChannels = (channels: ModelChannel[], baseConfig = config) => {
        replaceConfig(withChannels(baseConfig, channels));
    };

    const updateChannel = (id: string, patch: Partial<ModelChannel>) => {
        cancelCatalog(id);
        const latestConfig = useConfigStore.getState().config;
        updateChannels(
            latestConfig.channels.map((channel) => {
                if (channel.id !== id) return channel;
                const models = patch.models ? uniqueModels(patch.models) : channel.models;
                const modelProfiles = patch.modelProfiles !== undefined
                    ? patch.modelProfiles
                    : patch.models && channel.scope !== "system"
                        ? ensureModelProfilesWithUiDefaults(models, channel.modelProfiles, [], channel.apiFormat)
                        : patch.models
                            ? channel.modelProfiles?.filter((item) => models.includes(item.model))
                            : channel.modelProfiles;
                return {
                    ...channel,
                    ...patch,
                    models,
                    modelProfiles,
                };
            }),
            latestConfig,
        );
    };

    const updateChannelConnection = (channel: ModelChannel, connection: UserChannelConnection) => {
        const apiFormat = connection;
        const defaultBaseUrl = defaultBaseUrlForApiFormat(apiFormat);
        const baseUrl = isKnownDefaultBaseUrl(channel.baseUrl) ? defaultBaseUrl : channel.baseUrl;
        // 渠道只负责连接类型；具体模型能力和请求协议由下方共享能力卡片维护。
        updateChannel(channel.id, { apiFormat, interfaceType: undefined, baseUrl });
    };

    // The editor unmounts on close, before the dialog's afterClose can restore focus.
    const serviceTrigger = useRef<HTMLElement | null>(null);
    const openServiceEditor = (trigger: HTMLElement, channel: ModelChannel | null) => {
        if (!allowCustomChannels) return;
        serviceTrigger.current = trigger;
        setServiceEditor(channel);
    };
    useEffect(() => {
        if (!allowCustomChannels && serviceEditor !== undefined) {
            setServiceEditor(undefined);
        }
    }, [allowCustomChannels, serviceEditor]);
    useLayoutEffect(() => {
        if (serviceEditor !== undefined) return;
        const trigger = serviceTrigger.current;
        serviceTrigger.current = null;
        if (trigger?.isConnected && document.activeElement === document.body) {
            trigger.focus({ preventScroll: true });
        }
    }, [serviceEditor]);

    const saveService = async (channel: ModelChannel) => {
        if (!allowCustomChannels) return;
        cancelCatalog(channel.id);
        const latest = useConfigStore.getState().config;
        const { channels, baseConfig } = mergeSavedServiceChannel(latest, channel);
        updateChannels(channels, baseConfig);
        await flushModelConfig();
        const saved = getModelConfigPersistenceState();
        if (saved.status === "error" || saved.dirty) throw new Error(saved.error || "模型服务尚未保存，请重试");
        message.success("模型服务已保存，可在创作页选择模型");
    };

    const closeChannelEditor = () => {
        setEditingChannelId(null);
        setNewChannelId(null);
    };

    const deleteChannel = async (id: string) => {
        if (!allowCustomChannels || deleting.current.has(id)) return;
        const latest = useConfigStore.getState().config;
        const channel = latest.channels.find((item) => item.id === id);
        if (channel && (channel.scope === "system" || isBuiltinBeefTVChannel(channel) || channel.credentialRef === MANAGED_BEEFTV_CREDENTIAL_REF)) {
            message.warning("系统渠道由管理员维护");
            return;
        }
        deleting.current.add(id);
        cancelCatalog(id);
        const next = withChannels(latest, latest.channels.filter((item) => item.id !== id));
        replaceConfig(next);
        try {
            await commitModelConfig(next);
            await flushModelConfig();
            const saved = getModelConfigPersistenceState();
            if (saved.status === "error" || saved.dirty) throw new Error(saved.error || "删除尚未保存");
            setDeleteFailures((items) => { const next = { ...items }; delete next[id]; return next; });
            message.success("渠道已删除并保存");
        } catch (error) {
            const detail = error instanceof Error ? error.message : "保存失败";
            setDeleteFailures((items) => ({ ...items, [id]: `${channel?.name || "渠道"}删除尚未保存：${detail}。请重试，重新加载可能恢复原渠道。` }));
        } finally {
            deleting.current.delete(id);
        }
    };

    const setChannelLoading = (id: string, loading: boolean) => {
        setLoadingChannelIds((items) => (loading ? Array.from(new Set([...items, id])) : items.filter((item) => item !== id)));
    };

    const refreshChannelModels = async (channel: ModelChannel) => {
        if (isTopazUpscaleChannel(channel)) return;
        const connectionError = channelConnectionError(channel, isBuiltinBeefTVChannel(channel) ? beefConnection : null);
        if (connectionError) {
            message.error(`${channel.name || "当前渠道"}：${connectionError}`);
            return;
        }
        setChannelLoading(channel.id, true);
        const beforeMediaReview = useConfigStore.getState().config.mediaReviewModel;
        const hadUnsavedLocalEdit = getModelConfigPersistenceState().dirty;
        const request = requests.current.start(channel.id);
        try {
            const result = await fetchChannelModels(channel, true, request.signal);
            if (!requests.current.current(channel.id, request)) return;
            if (!result.models.length) {
                message.warning(`${channel.name || "当前渠道"}未返回模型，已保留现有手工模型`);
                return;
            }
            const latestConfig = useConfigStore.getState().config;
            const latestChannel = latestConfig.channels.find((item) => item.id === channel.id);
            if (!latestChannel) return;
            if (channelConnectionSignature(latestChannel) !== channelConnectionSignature(channel)) {
                message.warning(`${latestChannel.name || "当前渠道"}的连接配置已改变，已忽略旧的拉取结果`);
                return;
            }
            if (localMode && isBuiltinBeefTVChannel(latestChannel)) {
                const server = await getLocalModelConfig();
                if (!requests.current.current(channel.id, request)) return;
                const current = useConfigStore.getState().config;
                const persistence = getModelConfigPersistenceState();
                const nextConfig = localWorkspaceConfig(normalizeConfigSnapshot({
                    config: mergeManagedBeefTVCatalog(
                        current,
                        server.config,
                        false,
                        canAdoptManagedMediaReview({
                            beforeMediaReview,
                            currentMediaReview: current.mediaReviewModel,
                            hadUnsavedLocalEdit,
                            isDirty: persistence.dirty,
                            serverRevision: server.revision,
                            localRevision: persistence.revision,
                        }),
                    ),
                }).config);
                withoutModelConfigAutosave(() => {
                    replaceConfig(nextConfig);
                });
                acceptExternalModelConfig(nextConfig, server.revision);
                noteCatalogConfigRevision(server.revision);
            } else {
                updateChannels(
                    latestConfig.channels.map((item) => (item.id === channel.id ? applyFetchedChannelModelCatalog(item, result) : item)),
                    latestConfig,
                );
                await flushModelConfig();
            }
            message.success(`${latestChannel.name || "当前渠道"}模型列表已更新`);
        } catch (error) {
            if (requests.current.current(channel.id, request)) message.error(channelModelFetchErrorMessage(error));
        } finally {
            if (requests.current.current(channel.id, request)) setChannelLoading(channel.id, false);
            requests.current.finish(channel.id, request);
        }
    };

    const refreshAllModels = async () => {
        const catalogChannels = userChannels.filter(channel => !isTopazUpscaleChannel(channel));
        const runnable = catalogChannels.filter((channel) => !channelConnectionError(channel, isBuiltinBeefTVChannel(channel) ? beefConnection : null));
        const skipped = catalogChannels.filter((channel) => channelConnectionError(channel, isBuiltinBeefTVChannel(channel) ? beefConnection : null));
        if (!runnable.length) {
            const detail = skipped.map((channel) => `${channel.name || "未命名渠道"}：${channelConnectionError(channel, isBuiltinBeefTVChannel(channel) ? beefConnection : null)}`).join("；");
            message.error(detail || "没有可拉取的个人模型渠道，请先填写有效 Base URL 和 API Key");
            return;
        }
        setChannelLoading("all", true);
        const beforeMediaReview = useConfigStore.getState().config.mediaReviewModel;
        const hadUnsavedLocalEdit = getModelConfigPersistenceState().dirty;
        const batch = new Map<string, AbortController>();
        try {
            const results = await Promise.all(
                runnable.map(async (channel) => {
                    const request = requests.current.start(channel.id);
                    batch.set(channel.id, request);
                    try {
                        const result = await fetchChannelModels(channel, true, request.signal);
                        if (!requests.current.current(channel.id, request)) return { channel, result: { models: [], catalog: [] }, error: "", cancelled: true };
                        return { channel, result, error: "" };
                    } catch (error) {
                        if (!requests.current.current(channel.id, request)) return { channel, result: { models: [], catalog: [] }, error: "", cancelled: true };
                        return { channel, result: { models: [], catalog: [] }, error: channelModelFetchErrorMessage(error) };
                    }
                }),
            );
            const latestConfig = useConfigStore.getState().config;
            const successful = results.filter((item) => {
                const latestChannel = latestConfig.channels.find((channel) => channel.id === item.channel.id);
                return Boolean(item.result.models.length && latestChannel && requests.current.current(item.channel.id, batch.get(item.channel.id)!) && channelConnectionSignature(latestChannel) === channelConnectionSignature(item.channel));
            });
            const stale = results.filter((item) => {
                const latestChannel = latestConfig.channels.find((channel) => channel.id === item.channel.id);
                return Boolean(item.result.models.length && (!latestChannel || channelConnectionSignature(latestChannel) !== channelConnectionSignature(item.channel)));
            });
            const failed = results.filter((item) => !item.cancelled && !item.result.models.length);
            if (successful.length) {
                const resultMap = new Map(successful.map((item) => [item.channel.id, item.result] as const));
                const refreshedManagedBeefTV = localMode && successful.some((item) => isBuiltinBeefTVChannel(item.channel));
                const server = refreshedManagedBeefTV ? await getLocalModelConfig() : null;
                const current = useConfigStore.getState().config;
                const persistence = getModelConfigPersistenceState();
                const nextChannels = current.channels.map((channel) => {
                    if (refreshedManagedBeefTV && isBuiltinBeefTVChannel(channel)) return channel;
                    const fetched = resultMap.get(channel.id);
                    return fetched ? applyFetchedChannelModelCatalog(channel, fetched) : channel;
                });
                const updated = withChannels(current, nextChannels);
                if (server) {
                    const nextConfig = localWorkspaceConfig(normalizeConfigSnapshot({
                        config: mergeManagedBeefTVCatalog(
                            updated,
                            server.config,
                            false,
                            canAdoptManagedMediaReview({
                                beforeMediaReview,
                                currentMediaReview: updated.mediaReviewModel,
                                hadUnsavedLocalEdit,
                                isDirty: persistence.dirty,
                                serverRevision: server.revision,
                                localRevision: persistence.revision,
                            }),
                        ),
                    }).config);
                    const onlyManagedRefreshed = successful.every((item) => isBuiltinBeefTVChannel(item.channel));
                    if (onlyManagedRefreshed) {
                        withoutModelConfigAutosave(() => {
                            replaceConfig(nextConfig);
                        });
                        acceptExternalModelConfig(nextConfig, server.revision);
                    } else {
                        acceptExternalModelConfig(nextConfig, server.revision);
                        replaceConfig(nextConfig);
                        await flushModelConfig();
                    }
                    noteCatalogConfigRevision(server.revision);
                } else {
                    replaceConfig(updated);
                    await flushModelConfig();
                }
                message.success(`已更新 ${successful.length} 个渠道的模型`);
            }
            const warnings = [
                ...failed.map((item) => `${item.channel.name || "未命名渠道"}：${item.error || "未返回模型"}`),
                ...stale.map((item) => `${item.channel.name || "未命名渠道"}：连接配置已改变，已忽略旧结果`),
                ...skipped.map((channel) => `${channel.name || "未命名渠道"}：${channelConnectionError(channel, isBuiltinBeefTVChannel(channel) ? beefConnection : null)}`),
            ];
            if (warnings.length) message.warning(`${warnings.join("；")}。未更新的渠道已保留原有模型列表`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "批量读取模型失败，原有模型列表未改动");
        } finally {
            for (const [id, request] of batch) requests.current.finish(id, request);
            setChannelLoading("all", false);
        }
    };

    const actions = (
        <div className="settings-pane-header-actions flex w-full flex-wrap gap-2 sm:w-auto sm:shrink-0">
            {!embedded && onOpenDiagnostics ? <Button className="h-10 flex-1 sm:h-8 sm:flex-none" icon={<Bug className="size-4" />} onClick={onOpenDiagnostics}>{l("问题诊断", "Diagnostics")}</Button> : null}
            <Button aria-label={l("拉取全部渠道模型", "Fetch All Models")} title={l("拉取全部渠道模型", "Fetch All Models")} className="h-10 flex-1 sm:h-8 sm:flex-none" icon={<RefreshCw className="size-4" />} loading={loadingChannelIds.includes("all")} disabled={loadingChannelIds.some((id) => id !== "all") || !userChannels.some(channel => !isTopazUpscaleChannel(channel))} onClick={() => void refreshAllModels()}>
                <span className="settings-action-label">{l("拉取全部渠道模型", "Fetch All Models")}</span>
            </Button>
            {allowCustomChannels ? (
                <Button variant="primary" className="relative h-10 flex-1 sm:h-8 sm:flex-none" icon={<Plus className="size-4" />} aria-label={l("添加模型服务", "Add Provider")} title={newPartnerTitle ? `${l("添加模型服务", "Add Provider")} · ${newPartnerTitle}` : l("添加模型服务", "Add Provider")} onClick={event => openServiceEditor(event.currentTarget, null)}>
                    <span className="settings-action-label">{l("添加模型服务", "Add Provider")}</span>
                    {newPartners.length > 0 ? <span className="settings-partner-new-dot" aria-hidden="true" /> : null}
                </Button>
            ) : null}
        </div>
    );

    return (
        <Form layout="vertical" requiredMark={false}>
            {allowCustomChannels ? Object.entries(deleteFailures).map(([id, detail]) => <Callout key={id} tone="error" title={detail} action={<Button onClick={() => void deleteChannel(id)}>{l("重试删除", "Retry Delete")}</Button>} />) : null}
            {embedded ? (
                <>
                    {headerActionsTarget ? createPortal(actions, headerActionsTarget) : actions}
                    {(syncing || catalogSyncFailed) && (
                        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--user-ink-muted)]">
                            <span role="status">{syncing ? l("正在同步模型…", "Syncing models…") : l("模型同步失败", "Model sync failed")}</span>
                            {catalogSyncFailed && <Button size="sm" variant="link" loading={beefBusy} onClick={() => void retryCatalog()}>{l("重试同步", "Retry Sync")}</Button>}
                        </div>
                    )}
                </>
            ) : <PageHeader title={localMode ? l("本地模型渠道", "Local Model Providers") : l("个人渠道", "Custom Providers")} actions={actions} />}
            {partnerSyncWarning ? <Callout className="mb-3" tone="warning" title={partnerSyncWarning} /> : null}
            {userChannels.length ? (
                <div className="settings-channel-list space-y-2">
                    {userChannels.map((channel) => {
                        const editing = editingChannelId === channel.id;
                        const builtinBeefTV = isBuiltinBeefTVChannel(channel);
                        const topazUpscale = isTopazUpscaleChannel(channel);
                        const pluginChannel = Boolean(channel.interfaceType && pluginServiceIds.has(channel.interfaceType));
                        return (
                            <section key={channel.id} aria-labelledby={`channel-${channel.id}-title`} className="settings-channel p-2.5 sm:p-3">
                                <div className={builtinBeefTV ? "official-channel-row" : "mb-2.5 flex flex-wrap items-start justify-between gap-2.5"}>
                                    {builtinBeefTV && <img src={beefTVAppIcon} alt="" className="official-channel-logo" draggable={false} />}
                                    <div className={builtinBeefTV ? "official-channel-info" : "min-w-0 flex-1 basis-52"}>
                                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                                            <h3 id={`channel-${channel.id}-title`} className="flex items-center gap-2 text-sm font-semibold">
                                                {!builtinBeefTV && <ModelLogo icon={MODEL_SERVICE_PRESETS.find((preset) => preset.id === servicePresetFor(channel))?.icon} size={20} />}
                                                {builtinBeefTV ? "BeefTV" : channel.name || l("未命名渠道", "Untitled provider")}
                                            </h3>
                                            {builtinBeefTV && <span className="text-xs text-muted-foreground">{l(`官方渠道 · ${channel.models.length} 个模型`, `Official · ${channel.models.length} models`)}</span>}
                                        </div>
                                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                            {!builtinBeefTV && <span>{pluginChannel ? l("插件提供", "Plugin") : channelProtocolLabel(channel)} · {l(`已保存 ${channel.models.length} 个模型`, `${channel.models.length} saved models`)}</span>}
                                            <ChannelStatus channel={channel} persistence={persistence} connection={builtinBeefTV ? beefConnection : null} />
                                        </div>
                                        {topazUpscale ? <p className="mt-1 text-xs text-muted-foreground">{l("从图片或视频节点上方的「AI超分」使用", "Use from \"AI Upscale\" above image or video nodes")}</p> : null}
                                        {!builtinBeefTV && !topazUpscale && !pluginChannel && <ChannelRequestAddressLines channel={channel} />}
                                    </div>
                                    <div className={builtinBeefTV ? "official-channel-actions" : "flex w-full flex-wrap justify-end gap-2 sm:w-auto sm:shrink-0"}>
                                        {builtinBeefTV && !embedded && catalogSyncFailed ? <Button loading={beefBusy} onClick={() => void retryCatalog()}>{l("重试更新模型列表", "Retry Model Sync")}</Button> : null}
                                        {!builtinBeefTV && !topazUpscale ? (
                                        <Button
                                            className="h-10 sm:h-8"
                                            size="sm"
                                            icon={<RefreshCw className="size-3.5" />}
                                            loading={loadingChannelIds.includes(channel.id)}
                                            disabled={loadingChannelIds.includes("all")}
                                            onClick={() => void refreshChannelModels(channel)}
                                        >
                                            {l("拉取模型", "Fetch Models")}
                                        </Button>
                                        ) : null}
                                        {allowCustomChannels ? (
                                            <Button
                                                size="sm"
                                                icon={<Pencil className="size-3.5" />}
                                                onClick={(event) => {
                                                    cancelCatalog(channel.id);
                                                    if (!builtinBeefTV) { openServiceEditor(event.currentTarget, channel); return; }
                                                    setNewChannelId(null);
                                                    setEditingChannelId(channel.id);
                                                }}
                                            >
                                                {l("编辑", "Edit")}
                                            </Button>
                                        ) : null}
                                        {builtinBeefTV && !bizMode ? (
                                            <BeefTVConnectionActions
                                                connection={beefConnection}
                                                busy={beefBusy}
                                                onConnect={() => void connect()}
                                                onCancel={() => void cancel()}
                                                onRetry={() => void connect()}
                                                onDisconnect={() => void disconnect()}
                                                onWallet={() => void openAccount()}
                                                onRefresh={() => void refreshChannelModels(channel)}
                                                refreshing={loadingChannelIds.includes(channel.id)}
                                                refreshDisabled={loadingChannelIds.includes("all")}
                                            />
                                        ) : null}
                                        {!builtinBeefTV && allowCustomChannels ? (
                                            <Popconfirm classNames={{ root: "model-channel-delete-confirm" }} title="删除个人模型渠道？" description="该渠道关联的模型选择会同时移除。" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => deleteChannel(channel.id)}>
                                                    <Button
                                                        title="删除渠道"
                                                        className="size-10 p-0 sm:size-8"
                                                        aria-label={`删除渠道 ${channel.name || "未命名渠道"}`}
                                                        size="sm"
                                                        variant="text"
                                                        danger
                                                        icon={<Trash2 className="size-3.5" />}
                                                    />
                                            </Popconfirm>
                                        ) : null}
                                    </div>
                                </div>
                                {editing && (
                                    <ModelEditorModal
                                        open
                                        rootClassName="channel-settings-editor"
                                        title={builtinBeefTV ? "编辑官方渠道" : channel.id === newChannelId ? "新增自定义渠道" : "编辑自定义渠道"}
                                        subtitle={channel.name}
                                        onClose={closeChannelEditor}
                                        footer={
                                            <div className="model-editor-footer">
                                                <span className="text-xs text-muted-foreground">{localMode ? "自动保存到本地" : "自动保存到云端"}</span>
                                                <div className="model-editor-footer-actions">
                                                    <Button loading={loadingChannelIds.includes(channel.id)} onClick={() => void refreshChannelModels(channel)}>
                                                        拉取模型
                                                    </Button>
                                                    <Button variant="primary" onClick={closeChannelEditor}>完成</Button>
                                                </div>
                                            </div>
                                        }
                                    >
                                        <div className="model-editor-panel channel-editor-panel">
                                            <details className="channel-editor-disclosure" open={!builtinBeefTV || undefined}>
                                                <summary>
                                                    <span>连接信息</span>
                                                    {builtinBeefTV && <small>应用内置适配</small>}
                                                    <ChevronDown size={14} aria-hidden />
                                                </summary>
                                                <div className="model-editor-connection-fields grid gap-3 sm:grid-cols-2">
                                                    <Form.Item label="渠道名称" htmlFor={`channel-${channel.id}-name`} className="mb-0 sm:col-span-1">
                                                        <Input
                                                            id={`channel-${channel.id}-name`}
                                                            value={channel.name}
                                                            disabled={builtinBeefTV}
                                                            placeholder="例如：我的 NewAPI"
                                                            onChange={(event) => updateChannel(channel.id, { name: event.target.value })}
                                                            onBlur={(event) => updateChannel(channel.id, { name: event.target.value.trim() || "未命名渠道" })}
                                                        />
                                                    </Form.Item>
                                                    <Form.Item label="目录连接类型" className="mb-0 sm:col-span-1" extra={builtinBeefTV ? undefined : "仅影响模型目录拉取。"}>
                                                        <SegmentedControl<UserChannelConnection>
                                                            block
                                                            disabled={builtinBeefTV}
                                                            value={channelConnectionMode(channel)}
                                                            options={[
                                                                { label: "OpenAI", value: "openai" },
                                                                { label: "Gemini", value: "gemini" },
                                                            ]}
                                                            onChange={(value) => updateChannelConnection(channel, value)}
                                                        />
                                                    </Form.Item>
                                                    <Form.Item label="Base URL" htmlFor={`channel-${channel.id}-base-url`} className="mb-0 sm:col-span-1">
                                                        <Input
                                                            id={`channel-${channel.id}-base-url`}
                                                            inputMode="url"
                                                            value={channel.baseUrl}
                                                            disabled={builtinBeefTV}
                                                            placeholder={localMode ? "填写本地服务 Base URL" : "填写云端渠道 Base URL"}
                                                            onChange={(event) => updateChannel(channel.id, { baseUrl: event.target.value })}
                                                            onBlur={(event) => updateChannel(channel.id, { baseUrl: normalizeChannelBaseUrl(event.target.value) })}
                                                        />
                                                    </Form.Item>
                                                    {builtinBeefTV ? (
                                                        <Form.Item label="账号连接" className="mb-0 sm:col-span-2">
                                                            <p className="m-0 text-sm leading-6 text-foreground/80">{beefTVConnectionLabel(beefConnection)}</p>
                                                            {beefConnection?.balance === "zero" ? <p className="mt-1 text-xs leading-5 text-muted-foreground">余额为 0 时仍可查看模型。生成时会提示余额不足。</p> : null}
                                                        </Form.Item>
                                                    ) : (
                                                        <>
                                                            <Form.Item label="API Key" htmlFor={`channel-${channel.id}-api-key`} className="mb-0 sm:col-span-1">
                                                                <PasswordInput
                                                                    id={`channel-${channel.id}-api-key`}
                                                                    autoComplete="new-password"
                                                                    value={channel.apiKey}
                                                                    placeholder={channel.apiFormat === "gemini" ? "填写 Gemini API Key" : "填写当前渠道 API Key"}
                                                                    onChange={(event) => updateChannel(channel.id, { apiKey: event.target.value })}
                                                                    onBlur={(event) => updateChannel(channel.id, { apiKey: event.target.value.trim() })}
                                                                />
                                                            </Form.Item>
                                                            <Form.Item label="Secret Key（可选）" htmlFor={`channel-${channel.id}-secret-key`} className="mb-0 sm:col-span-1" extra="即梦等 AK/SK 协议需要；其他协议留空。">
                                                                <PasswordInput
                                                                    id={`channel-${channel.id}-secret-key`}
                                                                    autoComplete="new-password"
                                                                    value={channel.secretKey || ""}
                                                                    placeholder="填写 Secret Key"
                                                                    onChange={(event) => updateChannel(channel.id, { secretKey: event.target.value })}
                                                                    onBlur={(event) => updateChannel(channel.id, { secretKey: event.target.value.trim() })}
                                                                />
                                                            </Form.Item>
                                                        </>
                                                    )}
                                                    <div className="sm:col-span-2">
                                                        <ChannelHeadersEditor value={channel.headers} onChange={(headers) => updateChannel(channel.id, { headers })} />
                                                    </div>
                                                </div>
                                            </details>
                                            <details className="channel-editor-disclosure" open={!channel.models.length || undefined}>
                                                <summary>
                                                    <span>管理模型列表</span>
                                                    <small>{channel.models.length} 个模型</small>
                                                    <ChevronDown size={14} aria-hidden />
                                                </summary>
                                                {builtinBeefTV ? (
                                                    <p className="mb-2 text-xs leading-5 text-foreground/58">
                                                        官方模型自动同步，可在「模型与能力」中隐藏。
                                                    </p>
                                                ) : null}
                                                <Form.Item label="模型列表" htmlFor={`channel-${channel.id}-models`} className="mb-0">
                                                    <Select
                                                        id={`channel-${channel.id}-models`}
                                                        mode="tags"
                                                        showSearch
                                                        allowClear
                                                        maxTagCount="responsive"
                                                        tokenSeparators={[",", "\n"]}
                                                        placeholder="输入模型名，或点击拉取模型"
                                                        value={channel.models}
                                                        onChange={(models) => updateChannel(channel.id, { models: uniqueModels(models) })}
                                                    />
                                                </Form.Item>
                                            </details>
                                            <ChannelModelSettings compact channel={channel} onChange={(modelProfiles) => updateChannel(channel.id, { modelProfiles })} />
                                        </div>
                                    </ModelEditorModal>
                                )}
                            </section>
                        );
                    })}
                </div>
            ) : (
                <WorkspaceState
                    icon="settings"
                    compact
                    title={allowCustomChannels ? l("连接你的第一个模型服务", "Connect your first model provider") : l("等待同步官方模型渠道", "Waiting for official model catalog")}
                    action={allowCustomChannels ? (
                        <Button className="relative" icon={<Plus className="size-4" />} title={newPartnerTitle} onClick={event => openServiceEditor(event.currentTarget, null)}>
                            {l("添加模型服务", "Add Provider")}
                            {newPartners.length > 0 ? <span className="settings-partner-new-dot" aria-hidden="true" /> : null}
                        </Button>
                    ) : undefined}
                />
            )}
            {allowCustomChannels && serviceEditor !== undefined && <ModelServiceEditor initial={serviceEditor || undefined} onClose={() => setServiceEditor(undefined)} onSave={saveService} />}
        </Form>
    );
}

export function channelValidationError(channel: ModelChannel, connection?: BeefTVConnectionSummary | null) {
    return channelConnectionError(channel, connection) || validateChannelHeaders(channel.headers) || (!channel.models.length ? "请添加至少一个模型" : "");
}

export function isChannelReady(channel: ModelChannel) {
    return !channelValidationError(channel);
}

export function focusInvalidChannelField(channel: ModelChannel) {
    const baseUrlError = channelConnectionError({ ...channel, apiKey: "valid", secretKey: "valid" });
    const field = baseUrlError ? "base-url" : !channelHasGenerationCredential(channel) && !channelAllowsEmptyAPIKey(channel) ? "api-key" : requiresSecretKey(channel) && !channel.secretKey?.trim() ? "secret-key" : "models";
    requestAnimationFrame(() => {
        const element = document.getElementById(`channel-${channel.id}-${field}`);
        element?.scrollIntoView({ behavior: "smooth", block: "center" });
        element?.focus({ preventScroll: true });
    });
}

function ChannelStatus({ channel, persistence, connection }: { channel: ModelChannel; persistence: ModelConfigPersistenceState; connection?: BeefTVConnectionSummary | null }) {
    const receipts = useModelConnectionTests((state) => state.receipts);
    const tested = channel.models.map((model) => currentModelConnectionReceipt(receipts, channel, model));
    const passed = tested.filter((result) => result?.success).length;
    const failed = tested.filter((result) => result && !result.success).length;
    const error = channelValidationError(channel, connection);
    const label = modelConfigChannelStatusLabel(channel, persistence, connection);
    const testLabel = failed ? `${failed} 个模型测试失败` : passed ? `${passed}/${channel.models.length} 个模型测试通过` : label;
    if (isBuiltinBeefTVChannel(channel) && connection?.state === "connected" && connection.balance !== "zero") {
        return (
            <span className="official-channel-account" title={label}>
                <i aria-hidden="true" />
                <span className="truncate">{label}</span>
            </span>
        );
    }
    return (
        <span className={`settings-channel-status ${error || failed ? "is-warning" : "is-ready"}`}>
            <i aria-hidden="true" />
            {isBuiltinBeefTVChannel(channel) ? label : error || (persistence.status === "saving" || persistence.status === "error" ? label : testLabel)}
        </span>
    );
}

export function modelConfigChannelStatusLabel(channel: ModelChannel, persistence: ModelConfigPersistenceState, connection?: BeefTVConnectionSummary | null) {
    if (isBuiltinBeefTVChannel(channel)) {
        if (connection?.state === "connected") return beefTVConnectionLabel(connection);
        if (connection?.state && connection.state !== "disconnected") return beefTVConnectionLabel(connection);
        if (channelHasManagedBeefTVCredential(channel) && !isBizEdition(connection)) return pickLocale("待确认连接", "Pending confirmation");
        return beefTVConnectionLabel(connection);
    }
    if (!channelHasGenerationCredential(channel) && !channelAllowsEmptyAPIKey(channel)) return pickLocale("待配置", "Not configured");
    if (persistence.status === "saving") return pickLocale("保存中", "Saving");
    if (persistence.status === "error") return pickLocale("保存失败", "Save failed");
    if (persistence.status === "saved") return pickLocale("已保存 · 可直接使用（未测连通）", "Saved · Ready (untested)");
    return pickLocale("可直接使用（未测连通）", "Ready (untested)");
}

export function modelConfigChannelPresentation(channel: ModelChannel) {
    const builtin = isBuiltinBeefTVChannel(channel);
    return {
        builtin,
        deletable: !builtin,
        adapterLabel: builtin ? "应用内置适配" : "",
    };
}

function uniqueModels(models: string[]) {
    return Array.from(new Set(models.map((model) => model.trim()).filter(Boolean)));
}

function channelModelFetchErrorMessage(error: unknown) {
    if (getTransportFailureKind(error) === "timeout") return "读取模型目录超时，请检查地址和网络后重试；也可以手动添加模型 ID";
    const detail = error instanceof Error ? error.message : "读取模型失败";
    if (detail.includes("不允许访问本机") || detail.includes("不允许访问保留地址")) return `${detail}；可信私网服务需由部署管理员配置 CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS`;
    return `${detail}；也可以直接在模型列表中手动输入模型名`;
}

function channelConnectionMode(channel: ModelChannel): UserChannelConnection {
    return channel.apiFormat === "gemini" ? "gemini" : "openai";
}

function channelConnectionError(channel: ModelChannel, connection?: BeefTVConnectionSummary | null) {
    const baseUrl = channel.baseUrl.trim();
    if (!baseUrl) return "请填写 Base URL";
    try {
        const parsed = new URL(isRawChannelBaseUrl(baseUrl) ? cleanChannelBaseUrl(baseUrl) : baseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "Base URL 只支持 HTTP 或 HTTPS";
        if (parsed.hash) return "Base URL 格式不正确";
    } catch {
        return "Base URL 格式不正确";
    }
    if (isBuiltinBeefTVChannel(channel)) {
        if (connection?.state === "connected" || channelHasManagedBeefTVCredential(channel)) return "";
        return "请先连接 BeefTV";
    }
    if (!channelHasGenerationCredential(channel) && !channelAllowsEmptyAPIKey(channel)) return "请填写 API Key / Access Key";
    if (requiresSecretKey(channel) && !channel.secretKey?.trim()) return "当前协议需要填写 Secret Key";
    return "";
}

function channelConnectionSignature(channel: ModelChannel) {
    return [channel.baseUrl.trim(), channel.referenceAssetOrigin?.trim() || "", channel.apiKey.trim(), channel.secretKey?.trim() || "", channel.apiFormat, JSON.stringify(channel.headers || [])].join("\n");
}

function channelProtocolLabel(channel: ModelChannel) {
    if (isTopazUpscaleChannel(channel)) return "fal · Topaz 专用超分";
    return channelConnectionMode(channel) === "gemini" ? "Gemini 原生" : "OpenAI 兼容";
}

function isKnownDefaultBaseUrl(value: string) {
    const normalized = value.trim().replace(/\/+$/, "");
    if (!normalized) return true;
    return [defaultBaseUrlForApiFormat("openai"), defaultBaseUrlForApiFormat("gemini")].some((candidate) => candidate.replace(/\/+$/, "") === normalized);
}

function requiresSecretKey(channel: ModelChannel) {
    return channel.modelProfiles?.some((item) => item.protocol?.startsWith("volcengine-jimeng-")) === true;
}
