import { l } from "@/i18n";
import { modelProtocolDefinition, protocolSupportsMediaOperation, runtimeProtocolDefinitions, type ModelProtocolDefinition } from "@/lib/model-protocols";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { channelHasGenerationCredential, isBuiltinBeefTVChannel, modelOptionName, type AiConfig } from "@/stores/use-config-store";

export type TranscriptionModelOption = {
    value: string;
    label: string;
    provider?: string;
};

function isTranscriptionEndpoint(endpoint: string): boolean {
    const normalized = endpoint.trim().toLowerCase();
    return normalized === "audio.transcriptions" || normalized === "audio-transcriptions" || normalized === "transcriptions";
}

export function listCustomTranscriptionModels(
    config: AiConfig,
    definitions: ModelProtocolDefinition[] = runtimeProtocolDefinitions(),
): TranscriptionModelOption[] {
    const out: TranscriptionModelOption[] = [];
    const seen = new Set<string>();
    for (const channel of config.channels || []) {
        if (channel.enabled === false || isBuiltinBeefTVChannel(channel)) continue;
        const baseUrl = channel.baseUrl?.trim();
        if (!baseUrl) continue;
        const channelName = channel.name?.trim() || channel.id;
        const profileModels = new Set<string>();
        for (const profile of channel.modelProfiles || []) {
            const modelId = profile.model?.trim();
            if (!modelId) continue;
            profileModels.add(modelId);
            const hasEndpoint = Boolean(profile.supportedEndpointTypes?.some(isTranscriptionEndpoint));
            const effectiveProtocol = profile.protocol || channel.interfaceType;
            const hasProtocolOp = protocolSupportsMediaOperation(effectiveProtocol, "audio", "transcription", definitions);
            if (!hasEndpoint && !hasProtocolOp) continue;
            const value = `${channel.id}::${modelId}`;
            const hasCred = channelHasGenerationCredential(channel, value) || modelProtocolDefinition(effectiveProtocol, definitions)?.authType === "none";
            if (!hasCred || seen.has(value)) continue;
            seen.add(value);
            const label = profile.displayName?.trim() || modelId;
            out.push({ value, label: `${channelName} · ${label}`, provider: channel.id });
        }
        if (protocolSupportsMediaOperation(channel.interfaceType, "audio", "transcription", definitions)) {
            for (const rawModel of channel.models || []) {
                const modelId = modelOptionName(rawModel);
                if (!modelId || profileModels.has(modelId)) continue;
                const value = `${channel.id}::${modelId}`;
                const hasCred = channelHasGenerationCredential(channel, value) || modelProtocolDefinition(channel.interfaceType, definitions)?.authType === "none";
                if (!hasCred || seen.has(value)) continue;
                seen.add(value);
                out.push({ value, label: `${channelName} · ${modelId}`, provider: channel.id });
            }
        }
    }
    return out;
}

export type TranscriptionSelectionInput = {
    currentModel: string;
    userSelected: boolean;
    models: ReadonlyArray<TranscriptionModelOption>;
    localWhisperConfigured: boolean;
    explicitRefresh?: boolean;
};

export type TranscriptionSelectionResult = {
    model: string;
    status: string;
};

/**
 * Resolve the effective transcription model after fetching the available cloud
 * catalog. When local Whisper is not configured and at least one cloud model is
 * available, default-select the first cloud model unless the user explicitly
 * picked local mode.
 *
 * Notice that the mode helper line beneath the picker already renders clear
 * guidance when local Whisper is unconfigured, so we avoid duplicating the same
 * guidance in `role="status"` and only emit a concise refresh feedback message
 * on explicit manual refreshes with no cloud models.
 */
