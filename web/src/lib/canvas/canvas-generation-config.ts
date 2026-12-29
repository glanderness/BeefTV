import { configuredModelMatchesCapability, defaultConfig, channelModelProfile, modelOptionName, normalizeModelOptionValue, resolveModelChannel, selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";
import { is3DPrevisProfile } from "@/lib/channel-model-catalog";
import { resolveAudioSpeechSettings } from "@/lib/audio-generation";
import { normalizeVideoDuration, normalizeVideoGenerationCount, normalizeVideoResolution } from "@/lib/video-generation-options";
import { modelCapabilityConfigFor, resolveVideoDynamicRange, resolveVideoRatioValue, resolveVideoScenePreset, videoOperationAllowsFourKRatios, videoPrefersReferenceMode, type ImageCapabilityConfig } from "@/lib/model-capabilities";
import { hasConnectedExplicitVideoFrame, isBeefTVModelRoute, projectVideoControlsByCapability, resolveVideoReferenceCapabilities } from "@/lib/canvas/video-reference-mode";
import { configuredModelDisplayName, declaredOrOmniVideoCapability, defaultImageParamsForModel, groupModelsByDisplayName, hasDeclaredModelCapability, mergedImageCapabilityConfig, modelCompatibilityError, modelRequestOptions, resolveCompatibleModel, resolvedAudioSpeechProfile, resolveModelGenerationDefaults, resolveModelVideoBooleanOptions, resolveVideoOperation, type ModelGenerationDefaults, type ModelInputSummary, type ModelRequirements } from "@/lib/model-selection";
import { DEFAULT_CANVAS_GENERATION_RATIO } from "@/lib/canvas/canvas-generation-aspect-ratio";
import { imagePresetValue, imageSizePresets, imageTierAvailable } from "@/lib/image-size-presets";
import { buildImageResolutionOptions, type ImageResolutionTier } from "@/lib/image-resolution-tiers";
import { seedreamFamily, seedreamResolutionTiers, seedreamSizePresets } from "@/lib/seedream-image";
import { mediaGeneratorMetadata } from "@/lib/canvas/canvas-node-semantics";
import { savedVideoSettings, useCreationPreferencesStore, type CreationComposerPreferences } from "@/stores/use-creation-preferences-store";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { CanvasNodeType, type CanvasGenerationMode, type CanvasNodeData, type CanvasNodeMetadata, type CanvasVideoReferenceMode } from "@/types/canvas";

function resolveGlobalVideoAudioDefault(config: AiConfig, model: string): "true" | "false" | undefined {
    const pref = useWorkspaceSettingsStore.getState().preferences.videoDefaultAudio;
    if (pref !== "on" && pref !== "off") return undefined;
    if (!modelCapabilityConfigFor(config, model).video?.generateAudio.supported) return undefined;
    return pref === "on" ? "true" : "false";
}

function rememberedVideoAudioForModel(config: AiConfig, preferences: CreationComposerPreferences, model: string): string | undefined {
    const exact = savedVideoSettings(preferences, model, config.videoModel)?.generateAudio;
    if (exact === "true" || exact === "false") return exact;
    const options = selectableModelsByCapability(config, "video");
    const group = options.length ? groupModelsByDisplayName(config, options).find((item) => item.models.includes(model)) : undefined;
    if (group) {
        for (const sibling of group.models) {
            if (sibling === model) continue;
            const siblingAudio = preferences.videoByModel?.[sibling]?.generateAudio;
            if (siblingAudio === "true" || siblingAudio === "false") return siblingAudio;
        }
    }
    const targetLabel = configuredModelDisplayName(config, model).trim().toLocaleLowerCase();
    if (targetLabel && preferences.videoByModel) {
        for (const [candidate, entry] of Object.entries(preferences.videoByModel)) {
            if (candidate === model) continue;
            if (entry?.generateAudio !== "true" && entry?.generateAudio !== "false") continue;
            if (configuredModelDisplayName(config, candidate).trim().toLocaleLowerCase() === targetLabel) {
                return entry.generateAudio;
            }
        }
    }
    return undefined;
}

// Preview counts may reserve character images; resolved counts contain the actual
// representations. Callers choose their input summary for each validation stage.
function normalizeAudioInstrumentalString(value: unknown): string {
    if (value === true) return "true";
    if (typeof value === "string" && value.trim().toLowerCase() === "true") return "true";
    return "false";
}

function normalizeAudioStylesString(value: unknown): string {
    if (Array.isArray(value)) {
        return value.map((item) => String(item).trim()).filter(Boolean).join(",");
    }
    if (typeof value === "string") {
        return value.split(",").map((item) => item.trim()).filter(Boolean).join(",");
    }
    return "";
}

export function buildCanvasGenerationRequirements(
    config: AiConfig,
    node: CanvasNodeData | undefined,
    mode: CanvasGenerationMode,
    input: ModelInputSummary,
    preferredReferenceMode?: CanvasVideoReferenceMode,
    connectedImageNodeIds?: ReadonlySet<string> | readonly string[],
): ModelRequirements {
    const preferredVideoModel = mode === "video"
        ? resolveCanvasGenerationModel(config, node?.metadata?.model, "video")
            || resolveCanvasGenerationModel(config, config.videoModel, "video")
            || defaultConfig.videoModel
        : "";
    const fallbackVideoAudio = mode === "video" ? resolveGlobalVideoAudioDefault(config, preferredVideoModel) : undefined;
    const requestedConfig = {
        ...config,
        size: node?.metadata?.size ?? (mode === "video" ? "" : config.size),
        quality: node?.metadata?.quality ?? config.quality,
        count: String(node?.metadata?.count ?? (mode === "image" ? config.canvasImageCount || config.count : config.count)),
        transparentBackground: node?.metadata?.transparentBackground ?? config.transparentBackground,
        videoSeconds: node?.metadata?.seconds ?? config.videoSeconds,
        vquality: node?.metadata?.vquality ?? config.vquality,
        videoGenerateAudio: node?.metadata?.generateAudio ?? fallbackVideoAudio ?? config.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark ?? config.videoWatermark,
        videoDraft: node?.metadata?.draft ?? config.videoDraft,
        videoReturnLastFrame: node?.metadata?.returnLastFrame ?? config.videoReturnLastFrame,
        audioVoice: node?.metadata?.audioVoice ?? config.audioVoice,
        audioEmotion: node?.metadata?.audioEmotion ?? config.audioEmotion,
        audioFormat: node?.metadata?.audioFormat ?? config.audioFormat,
        audioSampleRate: node?.metadata?.audioSampleRate ?? config.audioSampleRate,
        audioSpeed: node?.metadata?.audioSpeed ?? config.audioSpeed,
        audioPitch: node?.metadata?.audioPitch ?? config.audioPitch,
        audioVolume: node?.metadata?.audioVolume ?? config.audioVolume,
        audioInstructions: node?.metadata?.audioInstructions ?? config.audioInstructions,
        audioRefText: node?.metadata?.audioRefText ?? config.audioRefText,
        audioLanguage: node?.metadata?.audioLanguage ?? config.audioLanguage,
        audioLyrics: node?.metadata?.audioLyrics ?? config.audioLyrics,
        audioIsInstrumental: normalizeAudioInstrumentalString(node?.metadata?.audioIsInstrumental ?? config.audioIsInstrumental),
        audioGender: node?.metadata?.audioGender ?? config.audioGender,
        audioDuration: node?.metadata?.audioDuration !== undefined ? String(node.metadata.audioDuration) : config.audioDuration,
        audioStyles: normalizeAudioStylesString(node?.metadata?.audioStyles ?? config.audioStyles),
        audioStart: node?.metadata?.audioStart !== undefined ? String(node.metadata.audioStart) : config.audioStart,
        audioEnd: node?.metadata?.audioEnd !== undefined ? String(node.metadata.audioEnd) : config.audioEnd,
    };
    return resolvedCanvasGenerationRequirements(requestedConfig, node, mode, input, preferredReferenceMode, connectedImageNodeIds);
}

export function supportsCanvasVideoReferenceModes(config: AiConfig, model: string) {
    const operations = declaredOrOmniVideoCapability(config, model)?.operations;
    return Boolean(operations?.includes("image_to_video") && operations.includes("reference_to_video"));
}

export function canvasVideoOperationPreference(
    config: AiConfig,
    node: CanvasNodeData | undefined,
    input: ModelInputSummary,
    preferredMode?: CanvasVideoReferenceMode,
    model = config.model,
    connectedImageNodeIds?: ReadonlySet<string> | readonly string[],
) {
    const metadata = node?.metadata;
    if (metadata?.videoEditOperation) return metadata.videoEditOperation;
    const prefersReference = preferredMode === "all" || videoPrefersReferenceMode(declaredOrOmniVideoCapability(config, model));
    const hasActiveExplicitFrame = input.imageCount > 0 && hasConnectedExplicitVideoFrame(
        { videoStartFrameNodeId: metadata?.videoStartFrameNodeId, videoEndFrameNodeId: metadata?.videoEndFrameNodeId },
        connectedImageNodeIds,
    );
    if (node?.type !== CanvasNodeType.Video || !prefersReference
        || hasActiveExplicitFrame
        || !(input.imageCount || input.characterCount || input.videoCount)) return undefined;
    return supportsCanvasVideoReferenceModes(config, model) ? "reference_to_video" : undefined;
}

export function resolvedCanvasGenerationRequirements(
    config: AiConfig,
    node: CanvasNodeData | undefined,
    mode: CanvasGenerationMode,
    input: ModelInputSummary,
    preferredReferenceMode?: CanvasVideoReferenceMode,
    connectedImageNodeIds?: ReadonlySet<string> | readonly string[],
): ModelRequirements {
    const videoOperation = mode === "video"
        ? canvasVideoOperationPreference(config, node, input, preferredReferenceMode,
            resolveCanvasGenerationModel(config, node?.metadata?.model, mode)
            || resolveCanvasGenerationModel(config, config.videoModel, mode)
            || defaultConfig.videoModel,
            connectedImageNodeIds)
        : node?.metadata?.videoEditOperation;
    return {
        capability: mode,
        input,
        videoOperation,
        videoSeconds: mode === "video" ? config.videoSeconds : undefined,
        options: modelRequestOptions(config, mode),
    };
}

export function normalizeAudioConfigForEffectiveModel(config: AiConfig, generationConfig: AiConfig, effectiveModelOption: string): AiConfig {
    return {
        ...generationConfig,
        model: effectiveModelOption,
        audioModel: effectiveModelOption,
        ...resolveAudioSpeechSettings(
            effectiveModelOption,
            {
                audioVoice: generationConfig.audioVoice,
                audioEmotion: generationConfig.audioEmotion,
                audioFormat: generationConfig.audioFormat,
                audioSampleRate: generationConfig.audioSampleRate,
                audioSpeed: generationConfig.audioSpeed,
                audioPitch: generationConfig.audioPitch,
                audioVolume: generationConfig.audioVolume,
                audioInstructions: "",
                audioRefText: generationConfig.audioRefText,
                audioLanguage: generationConfig.audioLanguage,
            },
            resolvedAudioSpeechProfile(config, effectiveModelOption),
        ),
        audioInstructions: "",
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasGenerationMode, requirements?: ModelRequirements): AiConfig {
    const defaultModel = mode === "image" ? config.imageModel : mode === "video" ? config.videoModel : mode === "audio" ? config.audioModel : config.textModel;
    const fallbackModel = mode === "image" ? defaultConfig.imageModel : mode === "video" ? defaultConfig.videoModel : mode === "audio" ? defaultConfig.audioModel : defaultConfig.textModel;
    const storedModel = resolveCanvasGenerationModel(config, node?.metadata?.model, mode);
    let preferredModel = storedModel || resolveCanvasGenerationModel(config, defaultModel, mode) || fallbackModel;
    // When creating a fresh audio node with already-connected media references (e.g. 引用生成 -> 音频),
    // automatically pick a reference-compatible audio model if the global default does not support them.
    if (
        mode === "audio" &&
        !storedModel &&
        requirements?.input &&
        ((requirements.input.audioCount || 0) > 0 || (requirements.input.imageCount || 0) > 0 || (requirements.input.videoCount || 0) > 0) &&
        modelCompatibilityError(config, preferredModel, { capability: "audio", input: requirements.input })
    ) {
        const compatibleAudio = selectableModelsByCapability(config, "audio").find(
            (candidate) => !modelCompatibilityError(config, candidate, { capability: "audio", input: requirements.input }),
        );
        if (compatibleAudio) preferredModel = compatibleAudio;
    }
    const preferredGlobalVideoAudio = mode === "video" ? resolveGlobalVideoAudioDefault(config, preferredModel) : undefined;
    const hasConnectedReferenceAudio =
        mode === "audio" &&
        ((requirements?.input?.audioCount ?? 0) > 0 || (requirements?.input?.characterVoiceAudioCount ?? 0) > 0);
    const preferredAudioProfile = mode === "audio" ? resolvedAudioSpeechProfile(config, preferredModel) : undefined;
    const defaultAudioVoice =
        !node?.metadata?.audioVoice && hasConnectedReferenceAudio && preferredAudioProfile?.supportsAutoVoice
            ? "auto"
            : (node?.metadata?.audioVoice ?? config.audioVoice);
    // 先合并节点上的实时选择，再做兼容性匹配。否则路由只看到全局默认值，节点改过的时长、分辨率或布尔能力无法参与分流。
    const requestedConfig: AiConfig = {
        ...config,
        quality: node?.metadata?.quality ?? config.quality ?? defaultConfig.quality,
        size: node?.metadata?.size ?? (mode === "video" ? "" : (config.size ?? defaultConfig.size)),
        transparentBackground: node?.metadata?.transparentBackground ?? config.transparentBackground ?? defaultConfig.transparentBackground,
        outputFormat: node?.metadata?.outputFormat ?? config.outputFormat,
        imageControls: node?.metadata?.imageControls ?? config.imageControls,
        seedreamMode: node?.metadata?.seedreamMode ?? config.seedreamMode,
        seedreamMaxImages: node?.metadata?.seedreamMaxImages ?? config.seedreamMaxImages,
        seedreamOutputFormat: node?.metadata?.seedreamOutputFormat ?? config.seedreamOutputFormat,
        seedreamOptimize: node?.metadata?.seedreamOptimize ?? config.seedreamOptimize,
        seedreamWatermark: node?.metadata?.seedreamWatermark ?? config.seedreamWatermark ?? defaultConfig.seedreamWatermark,
        mjRaw: node?.metadata?.mjRaw ?? config.mjRaw,
        mjQuality: node?.metadata?.mjQuality ?? config.mjQuality,
        mjStylize: node?.metadata?.mjStylize ?? config.mjStylize,
        mjChaos: node?.metadata?.mjChaos ?? config.mjChaos,
        mjNo: node?.metadata?.mjNo ?? config.mjNo,
        mjStyleCode: node?.metadata?.mjStyleCode ?? config.mjStyleCode,
        videoSeconds: !modelCapabilityConfigFor(config, preferredModel).video?.duration.continuous
            ? normalizeVideoDuration(node?.metadata?.seconds ?? config.videoSeconds ?? defaultConfig.videoSeconds)
            : String(node?.metadata?.seconds ?? config.videoSeconds ?? defaultConfig.videoSeconds),
        vquality: normalizeVideoResolution(node?.metadata?.vquality ?? config.vquality ?? defaultConfig.vquality),
        videoGenerateAudio: node?.metadata?.generateAudio ?? preferredGlobalVideoAudio ?? config.videoGenerateAudio ?? defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark ?? config.videoWatermark ?? defaultConfig.videoWatermark,
        videoDraft: node?.metadata?.draft ?? config.videoDraft ?? defaultConfig.videoDraft,
        videoReturnLastFrame: node?.metadata?.returnLastFrame ?? config.videoReturnLastFrame ?? defaultConfig.videoReturnLastFrame,
        videoWebSearch: node?.metadata?.videoWebSearch ?? config.videoWebSearch ?? "false",
        videoScenePreset: node?.metadata?.videoScenePreset ?? config.videoScenePreset ?? "none",
        videoDynamicRange: node?.metadata?.videoDynamicRange ?? config.videoDynamicRange ?? "sdr",
        videoArkPrivateAssetUpload: node?.metadata?.arkPrivateAssetUpload ?? config.videoArkPrivateAssetUpload ?? defaultConfig.videoArkPrivateAssetUpload,
        audioLyrics: node?.metadata?.audioLyrics ?? config.audioLyrics ?? "",
        audioIsInstrumental: normalizeAudioInstrumentalString(node?.metadata?.audioIsInstrumental ?? config.audioIsInstrumental),
        audioGender: node?.metadata?.audioGender ?? config.audioGender ?? "",
        audioDuration: node?.metadata?.audioDuration !== undefined ? String(node.metadata.audioDuration) : (config.audioDuration ?? ""),
        audioStyles: normalizeAudioStylesString(node?.metadata?.audioStyles ?? config.audioStyles),
        audioStart: node?.metadata?.audioStart !== undefined ? String(node.metadata.audioStart) : (config.audioStart ?? ""),
        audioEnd: node?.metadata?.audioEnd !== undefined ? String(node.metadata.audioEnd) : (config.audioEnd ?? ""),
        ...resolveAudioSpeechSettings(
            preferredModel,
            {
                audioVoice: defaultAudioVoice,
                audioEmotion: node?.metadata?.audioEmotion ?? config.audioEmotion,
                audioFormat: node?.metadata?.audioFormat ?? config.audioFormat,
                audioSampleRate: node?.metadata?.audioSampleRate ?? config.audioSampleRate,
                audioSpeed: node?.metadata?.audioSpeed ?? config.audioSpeed,
                audioPitch: node?.metadata?.audioPitch ?? config.audioPitch,
                audioVolume: node?.metadata?.audioVolume ?? config.audioVolume,
                audioInstructions: node?.metadata?.audioInstructions ?? config.audioInstructions,
                audioRefText: node?.metadata?.audioRefText ?? config.audioRefText,
                audioLanguage: node?.metadata?.audioLanguage ?? config.audioLanguage,
            },
            preferredAudioProfile || resolvedAudioSpeechProfile(config, preferredModel),
        ),
        count: String(node?.metadata?.count ?? (mode === "image" ? config.canvasImageCount || config.count || defaultConfig.count : config.count || defaultConfig.count)),
    };
    const imageSize = mode === "image" ? requestedConfig.size : undefined;
    // 无 requirements 的调用（重试、媒体工具等）也按当前能力与尺寸路由到组内最低价兼容模型，
    // 避免旧 metadata.model 不支持当前尺寸导致生成时被 normalize 回退。
    const liveOptions = modelRequestOptions(requestedConfig, mode);
    const baseRequirements = requirements?.capability ? { ...requirements, options: { ...liveOptions, ...(requirements.options || {}) } } : { capability: mode, options: liveOptions };
    const model = resolveCompatibleModel(config, preferredModel, imageSize ? { ...baseRequirements, imageSize } : baseRequirements) || preferredModel;
    const effectiveVideoAudioOverride = mode === "video"
        ? node?.metadata?.generateAudio ?? resolveGlobalVideoAudioDefault(config, model)
        : node?.metadata?.generateAudio;
    const generationDefaults: Partial<ModelGenerationDefaults> = resolveModelGenerationDefaults(
        config,
        model,
        mode === "image" ? "image" : mode === "video" ? "video" : undefined,
        mode === "image"
            ? {
                  size: node?.metadata?.size,
                  quality: node?.metadata?.quality,
                  transparentBackground: node?.metadata?.transparentBackground,
                  count: requestedConfig.count,
              }
            : {
                  size: node?.metadata?.size,
                  videoSeconds: node?.metadata?.seconds,
                  vquality: node?.metadata?.vquality,
                  videoGenerateAudio: effectiveVideoAudioOverride,
                  videoWatermark: node?.metadata?.watermark,
              },
        {
            size: requestedConfig.size,
            quality: requestedConfig.quality,
            transparentBackground: requestedConfig.transparentBackground,
            count: requestedConfig.count,
            videoSeconds: requestedConfig.videoSeconds,
            vquality: requestedConfig.vquality,
            videoGenerateAudio: requestedConfig.videoGenerateAudio,
            videoWatermark: requestedConfig.videoWatermark,
        },
    );
    const resolvedVquality = generationDefaults.vquality ?? requestedConfig.vquality;
    const resolvedVideoProfile = mode === "video" ? modelCapabilityConfigFor(config, model).video : undefined;
    const resolvedVideoSize = (() => {
        const candidateSize = generationDefaults.size ?? requestedConfig.size;
        if (mode !== "video" || !resolvedVideoProfile) return candidateSize;
        const explicitOp = requirements?.videoOperation ?? node?.metadata?.videoEditOperation;
        const effectiveOp = requirements?.input
            ? resolveVideoOperation(
                  requirements.input,
                  explicitOp,
                  resolvedVideoProfile,
                  {
                      hasExplicitFrame: Boolean(
                          node?.metadata?.videoStartFrameNodeId ||
                          node?.metadata?.videoEndFrameNodeId ||
                          node?.metadata?.videoMiddleFrameNodeId,
                      ),
                  },
              )
            : explicitOp;
        return resolveVideoRatioValue(resolvedVideoProfile, candidateSize, {
            resolution: resolvedVquality,
            allowFourKRatios: videoOperationAllowsFourKRatios(effectiveOp),
            operation: effectiveOp,
        });
    })();
    const resolvedAudio =
        mode === "audio" && model !== preferredModel
            ? (() => {
                  const targetProfile = resolvedAudioSpeechProfile(config, model);
                  const targetVoice =
                      !node?.metadata?.audioVoice && hasConnectedReferenceAudio && targetProfile.supportsAutoVoice
                          ? "auto"
                          : (node?.metadata?.audioVoice ?? config.audioVoice);
                  return resolveAudioSpeechSettings(
                      model,
                      {
                          audioVoice: targetVoice,
                          audioEmotion: node?.metadata?.audioEmotion ?? config.audioEmotion,
                          audioFormat: node?.metadata?.audioFormat ?? config.audioFormat,
                          audioSampleRate: node?.metadata?.audioSampleRate ?? config.audioSampleRate,
                          audioSpeed: node?.metadata?.audioSpeed ?? config.audioSpeed,
                          audioPitch: node?.metadata?.audioPitch ?? config.audioPitch,
                          audioVolume: node?.metadata?.audioVolume ?? config.audioVolume,
                          audioInstructions: node?.metadata?.audioInstructions ?? config.audioInstructions,
                          audioRefText: node?.metadata?.audioRefText ?? config.audioRefText,
                          audioLanguage: node?.metadata?.audioLanguage ?? config.audioLanguage,
                      },
                      targetProfile,
                  );
              })()
            : {};
    return {
        ...requestedConfig,
        ...resolvedAudio,
        model,
        quality: generationDefaults.quality || requestedConfig.quality,
        size: resolvedVideoSize,
        transparentBackground: generationDefaults.transparentBackground || (requestedConfig.transparentBackground === "true" ? "true" : "false"),
        videoSeconds: generationDefaults.videoSeconds || requestedConfig.videoSeconds,
        vquality: resolvedVquality,
        videoGenerateAudio: generationDefaults.videoGenerateAudio || requestedConfig.videoGenerateAudio,
        videoWatermark: generationDefaults.videoWatermark || requestedConfig.videoWatermark,
        videoDraft: requestedConfig.videoDraft === "true" && (!resolvedVquality || /^480p?$/i.test(String(resolvedVquality))) ? "true" : "false",
        videoReturnLastFrame: requestedConfig.videoReturnLastFrame,
        ...(mode === "video" ? {
            videoScenePreset: resolveVideoScenePreset(resolvedVideoProfile, requestedConfig.videoScenePreset),
            videoDynamicRange: resolveVideoDynamicRange(resolvedVideoProfile, resolvedVquality, requestedConfig.videoDynamicRange),
        } : {}),
        videoArkPrivateAssetUpload: requestedConfig.videoArkPrivateAssetUpload,
        count: mode === "video"
            ? String(normalizeVideoGenerationCount(node?.metadata?.count))
            : generationDefaults.count || requestedConfig.count,
    };
}

export function resolveCanvasGenerationModel(config: AiConfig, model: string | undefined, mode: CanvasGenerationMode): string {
    if (!model) return "";
    const normalized = normalizeModelOptionValue(model, config.channels);
    if (!normalized) return "";
    if (configuredModelMatchesCapability(config, normalized, mode)) return normalized;
    if (mode === "video" && is3DPrevisProfile(channelModelProfile(resolveModelChannel(config, normalized), modelOptionName(normalized)))) {
        return normalized;
    }
    return "";
}

export function preferredMediaGeneratorMetadata(
    config: AiConfig,
    mode: "image" | "video" | "audio",
    overrides: CanvasNodeMetadata = {},
): CanvasNodeMetadata {
    const prefs = useCreationPreferencesStore.getState().preferences;
    if (mode === "image" && prefs.image) {
        const preferredModel =
            overrides.model
            || resolveCanvasGenerationModel(config, prefs.image.model, "image")
            || resolveCanvasGenerationModel(config, config.imageModel, "image")
            || config.imageModel
            || defaultConfig.imageModel;
        const requested = {
            size: overrides.size ?? prefs.image.ratio,
            quality: overrides.quality ?? prefs.image.quality,
            count: overrides.count === undefined ? prefs.image.count : String(overrides.count),
            transparentBackground: overrides.transparentBackground ?? prefs.image.transparentBackground,
        };
        const model = resolveCompatibleModel(config, preferredModel, {
            capability: "image",
            imageSize: requested.size,
            options: requested,
        }) || preferredModel;
        const normalized = resolveModelGenerationDefaults(config, model, "image", requested);
        return mediaGeneratorMetadata({
            generationMode: "image",
            ...((prefs.image.model || model !== preferredModel) && model ? { model } : {}),
            ...(prefs.image.ratio && normalized.size ? { size: normalized.size } : {}),
            ...(prefs.image.quality && normalized.quality ? { quality: normalized.quality } : {}),
            ...(prefs.image.count && normalized.count ? { count: Number(normalized.count) || 1 } : {}),
            ...(prefs.image.transparentBackground && normalized.transparentBackground ? { transparentBackground: normalized.transparentBackground } : {}),
            ...overrides,
        });
    }
    if (mode === "video") {
        const videoDefaultAudio = useWorkspaceSettingsStore.getState().preferences.videoDefaultAudio;
        const hasSavedVideo = Boolean(prefs.video || (prefs.videoByModel && Object.keys(prefs.videoByModel).length > 0));
        if (hasSavedVideo || videoDefaultAudio === "on" || videoDefaultAudio === "off") {
            const preferredModel =
                overrides.model
                || resolveCanvasGenerationModel(config, prefs.video?.model, "video")
                || resolveCanvasGenerationModel(config, config.videoModel, "video")
                || config.videoModel
                || defaultConfig.videoModel;
            const saved = savedVideoSettings(prefs, preferredModel, config.videoModel);
            const rememberedAudio = videoDefaultAudio === "model"
                ? rememberedVideoAudioForModel(config, prefs, preferredModel)
                : undefined;
            const globalAudio = resolveGlobalVideoAudioDefault(config, preferredModel);
            const desiredAudio = overrides.generateAudio ?? globalAudio ?? rememberedAudio;
            const requested = {
                size: overrides.size ?? saved?.ratio,
                videoSeconds: overrides.seconds ?? saved?.seconds,
                vquality: overrides.vquality ?? saved?.videoQuality,
                videoGenerateAudio: desiredAudio,
                videoWatermark: overrides.watermark ?? saved?.watermark,
            };
            const model = resolveCompatibleModel(config, preferredModel, {
                capability: "video",
                videoSeconds: requested.videoSeconds,
                options: requested,
            }) || preferredModel;
            const normalized = resolveModelGenerationDefaults(config, model, "video", requested);
            const finalGlobalAudio = resolveGlobalVideoAudioDefault(config, model);
            const finalDesiredAudio = overrides.generateAudio ?? finalGlobalAudio ?? (videoDefaultAudio === "model" ? (rememberedVideoAudioForModel(config, prefs, model) ?? rememberedAudio) : undefined);
            const booleans = resolveModelVideoBooleanOptions(config, model, {
                ...requested,
                videoGenerateAudio: finalDesiredAudio,
            });
            const includeAudio = finalDesiredAudio !== undefined;
            const targetVideoCapability = modelCapabilityConfigFor(config, model).video;
            const hasDeclaredTargetVideo = hasDeclaredModelCapability(config, model, "video");
            const projectedH3Options = projectVideoControlsByCapability(targetVideoCapability, hasDeclaredTargetVideo, saved?.h3Options);
            const allowRememberedDraft = !hasDeclaredTargetVideo || !targetVideoCapability || Boolean(targetVideoCapability.draft?.supported);
            const allowRememberedReturnLastFrame = !hasDeclaredTargetVideo || !targetVideoCapability || Boolean(targetVideoCapability.returnLastFrame?.supported);
            return mediaGeneratorMetadata({
                generationMode: "video",
                ...((prefs.video?.model || model !== preferredModel) && model ? { model } : {}),
                ...(saved?.ratio && normalized.size ? { size: normalized.size } : {}),
                ...(saved?.seconds && normalized.videoSeconds ? { seconds: normalized.videoSeconds } : {}),
                ...(saved?.videoQuality && normalized.vquality ? { vquality: normalized.vquality } : {}),
                ...(includeAudio ? { generateAudio: booleans.videoGenerateAudio } : {}),
                ...(saved?.watermark !== undefined ? { watermark: booleans.videoWatermark } : {}),
                ...(saved?.draft !== undefined && allowRememberedDraft ? { draft: saved.draft } : {}),
                ...(saved?.returnLastFrame !== undefined && allowRememberedReturnLastFrame ? { returnLastFrame: saved.returnLastFrame } : {}),
                ...(saved?.dynamicRange !== undefined ? { videoDynamicRange: resolveVideoDynamicRange(targetVideoCapability, normalized.vquality ?? saved?.videoQuality, saved.dynamicRange) } : {}),
                ...(saved?.arkPrivateAssetUpload !== undefined ? { arkPrivateAssetUpload: saved.arkPrivateAssetUpload } : {}),
                ...(projectedH3Options ? { videoH3Options: projectedH3Options } : {}),
                ...overrides,
            });
        }
    }
    return mediaGeneratorMetadata({ generationMode: mode, ...overrides });
}



export function newCanvasMediaGeneratorMetadata(
    config: AiConfig,
    mode: "image" | "video" | "audio",
    overrides: CanvasNodeMetadata = {},
    preferredRatio?: string,
): CanvasNodeMetadata {
    const metadata = preferredMediaGeneratorMetadata(config, mode, overrides);
    if (mode === "audio" || overrides.size !== undefined || metadata.seedreamMode === "layers") return metadata;

    const model = metadata.model || (mode === "image" ? config.imageModel || defaultConfig.imageModel : config.videoModel || defaultConfig.videoModel);
    if (mode === "video") {
        const video = modelCapabilityConfigFor(config, model).video;
        if (!video) return metadata;
        const preferred = preferredRatio?.trim() || "";
        const remembered = typeof metadata.size === "string" ? metadata.size.trim() : "";
        const effectiveOp = metadata.videoEditOperation || (!preferred ? "text_to_video" : undefined);
        const ratioOptions = {
            resolution: metadata.vquality,
            allowFourKRatios: videoOperationAllowsFourKRatios(metadata.videoEditOperation),
            operation: effectiveOp,
        };
        const supports = (value: string) => {
            const resolved = resolveVideoRatioValue(video, value, ratioOptions);
            return resolved && resolved.trim().toLowerCase() === value.trim().toLowerCase() ? resolved : "";
        };
        const size = (preferred && supports(preferred))
            || (remembered && supports(remembered))
            || resolveVideoRatioValue(video, preferred || remembered, ratioOptions);
        return size ? { ...metadata, size } : metadata;
    }
    const ratio = preferredRatio?.trim() || DEFAULT_CANVAS_GENERATION_RATIO;
    const image = mergedImageCapabilityConfig(config, model);
    if (image.size.parameter === "none") return metadata;
    const size = canvasImageSizeForRatio(image, model, ratio, undefined, metadata.size) || image.size.default;
    return size ? { ...metadata, size } : metadata;
}

function canvasImagePresets(image: ImageCapabilityConfig, model: string) {
    const declared = imageSizePresets(image).filter(({ tier }) => imageTierAvailable(image, tier));
    return declared.length || !seedreamFamily(model) || !image.size.allowCustom
        ? declared
        : seedreamSizePresets(seedreamResolutionTiers(image)).map((preset) => ({ ...preset, tier: preset.tier.toLowerCase() as ImageResolutionTier }));
}

function canvasImageSizeForRatio(image: ImageCapabilityConfig, model: string, ratio: string, tier?: ImageResolutionTier, previousSize = "") {
    const presets = canvasImagePresets(image, model);
    const matching = presets.filter((preset) => preset.ratio === ratio);
    const tierFor = (size: string) => presets.find((preset) => preset.size === size || preset.tier === size.toLowerCase())?.tier;
    const preferredTier = tier || tierFor(previousSize) || tierFor(image.size.default);
    const preset = matching.find((candidate) => candidate.tier === preferredTier) || matching[0];
    return preset ? imagePresetValue(image, preset) : image.size.values.includes(ratio) ? ratio : undefined;
}

export function imageModelSelectionPatch(config: AiConfig, model: string): Partial<CanvasNodeMetadata> {
    const defaults = defaultImageParamsForModel(config, model);
    const clearSeedreamMode = config.seedreamMode === "layers" && !seedreamFamily(model);
    const patch: Partial<CanvasNodeMetadata> = { model, ...defaults, ...(clearSeedreamMode ? { seedreamMode: undefined } : {}) };
    const target = mergedImageCapabilityConfig(config, model);
    if (target.size.parameter === "none" || (!clearSeedreamMode && config.seedreamMode === "layers")) return patch;

    const sourceModel = config.model || config.imageModel;
    const source = mergedImageCapabilityConfig(config, sourceModel);
    const current = canvasImagePresets(source, sourceModel).find(({ size }) => size === config.size)
        || buildImageResolutionOptions([config.size])[0];
    const ratio = current?.ratio || config.size;
    const namedTier = seedreamResolutionTiers(source).find((tier) => tier === config.size);
    const adaptive = ratio === "auto" || Boolean(seedreamFamily(sourceModel) && namedTier);
    let size = canvasImageSizeForRatio(target, model, ratio, current?.tier);
    if (adaptive && seedreamFamily(model)) {
        const tiers = seedreamResolutionTiers(target);
        size = tiers.find((tier) => tier.toLowerCase() === namedTier?.toLowerCase())
            || tiers.find((tier) => tier === target.size.default)
            || size;
    }
    return { ...patch, size: size || canvasImageSizeForRatio(target, model, DEFAULT_CANVAS_GENERATION_RATIO, current?.tier) || defaults.size };
}

// Replace model-specific fields together so an unsubmitted draft cannot leak into another model.
export function videoModelSelectionPatch(
    config: AiConfig,
    model: string,
    currentSize?: string,
    currentMetadata?: Pick<CanvasNodeMetadata, "videoStartFrameNodeId" | "videoEndFrameNodeId" | "videoEditOperation">,
): Partial<CanvasNodeMetadata> {
    const settings = preferredMediaGeneratorMetadata(config, "video", { model });
    const nextCapability = modelCapabilityConfigFor(config, model).video;
    const ratios = nextCapability?.ratios;
    const rememberedSize = settings.size && (!ratios || ratios.includes(settings.size)) ? settings.size : undefined;
    const size = currentSize && ratios?.includes(currentSize)
        ? currentSize
        : rememberedSize || (nextCapability ? resolveVideoRatioValue(nextCapability, undefined) : settings.size);
    const hasDeclaredVideoCapability = hasDeclaredModelCapability(config, model, "video");
    const nextRefCapabilities = resolveVideoReferenceCapabilities(
        model,
        nextCapability,
        hasDeclaredVideoCapability,
        isBeefTVModelRoute(model, config),
    );
    const clearStandaloneEndFrame = Boolean(
        !currentMetadata?.videoStartFrameNodeId?.trim()
        && currentMetadata?.videoEndFrameNodeId?.trim()
        && hasDeclaredVideoCapability
        && !nextRefCapabilities.lastFrameOnlySupported,
    );
    const clearMiddleFrame = nextRefCapabilities.middleFrameSupport === "unsupported";
    const clearReferenceOrder = nextRefCapabilities.referenceOrderSupport === "unsupported";
    const storedOperation = currentMetadata?.videoEditOperation;
    const clearUnsupportedOperation = Boolean(
        storedOperation
        && hasDeclaredVideoCapability
        && nextCapability?.operations?.length
        && !nextCapability.operations.includes(storedOperation),
    );
    return {
        model, size, seconds: settings.seconds, vquality: settings.vquality,
        generateAudio: settings.generateAudio, watermark: settings.watermark,
        draft: settings.draft, returnLastFrame: settings.returnLastFrame,
        videoDraftTaskId: undefined,
        videoWebSearch: "false",
        videoScenePreset: "none",
        videoDynamicRange: "sdr",
        videoH3Options: settings.videoH3Options, arkPrivateAssetUpload: settings.arkPrivateAssetUpload,
        ...(clearStandaloneEndFrame ? { videoEndFrameNodeId: undefined } : {}),
        ...(clearMiddleFrame ? { videoMiddleFrameNodeId: undefined, videoMiddleFrameTime: undefined } : {}),
        ...(clearReferenceOrder ? { videoReferenceOrder: undefined } : {}),
        ...(clearUnsupportedOperation ? { videoEditOperation: undefined } : {}),
    };
}

/** 兼容性解析可能改选模型，所以每次解析之后都再核对确认过的模型。 */
export function buildConfirmedGenerationConfig(
    config: Parameters<typeof buildGenerationConfig>[0],
    node: Parameters<typeof buildGenerationConfig>[1],
    mode: Parameters<typeof buildGenerationConfig>[2],
    requirements: Parameters<typeof buildGenerationConfig>[3],
    confirmedModelKey?: string,
) {
    const result = buildGenerationConfig(config, node, mode, requirements);
    if (confirmedModelKey !== undefined && (!confirmedModelKey.trim() || result.model !== confirmedModelKey)) {
        throw new Error("当前模型与生成提案不一致。请让助手重新提出生成方案，核对模型后再确认。");
    }
    return result;
}
