import { createClientId } from "@/lib/client-id";
import { http } from "@/services/api/request";
import { taskDiagnosticHeaders } from "@/services/diagnostics/client-diagnostics";

export type WorkspaceCallerKind = "manual" | "assistant" | "external";

export type WorkspaceOperationResult<T = unknown> = {
    op: string;
    opId?: string;
    replayed: boolean;
    result: T;
    revision?: number;
    caller?: WorkspaceCallerKind;
};

export type CanvasDocumentCommitResult = {
    canvasId: string;
    revision: number;
    title?: string;
    updatedAt?: string;
};

export type CanvasDocumentPatchPayload = {
    canvasId: string;
    baseRevision: number;
    upsertNodes?: unknown[];
    deleteNodeIds?: string[];
    upsertConnections?: unknown[];
    deleteConnectionIds?: string[];
    connectionOrder?: string[];
    upsertChatSessions?: unknown[];
    deleteChatSessionIds?: string[];
    fields?: Record<string, unknown>;
    expectedNodes?: Record<string, unknown>;
    expectedConnections?: Record<string, unknown>;
    expectedChatSessions?: Record<string, unknown>;
    expectedFields?: Record<string, unknown>;
    forceHistorySnapshot?: boolean;
};

export type CanvasDocumentPatchInput = CanvasDocumentPatchPayload & {
    operationId: string;
};

export type CanvasDocumentPatchResult = {
    canvasId: string;
    revision: number;
    title?: string;
    updatedAt?: string;
    serverAdvanced?: boolean;
    mediaPreserved?: boolean;
    snapshotCaptured?: boolean;
    mergedFromRevision?: number;
    document?: Record<string, unknown>;
};

export async function patchCanvasDocument(input: CanvasDocumentPatchInput, signal?: AbortSignal) {
    return executeWorkspaceOperation<CanvasDocumentPatchResult>("canvas.document.patch", {
        opId: input.operationId,
        params: {
            canvasId: input.canvasId,
            baseRevision: input.baseRevision,
            ...(input.upsertNodes?.length ? { upsertNodes: input.upsertNodes } : {}),
            ...(input.deleteNodeIds?.length ? { deleteNodeIds: input.deleteNodeIds } : {}),
            ...(input.upsertConnections?.length ? { upsertConnections: input.upsertConnections } : {}),
            ...(input.deleteConnectionIds?.length ? { deleteConnectionIds: input.deleteConnectionIds } : {}),
            ...(input.connectionOrder?.length ? { connectionOrder: input.connectionOrder } : {}),
            ...(input.upsertChatSessions?.length ? { upsertChatSessions: input.upsertChatSessions } : {}),
            ...(input.deleteChatSessionIds?.length ? { deleteChatSessionIds: input.deleteChatSessionIds } : {}),
            ...(input.fields && Object.keys(input.fields).length ? { fields: input.fields } : {}),
            ...(input.expectedNodes && Object.keys(input.expectedNodes).length ? { expectedNodes: input.expectedNodes } : {}),
            ...(input.expectedConnections && Object.keys(input.expectedConnections).length ? { expectedConnections: input.expectedConnections } : {}),
            ...(input.expectedChatSessions && Object.keys(input.expectedChatSessions).length ? { expectedChatSessions: input.expectedChatSessions } : {}),
            ...(input.expectedFields && Object.keys(input.expectedFields).length ? { expectedFields: input.expectedFields } : {}),
            ...(input.forceHistorySnapshot ? { forceHistorySnapshot: true } : {}),
        },
    }, signal);
}

export async function executeWorkspaceOperation<T>(
    op: string,
    body: { opId?: string; params: unknown },
    signal?: AbortSignal,
    headers?: Record<string, string>,
) {
    return http.post<WorkspaceOperationResult<T>>(`/ops/${encodeURIComponent(op)}`, body, { signal, headers });
}

export async function commitCanvasDocument(input: {
    operationId: string;
    canvasId: string;
    expectedRevision: number;
    document: Record<string, unknown>;
}, signal?: AbortSignal) {
    return executeWorkspaceOperation<CanvasDocumentCommitResult>("canvas.document.commit", {
        opId: input.operationId,
        params: {
            canvasId: input.canvasId,
            expectedRevision: input.expectedRevision,
            document: input.document,
        },
    }, signal);
}

