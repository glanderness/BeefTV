import { canonicalize } from "json-canonicalize";
import type { AssistantGenerationProposal } from "@/services/api/agent-assistant";
import type { Skill } from "@/services/api/skills";
import type { Asset } from "@/stores/use-asset-store";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import { normalizeCanvasMediaNodeSemanticsList } from "@/lib/canvas/canvas-node-semantics";
import { resetInterruptedGeneration } from "@/lib/canvas/canvas-project-generation";
import { ownedResourceIdFromMediaRef } from "@/services/api/resources";
import { buildNodeGenerationContext } from "@/components/canvas/canvas-node-generation";

function normalizeProposalNodes(nodes: CanvasNodeData[]) {
    return normalizeCanvasMediaNodeSemanticsList(resetInterruptedGeneration(nodes)).map(({ createdAt: _created, updatedAt: _updated, ...node }) => {
        const metadata = { ...node.metadata };
        // A trusted resource URL and its storage key identify the same immutable resource.
        // Do not collapse arbitrary URLs or data/blob URLs: those may contain different input.
        const resource = ownedResourceIdFromMediaRef(undefined, metadata.content);
        if (resource && (!metadata.storageKey || metadata.storageKey === `resource:${resource}`)) {
            metadata.storageKey = `resource:${resource}`;
            delete metadata.content;
        }
        return { ...node, metadata } as CanvasNodeData;
    });
}

/** Use the editor's load normalization on both documents. Never discard prompts or unknown metadata. */
export function proposalCanvasContent(nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return canonicalize({
        nodes: normalizeProposalNodes(nodes),
        connections: connections || [],
    });
}

export type ConfirmedGenerationInputs = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    config: AiConfig;
    assets: Asset[];
    skills: Skill[];
};

export type ProposalSourceState = ConfirmedGenerationInputs & {
    canvasId: string;
    canvasRevision: number;
    modelConfigRevision: number;
    /** The editor has canvas changes the server has not confirmed yet (usually an autosave in flight). */
    canvasHasUnconfirmedEdits: boolean;
    /** Generation settings are edited but not saved, or still saving. */
    modelConfigHasUnconfirmedEdits: boolean;
};

export type AssistantProposalBlockedReason =
    | "invalid_source"
    | "canvas_saving"
    | "settings_unsaved"
    | "canvas_changed"
    | "settings_changed"
    | "content_mismatch"
    | "editor_required";

/** What the user reads on the proposal card: what happened, then what to do next. */
export const ASSISTANT_PROPOSAL_BLOCKED_TEXT: Record<AssistantProposalBlockedReason, string> = {
    invalid_source: "这项方案缺少核对信息。请让助手重新提出方案。",
    canvas_saving: "画布还在保存。稍等几秒再点生成。",
    settings_unsaved: "生成设置还没保存。保存后再点生成。",
    canvas_changed: "画布在提出方案后改过。请让助手重新提出方案。",
    settings_changed: "生成设置在提出方案后改过。请让助手重新提出方案。",
    content_mismatch: "画布显示的内容和已保存的不一致。请重新打开这个画布，再让助手重新提出方案。",
    editor_required: "该批量方案需在画布编辑器中执行，请点击项目名称旁的「在画布中打开」。",
};

export class AssistantProposalBlockedError extends Error {
    readonly reason: AssistantProposalBlockedReason;
    constructor(reason: AssistantProposalBlockedReason) {
        super(ASSISTANT_PROPOSAL_BLOCKED_TEXT[reason]);
        this.name = "AssistantProposalBlockedError";
        this.reason = reason;
    }
}

