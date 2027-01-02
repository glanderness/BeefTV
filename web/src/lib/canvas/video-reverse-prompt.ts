import { nanoid } from "nanoid";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { computeFrameBoundsForChildren } from "@/lib/canvas/canvas-frame";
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
        compactTag: "45s 换人/换景",
        presetValue: "happywan",
        presetLabel: "HappyWan（45s 元素替换 / 风格迁移）",
        primaryTab: true,
    },
    {
        family: "minimax-h3",
        shortName: "MiniMax H3",
        compactTag: "15s 英文音画",
        presetValue: "minimax-h3-beeftv",
        presetLabel: "MiniMax H3（15s Ref2VA / I2VA 音画同出）",
        primaryTab: true,
    },
    {
        family: "kling-4.5",
        shortName: "Kling 4.5",
        compactTag: "45s 首尾帧重拍",
        presetValue: "kling-4.5-preview",
        presetLabel: "Kling 4.5（45s 借壳重拍 · 仅图文/首尾帧）",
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

export function targetModelDialectHint(rawModel: string): string {
    switch (inferTargetDialectFamily(rawModel)) {
        case "seedance-2.5":
            return "单段建议 ≤29.8s（自动连入原视频作全能参考），保留整数秒分镜；新建节点默认静音，要声请开「有声」；Flash 版不支持原生 draft 转正片。";
        case "seedance-2.0":
            return "自动去除时间码改写为连贯画面叙述；原片超过 15 秒时自动拆为 Part 1 / Part 2。";
        case "happywan":
            return "单段建议 ≤44.8s（45s 约 1–2 小时）：仅换主角走元素替换，明确换世界观/场景/画风自动切全能参考；欧美经典动画若遇上游风控请改走 Seedance 2.5 或 H3。";
        case "kling-4.5":
            return "适合 45 秒内借壳重拍（大场面/情绪推进），仅支持图文与首尾帧，请勿连入参考视频。";
        case "kling-3.0":
            return "仅限 BYOK 或旧画布兼容：按 Kling 多镜头（Shot 1 / Shot 2…）结构编排运镜与动作，超 15 秒自动分段。";
        case "wan-3.0":
            return "聚焦 15 秒内主体运动、光影层次与连贯镜头描述，超长自动分段。";
        case "minimax-h3":
            return "默认按官方 Ref2VA 6 字段编译（配合 ≤14.8s 无声原片 + 锚点卡免重绘直出）；开启「同机位重绘首帧」则切为 base-en 3 字段 I2VA。多段无配乐请保持 non_diegetic_music: N/A，勿写 no background music。";
        default:
            return "输出结构清晰、去冗余的通用视频生成提示词，可按需一键切换其他模型方言。";
    }
}

export function targetModelBarSummary(
    rawModel: string,
    opts?: { preserveComposition?: boolean; hasReplacement?: boolean },
): string {
    const preserve = Boolean(opts?.preserveComposition);
    const replacing = Boolean(opts?.hasReplacement);
    switch (inferTargetDialectFamily(rawModel)) {
        case "seedance-2.5":
            if (preserve) return "30s 整数秒分镜 · 同机位重绘首帧模式，建组不自动连入原视频";
            if (replacing) return "30s 全能参考 · 建组自动连原片，换品默认切「仅画面」防串音";
            return "30s 整数秒分镜 · 建组自动连原片参考运镜，填替换目标可一键换主角/商品";
        case "happywan":
            if (preserve) return "45s 图生重绘模式 · 先锁首帧再出片，不自动连入原视频";
            return "45s @视频1 指令 · 只换主角走元素替换，填新场景自动切全能参考";
        case "minimax-h3":
            if (preserve) return "15s 官方英文图生音画 · 先锁首帧再出片，不连参考视频";
            if (replacing) return "15s 官方英文参考生视频 · 6 段式参考替换，超 14.8 秒自动按换场分段";
            return "15s 官方英文结构 · 填替换目标自动切参考生视频，勾「同机位首帧」切图生视频";
        case "kling-4.5":
            return "45s 借壳重拍 · 纯图文与首尾帧写法，建组不连参考视频";
        case "wan-3.0":
            return "15s 连贯动作 · 主体运动与光影连续描述，超 15 秒自动分段";
        case "seedance-2.0":
            return "15s 连贯叙述 · 自动去除时间码，原片超 15 秒自动拆段";
        case "kling-3.0":
            return "15s 多镜分拍（Shot 1 / Shot 2）· 仅限自持 Key 或旧画布兼容";
        default:
            return "通用结构化提示词 · 点上方模型标签可 ¥0 切换对应写法";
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
    preferAdaptive: boolean,
): string {
    const duration = modelOption ? modelCapabilityConfigFor(config, modelOption).video?.duration : undefined;
    if (preferAdaptive && duration?.values?.includes(-1)) return "-1";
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
    preferAdaptive: boolean,
    preferredRatio?: string,
    avoidAdaptive?: boolean,
): string {
    const videoCap = modelOption ? modelCapabilityConfigFor(config, modelOption).video : undefined;
    const values = videoCap?.ratios || [];
    if (avoidAdaptive && preferredRatio && (values.length === 0 || values.includes(preferredRatio))) {
        return preferredRatio;
    }
    if (preferAdaptive && values.includes("adaptive")) return "adaptive";
    if (preferredRatio && values.includes(preferredRatio)) return preferredRatio;
    if (values.includes("16:9")) return "16:9";
    if (videoCap?.defaultRatio && !(avoidAdaptive && videoCap.defaultRatio === "adaptive")) return videoCap.defaultRatio;
    const nonAdaptive = avoidAdaptive ? values.find((item) => item !== "adaptive") : undefined;
    return nonAdaptive || values[0] || (preferAdaptive && !avoidAdaptive ? "adaptive" : "16:9");
}

const STUDIO_TRADEMARK_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
    [/\b(?:disney\s*\/\s*pixar|pixar\s*\/\s*disney)\b/gi, "stylized 3D animated cinema"],
    [/\bpixar(?:-style|\s+style)?\b/gi, "stylized 3D animated feature"],
    [/\bdisney(?:-style|\s+style)?\b/gi, "classic expressive 3D animated"],
    [/\bdreamworks(?:-style|\s+style)?\b/gi, "dynamic stylized 3D animated"],
    [/\bstudio\s+ghibli(?:-style|\s+style)?\b|\bghibli(?:-style|\s+style)?\b/gi, "hand-painted whimsical cel animation"],
    [/皮克斯(?:风格|风)?/g, "细腻质感 3D 动画电影风"],
    [/迪士尼(?:风格|风)?/g, "精致戏剧感 3D 动画风"],
    [/梦工厂(?:风格|风)?/g, "高动态 3D 卡通动画风"],
    [/吉卜力(?:风格|风)?/g, "手绘水彩治愈系二维动画风"],
];

function sanitizeStudioTrademarkTerms(text: string): string {
    let out = text;
    for (const [re, replacement] of STUDIO_TRADEMARK_REPLACEMENTS) {
        out = out.replace(re, replacement);
    }
    return out;
}

const WORLD_SWAP_RETENTION_RE =
    /(?:保留原?(?:场景|背景|环境)|(?:原?(?:场景|背景|环境))不变|只换(?:角色|主角|人物)|仅换(?:角色|主角|人物)|keep(?:ing)?\s+(?:the\s+)?(?:original\s+)?(?:background|scene|environment)|(?:background|scene|environment)\s+(?:unchanged|intact)|character\s+only)/i;
const WORLD_SWAP_EXPLICIT_RE =
    /(?:世界观|整个世界|全场景|整片画风|画风迁移|风格迁移|整体(?:换|替换|重塑|改)|world[\s-]*swap|scene[\s-]*swap|background[\s-]*swap|style[\s-]*transfer|entire\s+(?:world|scene|setting|environment)|new\s+(?:world|setting|environment|universe))/i;
const WORLD_SWAP_VERB_NOUN_RE =
    /(?:换|替换|更换|改|重塑|切换|变成|转为|replace|swap|change|transform\s+into|turn\s+into).{0,12}(?:场景|背景|环境|画风|世界|scene|background|environment|universe|setting)|(?:场景|背景|环境|画风|世界|scene|background|environment|universe|setting).{0,10}(?:换成|替换为|更换为|改为|改成|重塑为|切换为|变成|转为|replaced|swapped|changed|transformed)/i;
const WORLD_SWAP_STYLE_NOUN_RE =
    /(?:换成|替换为|改为|改成|切换为|重塑为|变成).{0,16}(?:风格|画风|style)/i;

export function isWorldSwapReplacement(raw?: string, rawSetting?: string): boolean {
    if (String(rawSetting || "").trim()) {
        return !WORLD_SWAP_RETENTION_RE.test(String(rawSetting || ""));
    }
    const trimmed = String(raw || "").trim();
    if (!trimmed) return false;
    if (WORLD_SWAP_RETENTION_RE.test(trimmed)) return false;
    return WORLD_SWAP_EXPLICIT_RE.test(trimmed) || WORLD_SWAP_VERB_NOUN_RE.test(trimmed) || WORLD_SWAP_STYLE_NOUN_RE.test(trimmed);
}

const REPLACEMENT_PREFIX_RE = /^(?:请?(?:把|将)?(?:原(?:视频|片)?(?:中的?|里的?)?)?(?:主角|人物|角色|主体)(?:[与和及、,，\s]*(?:背景|场景|环境|世界观|画风))?(?:整体)?(?:替换|换|改|重塑)(?:成|为)[：:\s]*)/;
const REPLACEMENT_PLACE_HINT_RE = /(?:场景|背景|环境|世界观|世界|古阁|古巷|古风|废墟|都市|街道|街景|天台|大厅|宫殿|机关阁|森林|海边|海滩|沙漠|雪山|室内|室外|赛博朋克|霓虹|雨夜|scene|background|setting|environment|world|alley|street|city|forest|room|hall|temple|desert|mountain|interior|exterior)/i;
const REPLACEMENT_STYLE_ONLY_RE = /(?:画风|风格|水彩|油画|素描|手绘|漫画|像素|厚涂|电影感|质感|style|watercolor|oil\s*painting|cel|anime|sketch|comic|pixel|stylized)/i;
const REPLACEMENT_HERO_SUFFIX_RE = /(?:机器人|少女|少年|男子|女子|男人|女人|小孩|老人|骑士|侠客|武士|猫|狗|狐狸|怪物|巨兽|人物|角色|robot|girl|boy|man|woman|hero|warrior|samurai|cat|dog|monster|character)$/i;
const REPLACEMENT_CLAUSE_SPLIT_RE = /[，,；;、]\s*(?:同时|并|再)?(?:把|将)?(?:原?(?:场景|背景|环境|世界观|世界|画风|风格))\s*(?:整体)?(?:换成|替换为|更换为|改为|改成|重塑为|切换为|设为|为|to|with)?[：:\s]*/i;
const REPLACEMENT_CONJ_SPLIT_RE = /\s*(?:以及|及|与|和|\band\b)\s*/i;

function isStyleOnlySetting(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    return REPLACEMENT_STYLE_ONLY_RE.test(trimmed) && !REPLACEMENT_PLACE_HINT_RE.test(trimmed);
}

export function splitReplacementTarget(
    rawSubject?: string,
    rawSetting?: string,
): { hero: string; setting: string; worldSwap: boolean; styleOnly: boolean } {
    const subj = String(rawSubject || "").trim();
    const set = String(rawSetting || "").trim();
    if (set) {
        const cleanHero = sanitizeStudioTrademarkTerms(subj).replace(REPLACEMENT_PREFIX_RE, "").trim() || sanitizeStudioTrademarkTerms(subj);
        const cleanSet = sanitizeStudioTrademarkTerms(set).replace(/(?:场景|背景|环境|世界观)$/, "").trim() || sanitizeStudioTrademarkTerms(set);
        return {
            hero: cleanHero,
            setting: cleanSet,
            worldSwap: !WORLD_SWAP_RETENTION_RE.test(set),
            styleOnly: isStyleOnlySetting(cleanSet),
        };
    }
    if (!subj) return { hero: "", setting: "", worldSwap: false, styleOnly: false };
    const sanitized = sanitizeStudioTrademarkTerms(subj);
    if (WORLD_SWAP_RETENTION_RE.test(sanitized)) {
        const hero = sanitized.replace(REPLACEMENT_PREFIX_RE, "").trim() || sanitized;
        return { hero, setting: "", worldSwap: false, styleOnly: false };
    }
    const stripped = sanitized.replace(REPLACEMENT_PREFIX_RE, "").trim() || sanitized;
    const clauseMatch = REPLACEMENT_CLAUSE_SPLIT_RE.exec(stripped);
    if (clauseMatch && clauseMatch.index > 0) {
        const hero = stripped.slice(0, clauseMatch.index).replace(/[，,；;、。\s]+$/, "").trim();
        const setting = stripped.slice(clauseMatch.index + clauseMatch[0].length).replace(/(?:场景|背景|环境|世界观)$/, "").trim();
        if (hero && setting) return { hero, setting, worldSwap: true, styleOnly: isStyleOnlySetting(setting) };
    }
    const conjParts = stripped.split(REPLACEMENT_CONJ_SPLIT_RE);
    if (conjParts.length === 2) {
        const left = conjParts[0]!.trim();
        const rightRaw = conjParts[1]!.trim();
        const rightIsSetting =
            (REPLACEMENT_PLACE_HINT_RE.test(rightRaw) || REPLACEMENT_STYLE_ONLY_RE.test(rightRaw)) &&
            !REPLACEMENT_HERO_SUFFIX_RE.test(rightRaw) &&
            !rightRaw.startsWith("年轻") &&
            !rightRaw.startsWith("配角");
        if (left && rightRaw && rightIsSetting) {
            const setting = rightRaw.replace(/(?:场景|背景|环境|世界观)$/, "").trim() || rightRaw;
            return { hero: left, setting, worldSwap: true, styleOnly: isStyleOnlySetting(setting) };
        }
    }
    return { hero: stripped, setting: "", worldSwap: isWorldSwapReplacement(sanitized), styleOnly: false };
}

export function buildDownstreamVideoNodesFromReversePrompt(
    textNode: CanvasNodeData,
    config: AiConfig,
    existingNodes: CanvasNodeData[] = [],
): { nodes: CanvasNodeData[]; connections: CanvasConnection[] } | null {
    const state = textNode.metadata?.videoReversePrompt;
    if (!state) return null;
    const compiled = state.compiled;
    const targetFamily = state.targetFamily || inferTargetDialectFamily(state.targetModel);
    const resolvedModel = resolveWorkspaceVideoModelForTarget(config, state.targetModel);
    const videoCap = resolvedModel ? modelCapabilityConfigFor(config, resolvedModel).video : undefined;
    const sourceNode = state.sourceNodeId ? existingNodes.find((item) => item.id === state.sourceNodeId) : undefined;
    const sourceNodeAlive = Boolean(state.sourceNodeId && (existingNodes.length === 0 || sourceNode));
    const preferredRatio = inferSourceAspectRatio(existingNodes, state.sourceNodeId);
    const effectiveFamily = resolvedModel ? inferTargetDialectFamily(resolvedModel) : targetFamily;
    const isH3 = effectiveFamily === "minimax-h3";
    const isSeedance25 = effectiveFamily === "seedance-2.5";
    const isHappyWan = effectiveFamily === "happywan";
    const isWorldSwap = isWorldSwapReplacement(state.replacementSubject, state.replacementSetting);
    const isReplaceElement =
        state.outputMode === "video_prompt" &&
        isHappyWan &&
        !isWorldSwap &&
        Boolean(videoCap?.operations.includes("replace_element")) &&
        sourceNodeAlive;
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
    const attachH3RefVideo =
        isH3 &&
        state.outputMode === "video_prompt" &&
        !state.preserveComposition &&
        parts.length === 1 &&
        sourceNodeAlive &&
        sourceDurationMs > 0 &&
        sourceDurationMs <= 14_800;
    const attachSeedance25RefVideo =
        isSeedance25 &&
        state.outputMode === "video_prompt" &&
        !state.preserveComposition &&
        parts.length === 1 &&
        sourceNodeAlive &&
        sourceDurationMs > 0 &&
        sourceDurationMs <= 29_800;
    const attachHappyWanWorldSwapRef =
        isHappyWan &&
        isWorldSwap &&
        state.outputMode === "video_prompt" &&
        sourceNodeAlive &&
        sourceDurationMs > 0 &&
        sourceDurationMs <= 44_800;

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
            isReplaceElement,
        );
        const size = resolveClipSizeForModel(config, resolvedModel, isReplaceElement, preferredRatio, isH3 || isSeedance25 || attachHappyWanWorldSwapRef);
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
                : `${isReplaceElement ? "元素替换" : attachHappyWanWorldSwapRef ? "世界观替换" : "反推生片"} · ${reverseTargetModelDisplayName(config, resolvedModel || state.targetModel) || "视频"}`;
        const attachSourceVideo = Boolean((isReplaceElement || attachHappyWanWorldSwapRef || attachH3RefVideo || attachSeedance25RefVideo) && state.sourceNodeId);
        const muteSourceForSwap = Boolean(attachSourceVideo && (state.replacementSubject || "").trim());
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
                ...(isReplaceElement ? { videoEditOperation: "replace_element" as const } : {}),
                ...(attachSourceVideo && state.sourceNodeId ? { videoReferenceOrder: [state.sourceNodeId] } : {}),
                ...(muteSourceForSwap && state.sourceNodeId ? { videoMutedNodeIds: [state.sourceNodeId] } : {}),
                generatedFromNodeId: textNode.id,
            },
        });
        connections.push({ id: nanoid(), fromNodeId: textNode.id, toNodeId: nodeId });
        if (attachSourceVideo && state.sourceNodeId) {
            connections.push({ id: nanoid(), fromNodeId: state.sourceNodeId, toNodeId: nodeId });
        }
    }

    return { nodes, connections };
}