export function resolveTranscriptionModelSelection({
    currentModel,
    userSelected,
    models,
    localWhisperConfigured,
    explicitRefresh = false,
}: TranscriptionSelectionInput): TranscriptionSelectionResult {
    const hasCurrentCloud = Boolean(currentModel) && models.some((item) => item.value === currentModel);
    if (hasCurrentCloud) {
        return { model: currentModel, status: "" };
    }
    if (userSelected && currentModel === "") {
        return {
            model: "",
            status: explicitRefresh && models.length === 0
                ? (localWhisperConfigured
                    ? l("当前连接没有可用的云端转写模型，已默认使用本地 Whisper 服务", "No cloud transcription models available; using local Whisper")
                    : l("当前连接没有可用的云端转写模型", "No cloud transcription models available"))
                : "",
        };
    }
    if (!localWhisperConfigured && models.length > 0) {
        return { model: models[0].value, status: "" };
    }
    if (isWebWorkspaceMode()) {
        return {
            model: "",
            status: models.length === 0 ? l("当前暂无可用的云端转写模型，请确认会员套餐或自定义渠道配置", "No cloud transcription models available. Check your plan or provider setup.") : "",
        };
    }
    if (localWhisperConfigured) {
        return {
            model: "",
            status: explicitRefresh && models.length === 0 ? l("当前连接没有可用的云端转写模型，已默认使用本地 Whisper 服务", "No cloud transcription models available; using local Whisper") : "",
        };
    }
    return {
        model: "",
        status: explicitRefresh ? l("当前连接没有可用的云端转写模型", "No cloud transcription models available") : "",
    };
}

export function buildTranscriptionPickerOptions(
    models: ReadonlyArray<TranscriptionModelOption>,
    localWhisperConfigured: boolean | null,
): Array<{ value: string; label: string; provider: string }> {
    const cloudOptions = models.map((item) => ({ ...item, provider: item.provider || "beeftv" }));
    if (isWebWorkspaceMode()) {
        return cloudOptions;
    }
    const localLabel = localWhisperConfigured === false
        ? l("本地 whisper.cpp（未配置）", "Local whisper.cpp (not configured)")
        : l("本地 whisper.cpp", "Local whisper.cpp");
    return [
        { value: "", label: localLabel, provider: "local" },
        ...cloudOptions,
    ];
}

export function describeTranscriptionMode({
    model,
    modelsCount,
    localWhisperConfigured,
    surface,
    hasDraft = true,
}: {
    model: string;
    modelsCount: number;
    localWhisperConfigured: boolean | null;
    surface: "subtitle-dialog" | "timeline";
    hasDraft?: boolean;
}): string {
    const replacement = hasDraft ? l("\n将替换当前草稿", "\nReplaces current draft") : "";
    if (model) {
        const isCustomChannel = model.includes("::") && !model.startsWith("beeftv::");
        if (isCustomChannel) {
            return surface === "timeline"
                ? l("使用自定义渠道转写（/v1/audio/transcriptions），费用由对应服务商结算，结果自动对齐片段时间。", "Uses your custom provider (/v1/audio/transcriptions); captions align automatically.")
                : l("由渠道服务商计费", "Billed by provider") + replacement;
        }
        return surface === "timeline"
            ? ""
            : l("消耗云端额度或按模型计费", "Billed by model usage") + replacement;
    }
    if (isWebWorkspaceMode()) {
        return modelsCount > 0
            ? l("网页版使用云端转写（含套餐每月云端分钟额度或按分钟计费），请在上方选择转写模型。", "Cloud transcription is billed per minute or plan quota. Select a model above.")
            : l("网页版仅支持云端转写：请确认账号已登录且拥有可用转写模型或自定义渠道。", "Web edition uses cloud transcription only. Sign in with an account that has access to a transcription model.");
    }
    if (localWhisperConfigured === false) {
        if (modelsCount > 0) {
            return l("本地 Whisper 暂未配置，可切换到上方云端转写模型，或参考使用文档配置本地 Whisper 服务。", "Local Whisper is not configured. Pick a cloud model above or configure local Whisper.");
        }
        return l("暂未配置本地 Whisper 服务：可连接 BeefTV、配置支持语音转写的自定义渠道，或配置本地 Whisper 服务。", "Local Whisper is not configured. Connect BeefTV, add a transcription provider, or set up local Whisper.");
    }
    return surface === "timeline"
        ? l("默认使用本地 whisper.cpp 识别，音视频不上传，支持 ⌘/Ctrl+Z 撤销。", "Uses local whisper.cpp without uploading media. Press ⌘/Ctrl+Z to undo.")
        : l("本地识别 · 不上传素材", "Local · stays on device") + replacement;
}

