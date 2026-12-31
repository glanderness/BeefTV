import { l } from "@/i18n/store";
import type { ProviderExternalAssetRef, ProviderExternalAssetSnapshot } from "@/lib/provider-external-assets";
import type { CostEstimate, CostSummary } from "./cost-estimate";

/** 后端给出的不可用原因（穷举，见契约 A1）；未知值一律走兜底文案。 */
export type AssistantUnavailableReason =
    | "model_not_configured"
    | "credential_missing"
    | "model_protocol_unsupported"
    | "host_starting"
    | "host_busy"
    | "host_start_failed"
    | "host_unreachable";

export type AssistantModelInfo = {
    id: string;
    channelId: string;
    channelName: string;
    supportedThinkingLevels?: AssistantThinkingLevel[];
};

import type { AssistantPendingTakeover, AssistantTakeoverHandback } from "./assistant-takeover";
import type {
    AssistantPendingDecisionCard,
    AssistantResolvedDecisionCard,
} from "./assistant-decision-cards";

export type {
    AssistantPendingTakeover,
    AssistantTakeoverDiff,
    AssistantTakeoverHandback,
    AssistantTakeoverTrigger,
} from "./assistant-takeover";

export type {
    AssistantDecisionCardType,
    AssistantPendingDecisionCard,
    AssistantResolvedDecisionCard,
    DecisionCardSubmissionPayload,
    DecisionMediaItem,
    DecisionPlanOption,
    DecisionQuestion,
    DecisionQuestionOption,
} from "./assistant-decision-cards";

export type AssistantPermissionMode = "read-only" | "canvas" | "full-access";

export function assistantPermissionMode(value: unknown): AssistantPermissionMode {
    return value === "read-only" || value === "full-access" ? value : "canvas";
}

export const ASSISTANT_THINKING_LEVELS: readonly AssistantThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

export type AssistantThinkingLevel = "off" | "minimal" | "low" | "medium" | "high";

export function assistantThinkingLevel(value: unknown): AssistantThinkingLevel {
    return value === "off" || value === "minimal" || value === "low" || value === "medium" || value === "high"
        ? value
        : "low";
}

export function normalizeAssistantThinkingLevels(raw: unknown): AssistantThinkingLevel[] {
    if (!Array.isArray(raw)) return [];
    const present = new Set<AssistantThinkingLevel>();
    for (const item of raw) {
        const token = typeof item === "string"
            ? item
            : item && typeof item === "object"
              ? ((item as Record<string, unknown>).value ?? (item as Record<string, unknown>).id ?? "")
              : "";
        if (typeof token !== "string") continue;
        const lower = token.trim().toLowerCase();
        if (lower === "off" || lower === "none" || lower === "disabled") {
            present.add("off");
        } else if (lower === "minimal" || lower === "low" || lower === "medium" || lower === "high") {
            present.add(lower);
        }
    }
    return ASSISTANT_THINKING_LEVELS.filter((level) => present.has(level));
}

export function clampAssistantThinkingLevel(
    level: AssistantThinkingLevel,
    supported: readonly AssistantThinkingLevel[],
): AssistantThinkingLevel {
    if (supported.length === 0 || supported.includes(level)) return level;
    const requestedIndex = ASSISTANT_THINKING_LEVELS.indexOf(level);
    if (requestedIndex < 0) return supported[0]!;
    for (let i = requestedIndex + 1; i < ASSISTANT_THINKING_LEVELS.length; i++) {
        const candidate = ASSISTANT_THINKING_LEVELS[i]!;
        if (supported.includes(candidate)) return candidate;
    }
    for (let i = requestedIndex - 1; i >= 0; i--) {
        const candidate = ASSISTANT_THINKING_LEVELS[i]!;
        if (supported.includes(candidate)) return candidate;
    }
    return supported[0]!;
}

export type AssistantContextUsage = {
    estimatedTokens: number;
    contextWindow: number;
    percent: number | null;
    totalInput: number;
    totalOutput: number;
    cacheRead: number;
    cacheWrite: number;
};

export type AgentHostStatus = {
    available: boolean;
    reason?: string;
    model?: AssistantModelInfo;
    url?: string;
    health?: { raw?: string };
};

/**
 * 模型思考过程的一个可读片段。
 *
 * 宿主只投影可读纯文本：签名、加密占位、工具参数和上游原始报文都不在这里。
 * 一个回合的思考会被模型拆成多段（中间夹工具调用），`status` 表示这一段是否还在生成。
 */
export type AssistantReasoningSegment = {
    id: string;
    text: string;
    status: "streaming" | "done";
};