function entityDraftRoleLabel(role?: string): string {
    switch (String(role || "").trim().toLowerCase()) {
        case "protagonist":
            return "主角";
        case "antagonist_group":
            return "对手/群像";
        case "supporting":
            return "配角";
        default:
            return "主体";
    }
}

export function buildAnchorDraftNodesFromReversePrompt(
    textNode: CanvasNodeData,
    config: AiConfig,
    existingNodes: CanvasNodeData[] = [],
): { nodes: CanvasNodeData[]; connections: CanvasConnection[] } | null {
    const factIR = textNode.metadata?.videoReversePrompt?.factIR;
    if (!factIR) return null;
    const repState = textNode.metadata?.videoReversePrompt;
    const rep = splitReplacementTarget(repState?.replacementSubject, repState?.replacementSetting);
    const entities = (factIR.entities || []).slice(0, 6);
    const locations = (factIR.locations || []).slice(0, 4);
    if (entities.length === 0 && locations.length === 0) return null;

    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const colGap = 96;
    const rowGap = 72;
    const hasTwoCols = entities.length > 0 && locations.length > 0;
    const maxRows = Math.max(entities.length, locations.length);
    const groupWidth = hasTwoCols ? spec.width * 2 + colGap : spec.width;
    const groupHeight = maxRows * spec.height + Math.max(0, maxRows - 1) * rowGap;
    const origin = existingNodes.length
        ? findAvailableGenerationGroupPosition(
              existingNodes,
              { x: textNode.position.x + textNode.width + colGap, y: textNode.position.y },
              { width: groupWidth, height: groupHeight },
          )
        : { x: textNode.position.x + textNode.width + colGap, y: textNode.position.y };

    const styleLine = sanitizeStudioTrademarkTerms(
        [factIR.styleDNA?.visualStyle, factIR.styleDNA?.colorPalette, factIR.styleDNA?.lighting]
            .map((item) => String(item || "").trim())
            .filter(Boolean)
            .join("；"),
    );
    const imageModel = config.imageModel?.trim() || undefined;
    const nodes: CanvasNodeData[] = [];
    const connections: CanvasConnection[] = [];

    const foundProtagonistIdx = entities.findIndex((entity) => String(entity.role || "").trim().toLowerCase() === "protagonist");
    const protagonistIdx = foundProtagonistIdx >= 0 ? foundProtagonistIdx : entities.length > 0 ? 0 : -1;

    entities.forEach((entity, idx) => {
        const roleLabel = entityDraftRoleLabel(entity.role);
        const isHeroReplacement = idx === protagonistIdx && Boolean(rep.hero);
        const origDetail = sanitizeStudioTrademarkTerms(
            [entity.apparentGender, entity.appearance, entity.costumeAndProps]
                .map((item) => String(item || "").trim())
                .filter(Boolean)
                .join("，"),
        );
        const detail = isHeroReplacement ? rep.hero : origDetail;
        const prompt = [
            `单主体定妆照（${roleLabel}）`,
            detail || "请替换为新角色外貌与服装设定",
            styleLine ? `视觉基线：${styleLine}` : "",
            "干净纯色中性棚拍背景，平视半身或全身居中构图，无其他人物，无文字，无水印",
        ]
            .filter(Boolean)
            .join("；");
        const nodeId = nanoid();
        nodes.push({
            id: nodeId,
            type: CanvasNodeType.Image,
            title: isHeroReplacement ? `锚点 · 新主角` : `锚点 · ${roleLabel} ${idx + 1}`.slice(0, 32),
            position: { x: origin.x, y: origin.y + idx * (spec.height + rowGap) },
            width: spec.width,
            height: spec.height,
            metadata: {
                status: "idle",
                model: imageModel,
                prompt,
                composerContent: prompt,
                generatedFromNodeId: textNode.id,
            },
        });
        connections.push({ id: nanoid(), fromNodeId: textNode.id, toNodeId: nodeId });
    });

    const locColX = hasTwoCols ? origin.x + spec.width + colGap : origin.x;
    locations.forEach((loc, idx) => {
        const useNewSetting = idx === 0 && rep.worldSwap && !rep.styleOnly && Boolean(rep.setting);
        const name = useNewSetting
            ? rep.setting
            : sanitizeStudioTrademarkTerms(String(loc.name || "").trim() || `主场景 ${idx + 1}`);
        const detail = useNewSetting ? "" : sanitizeStudioTrademarkTerms(String(loc.details || "").trim());
        const prompt = [
            `场景锚点卡：${name}`,
            detail,
            styleLine ? `光影基线：${styleLine}` : "",
            "纯空景，画面零人物，保留固定地标结构与统一环境光，无文字，无水印",
        ]
            .filter(Boolean)
            .join("；");
        const nodeId = nanoid();
        nodes.push({
            id: nodeId,
            type: CanvasNodeType.Image,
            title: `场景卡 · ${name}`.slice(0, 32),
            position: { x: locColX, y: origin.y + idx * (spec.height + rowGap) },
            width: spec.width,
            height: spec.height,
            metadata: {
                status: "idle",
                model: imageModel,
                prompt,
                composerContent: prompt,
                generatedFromNodeId: textNode.id,
            },
        });
        connections.push({ id: nanoid(), fromNodeId: textNode.id, toNodeId: nodeId });
    });

    return { nodes, connections };
}

