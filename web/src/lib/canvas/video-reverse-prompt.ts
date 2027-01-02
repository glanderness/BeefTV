import { nanoid } from "nanoid";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { findAvailableGenerationGroupPosition } from "@/lib/canvas/canvas-generation-layout";
import { isDedicatedMediaToolCapability, type MediaCapabilities } from "@/lib/media-capabilities";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import type { FactOutputMode } from "@/services/api/operations";
import {
    buildReverseCompileCacheKey as buildReverseCompileCacheKeyWithFamily,
    isTemplateOnlyReverseCompile as isTemplateOnlyReverseCompileWithFamily,
    mergeReverseCompileCache,
} from "@/lib/canvas/video-reverse-prompt-cache";
export { mergeReverseCompileCache };
import {
    encodeChannelModel,
    isChannelModelValue,
    modelDisplayName,
    modelOptionLabel,
    modelOptionName,
    resolveModelDisplayNameById,
    type AiConfig,
} from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type FactOutputModeOption = {
    value: FactOutputMode;
    label: string;
    shortLabel: string;
    description: string;
};

export const FACT_OUTPUT_MODE_OPTIONS: readonly FactOutputModeOption[] = [
    {
        value: "video_prompt",
        label: "视频生片提示词",
        shortLabel: "视频提示词",
        description: "按所选模型的写法直接生成可粘贴生片的提示词",
    },
    {
        value: "storyboard_table",
        label: "结构化分镜表",
        shortLabel: "分镜表",
        description: "逐镜头输出时间轴、景别、运镜、画面与声音笔记",
    },
    {
        value: "frame_and_video",
        label: "首帧图 + 视频双词",
        shortLabel: "首帧+视频",
        description: "先用生图模型锁死首帧画风与构图，再图生视频",
    },
    {
        value: "style_dna",
        label: "风格与运镜 DNA",
        shortLabel: "风格 DNA",
        description: "提炼影调、配色、光影、镜头语言与剪辑节奏，跨镜头复用",
    },
    {
        value: "fact_json",
        label: "结构化事实 JSON",
        shortLabel: "事实 JSON",
        description: "输出完整结构化 JSON，供助手或脚本二次处理",
    },
];

export type ReverseTargetModelOption = {
    value: string;
    label: string;
    dialectFamily: string;
    configured: boolean;
};

export type ReverseDialectSpec = {
    family: string;
    shortName: string;
    compactTag: string;
    presetValue: string;
    presetLabel: string;
    primaryTab: boolean;
};

export const REVERSE_DIALECT_SPECS: readonly ReverseDialectSpec[] = [
    {
        family: "seedance-2.5",
        shortName: "Seedance 2.5",
        compactTag: "30s 整数秒分镜",
        presetValue: "seedance-2.5",
        presetLabel: "Seedance 2.5（30s 时间戳分镜）",
        primaryTab: true,
    },
    {
        family: "happywan",
        shortName: "HappyWan",
        compactTag: "45s 连贯长镜",
        presetValue: "happywan",
        presetLabel: "HappyWan（45s 连贯长镜）",
        primaryTab: true,
    },
    {
        family: "minimax-h3",
        shortName: "MiniMax H3",
        compactTag: "15s 英文音画",
        presetValue: "minimax-h3-beeftv",
        presetLabel: "MiniMax H3（15s 英文音画）",
        primaryTab: true,
    },
    {
        family: "kling-4.5",
        shortName: "Kling 4.5",
        compactTag: "45s 长镜重拍",
        presetValue: "kling-4.5-preview",
        presetLabel: "Kling 4.5（45s 长镜重拍）",
        primaryTab: true,
    },
    {
        family: "wan-3.0",
        shortName: "Wan 3.0",
        compactTag: "15s 连贯动作",
        presetValue: "wan-3.0",
        presetLabel: "Wan 3.0（15s 连贯动作）",
        primaryTab: false,
    },
    {
        family: "seedance-2.0",
        shortName: "Seedance 2.0",
        compactTag: "15s 无时间码",
        presetValue: "seedance-2.0",
        presetLabel: "Seedance 2.0（去时间戳 · 15s 自动分段）",
        primaryTab: false,
    },
];

