import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-config";
import { imageEditPlan } from "@/lib/canvas/canvas-image-edit-plan";
import { canConvertCanvasVideoDraft, resolveCanvasVideoDraftSeconds } from "@/lib/canvas/canvas-video-draft";
import { isMidjourneyImageModel, resolveMidjourneyEffectiveSize } from "@/lib/midjourney-image";
import { modelCapabilityConfigFor, normalizeImageValue, normalizeVideoValue, resolveVideoDynamicRange, type ImageCapabilityConfig, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { defaultImageParamsForModel, mergedImageCapabilityConfig, normalizeMaskEditQuality, normalizeMaskEditSize, resolveMaskEditModel } from "@/lib/model-selection";
import { normalizeVideoGenerationCount } from "@/lib/video-generation-options";
import { estimateGenerationCost, type CostEstimate, type CostEstimateTarget, type GenerationCostEstimate } from "@/services/api/cost-estimate";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasBatchRow, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";

export type InlineCostDisplay = {
    label: string;
    tooltip: string;
};

function cleanParameters(parameters: Record<string, string | undefined>): Record<string, string> {
    return Object.fromEntries(
        Object.entries(parameters).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== ""),
    );
}

function positiveDurationSeconds(value: number | undefined): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
    return Math.round(value * 100) / 100;
}

function normalizeCostOperation(operation: string | undefined): string | undefined {
    const trimmed = operation?.trim().toLowerCase();
    return trimmed || undefined;
}

export function effectiveEstimateOutputFormat(config: AiConfig): string | undefined {
    const raw = config.outputFormat?.trim();
    if (!raw) return undefined;
    const normalized = raw.toLowerCase();
    if (config.transparentBackground === "true" && (normalized === "jpeg" || normalized === "jpg" || normalized === "svg")) {
        return "png";
    }
    return normalized;
}

/**
 * 直接读取服务端 generation.estimate 给出的结构化紧凑标签与完整说明，不在客户端复写舍入或解析文案。
 */
export function formatInlineCostEstimate(
    estimate: CostEstimate | null | undefined,
    options?: { hideVariableRate?: boolean },
): InlineCostDisplay | null {
    if (!estimate) return null;
    if (estimate.variable && options?.hideVariableRate) return null;
    const label = estimate.label?.trim() || "";
    if (!label) return null;
    const tooltip = estimate.text?.trim() || label;
    return { label, tooltip };
}

const THIRD_PARTY_CHANNEL_COST_DISPLAY: InlineCostDisplay = {
    label: "第三方渠道计费",
    tooltip: "第三方渠道由服务商另行计费，BeefTV 不显示官方估价",
};

/**
 * 提示词面板底部的价格展示：官方渠道无报价时保持静默；第三方渠道无官方估价时明确说明由服务商计费。
 */
export function resolveInlineCostDisplay({
    estimate,
    previousEstimate,
    costRefreshing,
    isOfficialBeefTVChannel,
    hasConfiguredModel = true,
    loading = false,
}: {
    estimate: CostEstimate | null | undefined;
    previousEstimate?: CostEstimate | null;
    costRefreshing?: boolean;
    isOfficialBeefTVChannel: boolean;
    hasConfiguredModel?: boolean;
    loading?: boolean;
}): InlineCostDisplay | null {
    const display = formatInlineCostEstimate(estimate || previousEstimate);
    if (!display) return isOfficialBeefTVChannel || !hasConfiguredModel || loading ? null : THIRD_PARTY_CHANNEL_COST_DISPLAY;
    if (!costRefreshing) return display;
    const previous = formatInlineCostEstimate(previousEstimate);
    return { ...display, tooltip: `正在更新，上一笔预估为 ${previous?.label || display.label}` };
}

export type EffectiveAudioCostTarget = {
    modelKey: string;
    kind: "audio" | "video";
    seconds?: number;
    allowEmptyPrompt?: boolean;
};

export function mediaToolCostTarget({
    modelKey,
    kind,
    durationMs,
    text,
}: {
    modelKey: string | undefined;
    kind: "audio" | "video";
    durationMs?: number;
    text?: string;
}): CostEstimateTarget | null {
    const trimmed = modelKey?.trim() || "";
    if (!trimmed) return null;
    const seconds =
        typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0
            ? String(Math.round((durationMs / 1000) * 100) / 100)
            : undefined;
    const parameters = cleanParameters({ count: "1", seconds });
    if (kind === "video") {
        return { modelKey: trimmed, kind: "video", parameters };
    }
    const trimmedText = text?.trim();
    return {
        modelKey: trimmed,
        kind: "audio",
        parameters,
        ...(trimmedText ? { text: trimmedText } : {}),
    };
}