export type ClonePipelineGroupBuild = {
    group: CanvasNodeData;
    anchorNodes: CanvasNodeData[];
    videoNodes: CanvasNodeData[];
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    previewQuality?: "480p";
};

/**
 * Builds one cohesive collapsible clone group containing anchor image drafts (left column)
 * wired directly into downstream video drafts (right column), so the existing group wave runner
 * executes Wave 1 (anchors) -> Wave 2 (480p preview video drafts) with zero manual wiring.
 */
export function buildClonePipelineGroupFromReversePrompt(
    textNode: CanvasNodeData,
    config: AiConfig,
    existingNodes: CanvasNodeData[] = [],
): ClonePipelineGroupBuild | null {
    const state = textNode.metadata?.videoReversePrompt;
    if (!state) return null;
    const videoBuilt = buildDownstreamVideoNodesFromReversePrompt(textNode, config, existingNodes);
    if (!videoBuilt || videoBuilt.nodes.length === 0) return null;

    const anchorBuilt = buildAnchorDraftNodesFromReversePrompt(textNode, config, []);
    const rawAnchors = anchorBuilt?.nodes ?? [];
    const rawVideos = videoBuilt.nodes;

    const groupId = nanoid();
    const imgSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const vidSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
    const colGap = 96;
    const rowGap = 64;

    const resolvedModel = resolveWorkspaceVideoModelForTarget(config, state.targetModel);
    const videoCap = resolvedModel ? modelCapabilityConfigFor(config, resolvedModel).video : undefined;
    const supports480p = Boolean(videoCap?.resolutions?.some((item) => item.toLowerCase() === "480p"));
    const previewQuality: "480p" | undefined = supports480p ? "480p" : undefined;

    const hasAnchors = rawAnchors.length > 0;
    const anchorHeight = hasAnchors ? rawAnchors.length * imgSpec.height + Math.max(0, rawAnchors.length - 1) * rowGap : 0;
    const videoHeight = rawVideos.length * vidSpec.height + Math.max(0, rawVideos.length - 1) * rowGap;
    const totalContentHeight = Math.max(anchorHeight, videoHeight);
    const anchorOffsetY = Math.round((totalContentHeight - anchorHeight) / 2);
    const videoOffsetY = Math.round((totalContentHeight - videoHeight) / 2);

    const anchorNodes: CanvasNodeData[] = rawAnchors.map((node, idx) => ({
        ...node,
        parentId: groupId,
        position: { x: 0, y: anchorOffsetY + idx * (imgSpec.height + rowGap) },
    }));

    const sourceConnSet = new Set(
        state.sourceNodeId
            ? videoBuilt.connections.filter((conn) => conn.fromNodeId === state.sourceNodeId).map((conn) => conn.toNodeId)
            : [],
    );
    const anchorIds = anchorNodes.map((node) => node.id);
    const videoColX = hasAnchors ? imgSpec.width + colGap : 0;

    const muteSourceForSwap = Boolean((state.replacementSubject || "").trim());
    const videoNodes: CanvasNodeData[] = rawVideos.map((node, idx) => {
        const hasSourceRef = Boolean(state.sourceNodeId && sourceConnSet.has(node.id));
        const referenceOrder = [
            ...(hasSourceRef && state.sourceNodeId ? [state.sourceNodeId] : []),
            ...anchorIds,
        ];
        return {
            ...node,
            parentId: groupId,
            position: { x: videoColX, y: videoOffsetY + idx * (vidSpec.height + rowGap) },
            metadata: {
                ...node.metadata,
                ...(previewQuality ? { vquality: previewQuality } : {}),
                ...(referenceOrder.length > 0 ? { videoReferenceOrder: referenceOrder } : {}),
                ...(hasSourceRef && state.sourceNodeId && muteSourceForSwap
                    ? { videoMutedNodeIds: [state.sourceNodeId] }
                    : {}),
            },
        };
    });

    const localBounds = computeFrameBoundsForChildren([...anchorNodes, ...videoNodes]);
    const preferredOrigin = { x: textNode.position.x + textNode.width + 96, y: textNode.position.y };
    const finalOrigin = existingNodes.length
        ? findAvailableGenerationGroupPosition(existingNodes, preferredOrigin, { width: localBounds.width, height: localBounds.height })
        : preferredOrigin;
    const shiftX = Math.round(finalOrigin.x - localBounds.x);
    const shiftY = Math.round(finalOrigin.y - localBounds.y);

    const shiftedAnchors = anchorNodes.map((node) => ({
        ...node,
        position: { x: node.position.x + shiftX, y: node.position.y + shiftY },
    }));
    const shiftedVideos = videoNodes.map((node) => ({
        ...node,
        position: { x: node.position.x + shiftX, y: node.position.y + shiftY },
    }));

    const shortModel = reverseTargetModelDisplayName(config, resolvedModel || state.targetModel) || "视频";
    const groupTitle = `参考生片 · ${shortModel}${previewQuality ? " (480p 试样)" : ""}`.slice(0, 36);
    const group: CanvasNodeData = {
        id: groupId,
        type: CanvasNodeType.Frame,
        title: groupTitle,
        position: { x: Math.round(finalOrigin.x), y: Math.round(finalOrigin.y) },
        width: localBounds.width,
        height: localBounds.height,
        metadata: {
            workflowKind: "viral-clone",
            frame: {
                collapsed: false,
                expandedWidth: localBounds.width,
                expandedHeight: localBounds.height,
            },
        },
    };

    const connections: CanvasConnection[] = [];
    if (shiftedAnchors.length > 0) {
        for (const anchor of shiftedAnchors) {
            connections.push({ id: nanoid(), fromNodeId: textNode.id, toNodeId: anchor.id });
        }
        for (const video of shiftedVideos) {
            if (state.sourceNodeId && sourceConnSet.has(video.id)) {
                connections.push({ id: nanoid(), fromNodeId: state.sourceNodeId, toNodeId: video.id });
            }
            for (const anchor of shiftedAnchors) {
                connections.push({ id: nanoid(), fromNodeId: anchor.id, toNodeId: video.id });
            }
        }
    } else {
        connections.push(...videoBuilt.connections);
    }

    return {
        group,
        anchorNodes: shiftedAnchors,
        videoNodes: shiftedVideos,
        nodes: [group, ...shiftedAnchors, ...shiftedVideos],
        connections,
        previewQuality,
    };
}

export function isTemplateOnlyReverseCompile(input: Parameters<typeof isTemplateOnlyReverseCompileWithFamily>[0]): boolean {
    return isTemplateOnlyReverseCompileWithFamily(input, inferTargetDialectFamily);
}

export function buildReverseCompileCacheKey(input: Parameters<typeof buildReverseCompileCacheKeyWithFamily>[0]): string {
    return buildReverseCompileCacheKeyWithFamily(input, inferTargetDialectFamily);
}