export type CanvasTaskBindReceipt = {
    applied?: boolean;
    canvasId?: string;
    nodeId?: string;
    taskId?: string;
    outputIndex?: number;
    effectKey?: string;
    mediaType?: string;
    assetId?: string;
    resourceId?: string;
    storageKey?: string;
    content?: string;
    revision?: number;
    alreadyBound?: boolean;
    bindingStatus?: "bound" | "deleted" | "replaced";
    historical?: {
        taskId?: string;
        content?: string;
        storageKey?: string;
        assetId?: string;
        resourceId?: string;
        revision?: number;
    };
    canvas?: CanvasProjectLike;
    node?: {
        id?: string;
        title?: string;
        position?: { x?: number; y?: number };
        metadata?: Record<string, unknown>;
    };
};

type CanvasProjectLike = {
    id?: string;
    revision?: number;
    nodes?: CanvasTaskBindReceipt["node"][];
    [key: string]: unknown;
};

export type ConversationMessageAttachReceipt = {
    applied?: boolean;
    conversationId?: string;
    messageId?: string;
    taskId?: string;
    outputIndex?: number;
    effectKey?: string;
    mediaType?: string;
    assetId?: string;
    resourceId?: string;
    storageKey?: string;
    content?: string;
    resultUrls?: string[];
    revision?: number;
    alreadyBound?: boolean;
    bindingStatus?: "bound" | "deleted" | "replaced";
    historical?: {
        taskId?: string;
        content?: string;
        resultUrls?: string[];
        revision?: number;
    };
    conversation?: Record<string, unknown>;
    message?: Record<string, unknown>;
};

export async function attachConversationMessage(input: {
    operationId: string;
    conversationId: string;
    taskId: string;
    messageId: string;
    outputIndex?: number;
    signal?: AbortSignal;
}) {
    return executeWorkspaceOperation<ConversationMessageAttachReceipt>(
        "conversation.message.attach",
        {
            opId: input.operationId,
            params: {
                conversationId: input.conversationId,
                taskId: input.taskId,
                messageId: input.messageId,
                outputIndex: input.outputIndex ?? 0,
            },
        },
        input.signal,
    );
}

export async function bindCanvasTaskOutput(input: {
    operationId: string;
    canvasId: string;
    taskId: string;
    nodeId: string;
    outputIndex?: number;
    signal?: AbortSignal;
    traceId?: string;
}) {
    return executeWorkspaceOperation<CanvasTaskBindReceipt>(
        "canvas.task.bind",
        {
            opId: input.operationId,
            params: {
                canvasId: input.canvasId,
                taskId: input.taskId,
                nodeId: input.nodeId,
                outputIndex: input.outputIndex ?? 0,
            },
        },
        input.signal,
        taskDiagnosticHeaders(input.taskId, input.traceId),
    );
}

export type CanvasVideoSplitShotsResult = {
    canvasId: string;
    sourceNodeId: string;
    durationMs: number;
    detectionMode: string;
    rawCutCount: number;
    cutsMs: number[];
    shotCount: number;
    createdNodeIds: string[];
    storyboardNodeId?: string;
    revision: number;
    local: boolean;
    charged: boolean;
};

export async function splitCanvasVideoShots(input: {
    operationId: string;
    canvasId: string;
    nodeId: string;
    expectedRevision: number;
    cutsMs?: number[];
    sceneThreshold?: number;
    minShotMs?: number;
    maxShots?: number;
    createVideoClips?: boolean;
    createKeyframes?: boolean;
    createStoryboard?: boolean;
    storyboardTitle?: string;
    signal?: AbortSignal;
}) {
    return executeWorkspaceOperation<CanvasVideoSplitShotsResult>(
        "canvas.video.split_shots",
        {
            opId: input.operationId,
            params: {
                canvasId: input.canvasId,
                nodeId: input.nodeId,
                expectedRevision: input.expectedRevision,
                ...(input.cutsMs?.length ? { cutsMs: input.cutsMs } : {}),
                ...(input.sceneThreshold !== undefined ? { sceneThreshold: input.sceneThreshold } : {}),
                ...(input.minShotMs !== undefined ? { minShotMs: input.minShotMs } : {}),
                ...(input.maxShots !== undefined ? { maxShots: input.maxShots } : {}),
                ...(input.createVideoClips !== undefined ? { createVideoClips: input.createVideoClips } : {}),
                ...(input.createKeyframes !== undefined ? { createKeyframes: input.createKeyframes } : {}),
                ...(input.createStoryboard !== undefined ? { createStoryboard: input.createStoryboard } : {}),
                ...(input.storyboardTitle ? { storyboardTitle: input.storyboardTitle } : {}),
            },
        },
        input.signal,
    );
}