export type PrepareAssistantProposalOptions = {
    /** How long to wait for a pending canvas save before reporting canvas_saving. */
    saveWaitMs?: number;
    pollMs?: number;
    sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type SourceRevisions = Pick<ProposalSourceState, "canvasId" | "canvasRevision" | "modelConfigRevision">;

function comparableChannel(channel: AiConfig["channels"][number]) {
    // GET /workspace/model-config redacts secret values to __BEEFTV_REDACTED__, so we compare
    // secret/header presence (plus header names and non-secret channel fields) rather than raw secret strings.
    const hasApiKey = Boolean(channel.apiKey?.trim() || channel.hasApiKey);
    const hasSecretKey = Boolean(channel.secretKey?.trim() || channel.hasSecretKey);
    const normalizedHeaders = (channel.headers || []).map((header) => ({
        name: header.name,
        hasValue: Boolean(header.value?.trim()),
    }));
    if (channel.id === "beeftv" && channel.pinned) {
        const {
            models: _cm,
            modelProfiles: _cp,
            apiKey: _ak,
            secretKey: _sk,
            credentialRef: _cr,
            hasApiKey: _hak,
            hasSecretKey: _hsk,
            baseUrl: _bu,
            headers: _hd,
            ...channelRest
        } = channel;
        const videoQuotes = Object.fromEntries(
            (channel.modelProfiles || [])
                .filter((item) => item.videoPricing)
                .map((item) => [item.model, item.videoPricing])
                .sort(([a], [b]) => String(a).localeCompare(String(b))),
        );
        return { ...channelRest, videoQuotes };
    }
    const {
        apiKey: _ak,
        secretKey: _sk,
        hasApiKey: _hak,
        hasSecretKey: _hsk,
        headers: _hd,
        ...channelRest
    } = channel;
    return {
        ...channelRest,
        hasApiKey,
        hasSecretKey,
        headers: normalizedHeaders,
    };
}

function comparableConfig(config: AiConfig) {
    // Managed credentials/profiles on pinned beeftv and redacted BYOK secrets
    // returned by GET /workspace/model-config must not trigger false mismatches.
    // Non-generation chat/review/UI preferences also must not block confirmed
    // media proposals when they drift between silent catalog reloads and disk.
    // Once channels are present, legacy root baseUrl/apiFormat/apiKey mirrors are
    // ignored because every channel's own config is compared below.
    const {
        models: _m,
        imageModels: _im,
        videoModels: _vm,
        textModels: _tm,
        audioModels: _am,
        assistantModel: _assistantModel,
        mediaReviewModel: _mediaReviewModel,
        userModelPreferences: _userModelPreferences,
        systemPrompt: _systemPrompt,
        apiKey: rootApiKey,
        baseUrl: rootBaseUrl,
        apiFormat: rootApiFormat,
        ...rest
    } = config;
    const hasChannels = config.channels.length > 0;
    return canonicalize({
        ...rest,
        ...(hasChannels ? {} : { baseUrl: rootBaseUrl, apiFormat: rootApiFormat, hasRootApiKey: Boolean(rootApiKey?.trim()) }),
        channels: config.channels.map(comparableChannel),
    });
}

const TARGET_GENERATION_METADATA_KEYS = [
    "prompt",
    "composerContent",
    "model",
    "modelKey",
    "size",
    "imageSize",
    "aspectRatio",
    "videoRatio",
    "quality",
    "vquality",
    "seconds",
    "duration",
    "count",
    "resolution",
    "seedreamMode",
    "seedreamOutputFormat",
    "seedreamOptimize",
    "seedreamWatermark",
    "generateAudio",
    "returnLastFrame",
    "videoWebSearch",
    "videoEditOperation",
    "videoScenePreset",
    "videoDynamicRange",
    "videoMiddleFrameTime",
    "promptExpansionMode",
    "damageLevel",
    "voice",
    "speechRate",
] as const;

function targetNodeGenerationMetadata(node: CanvasNodeData | undefined) {
    const metadata = node?.metadata as Record<string, unknown> | undefined;
    if (!metadata) return {};
    const out: Record<string, unknown> = {};
    for (const key of TARGET_GENERATION_METADATA_KEYS) {
        if (metadata[key] !== undefined && metadata[key] !== null && metadata[key] !== "") {
            out[key] = metadata[key];
        }
    }
    return out;
}

function proposalGenerationContent(proposal: AssistantGenerationProposal, state: ProposalSourceState) {
    return canonicalize(proposal.nodeIds.map(id => {
        const node = state.nodes.find(item => item.id === id);
        return {
            id,
            type: node?.type ?? "",
            generation: targetNodeGenerationMetadata(node),
            context: buildNodeGenerationContext(id, state.nodes, state.connections, node?.metadata?.composerContent ?? node?.metadata?.prompt ?? "", state.assets),
        };
    }));
}

function normalizeTargetNodesAndEdges(nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return { nodes: normalizeProposalNodes(nodes), connections: connections || [] };
}

// Strictly mirrors Go GenerationTargetsForUser `parameters` map (generation_submit.go:643,667).
// Media control fields (videoEditOperation, videoOperation, returnLastFrame, audioOperation,
// videoTranslation*, videoH3Options, maskRegion) live in PROPOSAL_METADATA_KEYS instead.
const PROPOSAL_PARAMETER_KEYS = [
    "size",
    "quality",
    "count",
    "transparentBackground",
    "seedreamMode",
    "seedreamMaxImages",
    "seedreamOptimize",
    "seedreamOutputFormat",
    "seedreamWatermark",
    "seconds",
    "vquality",
    "generateAudio",
    "watermark",
    "videoWebSearch",
    "videoScenePreset",
    "videoDynamicRange",
    "audioVoice",
    "audioEmotion",
    "audioFormat",
    "audioSampleRate",
    "audioSpeed",
    "audioPitch",
    "audioVolume",
    "audioInstructions",
    "audioRefText",
    "audioLanguage",
    "videoStartFrameNodeId",
    "videoEndFrameNodeId",
    "videoMiddleFrameNodeId",
] as const;

// Strictly mirrors Go GenerationTargetsForUser `metadata` map (generation_submit.go:686).
const PROPOSAL_METADATA_KEYS = [
    "videoEditOperation",
    "videoOperation",
    "videoMiddleFrameTime",
    "videoReferenceOrder",
    "videoH3Options",
    "returnLastFrame",
    "providerOptions",
    "audioOperation",
    "maskRegion",
] as const;

function formatLegacyMaskRegion(raw: unknown): string {
    if (!raw || typeof raw !== "object") return "";
    const obj = raw as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    const width = Number(obj.width);
    const height = Number(obj.height);
    if (![x, y, width, height].every(Number.isFinite)) return "";
    return `X ${Math.round(x * 100)}%-${Math.round((x + width) * 100)}%, Y ${Math.round(y * 100)}%-${Math.round((y + height) * 100)}%`;
}

const LEGACY_DERIVED_PARAM_KEYS = ["maskRegion", "promptExpansionMode", "damageLevel", "seed"] as const;
const RECONCILED_VIDEO_OPS = new Set(["text_to_video", "image_to_video", "audio_to_video", "reference_to_video"]);

function isVideoTranslationNode(modelKey: string, metadata: Record<string, unknown>): boolean {
    const editOp = dependencyString(metadata, "videoEditOperation").toLowerCase();
    const videoOp = dependencyString(metadata, "videoOperation").toLowerCase();
    if (editOp === "video_translation" || videoOp === "video_translation") return true;
    const lower = modelKey.trim().toLowerCase();
    return lower.includes("video-translation") || lower.includes("video_translation");
}

function effectiveNodeAudioOperation(modelKey: string, metadata: Record<string, unknown>): string {
    const existing = dependencyString(metadata, "audioOperation");
    if (existing) return existing;
    const lower = modelKey.trim().toLowerCase();
    if (lower.includes("stem-separation") || lower.includes("stem_separation")) return "stem_separation";
    if (lower.includes("video-dubbing") || lower.includes("video_dubbing")) return "video_dubbing";
    return "";
}

function effectiveNodeVideoOperation(targetKind: string, modelKey: string, metadata: Record<string, unknown>): string {
    const existing = dependencyString(metadata, "videoOperation");
    if (existing) return existing;
    if (targetKind === "video" && isVideoTranslationNode(modelKey, metadata)) return "video_translation";
    return "";
}

function readLegacyDerivedParam(key: string, metadata: Record<string, unknown>): string {
    const h3 = metadata.videoH3Options && typeof metadata.videoH3Options === "object"
        ? metadata.videoH3Options as Record<string, unknown>
        : undefined;
    if (key === "promptExpansionMode") return normalizeParamVal(key, h3?.prompt_expansion_mode);
    if (key === "damageLevel") return normalizeParamVal(key, h3?.damage_level);
    if (key === "seed") return normalizeParamVal(key, h3?.seed);
    if (key === "maskRegion") return formatLegacyMaskRegion(metadata.maskRegion);
    return normalizeParamVal(key, metadata[key]);
}

const DEPENDENCY_MENTION_PATTERN = /@\[(node|asset|external):([^\]]+)\]|@(图片|视频|音频|文本|角色|绘图)(\d+)/g;
const DEPENDENCY_NODE_MENTION_PATTERN = /@\[node:([^\]]+)\]/g;
const DEPENDENCY_BOUNDARY_CHARS = " \t\r\n\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff,.!?;:，。！？；：、)]}】）";