export function canvasNodeCostTarget({
    mode,
    config,
    referenceImages,
    referenceVideos,
    referenceVideoSeconds,
    sourceDurationSeconds,
    operation,
    prompt = "",
    effectiveAudioTarget,
}: {
    mode: CanvasGenerationMode;
    config: AiConfig;
    referenceImages: number;
    referenceVideos: number;
    referenceVideoSeconds?: number;
    sourceDurationSeconds?: number;
    operation?: string;
    prompt?: string;
    effectiveAudioTarget?: EffectiveAudioCostTarget;
}): CostEstimateTarget | null {
    const modelKey = config.model.trim();
    if (!modelKey || (mode !== "image" && mode !== "video" && mode !== "audio")) return null;
    if (mode === "audio") {
        const targetModel = effectiveAudioTarget?.modelKey?.trim() || modelKey;
        const targetKind = effectiveAudioTarget?.kind ?? "audio";
        const seconds =
            typeof effectiveAudioTarget?.seconds === "number" && Number.isFinite(effectiveAudioTarget.seconds) && effectiveAudioTarget.seconds > 0
                ? String(Math.round(effectiveAudioTarget.seconds * 100) / 100)
                : undefined;
        const parameters = cleanParameters({ count: "1", seconds });
        if (targetKind === "video") {
            return { modelKey: targetModel, kind: "video", parameters };
        }
        const text = prompt.trim();
        if (!text && !effectiveAudioTarget?.allowEmptyPrompt) return null;
        return { modelKey: targetModel, kind: "audio", parameters, ...(text ? { text } : {}) };
    }
    if (mode === "image") {
        const effectiveSize = isMidjourneyImageModel(modelKey)
            ? resolveMidjourneyEffectiveSize(prompt, config.size, mergedImageCapabilityConfig(config, modelKey).size.presets) || config.size
            : config.size;
        return {
            modelKey,
            kind: "image",
            parameters: cleanParameters({
                size: effectiveSize,
                quality: config.quality,
                outputFormat: effectiveEstimateOutputFormat(config),
                count: config.count,
                seedreamMode: config.seedreamMode,
                seedreamMaxImages: config.seedreamMaxImages,
            }),
            referenceImages: Math.max(0, referenceImages),
        };
    }
    const resolvedVideoDynamicRange = resolveVideoDynamicRange(
        modelCapabilityConfigFor(config, modelKey).video,
        config.vquality,
        config.videoDynamicRange,
    );
    const target: CostEstimateTarget = {
        modelKey,
        kind: "video",
        parameters: cleanParameters({
            vquality: config.vquality,
            seconds: config.videoSeconds,
            count: String(normalizeVideoGenerationCount(config.count)),
            videoDynamicRange: resolvedVideoDynamicRange === "hdr" ? "hdr" : undefined,
        }),
        referenceImages: Math.max(0, referenceImages),
        referenceVideos: Math.max(0, referenceVideos),
    };
    const normalizedRefSeconds = positiveDurationSeconds(referenceVideoSeconds);
    const normalizedSourceSeconds = positiveDurationSeconds(sourceDurationSeconds);
    const normalizedOperation = normalizeCostOperation(operation);
    if (normalizedRefSeconds !== undefined) target.referenceVideoSeconds = normalizedRefSeconds;
    if (normalizedSourceSeconds !== undefined) target.sourceDurationSeconds = normalizedSourceSeconds;
    if (normalizedOperation) target.operation = normalizedOperation;
    return target;
}

export function imageEditCostTarget({
    config,
    node,
    overrides,
    referenceImages = 1,
}: {
    config: AiConfig;
    node?: CanvasNodeData | null;
    overrides?: Partial<Pick<AiConfig, "model" | "imageModel" | "size" | "quality" | "count" | "transparentBackground" | "outputFormat">>;
    referenceImages?: number;
}): CostEstimateTarget | null {
    const base = buildGenerationConfig(config, node ?? undefined, "image");
    const requestedModel = overrides?.model || overrides?.imageModel || base.model;
    const selectedModel = resolveMaskEditModel(
        { ...config, ...base, imageModel: config.imageModel || base.imageModel, imageModels: config.imageModels, models: config.models },
        requestedModel,
    );
    if (!selectedModel) return null;
    const modelDefaults = defaultImageParamsForModel(base, selectedModel);
    const profile = modelCapabilityConfigFor(base, selectedModel).image;
    if (!profile || profile.references.maxImages === 0) return null;
    const count = imageEditPlan(profile, Number(overrides?.count || 1)).count;
    const rawSize = overrides?.size || node?.metadata?.size || modelDefaults.size;
    const resolvedConfig: AiConfig = {
        ...base,
        ...overrides,
        model: selectedModel,
        imageModel: selectedModel,
        quality: normalizeMaskEditQuality(
            overrides?.quality || node?.metadata?.quality || base.quality || modelDefaults.quality,
            rawSize,
            profile.quality?.supported ? profile.quality.values : [],
            modelDefaults.quality,
        ),
        count: String(count),
        size: normalizeMaskEditSize(rawSize, profile.size?.values ?? [], modelDefaults.size, Boolean(overrides?.size) && Boolean(profile.size?.allowCustom)),
    };
    return canvasNodeCostTarget({ mode: "image", config: resolvedConfig, referenceImages, referenceVideos: 0 });
}