export type FactOutputMode =
    | "video_prompt"
    | "storyboard_table"
    | "frame_and_video"
    | "style_dna"
    | "fact_json";

export type MediaFactMeta = {
    durationSec: number;
    analyzedSec: number;
    hasAudio: boolean;
    ffmpegSceneCutsSec?: number[];
    truncated?: boolean;
};

export type MediaFactStyleDNA = {
    visualStyle: string;
    colorPalette: string;
    lighting: string;
    cameraLanguage: string;
    pacingProfile: string;
};

export type MediaFactEntity = {
    id: string;
    role: string;
    apparentGender: string;
    appearance: string;
    costumeAndProps: string;
};

export type MediaFactLocation = {
    id: string;
    name: string;
    details: string;
};

export type MediaFactAudio = {
    audioObservable: boolean;
    hasSpeech: boolean;
    speechLanguage: string;
    verbatimOrSummarySpeech: string;
    voiceProfile: string;
    sfx: string[];
    bgm: string;
};

export type MediaFactShot = {
    index: number;
    startSec: number;
    endSec: number;
    locationId?: string;
    shotSize: string;
    cameraAngle?: string;
    cameraMovement: string;
    blocking?: string;
    startPose?: string;
    action: string;
    endPose?: string;
    vfx?: string;
    audioCue?: string;
    dialogue?: string;
};

export type MediaFactTextOverlay = {
    hasHardSubtitles: boolean;
    hasWatermark: boolean;
    notes?: string;
};

export type MediaFactIR = {
    version: number;
    mediaMeta: MediaFactMeta;
    styleDNA: MediaFactStyleDNA;
    entities: MediaFactEntity[];
    locations: MediaFactLocation[];
    audioFacts: MediaFactAudio;
    shots: MediaFactShot[];
    textOverlays: MediaFactTextOverlay;
};

export type CompiledPromptPart = {
    partIndex: number;
    startSec: number;
    endSec: number;
    prompt: string;
};

export type CompiledStoryboardRow = {
    shotNumber: number;
    timeRange: string;
    durationSec: number;
    shotSize: string;
    cameraMovement: string;
    visualDescription: string;
    audioNote: string;
};

export type FactRewriteMode = "auto" | "llm" | "template";

export type CompileFactsResult = {
    outputMode: FactOutputMode;
    targetFamily: string;
    maxClipSec: number;
    partCount: number;
    parts?: CompiledPromptPart[];
    text: string;
    framePrompt?: string;
    videoPrompt?: string;
    storyboardRows?: CompiledStoryboardRow[];
    rewriteMode?: "llm" | "template";
    rewriteModel?: string;
};

export type AnalyzeMediaFactsResult = {
    source: {
        resourceId?: string;
        version?: string;
        mimeType?: string;
    };
    reviewModel: string;
    chunksAnalyzed: number;
    factIR: MediaFactIR;
    compiled: CompileFactsResult;
};

