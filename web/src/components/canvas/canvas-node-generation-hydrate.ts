import { resolveReferenceMediaDuration } from "@/lib/reference-media-metadata";
import { canDeriveNodeViaBackend, canUseNativeVideoEditTools, deriveNodeSeparatedAudioViaBackend } from "@/services/video-resource-derive";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CanvasNodeType, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";
import { resolveCanvasColorGradeReference } from "@/lib/canvas/canvas-color-grade";
import { resolveCanvasDrawingReference } from "@/lib/canvas/canvas-drawing-reference";
import { compileCharacterReferencePrompt } from "@/lib/canvas/canvas-character-reference";
import {
    compileEntityReferencePrompt,
    compileEntityVoiceStyle,
    entityCardCover,
    entityCardHasVoice,
    entityCardRepresentations,
    entityCardVoiceSampleResourceId,
    entityRepresentationAnnotation,
    entityVoiceHasBinding,
    normalizeEntityCategory,
    preferredEntityRepresentation,
} from "@/lib/entity-card";
import { audioFileExtension } from "@/lib/character-voice-formats";
import type { ModelReferenceLimits } from "@/lib/model-selection";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { compileBoundMediaReferences, renderAudioCharacterVoiceBindings, renderCharacterReferenceBindings } from "@/lib/canvas/generation-reference-contract";
import { normalizeWorkspaceAssetPayload } from "@/lib/workspace-asset-normalize";
import type { Asset, EntityAsset, EntityCategory } from "@/stores/asset-types";
import type { AiConfig } from "@/stores/use-config-store";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import type { NodeGenerationContext, ResolvedCharacterVoice } from "./canvas-node-generation";

type HydratedEntityRepresentation = {
    key: string;
    role: string;
    label?: string;
    resourceId?: string;
    storageKey?: string;
    url?: string;
    sourceNodeId: string;
};

type HydratedEntityDetail = {
    assetId: string;
    versionId: string;
    title: string;
    category: EntityCategory;
    promptBlock: string;
    representations: HydratedEntityRepresentation[];
    voice?: ResolvedCharacterVoice;
};

export type ExtractVideoAudioReference = (input: {
    videoRef: ReferenceVideo;
    projectId: string;
    clientOperationId: string;
}) => Promise<ReferenceAudio>;

export type ExtractMutedVideoReference = (input: {
    videoRef: ReferenceVideo;
    projectId: string;
    clientOperationId: string;
}) => Promise<ReferenceVideo>;

let registeredVideoAudioExtractor: ExtractVideoAudioReference | null = null;
let registeredMutedVideoExtractor: ExtractMutedVideoReference | null = null;

/** Canvas page registers the audio extractor backed by native Go FFmpeg. */
export function registerVideoAudioReferenceExtractor(extractor: ExtractVideoAudioReference) {
    registeredVideoAudioExtractor = extractor;
}

/** Optional override for muted-video derivation (defaults to backend separate-audio endpoint). */
export function registerMutedVideoReferenceExtractor(extractor: ExtractMutedVideoReference | null) {
    registeredMutedVideoExtractor = extractor;
}

export function isSilentVideoSeparationError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const status = "status" in error ? Number((error as { status?: unknown }).status) : undefined;
    const message = error instanceof Error ? error.message : String((error as { message?: unknown }).message || "");
    if (status !== undefined && !Number.isNaN(status) && status !== 400) return false;
    return /没有音轨|无音轨|no audio/i.test(message);
}