export type ReverseDialectTabGroup = {
    spec: ReverseDialectSpec;
    configured: boolean;
    defaultValue: string;
    variants: ReverseTargetModelOption[];
};

export type ReverseDialectGroupsResult = {
    groups: ReverseDialectTabGroup[];
    primaryTabs: ReverseDialectTabGroup[];
    overflowGroups: ReverseDialectTabGroup[];
    extraConfiguredOptions: ReverseTargetModelOption[];
    allVariants: ReverseTargetModelOption[];
    activeFamily: string;
    activeInPrimaryTabs: boolean;
    activeDisplayName: string;
};

const CANONICAL_TARGET_PRESETS: ReadonlyArray<{ value: string; label: string; dialectFamily: string }> =
    REVERSE_DIALECT_SPECS.map((spec) => ({
        value: spec.presetValue,
        label: spec.presetLabel,
        dialectFamily: spec.family,
    }));

export function inferTargetDialectFamily(rawModel: string): string {
    const lower = modelOptionName(rawModel || "").trim().toLowerCase();
    if (!lower) return "seedance-2.5";
    if (lower.includes("happywan") || lower.includes("happy-wan")) return "happywan";
    if (lower.includes("seedance") && (lower.includes("2.5") || lower.includes("2-5"))) return "seedance-2.5";
    if (lower.includes("seedance")) return "seedance-2.0";
    if (lower.includes("kling-4.5") || lower.includes("kling-4-5")) return "kling-4.5";
    if (lower.includes("kling-4.0") || lower.includes("kling-4-0")) return "kling-4.0";
    if (lower.includes("kling-video-v3") || lower.includes("kling-v3") || lower.includes("kling-3")) return "kling-3.0";
    if (lower.includes("kling")) return "kling";
    if (lower.includes("wan3") || lower.includes("wan-3")) return "wan-3.0";
    if (lower.includes("wan")) return "wan";
    if (lower.includes("hailuo") || lower.includes("minimax") || /\bh3\b/.test(lower)) return "minimax-h3";
    return "generic";
}

export function targetModelBarSummary(rawModel: string): string {
    switch (inferTargetDialectFamily(rawModel)) {
        case "seedance-2.5":
            return "30s 整数秒分镜提示词";
        case "happywan":
            return "45s 连贯长镜提示词";
        case "minimax-h3":
            return "15s 官方英文音画提示词";
        case "kling-4.5":
            return "45s 连续镜头与光影提示词";
        case "wan-3.0":
            return "15s 主体运动与光影提示词";
        case "seedance-2.0":
            return "15s 连贯画面叙述（超长自动拆段）";
        case "kling-3.0":
            return "15s 多镜分拍（仅限自持 Key 或旧画布兼容）";
        default:
            return "通用结构化视频提示词";
    }
}

function variantSortScore(option: ReverseTargetModelOption, preferredModel?: string): number {
    if (preferredModel && option.value === preferredModel) return 0;
    const bare = modelOptionName(option.value).toLowerCase();
    if (bare.includes("flash") || bare.includes("lite") || bare.includes("mini") || bare.includes("fast")) return 2;
    return 1;
}

export function buildReverseDialectGroups(config: AiConfig, currentTargetModel?: string): ReverseDialectGroupsResult {
    const allOptions = buildReverseTargetModelOptions(config);
    const configuredOptions = allOptions.filter((item) => item.configured);
    const knownFamilies = new Set(REVERSE_DIALECT_SPECS.map((spec) => spec.family));
    const currentTrimmed = (currentTargetModel || "").trim();
    const activeFamily = inferTargetDialectFamily(currentTrimmed);

    const groups: ReverseDialectTabGroup[] = REVERSE_DIALECT_SPECS.map((spec) => {
        const variants = configuredOptions
            .filter((item) => item.dialectFamily === spec.family)
            .sort((a, b) => variantSortScore(a, config.videoModel) - variantSortScore(b, config.videoModel));
        const configured = variants.length > 0;
        const defaultValue = variants[0]?.value || spec.presetValue;
        return {
            spec,
            configured,
            defaultValue,
            variants,
        };
    });

    const primaryTabs = groups.filter((group) => group.spec.primaryTab);
    const overflowGroups = groups.filter((group) => !group.spec.primaryTab);
    const extraConfiguredOptions = configuredOptions.filter((item) => !knownFamilies.has(item.dialectFamily));
    const activeInPrimaryTabs = primaryTabs.some((group) => group.spec.family === activeFamily);
    const activeDisplayName = reverseTargetModelDisplayName(config, currentTrimmed) || currentTrimmed;

    return {
        groups,
        primaryTabs,
        overflowGroups,
        extraConfiguredOptions,
        allVariants: configuredOptions,
        activeFamily,
        activeInPrimaryTabs,
        activeDisplayName,
    };
}

