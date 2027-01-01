import { l, useI18n } from "@/i18n";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import { ArrowUp, LoaderCircle, Volume2, VolumeX } from "lucide-react";

import { GenerationCostLabel, useGenerationCostEstimateState } from "@/components/generation/generation-cost-badge";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { ModelPicker } from "@/components/model-picker";
import { Tooltip } from "@/components/ui/base/tooltip";
import { AUDIO_GENERATION_PARAM_KEYS } from "@/lib/audio-generation";
import { isAudioNodeVideoTranslationMode, resolveEffectiveAudioNodeState, type EffectiveAudioNodeState } from "@/lib/audio-mode-bundle";
import { resolveEffectiveMusicLyrics } from "@/lib/audio-music-modes";
import { buildCanvasGenerationRequirements, buildGenerationConfig as buildNodeConfig, canvasVideoOperationPreference, imageModelSelectionPatch, videoModelSelectionPatch } from "@/lib/canvas/canvas-generation-config";
import { hasConnectedExplicitVideoFrame } from "@/lib/canvas/video-reference-mode";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { canvasNodeCostTarget, resolveInlineCostDisplay, type InlineCostDisplay } from "@/lib/generation-cost-estimate";
import { classifyModelProfile } from "@/lib/model-profile-classification";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import {
    configuredModelDisplayName,
    declaredOrOmniVideoCapability,
    hasDeclaredAudioMediaCapability,
    imageModelAllowsEmptyPrompt,
    isBeefTVModelRoute,
    modelCompatibilityError,
    modelRequestOptions,
    resolveVideoOperation,
    type ModelRequirements,
} from "@/lib/model-selection";
import { evaluateProviderExternalAssetCompatibility } from "@/lib/provider-external-assets";
import { navigateToSettings } from "@/lib/settings-navigation";
import { resolveCanvasVideoSettingsConstraints, type VideoSettingsConstraints } from "@/lib/video-settings-constraints";
import { supportedVideoEditOperations } from "@/lib/video-edit-operations";
import type { Asset } from "@/stores/use-asset-store";
import { isBeefTVAuthenticated } from "@/services/api/beeftv-connection";
import { channelModelProfile, encodeChannelModel, MANAGED_BEEFTV_CREDENTIAL_REF, modelOptionName, resolveModelChannel, resolveModelRequestConfig, selectableModelsByCapability, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import type { CanvasConnection, CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasH3Controls, CanvasH3UnsupportedFrames } from "./canvas-h3-controls";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { resolveCanvasNodeGenerationPreview } from "./canvas-node-generation";
import { ReferenceToolsPopover } from "./canvas-node-reference-shelf";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { Button } from "@/components/ui/base/buttons";
import { InputNumber } from "@/components/ui/base/input";

export type CanvasNodeGenerationPanelPreview = {
    config: AiConfig;
    requirements: ModelRequirements;
    availableModels: string[];
    resolvedRequirements: ModelRequirements;
    priceChannel: ModelChannel;
    costDisplay: InlineCostDisplay | null;
    activeTeamBillingLabel: string;
    costRefreshing: boolean;
    currentModelCompatibilityError: string;
    livePreflightError: string;
    modelAllowsEmptyPrompt: boolean;
    allowsEmptyPrompt: boolean;
    isSubmitDisabled: boolean;
    effectiveVideoOperation?: string;
    videoTaskConstraints?: VideoSettingsConstraints;
    audioNodeState?: EffectiveAudioNodeState;
};

export function useCanvasNodeGenerationPreview({
    globalConfig,
    node,
    mode,
    prompt,
    referenceNodes,
    referenceConnections,
    assets,
    simpleMode,
    isRunning,
    connectedImageNodeIds,
}: {
    globalConfig: AiConfig;
    node: CanvasNodeData;
    mode: CanvasGenerationMode;
    prompt: string;
    referenceNodes: CanvasNodeData[];
    referenceConnections: CanvasConnection[];
    assets: Asset[];
    simpleMode: boolean;
    isRunning: boolean;
    connectedImageNodeIds?: ReadonlySet<string> | readonly string[];
}): CanvasNodeGenerationPanelPreview {
    const { locale } = useI18n();
    const isAudioVideoTranslation = mode === "audio" && !simpleMode && isAudioNodeVideoTranslationMode(globalConfig, node);
    const effectivePreviewPrompt = isAudioVideoTranslation ? "" : prompt;
    const { inputSummary, preflightError: baseLivePreflightError, providerExternalReferences, referenceVideos, referenceAudios } = useMemo(
        () => resolveCanvasNodeGenerationPreview(node, mode, effectivePreviewPrompt, referenceNodes, referenceConnections, assets),
        [assets, effectivePreviewPrompt, mode, node, referenceConnections, referenceNodes],
    );
    const installations = usePluginStore((state) => state.installations);
    const preferredReferenceMode = useCreationPreferencesStore((state) => state.preferences.videoReferenceMode ?? "all");
    // 订阅全局「视频默认生成声音」，当助手或设置弹窗修改后未单独设置的视频节点立即可见变化。
    useWorkspaceSettingsStore((state) => state.preferences.videoDefaultAudio);
    const requirements = buildCanvasGenerationRequirements(globalConfig, node, mode, inputSummary, preferredReferenceMode, connectedImageNodeIds);
    const config = buildNodeConfig(globalConfig, node, mode, requirements);
    const availableModels = selectableModelsByCapability(config, mode);
    const resolvedRequirements: ModelRequirements = {
        ...requirements,
        options: modelRequestOptions(config, mode),
        videoSeconds: mode === "video" ? config.videoSeconds : undefined,
    };
    const audioNodeState = useMemo(
        () =>
            mode === "audio" && !simpleMode
                ? resolveEffectiveAudioNodeState({
                      config,
                      modelOption: config.model,
                      node,
                      inputSummary,
                      referenceVideos,
                      referenceAudios,
                      referenceNodes,
                      referenceConnections,
                  })
                : undefined,
        [config, inputSummary, locale, mode, node, referenceAudios, referenceConnections, referenceNodes, referenceVideos, simpleMode],
    );
    const baseModelCompatibilityError = !simpleMode && availableModels.length && config.model
        ? modelCompatibilityError(config, config.model, { ...requirements, videoSeconds: undefined, imageSize: undefined, options: undefined })
        : "";
    const effectiveMusicLyrics = useMemo(
        () =>
            mode === "audio" && audioNodeState?.musicMeta?.lyricsVisible
                ? resolveEffectiveMusicLyrics(node, referenceNodes, "", referenceConnections)
                : undefined,
        [audioNodeState?.musicMeta?.lyricsVisible, mode, node, referenceConnections, referenceNodes],
    );
    const musicLyricsMissingError =
        mode === "audio" && audioNodeState?.musicMeta?.lyricsRequired && !effectiveMusicLyrics?.text.trim()
            ? l("改词翻唱需要先填写新歌词（可在上方输入，或把相连文本节点设为「用作歌词」）", "Remix requires new lyrics first (enter above, or set a connected text node as \"Use as lyrics\")")
            : mode === "audio" && audioNodeState?.musicMeta?.mode === "lyrics" && !effectiveMusicLyrics?.text.trim() && !prompt.trim()
              ? l("歌词写歌模式请先填写歌词", "Please enter lyrics first in Lyrics mode")
              : "";
    const currentModelCompatibilityError =
        mode === "audio" && (audioNodeState?.bundle || audioNodeState?.musicMeta)
            ? (audioNodeState.compatibilityError || musicLyricsMissingError)
            : baseModelCompatibilityError;
    const externalAssetCompatibilityError = useMemo(() => {
        if (!providerExternalReferences.length || !config.model) return "";
        const requestConfig = resolveModelRequestConfig(config, config.model);
        const isManagedBeefTV = Boolean(requestConfig.credentialRef) || isBeefTVModelRoute(config.model, config);
        for (const item of providerExternalReferences) {
            const result = evaluateProviderExternalAssetCompatibility(
                item.providerAsset,
                { interfaceType: requestConfig.interfaceType, model: requestConfig.model, isManagedBeefTV },
                installations,
                item.label,
            );
            if (!result.ok) return result.message;
        }
        return "";
    }, [config, installations, providerExternalReferences]);
    const livePreflightError = baseLivePreflightError || externalAssetCompatibilityError;
    const priceChannel = resolveModelChannel(config, audioNodeState?.effectiveModelOption || config.model);
    const effectiveAudioTarget = useMemo(
        () =>
            mode === "audio" && audioNodeState
                ? {
                      modelKey: audioNodeState.effectiveModelOption,
                      kind: audioNodeState.effectiveMediaKind,
                      seconds: audioNodeState.durationSeconds,
                      allowEmptyPrompt: Boolean(audioNodeState.bundle || hasDeclaredAudioMediaCapability(config, config.model)),
                  }
                : undefined,
        [audioNodeState, config, mode],
    );
    // Compute post-routing video operation preference once from the resolved config.model so
    // the mode switcher and settings constraints always agree even after sibling model routing.
    const postRoutingVideoOperationPreference = mode === "video" && requirements.input
        ? canvasVideoOperationPreference(config, node, requirements.input, preferredReferenceMode, undefined, connectedImageNodeIds)
        : undefined;
    const effectiveVideoOperation = mode === "video" && requirements.input
        ? resolveVideoOperation(
              requirements.input,
              postRoutingVideoOperationPreference,
              declaredOrOmniVideoCapability(config, config.model),
              { hasExplicitFrame: hasConnectedExplicitVideoFrame(node.metadata, connectedImageNodeIds) },
          )
        : undefined;
    const videoReferenceSeconds = useMemo(() => {
        if (mode !== "video") return undefined;
        const totalMs = referenceVideos.reduce(
            (sum, video) => sum + (typeof video.durationMs === "number" && Number.isFinite(video.durationMs) && video.durationMs > 0 ? video.durationMs : 0),
            0,
        );
        return totalMs > 0 ? totalMs / 1000 : undefined;
    }, [mode, referenceVideos]);
    const videoSourceDurationSeconds = useMemo(() => {
        if (mode !== "video" || !effectiveVideoOperation) return undefined;
        if (!["inpaint", "replace_element", "style_transfer", "draft_to_final"].includes(effectiveVideoOperation)) return undefined;
        const nodeDurationMs = node.metadata?.durationMs;
        if (typeof nodeDurationMs === "number" && Number.isFinite(nodeDurationMs) && nodeDurationMs > 0) return nodeDurationMs / 1000;
        const source = referenceVideos.find((video) => typeof video.durationMs === "number" && Number.isFinite(video.durationMs) && video.durationMs > 0);
        return source?.durationMs ? source.durationMs / 1000 : undefined;
    }, [effectiveVideoOperation, mode, node.metadata?.durationMs, referenceVideos]);
    const costTarget = useMemo(
        () => canvasNodeCostTarget({
            mode,
            config,
            referenceImages: (requirements.input?.imageCount || 0) + (requirements.input?.characterCount || 0),
            referenceVideos: requirements.input?.videoCount || 0,
            referenceVideoSeconds: videoReferenceSeconds,
            sourceDurationSeconds: videoSourceDurationSeconds,
            operation: effectiveVideoOperation,
            prompt: effectivePreviewPrompt,
            effectiveAudioTarget,
        }),
        [config, effectiveAudioTarget, effectivePreviewPrompt, effectiveVideoOperation, mode, requirements.input?.characterCount, requirements.input?.imageCount, requirements.input?.videoCount, videoReferenceSeconds, videoSourceDurationSeconds],
    );
    const beefConnection = useOptionalBeefTVConnection()?.connection;
    const catalogConfigRevision = beefConnection?.catalogConfigRevision ?? 0;
    const isOfficialBeefTVChannel = priceChannel.id === "beeftv" || priceChannel.credentialRef === MANAGED_BEEFTV_CREDENTIAL_REF;
    const activeTeamBillingLabel = isOfficialBeefTVChannel && isBeefTVAuthenticated(beefConnection) && beefConnection?.activeTeamId
        ? (beefConnection.activeTeamName || beefConnection.activeTeamId)
        : "";
    const { estimate, previousEstimate } = useGenerationCostEstimateState(costTarget, {
        refreshKey: `${priceChannel.modelProfiles?.length || 0}:${catalogConfigRevision}`,
        isOfficial: isOfficialBeefTVChannel,
    });
    const previousImagePrice = mode === "image" && !previousEstimate?.unavailable ? previousEstimate : null;
    const costRefreshing = Boolean(previousImagePrice?.label);
    const costDisplay = useMemo(
        () => resolveInlineCostDisplay({
            estimate,
            previousEstimate: previousImagePrice,
            costRefreshing,
        }),
        [costRefreshing, estimate, locale, previousImagePrice],
    );
    const visualReferenceCount = (requirements.input?.imageCount || 0) + (requirements.input?.characterCount || 0);
    const modelAllowsEmptyPrompt = mode === "image" && imageModelAllowsEmptyPrompt(config, config.model);
    const audioAllowsEmptyPrompt = mode === "audio" && Boolean(audioNodeState && !audioNodeState.requiresPrompt);
    const allowsEmptyPrompt = (modelAllowsEmptyPrompt && visualReferenceCount > 0) || audioAllowsEmptyPrompt;
    const isSubmitDisabled = !isRunning && ((!prompt.trim() && !allowsEmptyPrompt) || Boolean(currentModelCompatibilityError) || Boolean(livePreflightError));
    const videoTaskConstraints = useMemo(
        () =>
            mode === "video"
                ? resolveCanvasVideoSettingsConstraints({
                      config,
                      node,
                      input: requirements.input,
                      preferredOperation: postRoutingVideoOperationPreference,
                      connectedImageNodeIds,
                  })
                : undefined,
        [config, connectedImageNodeIds, locale, mode, node, postRoutingVideoOperationPreference, requirements.input],
    );
    return {
        config,
        requirements,
        availableModels,
        resolvedRequirements,
        priceChannel,
        activeTeamBillingLabel,
        costDisplay,
        costRefreshing,
        currentModelCompatibilityError,
        livePreflightError,
        modelAllowsEmptyPrompt,
        allowsEmptyPrompt,
        isSubmitDisabled,
        effectiveVideoOperation,
        videoTaskConstraints,
        audioNodeState,
    };
}

export function CanvasNodePromptWarnings({
    config,
    currentModelCompatibilityError,
    directCompatibilityMessage = false,
    livePreflightError,
    persistedPreflightError,
    needsRecoverySection,
    theme,
    onOpenGenerationHistory,
    onCreateGenerationReplacement,
    onSwitchToOmniReference,
}: {
    config: AiConfig;
    currentModelCompatibilityError: string;
    directCompatibilityMessage?: boolean;
    livePreflightError: string;
    persistedPreflightError?: string;
    needsRecoverySection: boolean;
    theme: CanvasTheme;
    onOpenGenerationHistory?: () => void;
    onCreateGenerationReplacement?: () => void;
    onSwitchToOmniReference?: () => void;
}) {
    useI18n();
    return (
        <>
            {currentModelCompatibilityError ? (
                <p role="status" className="mx-2.5 my-2 whitespace-pre-wrap break-words" style={{ color: "var(--status-warning)" }}>
                    <span>
                        {directCompatibilityMessage
                            ? currentModelCompatibilityError
                            : l(
                                  `当前模型（${configuredModelDisplayName(config, config.model)}）${currentModelCompatibilityError}，请切换兼容模型或调整已连接的参考素材。`,
                                  `Current model (${configuredModelDisplayName(config, config.model)}) ${currentModelCompatibilityError}. Please switch to a compatible model or adjust connected references.`,
                              )}
                    </span>
                    {onSwitchToOmniReference ? (
                        <Button
                            size="sm"
                            variant="link"
                            className="ml-1.5 h-auto px-1 py-0 align-baseline font-medium"
                            onClick={onSwitchToOmniReference}
                        >
                            {l("切到全能参考", "Switch to Omni Reference")}
                        </Button>
                    ) : null}
                </p>
            ) : livePreflightError ? (
                <p role="status" className="mx-2.5 my-2 whitespace-pre-wrap break-words" style={{ color: "var(--status-warning)" }}>
                    {livePreflightError}
                </p>
            ) : null}
            {persistedPreflightError && persistedPreflightError !== livePreflightError ? (
                <p role="alert" className="mx-2.5 my-2 whitespace-pre-wrap break-words" style={{ color: theme.accent.danger }}>
                    {l(`未开始生成：${persistedPreflightError}`, `Generation did not start: ${persistedPreflightError}`)}
                </p>
            ) : null}
            {needsRecoverySection && (onOpenGenerationHistory || onCreateGenerationReplacement) ? (
                <section aria-label={l("生成恢复", "Generation recovery")} className="mx-2.5 my-2">
                    <p style={{ color: theme.node.muted }}>{l("可以取回已有结果，或保留原节点、新建节点继续。", "You can retrieve existing results, or keep this node and continue in a new one.")}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                        {onOpenGenerationHistory ? <Button className="min-h-10" onClick={onOpenGenerationHistory}>{l("查看生成历史", "View history")}</Button> : null}
                        {onCreateGenerationReplacement ? <Button className="min-h-10" onClick={onCreateGenerationReplacement}>{l("新建节点继续", "Continue in new node")}</Button> : null}
                    </div>
                </section>
            ) : null}
        </>
    );
}

export function CanvasNodePromptFooterControls({
    expanded,
    simpleMode,
    mode,
    node,
    globalConfig,
    preview,
    presetControl,
    activeReferenceCount,
    canAutoMention,
    autoLinkEnabled,
    autoLinkLabel,
    pickConnectActive,
    isRunning,
    controlsSupported,
    middleFrameSupported,
    endFrameSupported,
    theme,
    onAutoMention,
    onAutoLinkEnabledChange,
    onTogglePickConnect,
    onConfigChange,
    onImageSettingsOpenChange,
    onSubmit,
}: {
    expanded: boolean;
    simpleMode: boolean;
    mode: CanvasGenerationMode;
    node: CanvasNodeData;
    globalConfig: AiConfig;
    preview: CanvasNodeGenerationPanelPreview;
    presetControl: ReactNode;
    activeReferenceCount: number;
    canAutoMention: boolean;
    autoLinkEnabled: boolean;
    autoLinkLabel: string;
    pickConnectActive: boolean;
    isRunning: boolean;
    controlsSupported: boolean;
    middleFrameSupported: boolean;
    endFrameSupported: boolean;
    theme: CanvasTheme;
    onAutoMention: () => void;
    onAutoLinkEnabledChange: (enabled: boolean) => void;
    onTogglePickConnect: () => void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onImageSettingsOpenChange?: (open: boolean) => void;
    onSubmit: () => void;
}) {
    useI18n();
    const rememberImageSettings = useCreationPreferencesStore((state) => state.rememberImageSettings);
    const rememberVideoAudioPreference = useCreationPreferencesStore((state) => state.rememberVideoAudioPreference);
    const rememberVideoH3OptionsPreference = useCreationPreferencesStore((state) => state.rememberVideoH3OptionsPreference);
    const { config, requirements, availableModels, resolvedRequirements, costDisplay, isSubmitDisabled, audioNodeState } = preview;
    const monochromeAccent = theme.node.activeStroke;
    const actionLabel = isRunning ? l("生成中", "Generating") : audioNodeState?.submitLabel || l("生成", "Generate");
    const effectiveAudioConfig = useMemo(
        () =>
            mode === "audio" && audioNodeState?.effectiveModelOption && audioNodeState.effectiveModelOption !== config.model
                ? { ...config, model: audioNodeState.effectiveModelOption, audioModel: audioNodeState.effectiveModelOption }
                : config,
        [audioNodeState?.effectiveModelOption, config, mode],
    );

    const submitControl = (() => {
        const button = (
            <Button
                variant="text"
                className="canvas-node-composer-submit canvas-node-composer-submit-canvas"
                disabled={isRunning || isSubmitDisabled}
                style={
                    {
                        color: isSubmitDisabled ? theme.node.faint : theme.node.text,
                        "--canvas-composer-submit-action": isSubmitDisabled ? theme.toolbar.itemHover : monochromeAccent,
                        "--canvas-composer-submit-action-fg": isSubmitDisabled ? theme.node.faint : theme.canvas.background,
                    } as CSSProperties
                }
                onClick={onSubmit}
                aria-label={actionLabel}
                title={actionLabel}
            >
                <span className="canvas-node-composer-submit-action" aria-hidden>
                    {isRunning ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" /> : <ArrowUp className="size-3.5" strokeWidth={2.4} />}
                </span>
            </Button>
        );
        return (
            <div
                aria-busy={preview.costRefreshing || undefined}
                className={costDisplay ? "inline-flex h-8 shrink-0 items-center rounded-full pl-2.5" : "inline-flex h-8 shrink-0 items-center"}
                style={costDisplay ? { background: "var(--canvas-composer-control-surface)" } : undefined}
            >
                {costDisplay ? (
                    <GenerationCostLabel
                        display={costDisplay}
                        className={`canvas-node-composer-submit-cost pr-1 font-medium${mode === "image" ? " canvas-image-submit-cost" : ""}`}
                        style={{ color: isSubmitDisabled || costDisplay.unavailable ? theme.node.muted : theme.node.text }}
                    />
                ) : null}
                {preview.activeTeamBillingLabel ? (
                    <span
                        className="mr-1 rounded-full px-1.5 py-0.5 text-xs font-medium leading-tight"
                        style={{
                            background: theme.toolbar.itemHover,
                            color: theme.node.muted,
                        }}
                        title={l(`当前工作于「${preview.activeTeamBillingLabel}」，本次官方生成将从团队共享余额池扣费`, `Working in "${preview.activeTeamBillingLabel}". This official generation will be billed to the shared team balance.`)}
                    >
                        {l("团队池", "Team")}
                    </span>
                ) : null}
                {button}
            </div>
        );
    })();

    const videoCapabilities = mode === "video" ? modelCapabilityConfigFor(config, config.model).video : undefined;
    const videoAudioSupported = Boolean(mode === "video" && videoCapabilities?.generateAudio.supported);
    const videoAudioEnabled = config.videoGenerateAudio === "true";
    const videoEditOperations = supportedVideoEditOperations(videoCapabilities?.operations);
    const hasVideoReferenceMedia = Boolean(
        (requirements.input?.imageCount || 0) +
            (requirements.input?.characterCount || 0) +
            (requirements.input?.videoCount || 0) +
            (requirements.input?.audioCount || 0),
    );

    const settingsControl = simpleMode ? null : mode === "text" ? (
        <Tooltip title={l("文本生成份数（默认 1，可在生成配置中调整）", "Number of text outputs (default 1; adjustable in settings)")}>
            <InputNumber
                size="sm"
                variant="borderless"
                min={1}
                max={15}
                value={Math.max(1, Math.min(15, Math.floor(Math.abs(Number(node.metadata?.textCount) || 1))))}
                onChange={(value) => onConfigChange(node.id, { textCount: Math.max(1, Math.min(15, Math.floor(Math.abs(Number(value)) || 1))) })}
                aria-label={l("文本生成份数", "Text output count")}
                className="!w-14 !h-7 [&_input]:!text-[length:var(--canvas-composer-ui-fs)] [&_input]:!leading-[var(--canvas-composer-ui-lh)]"
            />
        </Tooltip>
    ) : mode === "image" ? (
        <CanvasImageSettingsPopover
            config={config}
            buttonClassName="canvas-node-composer-settings-trigger [&>span]:min-w-0 [&_.lucide]:!size-3"
            onConfigChange={(key, value) => {
                rememberImageSettings(imagePreferencePatch(key, value));
                onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value });
            }}
            onImageControlsChange={(imageControls) => onConfigChange(node.id, { imageControls })}
            onMissingConfig={() => navigateToSettings({ continueCreation: true })}
            onOpenChange={expanded ? undefined : onImageSettingsOpenChange}
        />
    ) : mode === "video" ? (
        <CanvasVideoSettingsPopover
            config={config}
            hasReferenceMedia={hasVideoReferenceMedia}
            taskConstraints={preview.videoTaskConstraints}
            buttonClassName="canvas-node-composer-settings-trigger [&>span]:min-w-0 [&_.lucide]:!size-3"
            onConfigChange={(key, value) => {
                if (key === "videoGenerateAudio" && config.model) {
                    rememberVideoAudioPreference(config.model, value);
                }
                onConfigChange(node.id, videoConfigPatch(key, value));
            }}
        >
            {controlsSupported ? (
                <CanvasH3Controls
                    controls={videoCapabilities?.controls}
                    durationConfig={videoCapabilities?.duration}
                    value={node.metadata?.videoH3Options}
                    onChange={(videoH3Options) => {
                        if (config.model) rememberVideoH3OptionsPreference(config.model, videoH3Options);
                        onConfigChange(node.id, { videoH3Options });
                    }}
                    duration={config.videoSeconds}
                    onDurationChange={(seconds) => onConfigChange(node.id, { seconds })}
                />
            ) : null}
            {(requirements.input?.videoCount || 0) > 0 && videoEditOperations.length > 0 ? (
                <div className="space-y-1.5 border-t pt-2.5" style={{ borderColor: theme.toolbar.border }}>
                    <div style={{ color: theme.node.muted }}>{l("参考视频模式", "Reference video mode")}</div>
                    <div className="grid grid-cols-3 gap-1.5">
                        {([{ value: undefined, label: l("参考生成", "Reference") }, ...videoEditOperations] as const).map((item) => {
                            const active = (node.metadata?.videoEditOperation || undefined) === item.value;
                            return (
                                <button
                                    key={item.value ?? "__reference__"}
                                    type="button"
                                    className="h-8 cursor-pointer rounded-md px-1.5 transition-colors"
                                    style={{ background: active ? theme.toolbar.activeBg : theme.toolbar.itemHover, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => onConfigChange(node.id, { videoEditOperation: item.value, size: item.value ? "adaptive" : node.metadata?.size })}
                                >
                                    {item.label}
                                </button>
                            );
                        })}
                    </div>
                </div>
            ) : null}
            <CanvasH3UnsupportedFrames
                metadata={node.metadata}
                middleFrameSupported={middleFrameSupported}
                endFrameSupported={endFrameSupported}
                onChange={(patch) => onConfigChange(node.id, patch)}
            />
        </CanvasVideoSettingsPopover>
    ) : mode === "audio" ? (
        <CanvasAudioSettingsPopover
            config={effectiveAudioConfig}
            musicMeta={audioNodeState?.musicMeta}
            hasReferenceAudio={Boolean(
                (requirements.input?.audioCount || 0) > 0 ||
                    (requirements.input?.characterVoiceAudioCount || 0) > 0,
            )}
            buttonClassName="canvas-node-composer-settings-trigger [&>span]:min-w-0 [&_.lucide]:!size-3"
            onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))}
        />
    ) : null;

    const actions = (
        <div className="canvas-node-composer-actions ml-auto flex min-w-0 items-center gap-1">
            {presetControl}
            <ReferenceToolsPopover
                canAutoMention={canAutoMention}
                autoLinkEnabled={autoLinkEnabled}
                onAutoMention={onAutoMention}
                onAutoLinkEnabledChange={onAutoLinkEnabledChange}
                pickConnectActive={pickConnectActive}
                onTogglePickConnect={onTogglePickConnect}
                accent={monochromeAccent}
                compact={simpleMode || !expanded}
                label={autoLinkLabel}
            />
            {!simpleMode && videoAudioSupported ? (
                <Tooltip
                    title={videoAudioEnabled ? l("当前生成有声视频（点击切换为静音）", "Audio generation on (click to mute)") : l("当前生成静音视频（点击开启生成声音）", "Muted video generation (click to enable audio)")}
                    delay={150}
                >
                    <button
                        type="button"
                        className={`canvas-node-composer-audio-toggle inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[length:var(--canvas-composer-ui-fs,var(--fs-tiny))] font-normal transition-colors${videoAudioEnabled ? " is-active" : ""}`}
                        style={{
                            "--canvas-audio-active-bg": theme.toolbar.activeBg,
                            color: videoAudioEnabled ? theme.toolbar.activeText : theme.node.muted,
                        } as CSSProperties}
                        aria-pressed={videoAudioEnabled}
                        aria-label={videoAudioEnabled ? l("生成声音：已开启，点击关闭", "Generate audio: on, click to turn off") : l("生成声音：已关闭，点击开启", "Generate audio: off, click to turn on")}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => {
                            const next = videoAudioEnabled ? "false" : "true";
                            if (config.model) rememberVideoAudioPreference(config.model, next);
                            onConfigChange(node.id, { generateAudio: next });
                        }}
                    >
                        {videoAudioEnabled ? <Volume2 className="size-3.5 shrink-0" aria-hidden="true" /> : <VolumeX className="size-3.5 shrink-0" aria-hidden="true" />}
                        <span>{videoAudioEnabled ? l("有声", "Audio on") : l("静音", "Muted")}</span>
                    </button>
                </Tooltip>
            ) : null}
            {settingsControl}
            {submitControl}
        </div>
    );

    const previsModelOptions = useMemo(() => {
        if (mode !== "video" || !config.model) return undefined;
        const activeChannel = resolveModelChannel(globalConfig, config.model);
        const activeProfile = channelModelProfile(activeChannel, modelOptionName(config.model));
        if (classifyModelProfile(activeProfile).category !== "3d-previs") return undefined;
        const collected: string[] = [];
        for (const channel of globalConfig.channels) {
            if (channel.enabled === false) continue;
            for (const rawModel of channel.models) {
                const name = modelOptionName(rawModel);
                if (classifyModelProfile(channelModelProfile(channel, name)).category === "3d-previs") {
                    collected.push(encodeChannelModel(channel.id, name));
                }
            }
        }
        return Array.from(new Set([config.model, ...collected]));
    }, [config.model, globalConfig, mode]);

    if (simpleMode) {
        return (
            <div className="canvas-node-composer-footer">
                <span className="min-w-0 truncate px-2" style={{ color: theme.node.muted }}>
                    {activeReferenceCount ? l(`已连接 ${activeReferenceCount} 个素材`, `${activeReferenceCount} linked`) : l("将使用默认模型与参数", "Uses default model & settings")}
                </span>
                {actions}
            </div>
        );
    }

    return (
        <div className="canvas-node-composer-footer">
            <div className="canvas-node-composer-model">
                {availableModels.length || previsModelOptions?.length ? (
                    <ModelPicker
                        className="!h-7 !min-w-0 !font-normal [&_img]:!size-3 [&_.lucide]:!size-3"
                        config={config}
                        value={config.model}
                        explicitOptions={previsModelOptions}
                        onChange={(model) => {
                            if (mode === "video") {
                                if (model !== config.model) onConfigChange(node.id, videoModelSelectionPatch(globalConfig, model, config.size, node.metadata));
                                return;
                            }
                            const patch =
                                mode === "image"
                                    ? imageModelSelectionPatch(config, model)
                                    : mode === "audio" && model !== config.model
                                      ? {
                                            model,
                                            audioMode: undefined,
                                            ...(Object.fromEntries(AUDIO_GENERATION_PARAM_KEYS.map((key) => [key, undefined])) as Partial<CanvasNodeMetadata>),
                                            videoTranslationTargetLanguage: undefined,
                                            videoTranslationDialogueEnhancement: undefined,
                                            videoTranslationAuxMode: undefined,
                                            videoTranslationGlossaries: undefined,
                                            videoTranslationSubtitleText: undefined,
                                        }
                                      : { model };
                            if (mode === "image") {
                                const nextConfig = buildNodeConfig(globalConfig, { ...node, metadata: { ...node.metadata, ...patch } }, mode, { ...requirements, options: undefined });
                                rememberImageSettings({ model: nextConfig.model, ratio: nextConfig.size, quality: nextConfig.quality, count: nextConfig.count, transparentBackground: nextConfig.transparentBackground });
                            }
                            onConfigChange(node.id, patch);
                        }}
                        capability={mode}
                        requirements={resolvedRequirements}
                        onMissingConfig={() => navigateToSettings({ section: "channels", continueCreation: true })}
                        variant="canvas"
                        showConfiguredModelName
                        showVideoPriceDetails={false}
                    />
                ) : (
                    <button
                        type="button"
                        className="canvas-composer-model-picker flex !h-7 min-w-0 items-center px-2 text-left !font-normal"
                        aria-label={l("暂无模型可用，连接内置算力", "No models available, connect built-in compute")}
                        title={l("暂无模型可用，连接内置算力", "No models available, connect built-in compute")}
                        onClick={() => navigateToSettings({ section: "channels", continueCreation: true })}
                    >
                        <span className="truncate">{l("暂无模型可用，连接内置算力", "No models available, connect built-in compute")}</span>
                    </button>
                )}
            </div>
            {actions}
        </div>
    );
}