export async function deriveMutedVideoReferenceViaBackend(
    input: {
        videoRef: ReferenceVideo;
        projectId: string;
        clientOperationId: string;
    },
    deps?: {
        canUseNativeTools?: () => boolean;
        separateVideoAudio?: typeof deriveNodeSeparatedAudioViaBackend;
    },
): Promise<ReferenceVideo> {
    const { videoRef, projectId, clientOperationId } = input;
    const node: CanvasNodeData = {
        id: videoRef.id || clientOperationId,
        type: CanvasNodeType.Video,
        title: videoRef.name || "视频",
        position: { x: 0, y: 0 },
        width: 360,
        height: 220,
        metadata: {
            storageKey: videoRef.storageKey,
            content: videoRef.url,
            durationMs: videoRef.durationMs,
        },
    };
    const canUseTools = deps?.canUseNativeTools ?? canUseNativeVideoEditTools;
    if (!canUseTools() || !(node.metadata?.storageKey || node.metadata?.content)) {
        throw new Error("当前环境不支持自动剥离参考视频原声，请先对视频执行「音视频分离」后再引用无声视频");
    }
    const separate = deps?.separateVideoAudio ?? deriveNodeSeparatedAudioViaBackend;
    let derived: Awaited<ReturnType<typeof deriveNodeSeparatedAudioViaBackend>>;
    try {
        derived = await separate(node, {
            idempotencyKey: `stem-video-muted:${projectId}:${node.id}:${clientOperationId}`,
            canvasId: projectId,
        });
    } catch (error) {
        if (isSilentVideoSeparationError(error)) {
            return {
                ...videoRef,
                id: node.id,
                stripAudioFromVideo: undefined,
            };
        }
        throw error;
    }
    if (!derived?.mutedVideo) {
        throw new Error("剥离参考视频原声失败，请重试");
    }
    return {
        ...videoRef,
        id: node.id,
        name: `${node.title || "视频"} · 仅画面`,
        type: derived.mutedVideo.mimeType || videoRef.type || "video/mp4",
        url: derived.mutedVideo.url,
        storageKey: derived.mutedVideo.storageKey,
        bytes: derived.mutedVideo.bytes || videoRef.bytes,
        width: derived.mutedVideo.width || videoRef.width,
        height: derived.mutedVideo.height || videoRef.height,
        durationMs: derived.durationMs || derived.mutedVideo.durationMs || videoRef.durationMs,
        stripAudioFromVideo: undefined,
    };
}

async function deriveVideoAudioReferenceViaBackend(input: {
    videoRef: ReferenceVideo;
    projectId: string;
    clientOperationId: string;
}): Promise<ReferenceAudio> {
    const { videoRef, projectId, clientOperationId } = input;
    const node: CanvasNodeData = {
        id: videoRef.id || clientOperationId,
        type: CanvasNodeType.Video,
        title: videoRef.name || "视频",
        position: { x: 0, y: 0 },
        width: 360,
        height: 220,
        metadata: {
            storageKey: videoRef.storageKey,
            content: videoRef.url,
            durationMs: videoRef.durationMs,
        },
    };
    if (!canDeriveNodeViaBackend(node)) {
        throw new Error("当前环境不支持自动从视频提取参考音轨，请先将视频提取为音频节点后再引用");
    }
    const derived = await deriveNodeSeparatedAudioViaBackend(node, {
        idempotencyKey: `stem-video-audio:${projectId}:${node.id}:${clientOperationId}`,
        canvasId: projectId,
    });
    if (!derived?.audio) {
        throw new Error("从参考视频提取音轨失败，请重试");
    }
    return {
        id: node.id,
        name: `${node.title || "视频"} · 音轨`,
        type: derived.audio.mimeType || "audio/mpeg",
        url: derived.audio.url,
        storageKey: derived.audio.storageKey,
        durationMs: derived.durationMs || derived.audio.durationMs || videoRef.durationMs,
    };
}