function shortModelName(key: string): string {
    const trimmed = key.trim();
    const idx = trimmed.lastIndexOf("::");
    return idx >= 0 ? trimmed.slice(idx + 2).trim() : trimmed;
}

function defaultModelForKind(config: AiConfig, kind: string): string {
    const lower = kind.trim().toLowerCase();
    if (lower === "video") return String(config.videoModel ?? "").trim();
    if (lower === "audio") return String(config.audioModel ?? "").trim();
    return String(config.imageModel ?? "").trim();
}

function normalizeParamVal(key: string, val: unknown): string {
    if (val === undefined || val === null) return "";
    const s = String(val).trim();
    if (key === "videoScenePreset") {
        const low = s.toLowerCase();
        return low === "" || low === "none" ? "" : low;
    }
    if (key === "videoDynamicRange") {
        return s.toLowerCase() === "hdr" ? "hdr" : "";
    }
    if (key === "seedreamMode" || key === "seedreamOutputFormat" || key === "audioFormat") {
        return s.toLowerCase();
    }
    return s;
}

function dependencyString(record: Record<string, unknown> | undefined, key: string): string {
    const value = record?.[key];
    return typeof value === "string" ? value.trim() : "";
}

function hasDependencyProviderAssetURI(meta: Record<string, unknown> | undefined): boolean {
    const providerAsset = meta?.providerAsset;
    if (!providerAsset || typeof providerAsset !== "object") return false;
    return dependencyString(providerAsset as Record<string, unknown>, "uri") !== "";
}