function imagePreferencePatch(key: keyof AiConfig, value: string) {
    if (key === "size") return { ratio: value };
    if (key === "quality") return { quality: value };
    if (key === "count") return { count: String(Number(value) || 1) };
    if (key === "transparentBackground") return { transparentBackground: value };
    return {};
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "count") return { count: Number(value) };
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoDraft") return { draft: value };
    if (key === "videoReturnLastFrame") return { returnLastFrame: value };
    if (key === "videoWebSearch") return { videoWebSearch: value };
    if (key === "videoScenePreset") return { videoScenePreset: value };
    if (key === "videoDynamicRange") return { videoDynamicRange: value };
    if (key === "videoArkPrivateAssetUpload") return { arkPrivateAssetUpload: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioEmotion") return { audioEmotion: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSampleRate") return { audioSampleRate: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    if (key === "audioPitch") return { audioPitch: value };
    if (key === "audioVolume") return { audioVolume: value };
    if (key === "audioRefText") return { audioRefText: value };
    if (key === "audioLanguage") return { audioLanguage: value };
    if (key === "audioLyrics") return { audioLyrics: value };
    if (key === "audioIsInstrumental") return { audioIsInstrumental: value === "true" };
    if (key === "audioGender") return { audioGender: value };
    if (key === "audioDuration") {
        const trimmed = value.trim();
        return { audioDuration: trimmed && Number.isFinite(Number(trimmed)) ? Number(trimmed) : undefined };
    }
    if (key === "audioStyles") {
        const list = value.split(",").map((s) => s.trim()).filter(Boolean);
        return { audioStyles: list.length ? list : undefined };
    }
    if (key === "audioStart") {
        const trimmed = value.trim();
        return { audioStart: trimmed && Number.isFinite(Number(trimmed)) ? Number(trimmed) : undefined };
    }
    if (key === "audioEnd") {
        const trimmed = value.trim();
        return { audioEnd: trimmed && Number.isFinite(Number(trimmed)) ? Number(trimmed) : undefined };
    }
    return { audioInstructions: value };
}