export type TranscriptionCatalogLoaderCallbacks = {
    fetchCatalog: (signal: AbortSignal) => Promise<{
        models: TranscriptionModelOption[];
        localWhisperConfigured: boolean;
    }>;
    isMounted: () => boolean;
    isBusy: () => boolean;
    getCurrentModel: () => string;
    isUserSelected: () => boolean;
    onLoadingChange: (loading: boolean) => void;
    onClearStatusBeforeRefresh: () => void;
    onCatalogApplied: (result: {
        models: TranscriptionModelOption[];
        localWhisperConfigured: boolean;
        model: string;
        status: string;
        shouldSetStatus: boolean;
    }) => void;
    onError: (error: unknown, options: { silentOnError: boolean; shouldSetStatus: boolean }) => void;
};

export type TranscriptionCatalogLoader = {
    isLoading: () => boolean;
    hasLoadedOnce: () => boolean;
    refresh: (options?: { silentOnError?: boolean }) => Promise<boolean>;
    ensureLoaded: () => Promise<boolean>;
    reset: () => void;
    dispose: () => void;
};

export function createTranscriptionCatalogLoader(
    callbacks: TranscriptionCatalogLoaderCallbacks,
): TranscriptionCatalogLoader {
    let requestSeq = 0;
    let controller: AbortController | null = null;
    let loading = false;
    let loadedOnce = false;

    const setLoading = (next: boolean) => {
        if (loading === next) return;
        loading = next;
        callbacks.onLoadingChange(next);
    };

    const refresh = async ({ silentOnError = false }: { silentOnError?: boolean } = {}): Promise<boolean> => {
        const request = ++requestSeq;
        controller?.abort();
        const nextController = new AbortController();
        controller = nextController;
        setLoading(true);
        if (!silentOnError && !callbacks.isBusy()) {
            callbacks.onClearStatusBeforeRefresh();
        }
        try {
            const catalog = await callbacks.fetchCatalog(nextController.signal);
            if (!callbacks.isMounted() || request !== requestSeq) return false;
            loadedOnce = true;
            const resolved = resolveTranscriptionModelSelection({
                currentModel: callbacks.getCurrentModel(),
                userSelected: callbacks.isUserSelected(),
                models: catalog.models,
                localWhisperConfigured: catalog.localWhisperConfigured,
                explicitRefresh: !silentOnError,
            });
            callbacks.onCatalogApplied({
                models: catalog.models,
                localWhisperConfigured: catalog.localWhisperConfigured,
                model: resolved.model,
                status: resolved.status,
                shouldSetStatus: !callbacks.isBusy(),
            });
            return true;
        } catch (error) {
            if (!callbacks.isMounted() || request !== requestSeq || nextController.signal.aborted) {
                return false;
            }
            callbacks.onError(error, {
                silentOnError,
                shouldSetStatus: !callbacks.isBusy(),
            });
            return false;
        } finally {
            if (request === requestSeq) {
                if (controller === nextController) controller = null;
                if (callbacks.isMounted()) {
                    setLoading(false);
                } else {
                    loading = false;
                }
            }
        }
    };

    return {
        isLoading: () => loading,
        hasLoadedOnce: () => loadedOnce,
        refresh,
        ensureLoaded: () => {
            if (loadedOnce || loading) return Promise.resolve(false);
            return refresh({ silentOnError: true });
        },
        reset: () => {
            requestSeq++;
            controller?.abort();
            controller = null;
            loadedOnce = false;
            setLoading(false);
        },
        dispose: () => {
            requestSeq++;
            controller?.abort();
            controller = null;
            loading = false;
        },
    };
}