/** 判定助手本轮是否已收到任何可见输出（正文或思考文本），用于避免思考流式输出期间误报“卡住/检查代理”。 */
export function hasAssistantStreamingOutput(
    streamed: string | null | undefined,
    reasoning: readonly AssistantReasoningSegment[] | null | undefined,
): boolean {
    return Boolean(streamed) || Boolean(reasoning?.some((segment) => Boolean(segment.text)));
}

export type AssistantToolPreviewImage = {
    dataUrl: string;
    mimeType: string;
    width?: number;
    height?: number;
};

export type AssistantToolVisualItem = {
    toolCallId?: string;
    tool: string;
    label?: string;
    ms?: number;
    previewImages: AssistantToolPreviewImage[];
};

export type AgentToolCall = {
    toolCallId?: string;
    tool: string;
    label?: string;
    args?: Record<string, unknown>;
    isError?: boolean;
    error?: string;
    ms?: number;
    replayed?: boolean;
    /** Whitelisted successful media result, not model prose or tool arguments. */
    mediaFacts?: AssistantMediaFacts;
    mediaEvidence?: AssistantMediaFacts[];
    /** Bounded thumbnails captured from external MCP visual tools (e.g. Cua Driver). */
    previewImages?: AssistantToolPreviewImage[];
};

export type AssistantMediaFacts = {
    source: { resourceId: string; version: string; startMs: number; endMs: number; nodeId?: string };
    mode: "frames" | "video" | "audio" | "check";
    durationMs: number;
    hasAudio: boolean;
    silenceIntervals?: { startMs: number; endMs: number }[];
    meanDb?: number;
    peakDb?: number;
};

/** 一个回合真正落到画布上的改动；没写任何东西时后端给 null。 */
export type AssistantTurnChange = {
    revisionBefore: number;
    revisionAfter: number;
    createdNodeIds: string[];
    updatedNodeIds: string[];
    createdEdgeIds: string[];
    timelineUpdated?: boolean;
    deletedNodeIds?: string[];
    deletedEdgeIds?: string[];
    documentUpdated?: boolean;
    canvasChanges?: AssistantCanvasChange[];
};

export type AssistantCanvasChange = Omit<AssistantTurnChange, "canvasChanges"> & { canvasId: string; operationIds: string[] };

export type GenerationExternalAssetTargetView = {
    id: string;
    title?: string;
    kind: "image" | "video" | "audio";
    providerAsset: ProviderExternalAssetRef;
    previewUrl?: string;
    mimeType?: string;
    width?: number;
    height?: number;
    durationMs?: number;
};

export type GenerationOrderTargetView = {
    nodeId: string;
    title: string;
    kind: "image" | "video" | "audio";
    model?: string;
    modelKey: string;
    pricing?: unknown;
    estimate?: CostEstimate;
    prompt: string;
    parameters: Record<string, string>;
    metadata?: Record<string, unknown>;
    referenceNodeIds: string[];
    externalAssets?: GenerationExternalAssetTargetView[];
};

export type GenerationOrder = {
    orderId: string;
    proposalId: string;
    canvasId: string;
    canvasRevision: number;
    modelConfigRevision: number;
    callerKind: "manual" | "assistant" | "external";
    callerClient?: string;
    approvalMode: "ask" | "caller" | "auto";
    status: "pending" | "approved" | "submitted" | "dismissed" | "rejected";
    approvedBy?: string;
    approvedAt?: string;
    kind: "image" | "video" | "audio" | "mixed";
    model: string;
    modelKey: string;
    pricing?: unknown;
    note?: string;
    nodeIds: string[];
    productionNodeIds?: string[];
    targetViews?: GenerationOrderTargetView[];
    sourceTurnId?: string;
    sessionId?: string;
    estimatedCny?: number;
    taskIds?: string[];
    regenerate?: boolean;
    continuationId?: string;
    createdAt: string;
    updatedAt: string;
};

/** 付费生成提议（生成单）：后端只登记，不生成、不扣费，批准后统一按生成单执行。 */
export type AssistantGenerationProposal = {
    proposalId: string;
    orderId?: string;
    kind: "image" | "video" | "audio" | "mixed";
    nodeIds: string[];
    model: string;
    modelKey: string;
    pricing?: unknown;
    /** 后端按价格目录算出的合计，nodeIds 这一批的费用。 */
    estimate?: CostSummary;
    approvalMode?: "ask" | "caller" | "auto";
    status?: "pending" | "approved" | "submitted" | "rejected";
    note?: string;
    regenerate?: boolean;
    targets?: GenerationOrderTargetView[];
    order?: GenerationOrder;
    suggestedCapCny?: number;
    production?: { targets: { nodeId: string; title: string; kind: "image" | "video" | "audio"; modelKey: string; prompt: string; parameters: Record<string, string>; metadata?: Record<string, unknown>; referenceNodeIds: string[]; externalAssets?: GenerationExternalAssetTargetView[]; estimate?: CostEstimate }[]; estimate?: CostSummary };
    source?: { canvasId: string; canvasRevision: number; modelConfigRevision: number };
};