export async function hydrateNodeGenerationContext(
    context: NodeGenerationContext,
    projectId: string,
    domainProjectId?: string,
    mode?: CanvasGenerationMode,
    includeCharacterVoiceSamples = false,
    includeCharacterPrompt = true,
    referenceLimits?: ModelReferenceLimits,
    knownAssets?: Asset[],
    extractVideoAudio?: ExtractVideoAudioReference,
    options?: { includeCharacterVoiceStyle?: boolean; extractMutedVideo?: ExtractMutedVideoReference },
) {
    if (context.referenceVideos.some((video) => Boolean(video.stripAudioFromVideo))) {
        const extractor = options?.extractMutedVideo ?? registeredMutedVideoExtractor ?? deriveMutedVideoReferenceViaBackend;
        const referenceVideos = await Promise.all(
            context.referenceVideos.map(async (video) => {
                if (!video.stripAudioFromVideo) return video;
                const sourceFingerprint = video.storageKey || video.url || `${Date.now()}`;
                const muted = await extractor({
                    videoRef: video,
                    projectId,
                    clientOperationId: `video-muted-ref-${video.id}-${sourceFingerprint.slice(-24)}`,
                });
                return {
                    ...muted,
                    id: video.id,
                    stripAudioFromVideo: undefined,
                };
            }),
        );
        context = { ...context, referenceVideos };
    }
    if (context.referenceAudios.some((audio) => Boolean(audio.extractFromVideo))) {
        const extractor = extractVideoAudio ?? registeredVideoAudioExtractor ?? deriveVideoAudioReferenceViaBackend;
        const referenceAudios = await Promise.all(
            context.referenceAudios.map(async (audio) => {
                if (!audio.extractFromVideo) return audio;
                const sourceFingerprint = audio.extractFromVideo.storageKey || audio.extractFromVideo.url || `${Date.now()}`;
                const extracted = await extractor({
                    videoRef: audio.extractFromVideo,
                    projectId,
                    clientOperationId: `video-audio-ref-${audio.id}-${sourceFingerprint.slice(-24)}`,
                });
                return {
                    ...extracted,
                    id: audio.id,
                    sourceNodeId: audio.sourceNodeId,
                };
            }),
        );
        context = { ...context, referenceAudios };
    }
    if (mode === "video" || mode === "audio") {
        const [referenceVideos, referenceAudios] = await Promise.all([
            Promise.all(context.referenceVideos.map((video) => (video.providerAsset ? video : resolveReferenceMediaDuration(video)))),
            Promise.all(context.referenceAudios.map((audio) => (audio.providerAsset ? audio : resolveReferenceMediaDuration(audio)))),
        ]);
        context = { ...context, referenceVideos, referenceAudios };
    }
    let referenceImages = await Promise.all(
        context.referenceImages.map(async (image) => {
            if (image.source?.kind === "drawing") return resolveCanvasDrawingReference(projectId, image);
            if (image.source?.kind === "colorgrade") return resolveCanvasColorGradeReference(image);
            // Backend task preparation consumes these references directly. Reading
            // their preview blob here would make submission wait for the UI cache.
            if (image.providerAsset || resourceIdFromStorageKey(image.storageKey) || /^https?:\/\//i.test(image.url || image.dataUrl)) return image;
            const { imageToDataUrl } = await import("@/services/image-storage");
            return { ...image, dataUrl: await imageToDataUrl(image) };
        }),
    );
    if (!context.characterReferences.length) return { ...context, referenceImages };

    const { getResource, resourceFileUrl, resourceStorageKey } = await import("@/services/api/resources");
    const details = await Promise.all(
        context.characterReferences.map((reference) => resolveEntityDetail(reference, domainProjectId, knownAssets)),
    );

    // 没有可信的能力声明时不知道上游能收几张图：只带每个主体的一张主参考图，补充视图交给用户自己连线，
    // 避免自动塞进用户没选过的素材把请求撑爆。有声明时才按剩余容量用两轮轮询公平分配多视角参考图。
    const remainingBudget = referenceLimits ? Math.max(0, referenceLimits.maxImages - referenceImages.length) : 0;
    const primaryPerDetail = details.map((detail) => preferredEntityRepresentation(detail.representations));
    const supplementsPerDetail = details.map((detail, i) => {
        const used = new Set<string>();
        const primary = primaryPerDetail[i];
        if (primary) used.add(primary.key);
        return detail.representations.filter((item) => {
            if (used.has(item.key)) return false;
            if (detail.category === "character" && !["front", "side", "back", "turnaround_sheet", "primary", "outfit", "expression", "expression_sheet"].includes(item.role)) {
                return false;
            }
            used.add(item.key);
            return true;
        });
    });
    const entityCandidates = details.map((_, i) => [
        ...(primaryPerDetail[i] ? [primaryPerDetail[i]!] : []),
        ...supplementsPerDetail[i]!,
    ]);
    const selected: HydratedEntityRepresentation[] = [];
    if (!referenceLimits) {
        // Undeclared capability: keep 1 preferred cover per entity.
        for (const p of primaryPerDetail) if (p) selected.push(p);
    } else if (remainingBudget > 0) {
        const budgets = entityCandidates.map(() => 0);
        let left = remainingBudget;
        for (let i = 0; i < entityCandidates.length && left > 0; i += 1) {
            if (entityCandidates[i]!.length > 0) {
                budgets[i] = 1;
                left -= 1;
            }
        }
        while (left > 0) {
            let progressed = false;
            for (let i = 0; i < entityCandidates.length && left > 0; i += 1) {
                if (budgets[i]! < entityCandidates[i]!.length) {
                    budgets[i] = budgets[i]! + 1;
                    left -= 1;
                    progressed = true;
                }
            }
            if (!progressed) break;
        }
        let maxBudget = 0;
        for (const b of budgets) if (b > maxBudget) maxBudget = b;
        for (let round = 0; round < maxBudget; round += 1) {
            for (let i = 0; i < entityCandidates.length; i += 1) {
                if (round < budgets[i]! && round < entityCandidates[i]!.length) {
                    selected.push(entityCandidates[i]![round]!);
                }
            }
        }
    }

    const entityBlocks = details.map((detail) => detail.promptBlock).filter(Boolean);
    const resolvedCharacterVersions = details.map((detail) => ({ assetId: detail.assetId, versionId: detail.versionId }));
    const resolvedCharacterVoices = details.flatMap((detail) => (detail.voice ? [detail.voice] : []));

    const usedAudioKeys = new Set<string>(
        context.referenceAudios
            .map((audio) => resourceIdFromStorageKey(audio.storageKey) || audio.url || "")
            .filter(Boolean),
    );
    const voiceSamples: ResolvedCharacterVoice[] = [];
    // 视频模型与支持参考音频的配音模型（如 Seed Audio 1.5）均可直接消费角色卡绑定的声音样本。
    if ((mode === "video" || mode === "audio") && includeCharacterVoiceSamples) {
        resolvedCharacterVoices.forEach((voice) => {
            const sampleKey = voice.sampleResourceId || voice.sampleUrl?.trim() || "";
            if (!sampleKey || usedAudioKeys.has(sampleKey)) return;
            usedAudioKeys.add(sampleKey);
            voiceSamples.push(voice);
        });
    }
    const maxAudios = referenceLimits?.maxAudios ?? 3;
    if (voiceSamples.length > 0 && context.referenceAudios.length + voiceSamples.length > maxAudios) {
        throw new Error(`当前模型参考音频容量不足：已连接 ${context.referenceAudios.length} 个音频，角色声音样本还需要 ${voiceSamples.length} 个名额`);
    }
    const characterVoiceAudios: ReferenceAudio[] = await Promise.all(
        voiceSamples.map(async (voice): Promise<ReferenceAudio> => {
            const sourceNodeId = context.characterReferences.find((reference) => reference.assetId === voice.assetId)?.nodeId;
            if (voice.sampleResourceId) {
                const resource = await getResource(voice.sampleResourceId);
                const extension = audioFileExtension(resource.mimeType, resource.objectKey);
                return resolveReferenceMediaDuration({
                    id: `character-voice-${voice.assetId}`,
                    sourceNodeId,
                    name: `${voice.characterName}-声音样本.${extension}`,
                    type: resource.mimeType || "audio/mpeg",
                    url: resourceFileUrl(voice.sampleResourceId),
                    storageKey: resourceStorageKey(voice.sampleResourceId),
                    durationMs: resource.durationMs,
                    bytes: resource.size,
                } satisfies ReferenceAudio);
            }
            const sampleUrl = voice.sampleUrl!.trim();
            const extension = audioFileExtension("", sampleUrl);
            return resolveReferenceMediaDuration({
                id: `character-voice-${voice.assetId}`,
                sourceNodeId,
                name: `${voice.characterName}-声音样本.${extension}`,
                type: "audio/mpeg",
                url: sampleUrl,
            } satisfies ReferenceAudio);
        }),
    );
    const referenceAudios = [...context.referenceAudios, ...characterVoiceAudios];

    // 音频模式下，只要角色卡已绑定声音样本或预设 voiceKey，或当前模型本身不支持参考图，就跳过角色肖像图回退。
    const audioAllowsEntityImages = !referenceLimits || referenceLimits.maxImages > 0;
    const shouldIncludeEntityImages =
        mode !== "audio" ||
        (audioAllowsEntityImages &&
            !resolvedCharacterVoices.some((voice) => Boolean(voice.voiceKey)) &&
            characterVoiceAudios.length === 0 &&
            context.referenceImages.length === 0 &&
            referenceAudios.length === 0);
    const annotationByImageId = new Map<string, string>();
    const categoryBySourceNodeId = new Map<string, EntityCategory>(
        details.map((detail, index) => [context.characterReferences[index]!.nodeId, detail.category]),
    );
    if (shouldIncludeEntityImages) {
        const maxEntityImages = mode === "audio" ? 1 : (referenceLimits ? remainingBudget : selected.length);
        const entityImages = selected
            .slice(0, Math.max(0, maxEntityImages))
            .map((representation, index) => {
                const storageKey = representation.storageKey || (representation.resourceId ? resourceStorageKey(representation.resourceId) : undefined);
                const dataUrl = storageKey ? "" : (representation.url || "");
                const imageId = `character-reference-${index + 1}`;
                const annotation = entityRepresentationAnnotation(
                    { role: representation.role, label: representation.label },
                    categoryBySourceNodeId.get(representation.sourceNodeId),
                );
                if (annotation) annotationByImageId.set(imageId, annotation);
                return {
                    id: imageId,
                    sourceNodeId: representation.sourceNodeId,
                    name: `character-reference-${index + 1}.png`,
                    type: "image/png",
                    dataUrl,
                    ...(representation.url ? { url: representation.url } : {}),
                    ...(storageKey ? { storageKey } : {}),
                } satisfies ReferenceImage;
            });
        referenceImages = [...referenceImages, ...entityImages];
    }
    const includeCharacterVoiceStyle = mode === "video" && options?.includeCharacterVoiceStyle !== false;
    const voiceBlocks = includeCharacterVoiceStyle ? resolvedCharacterVoices.map(compileResolvedVoicePrompt).filter(Boolean) : [];

    // 角色/主体图可能被普通图片和其他主体的主图隔开；声音样本也可能已作为普通音频连接。
    // 必须从最终发送数组取编号，不能用主体序号推算图片/音频序号。
    const includeAudioBindings = mode === "video" || (mode === "audio" && characterVoiceAudios.length > 0);
    const includeEntityBindings = includeAudioBindings || (mode === "image" && shouldIncludeEntityImages && referenceImages.length > 0);
    const bindingCategoryCounts = { character: 0, environment: 0, prop: 0 };
    const characterBindings = details.map((detail, index) => {
        const reference = context.characterReferences[index]!;
        const role = ++bindingCategoryCounts[detail.category];
        const imageIds = referenceImages.filter((image) => image.sourceNodeId === reference.nodeId).map((image) => image.id);
        const imageAnnotations: Record<string, string> = {};
        for (const imageId of imageIds) {
            const note = annotationByImageId.get(imageId);
            if (note) imageAnnotations[imageId] = note;
        }
        const sampleResourceId = detail.voice?.sampleResourceId;
        const sampleUrl = detail.voice?.sampleUrl?.trim();
        const audioIds = includeAudioBindings && (sampleResourceId || sampleUrl)
            ? referenceAudios
                  .filter((audio) =>
                      sampleResourceId
                          ? resourceIdFromStorageKey(audio.storageKey) === sampleResourceId
                          : Boolean(sampleUrl && audio.url === sampleUrl),
                  )
                  .map((audio) => audio.id)
            : [];
        return {
            role,
            name: detail.title,
            entityCategory: detail.category,
            imageIds,
            ...(Object.keys(imageAnnotations).length ? { imageAnnotations } : {}),
            audioIds,
        };
    });

    return {
        ...context,
        // includeCharacterPrompt=false 时不追加主体视觉/声音文字块，但已发送媒体的身份绑定仍保持完整。
        prompt: [context.prompt.trim(), ...(includeCharacterPrompt ? [...entityBlocks, ...voiceBlocks] : [])].filter(Boolean).join("\n\n"),
        characterReferenceBindings: includeEntityBindings ? characterBindings : undefined,
        ...(includeEntityBindings && mode === "image" ? { imageEntityBindingHeader: true } : {}),
        referenceImages,
        referenceAudios,
        resolvedCharacterVersions,
        resolvedCharacterVoices,
        imageCount: referenceImages.length,
        audioCount: referenceAudios.length,
    };
}

async function resolveEntityDetail(
    reference: { nodeId: string; assetId: string; requestedVersionId?: string },
    domainProjectId?: string,
    knownAssets?: Asset[],
): Promise<HydratedEntityDetail> {
    const unified = await loadUnifiedEntityAsset(reference.assetId, knownAssets);
    const isUnifiedEntity = Boolean(unified && !unified.primaryVersionId);
    const hasUnifiedContent = Boolean(
        unified && isUnifiedEntity && (
            !domainProjectId
            || entityCardRepresentations(unified).length > 0
            || Boolean(entityCardCover(unified))
            || entityCardHasVoice(unified)
            || normalizeEntityCategory(unified.category) !== "character"
        ),
    );
    if (unified && hasUnifiedContent) {
        return hydratedDetailFromEntityAsset(unified, reference.nodeId);
    }

    if (domainProjectId) {
        try {
            const { getProjectCharacter } = await import("@/services/api/projects");
            const detail = await getProjectCharacter(domainProjectId, reference.assetId);
            const language = stringField(detail.character.definition.voiceLanguage) || stringField(detail.character.voice?.profile.language);
            const voiceAge = stringField(detail.character.definition.voiceAge);
            const timbre = stringField(detail.character.definition.voiceTimbre) || stringField(detail.character.voice?.profile.timbre);
            const deliveryInstructions = stringField(detail.character.voice?.instructions);
            const sampleResourceId = stringField(detail.character.voice?.profile.sampleResourceId);
            const voiceKey = stringField(detail.character.voice?.profile.voiceKey);
            const speakingStyle = compileEntityVoiceStyle(
                { language, voiceAge, timbre, instructions: deliveryInstructions },
                detail.character.definition,
            );
            const voice = detail.character.voice || speakingStyle
                ? {
                      assetId: detail.asset.id,
                      versionId: detail.character.versionId,
                      characterName: detail.asset.title,
                      voiceKey,
                      sampleResourceId: sampleResourceId || undefined,
                      language: language || undefined,
                      voiceAge: voiceAge || undefined,
                      timbre: timbre || undefined,
                      deliveryInstructions: deliveryInstructions || undefined,
                      instructions: speakingStyle,
                  } satisfies ResolvedCharacterVoice
                : undefined;
            return {
                assetId: detail.asset.id,
                versionId: detail.character.versionId,
                title: detail.asset.title,
                category: "character",
                promptBlock: compileCharacterReferencePrompt(detail.asset.title, detail.character.definition),
                representations: detail.character.representations.map((item) => ({
                    key: `res:${item.resourceId}`,
                    role: item.role,
                    resourceId: item.resourceId,
                    sourceNodeId: reference.nodeId,
                })),
                voice,
            };
        } catch (error) {
            // 独立主体卡（含无图草稿卡或跨项目卡）不在当前项目角色关联表中时，回退使用统一主体卡自身数据。
            if (unified && isUnifiedEntity) {
                return hydratedDetailFromEntityAsset(unified, reference.nodeId);
            }
            throw error;
        }
    }

    if (unified) {
        return hydratedDetailFromEntityAsset(unified, reference.nodeId);
    }
    throw new Error(`找不到主体卡 ${reference.assetId}，请确认该主体卡未被删除`);
}

async function loadUnifiedEntityAsset(assetId: string, knownAssets?: Asset[]): Promise<EntityAsset | null> {
    const fromKnown = knownAssets?.find((item): item is EntityAsset => item.id === assetId && item.kind === "entity");
    if (fromKnown) return fromKnown;
    try {
        const { useAssetStore } = await import("@/stores/use-asset-store");
        const fromStore = useAssetStore.getState().assets.find((item): item is EntityAsset => item.id === assetId && item.kind === "entity");
        if (fromStore) return fromStore;
    } catch {
        // Ignore store access issues in minimal test environments.
    }
    try {
        const { getWorkspaceAsset } = await import("@/services/api/workspace-data");
        const res = await getWorkspaceAsset(assetId);
        const normalized = normalizeWorkspaceAssetPayload(res.asset);
        return normalized.kind === "entity" ? normalized : null;
    } catch {
        return null;
    }
}

function hydratedDetailFromEntityAsset(entity: EntityAsset, sourceNodeId: string): HydratedEntityDetail {
    const category = normalizeEntityCategory(entity.category);
    const reps = entityCardRepresentations(entity).map((rep, index): HydratedEntityRepresentation => {
        const resourceId = rep.resourceId?.trim() || resourceIdFromStorageKey(rep.storageKey) || undefined;
        return {
            key: resourceId ? `res:${resourceId}` : `url:${rep.url || index}`,
            role: rep.role || "primary",
            label: rep.label?.trim() || undefined,
            resourceId,
            storageKey: rep.storageKey,
            url: rep.url,
            sourceNodeId,
        };
    });
    const voiceBinding = category === "character" ? entity.data.voice : undefined;
    const sampleResourceId = entityCardVoiceSampleResourceId(voiceBinding);
    const sampleUrl = !sampleResourceId ? stringField(voiceBinding?.sampleUrl) : "";
    const voiceKey = stringField(voiceBinding?.voiceKey);
    const language = stringField(voiceBinding?.language) || stringField(entity.data.definition.voiceLanguage);
    const voiceAge = stringField(voiceBinding?.voiceAge) || stringField(entity.data.definition.voiceAge);
    const timbre = stringField(voiceBinding?.timbre) || stringField(entity.data.definition.voiceTimbre);
    const deliveryInstructions = stringField(voiceBinding?.instructions);
    const speakingStyle = category === "character" ? compileEntityVoiceStyle(voiceBinding, entity.data.definition) : "";
    // 音频样本/预设音色用于绑定真实声音；即便未绑音频样本，说话风格仍可用于指导视频对白与配音语气。
    const hasVoiceBinding = entityVoiceHasBinding(voiceBinding);
    const versionId = entity.primaryVersionId || entity.updatedAt || "unified-v1";
    const voice: ResolvedCharacterVoice | undefined = hasVoiceBinding || speakingStyle
        ? {
              assetId: entity.id,
              versionId,
              characterName: entity.title,
              voiceKey,
              sampleResourceId,
              ...(sampleUrl ? { sampleUrl } : {}),
              language: language || undefined,
              voiceAge: voiceAge || undefined,
              timbre: timbre || undefined,
              deliveryInstructions: deliveryInstructions || undefined,
              instructions: speakingStyle,
          }
        : undefined;

    return {
        assetId: entity.id,
        versionId,
        title: entity.title,
        category,
        promptBlock: compileEntityReferencePrompt(entity),
        representations: reps,
        voice,
    };
}

function supportsOmniVideoReferences(config: AiConfig | undefined, operation?: string): boolean {
    if (!config) return false;
    const videoCapability = modelCapabilityConfigFor(config, config.model).video;
    return operation === "reference_to_video"
        && Boolean(videoCapability?.operations.includes("reference_to_video") && ((videoCapability.references.maxVideos ?? 0) > 0 || (videoCapability.references.maxAudios ?? 0) > 0));
}

/** Resolve bound references against the connected shelf order so @图片N always matches the shelf. */
export function compileNodeGenerationReferences<T extends NodeGenerationContext>(context: T, config: AiConfig, operation?: string): T {
    const omniVideoReferences = supportsOmniVideoReferences(config, operation);
    const compiled = compileBoundMediaReferences(context);
    if (omniVideoReferences && context.characterReferenceBindings?.length) {
        return { ...compiled, prompt: `${renderCharacterReferenceBindings(context.characterReferenceBindings, compiled)}\n\n${compiled.prompt}` };
    }
    if (context.imageEntityBindingHeader && context.characterReferenceBindings?.length) {
        const imageBindings = context.characterReferenceBindings.filter((b) => b.imageIds.length > 0);
        if (imageBindings.length > 0) {
            return { ...compiled, prompt: `${renderCharacterReferenceBindings(imageBindings, compiled)}\n\n${compiled.prompt}` };
        }
    }
    return compiled;
}

/**
 * 主提交与失败重试共用的参考上下文收尾入口，确保 image / video / audio
 * 三种模态的绑定头与媒体槽位编译始终同源，不再各自分叉。
 */
export function finalizeNodeGenerationContext<T extends NodeGenerationContext>(input: {
    context: T;
    mode: CanvasGenerationMode;
    config: AiConfig;
    videoOperation?: string;
    prependAudioCharacterBindings?: boolean;
}): T {
    const { context, mode, config, videoOperation, prependAudioCharacterBindings } = input;
    if (mode === "video") {
        return compileNodeGenerationReferences(context, config, videoOperation);
    }
    if (mode === "image" && context.imageEntityBindingHeader && context.characterReferenceBindings?.length) {
        if (context.boundMediaMentions !== undefined) {
            return compileNodeGenerationReferences(context, config);
        }
        const imageBindings = context.characterReferenceBindings.filter((b) => b.imageIds.length > 0);
        if (imageBindings.length > 0) {
            return { ...context, prompt: `${renderCharacterReferenceBindings(imageBindings, context)}\n\n${context.prompt}` };
        }
    }
    if (mode === "audio" && prependAudioCharacterBindings) {
        const audioBindingsNote = renderAudioCharacterVoiceBindings(context.characterReferenceBindings || [], context);
        if (audioBindingsNote) {
            return { ...context, prompt: [audioBindingsNote, context.prompt].filter(Boolean).join("\n\n") };
        }
    }
    return context;
}

function compileResolvedVoicePrompt(voice: ResolvedCharacterVoice) {
    const style = voice.instructions.trim();
    if (!style) return "";
    return `【角色声音：${voice.characterName}】\n说话风格：${style}`;
}

function stringField(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