export function reverseTargetModelDisplayName(config: AiConfig | null | undefined, rawModel?: string): string {
    const trimmed = (rawModel || "").trim();
    if (!trimmed) return "";
    const bare = modelOptionName(trimmed).trim();
    if (config) {
        if (isChannelModelValue(trimmed)) {
            const display = modelDisplayName(config, trimmed);
            if (display && display !== "系统模型" && display !== bare) return display;
        }
        for (const channel of config.channels || []) {
            if (channel.enabled === false) continue;
            const profile = channel.modelProfiles?.find((item) => item.model === bare);
            if (profile?.displayName?.trim()) return profile.displayName.trim();
        }
    }
    const known = resolveModelDisplayNameById(config, trimmed);
    if (known && known !== bare) return known;
    const preset = CANONICAL_TARGET_PRESETS.find((item) => item.value.toLowerCase() === bare.toLowerCase());
    if (preset) return preset.label.split("（")[0] || preset.label;
    return known || bare;
}

export function buildReverseTargetModelOptions(config: AiConfig): ReverseTargetModelOption[] {
    const configuredEntries: Array<{ value: string; baseLabel: string; dialectFamily: string }> = [];
    const seenValues = new Set<string>();
    const seenFamilies = new Set<string>();
    const labelCounts = new Map<string, number>();

    for (const channel of config.channels || []) {
        if (channel.enabled === false) continue;
        for (const model of channel.models || []) {
            const profile = channel.modelProfiles?.find((item) => item.model === model);
            if (profile?.capability !== "video") continue;
            if (isDedicatedMediaToolCapability(profile.mediaCapabilities as MediaCapabilities | undefined)) continue;
            const value = encodeChannelModel(channel.id, model);
            if (seenValues.has(value)) continue;
            seenValues.add(value);
            const family = inferTargetDialectFamily(model);
            seenFamilies.add(family);
            const baseLabel = reverseTargetModelDisplayName(config, value) || model;
            labelCounts.set(baseLabel, (labelCounts.get(baseLabel) ?? 0) + 1);
            configuredEntries.push({ value, baseLabel, dialectFamily: family });
        }
    }

    const options: ReverseTargetModelOption[] = configuredEntries.map((entry) => ({
        value: entry.value,
        label: (labelCounts.get(entry.baseLabel) ?? 0) > 1 ? modelOptionLabel(config, entry.value) : entry.baseLabel,
        dialectFamily: entry.dialectFamily,
        configured: true,
    }));

    for (const preset of CANONICAL_TARGET_PRESETS) {
        if (seenFamilies.has(preset.dialectFamily)) continue;
        options.push({
            value: preset.value,
            label: preset.label,
            dialectFamily: preset.dialectFamily,
            configured: false,
        });
    }
    return options;
}

export function defaultReverseTargetModel(config: AiConfig): string {
    if (config.videoModel?.trim()) return config.videoModel.trim();
    const configured = buildReverseTargetModelOptions(config).find((item) => item.configured);
    return configured?.value || "seedance-2.5";
}

export function resolveWorkspaceVideoModelForTarget(config: AiConfig, targetModel: string): string {
    const trimmed = targetModel.trim();
    if (!trimmed) return config.videoModel || "";
    const configuredOptions = buildReverseTargetModelOptions(config).filter((item) => item.configured);
    const exact = configuredOptions.find((item) => item.value === trimmed || modelOptionName(item.value).toLowerCase() === trimmed.toLowerCase());
    if (exact) return exact.value;
    const family = inferTargetDialectFamily(trimmed);
    const sameFamily = configuredOptions.find((item) => item.dialectFamily === family);
    if (sameFamily) return sameFamily.value;
    return config.videoModel || configuredOptions[0]?.value || "";
}