export type AssistantScriptOutputFile = {
    path: string;
    size: number;
    resourceId?: string;
    mimeType?: string;
};

export type AssistantScriptRunResult = {
    exitCode: number;
    timedOut: boolean;
    cancelled: boolean;
    durationMs: number;
    stdout: string;
    stderr: string;
    stdoutTruncated?: boolean;
    stderrTruncated?: boolean;
    outputFiles?: AssistantScriptOutputFile[];
};

export type AssistantScriptProposal = {
    proposalId: string;
    turnId: string;
    canvasId: string;
    sessionId?: string;
    skillId: string;
    skillName: string;
    versionId: string;
    version: string;
    contentHash: string;
    scriptPath: string;
    interpreter: "python3" | "bash" | "node";
    args: string[];
    stdinPreview?: string;
    hasStdin?: boolean;
    timeoutSec: number;
    useWorkspaceOutputDir?: boolean;
    note?: string;
    status: "pending" | "running" | "completed" | "failed" | "cancelled" | "skipped";
    result?: AssistantScriptRunResult;
};

export function normalizeAssistantPendingApproval(raw: AssistantPendingApproval): AssistantPendingApproval {
    if (!raw || (Array.isArray(raw.targets) && raw.targets.length > 0)) return raw;
    const nested = raw.details?.targets;
    if (!Array.isArray(nested) || nested.length === 0) return raw;
    return { ...raw, targets: nested };
}

export function normalizeAssistantProposal(proposal: AssistantGenerationProposal): AssistantGenerationProposal {
    const normalizeTarget = <T extends { parameters?: Record<string, string> | null; referenceNodeIds?: string[] | null }>(target: T): T => ({
        ...target,
        parameters: target.parameters && typeof target.parameters === "object" ? target.parameters : {},
        referenceNodeIds: Array.isArray(target.referenceNodeIds) ? target.referenceNodeIds : [],
    });
    return {
        ...proposal,
        nodeIds: Array.isArray(proposal.nodeIds) ? proposal.nodeIds : [],
        ...(proposal.targets !== undefined
            ? { targets: Array.isArray(proposal.targets) ? proposal.targets.map(normalizeTarget) : [] }
            : {}),
        ...(proposal.production
            ? {
                production: {
                    ...proposal.production,
                    targets: Array.isArray(proposal.production.targets) ? proposal.production.targets.map(normalizeTarget) : [],
                },
            }
            : {}),
    };
}

export type AssistantPlan = {
    goal: string;
    items: { id: string; title: string; status: "todo" | "doing" | "done" | "needs_user" | "blocked"; note?: string }[];
    done: number;
    total: number;
    updatedAt: string;
};

export type AssistantProductionMandate = {
    id: string;
    canvasId: string;
    sessionId?: string;
    maxAmountCny: number;
    spentAmountCny: number;
    reservedAmountCny: number;
    remainingCny: number;
    maxUnquotedCount: number;
    usedUnquotedCount: number;
    remainingUnquoted: number;
    allowedKinds: string[];
    status: "active" | "exhausted" | "revoked" | "expired";
    version: number;
    approvedBy?: string;
    expiresAt?: string;
    createdAt?: string;
    updatedAt?: string;
};

export type CreateAssistantMandateInput = {
    canvasId?: string;
    sessionId?: string;
    maxAmountCny: number;
    maxUnquotedCount?: number;
    allowedKinds?: string[];
    expiresInMinutes?: number;
};

export type AssistantActiveSessionPhase = "running" | "queued" | "gpu_parked" | "approval" | "retrying" | "idle";

export type AssistantActiveSessionSummary = {
    canvasId: string;
    sessionId?: string | null;
    turnId?: string | null;
    busy: boolean;
    phase: AssistantActiveSessionPhase;
    lifecycle?: AgentLifecycleEvent | null;
    parkedCount?: number;
    pendingApprovalCount?: number;
};

export type CanvasActiveTaskSummary = {
    canvasId: string;
    runningCount: number;
    queuedCount: number;
    totalCount: number;
};

export type AssistantActiveSummaryResponse = {
    sessions: AssistantActiveSessionSummary[];
    pendingApprovals: AssistantPendingApproval[];
    activeTasks?: CanvasActiveTaskSummary[];
    conversationCanvasIds?: string[];
    hostReachable?: boolean;
    projectsFingerprint?: string;
};