export async function analyzeMediaFacts(input: {
    canvasId: string;
    nodeId?: string;
    assetId?: string;
    resourceId?: string;
    expectedVersion?: string;
    maxDurationSec?: number;
    sceneThreshold?: number;
    outputMode?: FactOutputMode;
    targetModel?: string;
    includeNegative?: boolean;
    includeAudio?: boolean;
    separateLocks?: boolean;
    preserveComposition?: boolean;
    replacementSubject?: string;
    replacementSetting?: string;
    rewriteMode?: FactRewriteMode;
    signal?: AbortSignal;
}) {
    return executeWorkspaceOperation<AnalyzeMediaFactsResult>(
        "media.analyze_facts",
        {
            params: {
                canvasId: input.canvasId,
                ...(input.nodeId ? { nodeId: input.nodeId } : {}),
                ...(input.assetId ? { assetId: input.assetId } : {}),
                ...(input.resourceId ? { resourceId: input.resourceId } : {}),
                ...(input.expectedVersion ? { expectedVersion: input.expectedVersion } : {}),
                ...(input.maxDurationSec !== undefined ? { maxDurationSec: input.maxDurationSec } : {}),
                ...(input.sceneThreshold !== undefined ? { sceneThreshold: input.sceneThreshold } : {}),
                ...(input.outputMode ? { outputMode: input.outputMode } : {}),
                ...(input.targetModel ? { targetModel: input.targetModel } : {}),
                ...(input.includeNegative !== undefined ? { includeNegative: input.includeNegative } : {}),
                ...(input.includeAudio !== undefined ? { includeAudio: input.includeAudio } : {}),
                ...(input.separateLocks !== undefined ? { separateLocks: input.separateLocks } : {}),
                ...(input.preserveComposition !== undefined ? { preserveComposition: input.preserveComposition } : {}),
                ...(input.replacementSubject ? { replacementSubject: input.replacementSubject } : {}),
                ...(input.replacementSetting ? { replacementSetting: input.replacementSetting } : {}),
                ...(input.rewriteMode ? { rewriteMode: input.rewriteMode } : {}),
            },
        },
        input.signal,
    );
}

export async function compileMediaFacts(input: {
    canvasId?: string;
    factIR: MediaFactIR;
    outputMode?: FactOutputMode;
    targetModel?: string;
    includeNegative?: boolean;
    includeAudio?: boolean;
    separateLocks?: boolean;
    preserveComposition?: boolean;
    replacementSubject?: string;
    replacementSetting?: string;
    rewriteMode?: FactRewriteMode;
    signal?: AbortSignal;
}) {
    return executeWorkspaceOperation<CompileFactsResult>(
        "media.compile_facts",
        {
            params: {
                ...(input.canvasId ? { canvasId: input.canvasId } : {}),
                factIR: input.factIR,
                ...(input.outputMode ? { outputMode: input.outputMode } : {}),
                ...(input.targetModel ? { targetModel: input.targetModel } : {}),
                ...(input.includeNegative !== undefined ? { includeNegative: input.includeNegative } : {}),
                ...(input.includeAudio !== undefined ? { includeAudio: input.includeAudio } : {}),
                ...(input.separateLocks !== undefined ? { separateLocks: input.separateLocks } : {}),
                ...(input.preserveComposition !== undefined ? { preserveComposition: input.preserveComposition } : {}),
                ...(input.replacementSubject ? { replacementSubject: input.replacementSubject } : {}),
                ...(input.replacementSetting ? { replacementSetting: input.replacementSetting } : {}),
                ...(input.rewriteMode ? { rewriteMode: input.rewriteMode } : {}),
            },
        },
        input.signal,
    );
}

export type EntityCardUpsertInput = {
    operationId?: string;
    id?: string;
    category: "character" | "environment" | "prop";
    title: string;
    folderId?: string;
    source?: string;
    definition?: Record<string, unknown>;
    representations?: Array<{
        id?: string;
        resourceId?: string;
        url?: string;
        role?: string;
        label?: string;
        notes?: string;
        width?: number;
        height?: number;
    }>;
    voice?: {
        profileId?: string;
        voiceKey?: string;
        voiceName?: string;
        provider?: string;
        language?: string;
        voiceAge?: string;
        timbre?: string;
        sampleResourceId?: string;
        sampleUrl?: string;
        instructions?: string;
    };
    tags?: string[];
    projectName?: string;
    note?: string;
    expectedVersion?: number;
    locked?: boolean;
    projectExclusive?: boolean;
    unlockAndRelock?: boolean;
    forceOverwrite?: boolean;
    changeReason?: string;
    canvasId?: string;
};

export type EntityCardUpsertResult = {
    assetId: string;
    category: string;
    title: string;
    created: boolean;
    version: number;
    versionLabel: string;
    previousVersion: number;
    versionBumped: boolean;
    locked: boolean;
    projectExclusive: boolean;
    representationCount: number;
    hasVoice: boolean;
    asset: Record<string, unknown>;
};

export async function upsertEntityCardOperation(input: EntityCardUpsertInput, signal?: AbortSignal) {
    const { operationId, ...params } = input;
    const opId = operationId?.trim() || `entity-${createClientId()}`;
    return executeWorkspaceOperation<EntityCardUpsertResult>(
        "asset.entity.upsert",
        {
            opId,
            params,
        },
        signal,
    );
}