function dependencyMentionBoundary(suffix: string): boolean {
    return suffix === "" || DEPENDENCY_BOUNDARY_CHARS.includes(suffix[0]!);
}

function resolveCanonicalTargetReferenceNodeIds(
    targetId: string,
    kind: string,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
): string[] {
    const byId = new Map<string, CanvasNodeData>();
    for (const node of nodes) byId.set(node.id, node);
    const incoming = new Map<string, string[]>();
    const configFor = new Map<string, string>();
    for (const edge of connections || []) {
        const from = edge.fromNodeId;
        const to = edge.toNodeId;
        const list = incoming.get(to);
        if (list) list.push(from);
        else incoming.set(to, [from]);
        if (byId.get(to)?.type === "config" && !configFor.has(from)) {
            configFor.set(from, to);
        }
    }
    const labelOf = (id: string): string => {
        const node = byId.get(id);
        const meta = node?.metadata as Record<string, unknown> | undefined;
        if (dependencyString(meta, "workflowKind") === "character" && dependencyString(meta, "characterAssetId") !== "") {
            return "角色";
        }
        switch (node?.type) {
            case "image":
            case "colorgrade":
                return "图片";
            case "video":
                return "视频";
            case "audio":
                return "音频";
            case "drawing":
                return "绘图";
            case "media-conversion": {
                const state = meta?.mediaConversion as Record<string, unknown> | undefined;
                return dependencyString(state, "outputKind") === "video" ? "视频" : "图片";
            }
            case "text":
                return dependencyString(meta, "content") !== "" || dependencyString(meta, "prompt") !== "" ? "文本" : "";
            case "skill":
                return dependencyString(meta, "content") !== "" || meta?.skillSnapshot !== undefined ? "文本" : "";
            case "markdown":
            case "html":
            case "svg":
                return dependencyString(meta, "content") !== "" ? "文本" : "";
            default:
                return "";
        }
    };
    const colorGradeSource = (id: string): string => {
        for (const source of incoming.get(id) ?? []) {
            const srcMeta = byId.get(source)?.metadata as Record<string, unknown> | undefined;
            if (labelOf(source) === "图片" && (dependencyString(srcMeta, "content") !== "" || dependencyString(srcMeta, "storageKey") !== "")) {
                return source;
            }
        }
        return "";
    };
    const materialized = (id: string): boolean => {
        const node = byId.get(id);
        const meta = node?.metadata as Record<string, unknown> | undefined;
        if (labelOf(id) === "角色") return true;
        switch (node?.type) {
            case "drawing":
                return Boolean(
                    dependencyString(meta, "drawingId")
                    || dependencyString(meta, "drawingPreviewStorageKey")
                    || dependencyString(meta, "drawingPreviewUrl")
                    || dependencyString(meta, "storageKey"),
                );
            case "media-conversion": {
                const state = meta?.mediaConversion as Record<string, unknown> | undefined;
                return dependencyString(state, "status") === "completed"
                    && Boolean(dependencyString(state, "resultStorageKey") || dependencyString(meta, "storageKey"));
            }
            case "colorgrade":
                return Boolean(dependencyString(meta, "storageKey") || dependencyString(meta, "content") || colorGradeSource(id));
            case "audio":
                return Boolean(dependencyString(meta, "content") || dependencyString(meta, "storageKey") || hasDependencyProviderAssetURI(meta));
            default:
                return Boolean(
                    dependencyString(meta, "content")
                    || dependencyString(meta, "storageKey")
                    || hasDependencyProviderAssetURI(meta)
                    || labelOf(id) === "文本",
                );
        }
    };
    const inputsOf = (id: string, exclude: string): string[] =>
        (incoming.get(id) ?? []).filter((src) => src !== exclude && labelOf(src) !== "");

    let inputs = inputsOf(targetId, "");
    const configId = configFor.get(targetId);
    if (configId) {
        const configured = inputsOf(configId, targetId);
        if (configured.length > 0) inputs = configured;
    }
    const targetNode = byId.get(targetId);
    const targetMeta = targetNode?.metadata as Record<string, unknown> | undefined;
    let prompt = dependencyString(targetMeta, "composerContent") || dependencyString(targetMeta, "prompt");
    const mentions = inputs.length === 0 && labelOf(targetId) !== "" ? [targetId] : inputs;
    const slots = new Map<string, string>();
    const counts = new Map<string, number>();
    const nodeSlots = new Map<string, string>();
    for (const id of mentions) {
        const label = labelOf(id);
        if (!label || !materialized(id)) continue;
        const nextCount = (counts.get(label) ?? 0) + 1;
        counts.set(label, nextCount);
        const token = `@${label}${nextCount}`;
        slots.set(token, id);
        nodeSlots.set(id, token);
    }
    prompt = prompt.replace(DEPENDENCY_NODE_MENTION_PATTERN, (full, nodeId: string, offset: number) => {
        const normalized = nodeSlots.get(nodeId);
        if (!normalized) return full;
        const suffix = prompt.slice(offset + full.length);
        return dependencyMentionBoundary(suffix) ? normalized : `${normalized} `;
    });
    const selected: string[] = [];
    let explicit = false;
    DEPENDENCY_MENTION_PATTERN.lastIndex = 0;
    for (const match of prompt.matchAll(DEPENDENCY_MENTION_PATTERN)) {
        const full = match[0];
        const idx = match.index ?? 0;
        const refKind = match[1];
        const refId = match[2];
        if (refKind) {
            explicit = true;
            if (refKind === "node" && refId) selected.push(refId);
        } else if (dependencyMentionBoundary(prompt.slice(idx + full.length))) {
            const slotNode = slots.get(full);
            if (slotNode) {
                selected.push(slotNode);
                explicit = true;
            }
        }
    }
    const composerOnly = targetNode?.type === "config" && dependencyString(targetMeta, "composerContent") !== "";
    if ((!explicit && !composerOnly) || kind === "video") {
        selected.push(...inputs);
    } else if (kind === "audio") {
        for (const id of inputs) {
            if (labelOf(id) === "视频") selected.push(id);
        }
    }
    if (kind === "video") {
        for (const field of ["videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId"] as const) {
            const id = dependencyString(targetMeta, field);
            if (id) selected.push(id);
        }
    }
    const media: string[] = [];
    for (const id of selected) {
        const label = labelOf(id);
        if (label !== "文本" && (label !== "" || !byId.has(id))) {
            media.push(id);
        }
    }
    return [...new Set(media)].sort();
}