export type AssistantPendingApproval = {
    proposalId: string;
    canvasId?: string;
    sessionId?: string;
    turnId?: string;
    durableTaskId?: number;
    toolCallId?: string;
    toolName: string;
    opName?: string;
    kind?: string;
    kinds?: string[];
    nodeIds?: string[];
    summary?: string;
    reason?: string;
    message?: string;
    estimatedCny?: number;
    unquotedCount?: number;
    suggestedCapCny?: number;
    status?: string;
    createdAt?: string;
    targets?: Array<{ nodeId: string; title?: string; kind?: string; model?: string }>;
    details?: { targets?: Array<{ nodeId: string; title?: string; kind?: string; model?: string }>; [key: string]: unknown };
};

export type AgentLifecycleEvent = {
    type: "lifecycle";
    phase: "compaction" | "compaction_end" | "retry" | "retry_end" | "tool" | "tool_end" | "business" | "approval" | "queued";
    stage?: "processing" | "downloading" | "saving" | "saved" | "binding" | "rendering" | "exporting" | "checking" | "observation_unavailable";
    saved?: number;
    total?: number;
    position?: number;
    ahead?: number;
    estimatedWaitSec?: number;
    toolName?: string;
    proposalId?: string;
    parked?: boolean;
    reason?: string;
    aborted?: boolean;
    willRetry?: boolean;
    attempt?: number;
    maxAttempts?: number;
    success?: boolean;
};

export type StreamHandlers = {
    onSession?: (sessionId: string) => void;
    onDelta?: (delta: string) => void;
    onText?: (text: string) => void;
    /** 整段替换本回合的思考片段；宿主每次给的都是当前完整状态。 */
    onReasoning?: (segments: AssistantReasoningSegment[]) => void;
    onPlan?: (plan: AssistantPlan | null) => void;
    onToolPreviews?: (items: AssistantToolVisualItem[]) => void;
    onTurnEnd?: (end: AgentTurnEnd) => void;
    onLifecycle?: (event: AgentLifecycleEvent) => void;
    onApprovalRequired?: (approval: AssistantPendingApproval) => void;
    onPendingApprovals?: (approvals: AssistantPendingApproval[]) => void;
    onDecisionCardRequired?: (card: AssistantPendingDecisionCard) => void;
    onPendingDecisionCards?: (cards: AssistantPendingDecisionCard[]) => void;
    onTakeoverState?: (takeover: AssistantPendingTakeover | null) => void;
    onTakeoverResumed?: (handback: AssistantTakeoverHandback | null) => void;
    onHeartbeat?: (payload: { pendingApprovals?: AssistantPendingApproval[]; pendingDecisionCards?: AssistantPendingDecisionCard[] }) => void;
};

/**
 * 界面明确引用、且后端会再校验归属的额外资源。
 * 内置助手默认能读当前画布与画布关联的素材/任务；额外画布只读，素材只读。
 */
export type AgentChatReference =
    | {
        kind: "asset" | "canvas" | "resource";
        id: string;
    }
    | {
        kind: "external";
        id: string;
        externalAsset: ProviderExternalAssetSnapshot;
    };

export type AssistantAttachmentPurpose = "analysis" | "reference" | "character" | "scene" | "style" | "motion" | "first-frame" | "last-frame" | "rhythm" | "sound";
export type AssistantAttachment = {
    resourceId: string;
    mentionId?: string;
    kind: "image" | "video" | "audio" | "file";
    name: string;
    mimeType: string;
    bytes: number;
    purpose: AssistantAttachmentPurpose;
    start?: number;
    end?: number;
    durationMs?: number;
    nodeId?: string;
    assetId?: string;
};

/** skillName/version 是后端在选定时记下的显示名；缺失表示技能已不可识别，界面不得退回显示标识。 */
export type AssistantSkillSelection = { skillId: string; versionId: string; contentHash: string; skillName?: string; version?: string };
export type AssistantSupplementInput = { message: string; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[] };

export type AssistantPendingCanvasSync = {
    operationId: string;
    expectedRevision?: number;
    patch?: Record<string, unknown>;
    document?: Record<string, unknown>;
};

export type AgentChatRequest = {
    permissionMode?: AssistantPermissionMode;
    signal?: AbortSignal;
    selectedNodeIds?: string[];
    /** 当前消息里 @ 引用到的资源；后端逐项校验归属，任何一项非法都整轮拒绝。 */
    references?: AgentChatReference[];
    /** 只发当前会话；后端发现它已不是该画布的当前会话会整回合拒绝。 */
    sessionId?: string;
    /** 这次发送自己的标识：停止只指向它；同一标识重发不会再执行一次。 */
    requestId?: string;
    attachments?: AssistantAttachment[];
    skills?: AssistantSkillSelection[];
    pendingCanvasSync?: AssistantPendingCanvasSync;
};