export function buildReversePromptResultTitle(
    sourceTitle: string,
    outputMode: FactOutputMode,
    targetModel?: string,
    config?: AiConfig | null,
): string {
    const base = (sourceTitle || "视频").trim().slice(0, 18);
    const modeSpec = FACT_OUTPUT_MODE_OPTIONS.find((item) => item.value === outputMode);
    const modeLabel = modeSpec?.shortLabel || "反推结果";
    if (outputMode === "video_prompt" || outputMode === "frame_and_video") {
        const shortModel = reverseTargetModelDisplayName(config, targetModel).trim();
        return shortModel ? `${base} · ${modeLabel} (${shortModel})` : `${base} · ${modeLabel}`;
    }
    return `${base} · ${modeLabel}`;
}

function resolveClipSecondsForModel(
    config: AiConfig,
    modelOption: string,
    rawSec: number,
    fallbackCapSec: number,
): string {
    const duration = modelOption ? modelCapabilityConfigFor(config, modelOption).video?.duration : undefined;
    const clampedTarget = Math.max(4, Math.min(fallbackCapSec, Math.round(rawSec) || 10));
    const positiveValues = (duration?.values || []).filter((item) => item > 0).sort((a, b) => a - b);
    if (positiveValues.length > 0) {
        return String(positiveValues.find((item) => item >= clampedTarget) ?? positiveValues[positiveValues.length - 1]!);
    }
    const minSec = duration?.min && duration.min > 0 ? duration.min : 4;
    const maxSec = duration?.max && duration.max >= minSec ? duration.max : fallbackCapSec;
    return String(Math.max(minSec, Math.min(maxSec, clampedTarget)));
}

const SUPPORTED_ASPECT_RATIOS: ReadonlyArray<{ label: string; value: number }> = [
    { label: "21:9", value: 21 / 9 },
    { label: "16:9", value: 16 / 9 },
    { label: "4:3", value: 4 / 3 },
    { label: "1:1", value: 1 },
    { label: "3:4", value: 3 / 4 },
    { label: "9:16", value: 9 / 16 },
];

function inferSourceAspectRatio(existingNodes: CanvasNodeData[], sourceNodeId?: string): string | undefined {
    if (!sourceNodeId) return undefined;
    const source = existingNodes.find((item) => item.id === sourceNodeId);
    const width = source?.metadata?.naturalWidth;
    const height = source?.metadata?.naturalHeight;
    if (!width || !height || width <= 0 || height <= 0) return undefined;
    const ratio = width / height;
    let best = SUPPORTED_ASPECT_RATIOS[1]!;
    let bestDiff = Math.abs(Math.log(ratio / best.value));
    for (const candidate of SUPPORTED_ASPECT_RATIOS) {
        const diff = Math.abs(Math.log(ratio / candidate.value));
        if (diff < bestDiff) {
            best = candidate;
            bestDiff = diff;
        }
    }
    return best.label;
}

function resolveClipSizeForModel(
    config: AiConfig,
    modelOption: string,
    preferredRatio?: string,
): string {
    const videoCap = modelOption ? modelCapabilityConfigFor(config, modelOption).video : undefined;
    const values = (videoCap?.ratios || []).filter((item) => item !== "adaptive");
    if (preferredRatio && (values.length === 0 || values.includes(preferredRatio))) {
        return preferredRatio;
    }
    if (values.includes("16:9")) return "16:9";
    if (videoCap?.defaultRatio && videoCap.defaultRatio !== "adaptive") return videoCap.defaultRatio;
    return values[0] || "16:9";
}