function matchesFrozenProposalTargets(
    proposal: AssistantGenerationProposal,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    config: AiConfig,
): boolean {
    const frozenTargets = proposal.production?.targets?.length ? proposal.production.targets : proposal.targets;
    if (!Array.isArray(frozenTargets) || frozenTargets.length === 0) return true;
    for (const target of frozenTargets) {
        const node = nodes.find((item) => item.id === target.nodeId);
        if (!node) return false;
        const metadata = (node.metadata ?? {}) as Record<string, unknown>;
        const targetKind = String(target.kind || metadata.generationMode || node.type || "").trim().toLowerCase();
        const currentPrompt = String(metadata.composerContent ?? metadata.prompt ?? "").trim();
        if (typeof target.prompt === "string" && currentPrompt !== target.prompt.trim()) return false;

        // Canonical model match: handles production.targets (modelKey only), legacy targetsSummary (short display model),
        // nodes storing encoded channel::model in metadata.model, and nodes inheriting config defaults.
        const rawNodeModel = String(metadata.modelKey ?? metadata.model ?? "").trim();
        const effectiveNodeModel = rawNodeModel || defaultModelForKind(config, targetKind);
        const expectedKey = String(target.modelKey ?? "").trim();
        const legacyModel = (target as { model?: string }).model;
        const expectedShort = expectedKey ? shortModelName(expectedKey) : String(legacyModel ?? "").trim();
        if (expectedKey) {
            if (effectiveNodeModel.includes("::") && expectedKey.includes("::")) {
                if (effectiveNodeModel !== expectedKey) return false;
            } else if (shortModelName(effectiveNodeModel) !== expectedShort) {
                return false;
            }
        } else if (expectedShort && shortModelName(effectiveNodeModel) !== expectedShort) {
            return false;
        }

        // Parameters match: detect edits, deletions, AND newly added parameters.
        // Legacy targetsSummary (non-production) also includes derived H3/maskRegion/metadata strings from buildProposalTargetParams.
        const isProductionTarget = Boolean(proposal.production?.targets?.length);
        const expectedRefSet = new Set((target.referenceNodeIds ?? []).map((id) => String(id).trim()).filter(Boolean));
        const expectedParams = target.parameters && typeof target.parameters === "object" ? target.parameters : {};
        const checkedParamKeys = new Set<string>();
        for (const [key, expectedRaw] of Object.entries(expectedParams)) {
            const expectedVal = normalizeParamVal(key, expectedRaw);
            if (!expectedVal) continue;
            checkedParamKeys.add(key);
            const currentVal = isProductionTarget
                ? normalizeParamVal(key, metadata[key])
                : readLegacyDerivedParam(key, metadata);
            if (key === "size" && targetKind === "video" && currentVal === "" && normalizeParamVal("videoRatio", metadata.videoRatio) === "") {
                continue;
            }
            if (isProductionTarget && targetKind === "video" && (key === "videoStartFrameNodeId" || key === "videoEndFrameNodeId") && currentVal === "" && expectedRefSet.has(expectedVal)) {
                continue;
            }
            if (currentVal !== expectedVal) return false;
        }
        for (const key of PROPOSAL_PARAMETER_KEYS) {
            if (checkedParamKeys.has(key)) continue;
            if (normalizeParamVal(key, metadata[key]) !== "") return false;
        }
        if (!isProductionTarget) {
            for (const key of LEGACY_DERIVED_PARAM_KEYS) {
                if (checkedParamKeys.has(key)) continue;
                if (readLegacyDerivedParam(key, metadata) !== "") return false;
            }
        }

        // Optional production target metadata match (video edits, reference order, maskRegion, translation language).
        const targetMeta = (target as { metadata?: Record<string, unknown> }).metadata;
        if (targetMeta && typeof targetMeta === "object") {
            for (const key of PROPOSAL_METADATA_KEYS) {
                const expectedVal = targetMeta[key];
                const currentVal = key === "videoOperation"
                    ? (effectiveNodeVideoOperation(targetKind, effectiveNodeModel, metadata) || undefined)
                    : key === "audioOperation"
                        ? (effectiveNodeAudioOperation(effectiveNodeModel, metadata) || undefined)
                        : metadata[key];
                const expectedEmpty = expectedVal === undefined || expectedVal === null || expectedVal === "";
                const currentEmpty = currentVal === undefined || currentVal === null || currentVal === "";
                if (expectedEmpty) {
                    if (!currentEmpty) return false;
                    continue;
                }
                if (key === "videoEditOperation" && targetKind === "video" && currentEmpty && typeof expectedVal === "string" && RECONCILED_VIDEO_OPS.has(expectedVal)) {
                    continue;
                }
                if (currentEmpty || canonicalize(currentVal) !== canonicalize(expectedVal)) {
                    return false;
                }
            }
            for (const [metaKey, nodeAlias] of [
                ["targetLanguage", "videoTranslationTargetLanguage"],
                ["dialogueEnhancement", "videoTranslationDialogueEnhancement"],
                ["subtitleText", "videoTranslationSubtitleText"],
            ] as const) {
                const expectedVal = targetMeta[metaKey];
                if (expectedVal !== undefined && expectedVal !== null && String(expectedVal).trim() !== "") {
                    const currentVal = String(metadata[nodeAlias] ?? metadata[metaKey] ?? "").trim();
                    if (currentVal !== String(expectedVal).trim()) return false;
                }
            }
        }

        // Canonical media reference node match (mirrors Go generationDependencyGraph.references).
        if (Array.isArray(target.referenceNodeIds)) {
            const expectedRefs = [...new Set(target.referenceNodeIds.map((id) => String(id).trim()).filter(Boolean))].sort();
            const currentRefs = resolveCanonicalTargetReferenceNodeIds(target.nodeId, targetKind, nodes, connections);
            if (expectedRefs.length !== currentRefs.length || expectedRefs.some((id, idx) => id !== currentRefs[idx])) {
                return false;
            }
        }
    }
    return true;
}