export type AgentTurnEnd = {
    /** Backend projection of the source turn's durable intent fence. */
    proposalsInvalidated?: boolean;
    type: "turn_end";
    turnId?: string;
    requestId?: string;
    traceId?: string;
    /** Go-confirmed generation continuation identity, never inferred from text. */
    continuationId?: string;
    /** 宿主本回合实际使用的会话；旧 JSONL 会话首次发消息会交接给新的 Durable 会话，界面据此更新。 */
    sessionId?: string;
    permissionMode?: AssistantPermissionMode;
    reply: string;
    toolCalls: AgentToolCall[];
    /** 本回合模型返回的思考片段；宿主总是写这个字段（没有可读思考时是空数组），旧记录可能没有。 */
    reasoning?: AssistantReasoningSegment[];
    resolvedDecisionCards?: AssistantResolvedDecisionCard[];
    change?: AssistantTurnChange | null;
    proposals?: AssistantGenerationProposal[];
    scriptProposals?: AssistantScriptProposal[];
    outputs?: AssistantTurnOutput[];
    plan?: AssistantPlan | null;
    error: string | null;
    errorReason?: string | null;
    rawStopReason?: string | null;
    cancelled: boolean;
    supplements?: string[];
    attachments?: AssistantAttachment[];
    skills?: AssistantSkillSelection[];
    supplementInputs?: AssistantSupplementInput[];
    persistence?: string;
    metrics?: { firstTokenMs: number | null; totalMs: number };
};

export type AssistantTurn = {
    proposalsInvalidated?: boolean;
    turnId: string;
    requestId?: string;
    traceId?: string;
    continuationId?: string;
    permissionMode?: AssistantPermissionMode;
    userText: string;
    selectedNodeIds: string[];
    reply: string;
    toolCalls: AgentToolCall[];
    /** 与 AgentTurnEnd.reasoning 同形；旧记录没有这个字段，没有可读思考的回合是空数组。 */
    reasoning?: AssistantReasoningSegment[];
    change: AssistantTurnChange | null;
    proposals: AssistantGenerationProposal[];
    scriptProposals?: AssistantScriptProposal[];
    resolvedDecisionCards?: AssistantResolvedDecisionCard[];
    outputs?: AssistantTurnOutput[];
    plan?: AssistantPlan | null;
    error: string | null;
    errorReason?: string | null;
    rawStopReason?: string | null;
    cancelled: boolean;
    supplements?: string[];
    attachments?: AssistantAttachment[];
    skills?: AssistantSkillSelection[];
    supplementInputs?: AssistantSupplementInput[];
    createdAt: string;
};

/** Trusted render & deliverable receipts in creation order; task/resource access still uses owned APIs. */
export type AssistantTurnOutput = { taskId: string; kind: "video"; sourceRevision?: number }
    | { kind: "project"; resourceId: string; fileName: string; sourceRevision?: number }
    | { kind: "file"; resourceId: string; fileName: string; mimeType?: string; bytes?: number };

export type AssistantSessionForkSource = {
    sessionId: string;
    turnId: string;
    turnIndex: number;
    sourceTitle?: string;
    createdAt?: string;
};

export type AssistantSessionSummary = {
    sessionId: string;
    title: string;
    updatedAt: string;
    turnCount: number;
    forkedFrom?: AssistantSessionForkSource;
};

export type AssistantSessionList = {
    currentSessionId: string | null;
    sessions: AssistantSessionSummary[];
};

export type AssistantRequestStatus = "running" | "settled" | "not_found" | "unknown";

export type AssistantTurnQueueInfo = {
    position: number;
    ahead: number;
    estimatedWaitSec?: number;
};

export type SubmittedAssistantTurn = {
    admitted: true;
    sessionId: string;
    turnId: string;
    requestId: string;
    submissionId?: number | null;
    canvasRevision?: number;
    canvasServerAdvanced?: boolean;
    canvasDocument?: Record<string, unknown>;
    status: "running" | "queued" | "settled";
    queue?: AssistantTurnQueueInfo;
    record?: AgentTurnEnd | null;
};