export function buildDownstreamVideoNodesFromReversePrompt(
    textNode: CanvasNodeData,
    config: AiConfig,
    existingNodes: CanvasNodeData[] = [],
): { nodes: CanvasNodeData[]; connections: CanvasConnection[] } | null {
    const state = textNode.metadata?.videoReversePrompt;
    if (!state) return null;
    const compiled = state.compiled;
    const resolvedModel = resolveWorkspaceVideoModelForTarget(config, state.targetModel);
    const sourceNode = state.sourceNodeId ? existingNodes.find((item) => item.id === state.sourceNodeId) : undefined;
    const preferredRatio = inferSourceAspectRatio(existingNodes, state.sourceNodeId);
    const sourceDurationMs = sourceNode?.metadata?.durationMs && sourceNode.metadata.durationMs > 0
        ? sourceNode.metadata.durationMs
        : Math.round((state.factIR.mediaMeta.analyzedSec || state.factIR.mediaMeta.durationSec || 0) * 1000);

    const rawParts =
        compiled?.parts && compiled.parts.length > 0
            ? compiled.parts
            : [
                  {
                      partIndex: 1,
                      startSec: 0,
                      endSec: Math.max(5, Math.round(state.factIR.mediaMeta.analyzedSec || state.factIR.mediaMeta.durationSec || 10)),
                      prompt: (compiled?.videoPrompt || textNode.metadata?.content || "").trim(),
                  },
              ];
    const parts = rawParts.filter((part) => part.prompt.trim().length > 0);
    if (parts.length === 0) return null;
    const editedContent = (textNode.metadata?.content || "").trim();
    const compiledText = (compiled?.text || "").trim();
    if (state.outputMode === "video_prompt" && parts.length === 1 && editedContent && compiledText && editedContent !== compiledText) {
        parts[0] = { ...parts[0]!, prompt: editedContent };
    }

    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
    const gapX = 96;
    const gapY = 56;
    const groupHeight = parts.length * spec.height + Math.max(0, parts.length - 1) * gapY;
    const origin = existingNodes.length
        ? findAvailableGenerationGroupPosition(
              existingNodes,
              { x: textNode.position.x + textNode.width + gapX, y: textNode.position.y },
              { width: spec.width, height: groupHeight },
          )
        : { x: textNode.position.x + textNode.width + gapX, y: textNode.position.y };
    const startX = origin.x;
    const baseY = origin.y;
    const nodes: CanvasNodeData[] = [];
    const connections: CanvasConnection[] = [];

    for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i]!;
        const seconds = resolveClipSecondsForModel(
            config,
            resolvedModel,
            part.endSec - part.startSec,
            compiled?.maxClipSec || 15,
        );
        const size = resolveClipSizeForModel(config, resolvedModel, preferredRatio);
        const nodeId = nanoid();
        const partDurationMs =
            part.endSec > part.startSec
                ? Math.round((part.endSec - part.startSec) * 1000)
                : parts.length === 1 && sourceDurationMs > 0
                  ? Math.round(sourceDurationMs)
                  : undefined;
        const title =
            parts.length > 1
                ? `${textNode.title || "反推生片"} · Part ${part.partIndex}`
                : `反推生片 · ${reverseTargetModelDisplayName(config, resolvedModel || state.targetModel) || "视频"}`;
        nodes.push({
            id: nodeId,
            type: CanvasNodeType.Video,
            title: title.slice(0, 36),
            position: { x: startX, y: baseY + i * (spec.height + gapY) },
            width: spec.width,
            height: spec.height,
            metadata: {
                status: "idle",
                model: resolvedModel || undefined,
                prompt: part.prompt,
                composerContent: part.prompt,
                seconds,
                size,
                ...(partDurationMs && partDurationMs > 0 ? { sourceDurationMs: partDurationMs } : {}),
                generateAudio: state.includeAudio ? "true" : "false",
                watermark: "false",
                draft: "false",
                generatedFromNodeId: textNode.id,
            },
        });
        connections.push({ id: nanoid(), fromNodeId: textNode.id, toNodeId: nodeId });
    }

    return { nodes, connections };
}

export function isTemplateOnlyReverseCompile(input: Parameters<typeof isTemplateOnlyReverseCompileWithFamily>[0]): boolean {
    return isTemplateOnlyReverseCompileWithFamily(input, inferTargetDialectFamily);
}

export function buildReverseCompileCacheKey(input: Parameters<typeof buildReverseCompileCacheKeyWithFamily>[0]): string {
    return buildReverseCompileCacheKeyWithFamily(input, inferTargetDialectFamily);
}