export function creationComposerCostTarget({
    mode,
    model,
    imageProfile,
    videoProfile,
    ratio,
    quality,
    count,
    seconds,
    videoQuality,
    videoDynamicRange,
    referenceImages,
    referenceVideos,
}: {
    mode: "text" | "image" | "video";
    model: string;
    imageProfile: ImageCapabilityConfig;
    videoProfile: VideoCapabilityConfig;
    ratio: string;
    quality: string;
    count: string;
    seconds: string;
    videoQuality: string;
    videoDynamicRange?: string;
    referenceImages: number;
    referenceVideos: number;
}): CostEstimateTarget | null {
    const modelKey = model.trim();
    if (!modelKey || (mode !== "image" && mode !== "video")) return null;
    if (mode === "image") {
        const normalized = normalizeImageValue(imageProfile, { size: ratio, quality, count });
        return {
            modelKey,
            kind: "image",
            parameters: cleanParameters({
                size: normalized.size || ratio,
                quality: normalized.quality || quality,
                count: normalized.count || count,
            }),
            referenceImages: Math.max(0, referenceImages),
        };
    }
    const normalized = normalizeVideoValue(videoProfile, { seconds, ratio, resolution: videoQuality });
    const resolvedDynamicRange = resolveVideoDynamicRange(videoProfile, normalized.resolution ?? videoQuality, videoDynamicRange);
    return {
        modelKey,
        kind: "video",
        parameters: cleanParameters({
            vquality: (normalized.resolution ?? videoQuality).replace(/p$/i, ""),
            seconds: normalized.seconds || seconds,
            count: "1",
            videoDynamicRange: resolvedDynamicRange === "hdr" ? "hdr" : undefined,
        }),
        referenceImages: Math.max(0, referenceImages),
        referenceVideos: Math.max(0, referenceVideos),
    };
}

export function batchTableCostTargets(
    config: AiConfig,
    rows: CanvasBatchRow[],
    nodes: CanvasNodeData[],
): CostEstimateTarget[] {
    const imageModel = buildGenerationConfig(config, undefined, "image").model;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return rows.map((row) => {
        const existing = row.outputNodeId ? byId.get(row.outputNodeId) : undefined;
        const outputNode = existing && existing.type === CanvasNodeType.Image
            ? ({ ...existing, metadata: { ...existing.metadata, model: imageModel } } as CanvasNodeData)
            : undefined;
        const generation = buildGenerationConfig(config, outputNode, "image");
        return {
            modelKey: generation.model,
            kind: "image",
            parameters: cleanParameters({
                size: generation.size,
                quality: generation.quality,
                outputFormat: effectiveEstimateOutputFormat(generation),
                count: generation.count,
                seedreamMode: generation.seedreamMode,
                seedreamMaxImages: generation.seedreamMaxImages,
            }),
            referenceImages: row.inputNodeIds.filter(Boolean).length,
        };
    });
}

export function draftToFinalCostTarget(
    node: CanvasNodeData | null | undefined,
    modelOverride?: string,
): CostEstimateTarget | null {
    if (!node || !canConvertCanvasVideoDraft(node)) return null;
    const modelKey = (modelOverride || node.metadata?.model || "").trim();
    if (!modelKey) return null;
    const seconds = resolveCanvasVideoDraftSeconds(node);
    // 时长未知（如智能时长 -1 且未落 durationMs）时显式传 "0"，避免服务端回退到模型默认 4s/5s 虚报具体金额。
    return {
        modelKey,
        kind: "video",
        operation: "draft_to_final",
        parameters: cleanParameters({
            vquality: "1080p",
            seconds: seconds ?? "0",
            count: "1",
        }),
        referenceImages: 0,
        referenceVideos: 0,
    };
}

const BATCH_ESTIMATE_FALLBACK_TEXT = "预计费用：暂时算不出，按所选渠道实际计费";

export async function estimateBatchCostSummaryText(
    targets: CostEstimateTarget[],
    signal?: AbortSignal,
    fetcher: (batch: CostEstimateTarget[], abortSignal?: AbortSignal) => Promise<GenerationCostEstimate> = estimateGenerationCost,
): Promise<string> {
    if (!targets.length || signal?.aborted) return BATCH_ESTIMATE_FALLBACK_TEXT;
    try {
        const result = await fetcher(targets, signal);
        return result?.summary?.text?.trim() || BATCH_ESTIMATE_FALLBACK_TEXT;
    } catch {
        return BATCH_ESTIMATE_FALLBACK_TEXT;
    }
}