export type AssistantHistory = {
    sessionId: string;
    requestStatus?: AssistantRequestStatus;
    plan?: AssistantPlan | null;
    pausedTurnReason?: string | null;
    thinkingLevel?: AssistantThinkingLevel;
    contextUsage?: AssistantContextUsage | null;
    forkedFrom?: AssistantSessionForkSource | null;
    activeMandate?: AssistantProductionMandate | null;
    hasPriorMandate?: boolean;
    pendingApprovals?: AssistantPendingApproval[];
    pendingDecisionCards?: AssistantPendingDecisionCard[];
    pendingTakeover?: AssistantPendingTakeover | null;
    turns: (AssistantTurn & { undone?: boolean })[];
    active?: { turnId: string; requestId?: string; continuationId?: string; userText: string; selectedNodeIds: string[]; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[];
        references?: AgentChatReference[]; supplements?: string[]; supplementInputs?: AssistantSupplementInput[]; permissionMode?: AssistantPermissionMode; createdAt: string; status: "running";
        /** 正在进行的回合此刻的进度（例如模型重试或等待审批），只用于展示，结束后不再返回。 */
        lifecycle?: AgentLifecycleEvent | null; plan?: AssistantPlan | null; streamed?: string;
        /** 正在进行回合的思考片段，与流式推送的 reasoning_snapshot 同形。 */
        reasoning?: AssistantReasoningSegment[];
        /** 正在休眠等待用户确认的付费工具审批单。 */
        pendingApprovals?: AssistantPendingApproval[];
        /** 正在休眠等待用户选择的原生交互决策卡。 */
        pendingDecisionCards?: AssistantPendingDecisionCard[];
        /** 正在休眠等待用户交还的画布接管态。 */
        pendingTakeover?: AssistantPendingTakeover | null;
        /** 本轮已完成的外部 MCP 视觉工具缩略图（如本机软件窗口截图）。 */
        toolPreviews?: AssistantToolVisualItem[]; } | null;
};

/**
 * 停止的结果：stopped 正在执行，已停下；finished 已经结束；
 * pending 助手还没开始处理它，之后到达也不会执行。
 */
export type AgentCancelState = "stopped" | "finished" | "pending";

/**
 * 与后端 agent_proxy 超时预算匹配，避免默认 4s 请求超时误报「没能读取对话」：
 * - 状态查询：探测 + 宿主冷启动宽限（20s + 3s）-> 25s
 * - 会话/历史只读：宿主冷启动（20s）+ 代理读取（30s）-> 55s
 * - 会话切换/创建/删除/重启：停止延续任务（30s）+ 宿主转发（30s）-> 65s
 */
export const ASSISTANT_STATUS_TIMEOUT_MS = 25_000;
export const ASSISTANT_READ_TIMEOUT_MS = 55_000;
export const ASSISTANT_MUTATION_TIMEOUT_MS = 65_000;

/**
 * 流式结束但本次回合没有结算事件时的用户可见错误。
 *
 * 宿主对每一次对话都恰好发一条 `turn_end`；收到它才算这一回合真的结束。
 * 把「流断了」当成正常结束会让面板停在一段半截回复上，必须显式失败。
 */
export const AGENT_STREAM_INCOMPLETE_MESSAGE = "创作助手的回复没有完整结束，请再试一次";

/**
 * 服务端失败原因只用于分支，展示给用户的永远是用户语。
 * 这些 reason 由后端给出（见 handler/agent_proxy.go 与 agent_host_lifecycle.go）。
 */