/** A canvas autosave usually settles within a moment, so wait for it instead of failing the first click. */
async function readSettledCurrent(readCurrent: () => ProposalSourceState, options: PrepareAssistantProposalOptions) {
    const { saveWaitMs = 3000, pollMs = 250, sleep = defaultSleep } = options;
    let waited = 0;
    for (;;) {
        const state = structuredClone(readCurrent());
        if (state.modelConfigHasUnconfirmedEdits) throw new AssistantProposalBlockedError("settings_unsaved");
        if (!state.canvasHasUnconfirmedEdits) return state;
        if (waited >= saveWaitMs) throw new AssistantProposalBlockedError("canvas_saving");
        await sleep(pollMs);
        waited += pollMs;
    }
}

/** Check target nodes and settings before freezing generation inputs. Ignore unrelated canvas layout edits. */
export async function prepareAssistantProposalSnapshot(
    proposal: AssistantGenerationProposal,
    readCurrent: () => ProposalSourceState,
    readPersisted: () => Promise<SourceRevisions & Pick<ProposalSourceState, "nodes" | "connections"> & { config?: AiConfig }>,
    options: PrepareAssistantProposalOptions = {},
): Promise<ConfirmedGenerationInputs> {
    const expected = proposal.source;
    if (!expected || !expected.canvasId || !Number.isSafeInteger(expected.canvasRevision) || expected.canvasRevision < 0 ||
        !Number.isSafeInteger(expected.modelConfigRevision) || expected.modelConfigRevision < 0) {
        throw new AssistantProposalBlockedError("invalid_source");
    }
    const snapshot = await readSettledCurrent(readCurrent, options);
    if (snapshot.canvasId !== expected.canvasId) throw new AssistantProposalBlockedError("canvas_changed");
    const persisted = await readPersisted();
    if (persisted.canvasId !== expected.canvasId) throw new AssistantProposalBlockedError("canvas_changed");
    if (persisted.modelConfigRevision !== expected.modelConfigRevision) throw new AssistantProposalBlockedError("settings_changed");
    // A catalog refresh can advance the backend revision without notifying this
    // editor. Accept it only with proof that the actual settings are unchanged.
    if (snapshot.modelConfigRevision > persisted.modelConfigRevision ||
        (snapshot.modelConfigRevision !== persisted.modelConfigRevision && !persisted.config) ||
        (persisted.config && comparableConfig(snapshot.config) !== comparableConfig(persisted.config))) {
        throw new AssistantProposalBlockedError("settings_changed");
    }
    const targetIds = [...new Set(proposal.nodeIds)];
    const hasMissingTarget = (nodes: CanvasNodeData[]) => targetIds.some((id) => !nodes.some((item) => item.id === id));
    if (hasMissingTarget(snapshot.nodes) || hasMissingTarget(persisted.nodes)) {
        throw new AssistantProposalBlockedError("canvas_changed");
    }
    const normalizedSnapshot = normalizeTargetNodesAndEdges(snapshot.nodes, snapshot.connections);
    const normalizedPersisted = normalizeTargetNodesAndEdges(persisted.nodes, persisted.connections);
    const snapshotTargetContent = proposalGenerationContent(proposal, { ...snapshot, nodes: normalizedSnapshot.nodes, connections: normalizedSnapshot.connections });
    const persistedTargetContent = proposalGenerationContent(proposal, { ...snapshot, nodes: normalizedPersisted.nodes, connections: normalizedPersisted.connections });
    if (snapshotTargetContent !== persistedTargetContent) throw new AssistantProposalBlockedError("content_mismatch");
    if (!matchesFrozenProposalTargets(proposal, normalizedSnapshot.nodes, normalizedSnapshot.connections, snapshot.config)) {
        throw new AssistantProposalBlockedError("canvas_changed");
    }
    const latest = structuredClone(readCurrent());
    if (snapshot.canvasId !== latest.canvasId || latest.canvasHasUnconfirmedEdits || hasMissingTarget(latest.nodes)) {
        throw new AssistantProposalBlockedError("canvas_changed");
    }
    const normalizedLatest = normalizeTargetNodesAndEdges(latest.nodes, latest.connections);
    if (snapshotTargetContent !== proposalGenerationContent(proposal, { ...latest, nodes: normalizedLatest.nodes, connections: normalizedLatest.connections })) {
        throw new AssistantProposalBlockedError("canvas_changed");
    }
    if (latest.modelConfigHasUnconfirmedEdits || snapshot.modelConfigRevision !== latest.modelConfigRevision ||
        comparableConfig(snapshot.config) !== comparableConfig(latest.config) || canonicalize(snapshot.skills) !== canonicalize(latest.skills)) {
        throw new AssistantProposalBlockedError("settings_changed");
    }
    return { nodes: snapshot.nodes, connections: snapshot.connections, config: snapshot.config, assets: latest.assets, skills: snapshot.skills };
}