export function agentAssistantFailureText(reason: string | undefined, fallback?: string) {
    const resolvedFallback = fallback ?? l("创作助手暂时不可用，请稍后再试", "Creative Assistant is temporarily unavailable. Please try again later.");
    switch (reason) {
        case "model_not_configured":
        case "model_protocol_unsupported":
            return l("还没有可用的助手模型，请先到设置里配置助手模型。", "No assistant model is available yet. Configure one in Settings first.");
        case "credential_missing":
            return l("BeefTV 还没连接好，请先完成连接后再使用助手。", "BeefTV is not connected yet. Connect your account before using the assistant.");
        case "forbidden":
        case "unauthorized":
        case "unauthenticated":
            return l("当前页面无法使用创作助手，请在 BeefTV 桌面端打开或刷新页面后重试。", "Creative Assistant is unavailable on this page. Sign in again or refresh the page and retry.");
        case "desktop_token_required":
            return l("当前页面与桌面端连接已失效，请重启 BeefTV 或重新打开窗口。", "Connection to the desktop app expired. Restart BeefTV or reopen the window.");
        case "skill_instruction_too_large":
            return l("所选技能包超出解压上限或不可读取，请检查技能包后重试。", "The selected skill package is too large or unreadable. Check the package and retry.");
        case "skill_context_budget_exceeded":
        case "skill_context_model_unavailable":
            return l("当前所选技能内容超出模型单次可处理的范围，请精简技能内容或更换上下文更大的助手模型后重试。", "The selected skill exceeds the model's context limit. Trim it or switch to a larger-context model.");
        case "skill_version_unavailable":
        case "skill_context_pin_unavailable":
        case "skill_package_unreadable":
        case "skill_file_unavailable":
            return l("所选技能不可用或版本已变化，请在输入框移除该技能后重新添加再试。", "The selected skill is unavailable or changed version. Remove and re-add it in the composer.");
        case "skill_not_installed":
        case "skill_not_selected":
        case "invalid_skill_selection":
            return l("所选技能未安装或已停用，请重新选择可用技能后再试。", "The selected skill is not installed or is disabled. Choose an available skill and retry.");
        case "skill_capability_unavailable":
            return l("当前技能需要多模态理解等能力，请先在模型设置中配置对应模型后再试。", "This skill requires multimodal capabilities. Configure a matching model in Settings first.");
        case "skill_context_unavailable":
        case "skill_context_service_unavailable":
        case "skill_scope_reset_pending":
            return l("技能状态正在更新或暂时不可用，请重试或移除当前技能后再试。", "Skill state is updating or temporarily unavailable. Retry or remove the skill.");
        case "script_interpreter_missing":
            return l("本机缺少运行该技能脚本所需的解释器环境（如 Python 或 Bash），请安装后再试。", "Required script interpreter (such as Python or Bash) is missing on this machine.");
        case "script_interpreter_unsupported":
        case "unsupported_script_interpreter":
            return l("该技能包含暂不支持直接运行的脚本类型（目前支持 Python、Bash、Node.js）。", "This skill contains an unsupported script runtime (Python, Bash, and Node.js are supported).");
        case "body_too_large":
        case "http_413":
            return l("本次消息内容过大，请缩短消息或减少附件后重试。", "This message is too large. Shorten it or remove attachments and retry.");
        case "turn_timeout":
            return l("模型响应超时", "Model request timed out");
        case "turn_interrupted":
            return l("上一轮已中断", "Previous turn was interrupted");
        case "turn_request_budget_exhausted":
        case "turn_tool_step_budget_exhausted":
            return l("这一轮已达到调用上限，已停止继续执行。可以发送新消息继续。", "This turn reached its step limit and stopped. Send a new message to continue.");
        case "request_budget_exhausted":
            return l("当前配置的总调用预算已用完，请检查助手运行配置。", "The configured request budget is exhausted. Check your assistant runtime settings.");
        case "request_budget_storage_unavailable":
            return l("本地记录读取异常，请重启软件后重试；如仍失败请检查磁盘空间。", "Could not read local usage records. Restart the app and check disk space if this persists.");
        case "partial_output_stream_interrupted":
            return l("回复中途断开", "Reply disconnected mid-stream");
        case "model_output_truncated":
            return l("回复达到长度上限", "Reply reached the length limit");
        case "model_content_filtered":
            return l("上游模型触发了安全审核拦截，请调整措辞后重试。", "Blocked by the model's safety filter. Adjust your prompt and try again.");
        case "stream_ended_without_finish_reason":
            return l("回复意外中断", "Reply ended unexpectedly");
        case "upstream_eof_before_first_byte":
            return l("模型服务连接中断", "Connection to the model service was dropped");
        case "stream_idle_timeout":
            return l("模型长时间未响应", "Model stopped responding");
        case "provider_rate_limited":
            return l("当前请求较多（限流），稍后点继续即可。", "Too many requests (rate limited). Wait a moment and click Continue.");
        case "provider_unavailable":
            return l("模型服务暂时繁忙", "Model service is temporarily busy");
        case "provider_quota_exhausted":
            return l("模型服务额度或余额不足，请检查账户余额后再试。", "Insufficient balance or credit. Please check your account balance and top up before trying again.");
        case "model_network_error":
            return l("网络连接中断，开代理请检查「通用设置 → 网络代理」", "Network connection interrupted. Check your connection or proxy settings and retry.");
        case "model_error":
        case "provider_error":
        case "model_request_failed":
            return l("回复中途中断", "Reply interrupted");
        case "host_unreachable":
        case "host_unhealthy":
        case "host_token_missing":
        case "host_command_missing":
        case "host_start_failed":
            return l("创作助手还没准备好，请稍后再试", "Creative Assistant is not ready yet. Please try again shortly.");
        case "read_only_client":
            return l("当前连接仅支持读取，不能通过助手执行写操作。", "This connection is read-only. The assistant cannot make edits.");
        case "session_busy":
            return l("上一条消息还在处理中，请等它结束", "The previous message is still running. Please wait for it to finish.");
        case "session_not_found":
            return l("没找到这条对话记录，可能已经被删除", "This conversation could not be found. It may have been deleted.");
        case "session_not_current":
            return l("你已经换到别的对话了，请重新发送这条消息", "You switched to another conversation. Please resend this message.");
        case "session_not_running":
            return l("这一轮已经结束，请查看最新结果后发送新消息", "This turn has already ended. Review the latest result and send a new message.");
        case "invalid_thinking_level":
            return l("思考深度设置不受支持，请重新选择后再试。", "Selected thinking effort is not supported. Choose another option and retry.");
        case "compaction_failed":
            return l("压缩上下文失败，当前对话内容已保留，请稍后再试。", "Failed to compact context. Your conversation is preserved—please try again later.");
        case "host_timeout":
            return l("助手处理耗时过长，请稍后重新读取对话查看结果。", "The assistant took too long to respond. Reload the conversation shortly to check the result.");
        case "concurrency_limit_reached":
            return l("你同时进行的对话已达上限，请等待其中一个完成或先停掉后再发。", "You reached the concurrent conversation limit. Wait for one to finish or stop it first.");
        case "queue_full":
            return l("当前创作人数较多，排队已满，请稍后再试。", "The queue is full right now. Please try again shortly.");
        case "queue_timeout":
            return l("排队等待时间过长，本次发送未开始，请重新发送。", "Queued too long before starting. Please resend your message.");
        case "host_draining":
            return l("系统正在平滑更新，请稍等几秒后重试。", "The system is updating. Please wait a few seconds and retry.");
        case "queued_on_other_host":
            return l("任务正在平滑切换排队，请稍等几秒…", "Task is transitioning smoothly in queue. Please wait a few seconds…");
        case "invalid_reference":
            return l("引用到的素材无效或当前渠道暂不支持，请重新选择后再试。", "A referenced asset is invalid or unsupported by the current channel. Reselect and retry.");
        case "agent_token_cannot_approve":
            return l("该预算包或审批操作只能由当前用户在界面确认。", "This budget or approval must be confirmed directly by the user in the UI.");
        case "mandate_exhausted":
            return l("当前制作预算包额度已用尽，请批准本次调用或重新开启预算包。", "The active production budget is exhausted. Approve this call or start a new budget.");
        case "stale_revision":
            return l("画布刚刚在其他窗口更新了，请稍后重试。", "This canvas was just updated in another window. Please retry.");
        case "canvas_sync_unavailable":
            return l("画布同步暂时不可用，请稍后重试。", "Canvas sync is temporarily unavailable. Please retry.");
        case "repeated_tool_denied":
            return l("同一步操作连续没通过检查，已先暂停。请看看相关节点有没有缺素材、报错或还在生成中，处理完再继续。", "The same action failed validation repeatedly, so the assistant paused. Check related nodes for missing assets, errors, or pending jobs.");
        default:
            return resolvedFallback;
    }
}

/**
 * 仅对已确认来自本地规则/门控的错误码（repeated_tool_denied）保留后端提供的可读中文拦截原因；
 * agent-host 已在源头剥离非 precheck_deny 的错误，这里仍保留纵深防护以兜住历史落盘记录及后端透传的内部异常文本。
 */
export function agentAssistantTurnErrorText(
    reason: string | undefined,
    error: string | null | undefined,
    fallback?: string,
): string {
    const resolvedFallback = fallback ?? l("回复中途中断", "Reply interrupted");
    const mapped = agentAssistantFailureText(reason, resolvedFallback);
    if (reason !== "repeated_tool_denied") return mapped;
    const raw = typeof error === "string" ? error.replace(/\s+/g, " ").trim() : "";
    if (!raw || !/[\u4e00-\u9fff]/.test(raw) || /^[a-z0-9_.-]+$/i.test(raw)) return mapped;
    if (/(?:http_\d+|scope_denied|error\s*:|[<>{}]|sk-|bearer\s|token=|password=|\b[a-f0-9]{24,}\b)/i.test(raw)) {
        return mapped;
    }
    return raw.length > 240 ? `${raw.slice(0, 240)}…` : raw;
}

/** 已收到回合终态的业务失败，不等同于断流后的「执行结果未知」。 */
export class AgentTurnFailedError extends Error {
    constructor(readonly reason?: string | null) {
        super(agentAssistantFailureText(reason ?? undefined, l("这一回合没有完成，请再试一次", "This turn did not finish. Please try again.")));
        this.name = "AgentTurnFailedError";
    }
}

/** 宿主明确说明只是这条观察流断开（observer_error），回合仍由宿主持有：应改为读取结果，而不是报失败。 */
export class AgentStreamDetachedError extends Error {
    constructor(readonly reason: string) {
        super(l(AGENT_STREAM_INCOMPLETE_MESSAGE, "The assistant reply did not finish cleanly. Please try again."));
        this.name = "AgentStreamDetachedError";
    }
}

/** The chat was not sent, or Go explicitly rejected it before beginning a turn. */
export class AgentChatNotAdmittedError extends Error {
    reason?: string;
    constructor(message: string, reason?: string) {
        super(message);
        this.name = "AgentChatNotAdmittedError";
        this.reason = reason;
    }
}
