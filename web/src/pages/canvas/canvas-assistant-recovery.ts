import {
    assistantPermissionMode,
    type AgentChatReference,
    type AgentHostStatus,
    type AssistantAttachment,
    type AssistantContextUsage,
    type AssistantHistory,
    type AssistantPendingApproval,
    type AssistantPendingDecisionCard,
    type AssistantPendingTakeover,
    type AssistantPermissionMode,
    type AssistantPlan,
    type AssistantProductionMandate,
    type AssistantReasoningSegment,
    type AssistantSessionSummary,
    type AssistantSkillSelection,
    type AssistantTakeoverHandback,
    type AssistantThinkingLevel,
    type AssistantToolVisualItem,
    type AssistantTurn,
    type CreateAssistantMandateInput,
} from "@/services/api/agent-assistant";
import { ApiError } from "@/services/api/request";
import { scopedLocalStorage } from "@/lib/user-scope";

export type PendingAssistantRecovery = {
    sessionId: string | null;
    knownTurnIds: string[];
    text: string;
    selectedNodeIds: string[];
    turnId?: string;
    requestId?: string;
    admitted?: boolean;
    /** 首次在权威历史里确认既无 active 且 requestStatus 为 not_found 的时间戳，用于给持久落库留出有限宽限窗口后自动解锁。 */
    notFoundSince?: number;
};

export type AssistantTurnStatus = {
    undone?: boolean;
};

export type CanvasRun = {
    sessionId: string | null;
    /** 当前这次发送的标识：停止只指向它。 */
    requestId: string | null;
    sessions: AssistantSessionSummary[];
    turns: AssistantTurn[];
    plan: AssistantPlan | null;
    activeMandate: AssistantProductionMandate | null;
    hasPriorMandate: boolean;
    mandateLoaded: boolean;
    toolPreviews: AssistantToolVisualItem[];
    historyLoaded: boolean;
    historyInFlight: number;
    historyNeedsReload: boolean;
    historyError: string | null;
    historyHostUnavailable: boolean;
    historyRequest: number;
    pausedTurnReason: string | null;
    pausedStatusKey: string | null;
    thinkingLevel: AssistantThinkingLevel | null;
    contextUsage: AssistantContextUsage | null;
    compacting: boolean;
    compactNotice: string | null;
    sessionBusy: boolean;
    dispatched: boolean;
    backgroundActive: boolean;
    recovery: PendingAssistantRecovery | null;
    pendingUserText: string | null;
    pendingContinuationId: string | null;
    pendingSelectedNodeIds: string[];
    pendingAttachments: AssistantAttachment[];
    pendingPermissionMode: AssistantPermissionMode | null;
    streamed: string;
    /** 本回合模型返回的可读思考片段；宿主每次给完整状态，这里整段替换。 */
    reasoning: AssistantReasoningSegment[];
    /** 思考区域的展开状态：按回合记住（进行中的那一轮用 ASSISTANT_LIVE_TURN_KEY），用户展开后不自动折回。 */
    reasoningOpen: Record<string, boolean>;
    streaming: boolean;
    lifecycleNotice: string | null;
    pendingTakeover: AssistantPendingTakeover | null;
    pendingDecisionCards: AssistantPendingDecisionCard[];
    takeoverHandbacks: AssistantTakeoverHandback[];
    supplementBusy: boolean;
    supplements: { text: string; status: "sending" | "accepted" | "unconfirmed"; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[] }[];
    controller: AbortController | null;
    error: string | null;
    lastSent: { text: string; selectedNodeIds: string[]; references: AgentChatReference[]; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; permissionMode: AssistantPermissionMode; initialMandate?: CreateAssistantMandateInput; optOutDefaultMandate?: boolean } | null;
    turnStatus: Record<string, AssistantTurnStatus>;
};

export const ASSISTANT_LIVE_TURN_KEY = "live";
export const DISMISSED_SCRIPTS_STORAGE_KEY = "canvas:assistant-dismissed-scripts";
const LEGACY_PROPOSAL_STORAGE_KEY = "canvas:assistant-proposals";
export const ASSISTANT_MIN_WIDTH = 320;
export const ASSISTANT_MAX_WIDTH = 560;
export const ASSISTANT_DEFAULT_WIDTH = 380;
const ASSISTANT_STOPPED_BEFORE_SEND_TEXT = "已停下，这条消息没有发出。";
export const ASSISTANT_STOPPED_UNPROCESSED_TEXT = "已停下，这条消息没有被处理。";

export type CanvasRightPanel = "assistant" | "versions" | null;

/**
 * 画布右侧只有一个栏位：版本记录一旦打开就占住它。
 * 渲染两侧都读这一个判断，避免出现两块面板同时挤压画布。
 */
export function resolveCanvasRightPanel(assistantOpen: boolean, versionsOpen: boolean): CanvasRightPanel {
    if (versionsOpen) return "versions";
    return assistantOpen ? "assistant" : null;
}

export function clampAssistantWidth(width: number) {
    if (!Number.isFinite(width)) return ASSISTANT_DEFAULT_WIDTH;
    return Math.min(ASSISTANT_MAX_WIDTH, Math.max(ASSISTANT_MIN_WIDTH, Math.round(width)));
}

/** 消息还没发出、或助手还没开始处理就停下：不会执行，不留待发送内容；「重试」仍可原样再发。 */
export function markStoppedBeforeSend(run: CanvasRun, text = ASSISTANT_STOPPED_BEFORE_SEND_TEXT) {
    run.pendingUserText = null;
    run.pendingContinuationId = null;
    run.pendingSelectedNodeIds = [];
    run.pendingAttachments = [];
    run.pendingPermissionMode = null;
    run.streamed = "";
    run.reasoning = [];
    delete run.reasoningOpen[ASSISTANT_LIVE_TURN_KEY];
    run.lifecycleNotice = null;
    run.pendingTakeover = null;
    run.pendingDecisionCards = [];
    run.takeoverHandbacks = [];
    run.toolPreviews = [];
    run.recovery = null;
    run.error = text;
}

export const createCanvasRun = (): CanvasRun => ({
    sessionId: null,
    requestId: null,
    sessions: [],
    turns: [],
    plan: null,
    activeMandate: null,
    hasPriorMandate: false,
    mandateLoaded: false,
    toolPreviews: [],
    historyLoaded: false,
    historyInFlight: 0,
    historyNeedsReload: false,
    historyError: null,
    historyHostUnavailable: false,
    historyRequest: 0,
    pausedTurnReason: null,
    pausedStatusKey: null,
    thinkingLevel: null,
    contextUsage: null,
    compacting: false,
    compactNotice: null,
    sessionBusy: false,
    dispatched: false,
    backgroundActive: false,
    recovery: null,
    pendingUserText: null,
    pendingContinuationId: null,
    pendingSelectedNodeIds: [],
    pendingAttachments: [],
    pendingPermissionMode: null,
    streamed: "",
    reasoning: [],
    reasoningOpen: {},
    streaming: false,
    lifecycleNotice: null,
    pendingTakeover: null,
    pendingDecisionCards: [],
    takeoverHandbacks: [],
    supplementBusy: false,
    supplements: [],
    controller: null,
    error: null,
    lastSent: null,
    turnStatus: {},
});

export function readStoredDismissedScripts(): Set<string> {
    try {
        const raw = scopedLocalStorage.getItem(DISMISSED_SCRIPTS_STORAGE_KEY);
        if (raw !== null) {
            const parsed = JSON.parse(raw) as unknown;
            if (Array.isArray(parsed)) {
                return new Set(parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0));
            }
        }
        const legacyRaw = scopedLocalStorage.getItem(LEGACY_PROPOSAL_STORAGE_KEY);
        const legacyParsed = legacyRaw ? (JSON.parse(legacyRaw) as unknown) : null;
        if (!Array.isArray(legacyParsed)) return new Set();
        return new Set(
            legacyParsed
                .filter((item): item is string => typeof item === "string" && item.endsWith(":skipped"))
                .map((item) => item.slice(0, -":skipped".length))
                .filter(Boolean),
        );
    } catch {
        return new Set();
    }
}

export function isAssistantProviderUnreadyReason(reason: string | undefined): boolean {
    return reason === "model_not_configured" || reason === "model_protocol_unsupported" || reason === "credential_missing";
}

export function isAssistantTransientReason(reason: string | undefined): boolean {
    return reason === "host_starting" || reason === "host_busy";
}

/** 页面会话/桌面引导缺失时，历史读取不应被说成“对话损坏”。 */
export function isAssistantSessionUnavailableReason(reason: string | undefined): boolean {
    return reason === "forbidden" || reason === "unauthenticated" || reason === "desktop_token_required" || reason === "unauthorized";
}

/** 宿主进程本身不可用时不能读取对话，也不能把 503 包装成「没能读取对话」。 */
export function isAssistantHostUnavailableReason(reason: string | undefined): boolean {
    return reason === "host_starting"
        || reason === "host_start_failed"
        || reason === "host_unreachable"
        || reason === "host_timeout"
        || reason === "host_stopping";
}

export function resolveAssistantRestartError(error: unknown): AgentHostStatus {
    const reason = error instanceof ApiError && error.reason
        ? error.reason
        : "host_start_failed";
    return { available: false, reason };
}

export function resolveAssistantStatusPollError(
    prev: AgentHostStatus | null,
    reason: AgentHostStatus["reason"],
    consecutiveErrors: number,
): AgentHostStatus {
    if (!reason && consecutiveErrors < 2) {
        if (prev === null) {
            return { available: false, reason: "host_starting" };
        }
        if (prev.available || isAssistantTransientReason(prev.reason)) {
            return prev;
        }
    }
    return { available: false, ...(reason ? { reason } : {}) };
}

export function shouldAutoLoadHistory(run: CanvasRun, currentStatus: AgentHostStatus | null): boolean {
    if (run.streaming || run.sessionBusy) return false;
    // 宿主还在初始状态探查、启动中、启动失败或不可达时暂不抢发 /history 与 /sessions，
    // 避免冷启动或更新重启期被额外 503「没能读取对话」提示盖住真实原因。
    if (currentStatus === null || isAssistantHostUnavailableReason(currentStatus.reason)) return false;
    const hostCanServeHistory = Boolean(currentStatus.available) || isAssistantProviderUnreadyReason(currentStatus.reason) || currentStatus.reason === "host_busy";
    if (!run.historyLoaded) {
        return !run.historyError || hostCanServeHistory;
    }
    return shouldReloadPausedAssistantTurn(run.pausedTurnReason, run.pausedStatusKey, currentStatus);
}

export function shouldSuppressAssistantHistoryError(status: AgentHostStatus | null, run: CanvasRun): boolean {
    return (status === null || isAssistantTransientReason(status.reason) || isAssistantHostUnavailableReason(status.reason) || isAssistantProviderUnreadyReason(status.reason) || isAssistantSessionUnavailableReason(status.reason))
        && run.historyHostUnavailable
        && !run.turns.length
        && !run.pendingUserText
        && !run.pendingAttachments.length
        && !run.streamed
        && !run.reasoning.length;
}

export function extractHistoryPendingApprovals(history: AssistantHistory): AssistantPendingApproval[] {
    if (Array.isArray(history.pendingApprovals) && history.pendingApprovals.length > 0) {
        return history.pendingApprovals;
    }
    if (Array.isArray(history.active?.pendingApprovals)) {
        return history.active.pendingApprovals;
    }
    return [];
}

export function applyHistoryActiveTurn(run: CanvasRun, history: AssistantHistory, nextSession: string | null) {
    const active = history.active;
    if (!active) return;
    run.backgroundActive = true;
    run.streaming = true;
    run.dispatched = true;
    run.pendingUserText = active.userText;
    run.pendingContinuationId = active.continuationId ?? null;
    run.pendingSelectedNodeIds = active.selectedNodeIds || [];
    run.pendingAttachments = active.attachments || [];
    run.pendingPermissionMode = assistantPermissionMode(active.permissionMode);
    if (!run.controller && typeof active.streamed === "string") run.streamed = active.streamed;
    if (!run.controller && Array.isArray(active.reasoning)) run.reasoning = active.reasoning;
    if (!run.controller) {
        run.toolPreviews = Array.isArray(active.toolPreviews) ? active.toolPreviews : [];
    }
    run.supplements = active.supplementInputs?.length ? active.supplementInputs.map(input => ({ text: input.message, attachments: input.attachments, skills: input.skills, status: "accepted" })) : (active.supplements || []).map(text => ({ text, status: "accepted" }));
    run.recovery = { sessionId: nextSession, turnId: active.turnId, requestId: active.requestId, admitted: true, knownTurnIds: history.turns.map(turn => turn.turnId), text: active.userText, selectedNodeIds: active.selectedNodeIds || [] };
    run.requestId = active.requestId ?? null;
    run.error = null;
}

export function clearRunPendingDraft(run: CanvasRun) {
    run.pendingUserText = null;
    run.pendingContinuationId = null;
    run.pendingSelectedNodeIds = [];
    run.pendingAttachments = [];
    run.pendingPermissionMode = null;
    run.streamed = "";
    run.reasoning = [];
    run.lifecycleNotice = null;
    run.pendingTakeover = null;
    run.pendingDecisionCards = [];
    run.takeoverHandbacks = [];
    run.toolPreviews = [];
}

export function assistantStatusResumeKey(status: AgentHostStatus | null | undefined): string {
    if (!status) return "unknown";
    return `${status.available ? "1" : "0"}:${status.reason || ""}:${status.model?.channelId || ""}:${status.model?.id || ""}:${status.url || ""}`;
}

export function shouldReloadPausedAssistantTurn(
    pausedTurnReason: string | null | undefined,
    observedStatusKey: string | null | undefined,
    status: AgentHostStatus | null | undefined,
): boolean {
    if (!pausedTurnReason || !status?.available) return false;
    return assistantStatusResumeKey(status) !== (observedStatusKey ?? "");
}

/**
 * 优先按后端权威 requestId / turnId 精确识别已结算回合；
 * 仅当历史数据缺失 requestId（兼容旧记录或测试替身）时，才退回单一新增回合匹配。
 */
export function findRecoveredAssistantTurn(pending: PendingAssistantRecovery | null, history: AssistantHistory) {
    if (!pending) return undefined;
    if (pending.requestId) {
        const byRequest = history.turns.find((turn) => turn.requestId === pending.requestId);
        const sameOrHandoffSession = !pending.sessionId
            || pending.sessionId === history.sessionId
            || (!pending.sessionId.startsWith("durable:") && Boolean(history.sessionId?.startsWith("durable:")));
        if (byRequest && sameOrHandoffSession) return byRequest;
    }
    if (!pending.sessionId || pending.sessionId !== history.sessionId) return undefined;
    if (pending.turnId) {
        const byTurn = history.turns.find((turn) => turn.turnId === pending.turnId);
        if (byTurn) return byTurn;
    }
    const known = new Set(pending.knownTurnIds);
    const fresh = history.turns.filter((turn) => !known.has(turn.turnId) && (!pending.turnId || turn.turnId === pending.turnId));
    if (fresh.length !== 1) return undefined;
    const turn = fresh[0];
    if (turn.userText !== pending.text || JSON.stringify([...(turn.selectedNodeIds || [])].sort()) !== JSON.stringify([...pending.selectedNodeIds].sort())) return undefined;
    return turn;
}

const MODEL_CONFIG_MUTATING_TOOLS = new Set([
    "workspace.channel.upsert",
    "workspace_channel_upsert",
    "workspace.settings.update",
    "workspace_settings_update",
    "plugin.protocol.install",
    "plugin_protocol_install",
]);

export function turnMutatedModelConfig(toolCalls: ReadonlyArray<{ tool?: string }> | undefined): boolean {
    return Boolean(toolCalls?.some((call) => call?.tool && MODEL_CONFIG_MUTATING_TOOLS.has(call.tool)));
}

export function assistantSessionActionErrorMessage(error: unknown, fallback: string): string {
    const reason = error instanceof ApiError ? error.reason : undefined;
    if (reason === "session_busy") return "当前有正在处理的对话，请等待完成或停止后再试。";
    if (reason === "host_unreachable" || reason === "host_start_failed") return "助手宿主未就绪，请先点击「重启助手」后再试。";
    if (reason === "host_timeout") return "助手宿主响应超时，请稍后重试或重启助手。";
    return fallback;
}

export function assistantHistoryLoadErrorMessage(error: unknown, hasExistingContent: boolean): string {
    if (error instanceof ApiError && (error.reason === "bad_gateway" || error.reason === "host_timeout")) {
        const detail = error.message.trim();
        if (detail) return detail;
    }
    if (error instanceof ApiError && (error.reason === "host_unreachable" || error.reason === "host_start_failed" || error.reason === "host_stopping")) {
        if (error.reason === "host_stopping") {
            return hasExistingContent
                ? "助手正在重启，已有内容仍然保留，请稍候再试。"
                : "助手正在重启，请稍候再试。";
        }
        return hasExistingContent
            ? "助手宿主未就绪，已有内容仍然保留；请先点击「重启助手」后再试。"
            : assistantSessionActionErrorMessage(error, "助手宿主未就绪，请先点击「重启助手」后再试。");
    }
    if (error instanceof ApiError && (error.reason === "model_not_configured" || error.reason === "model_protocol_unsupported")) {
        return hasExistingContent
            ? "还没有可用的助手模型，已有内容仍然保留；配置模型后即可查看历史对话。"
            : "还没有可用的助手模型，请先在设置里配置助手模型。";
    }
    if (error instanceof ApiError && error.reason === "credential_missing") {
        return hasExistingContent
            ? "BeefTV 还没连接好，已有内容仍然保留；连接后即可查看历史对话。"
            : "BeefTV 还没连接好，请先完成连接后再使用助手。";
    }
    if (error instanceof ApiError && (error.reason === "forbidden" || error.reason === "unauthorized" || error.reason === "unauthenticated")) {
        return hasExistingContent
            ? "当前页面无法使用创作助手，已有内容仍然保留；请在 BeefTV 桌面端打开或刷新页面后重试。"
            : "当前页面无法使用创作助手，请在 BeefTV 桌面端打开或刷新页面后重试。";
    }
    if (error instanceof ApiError && error.reason === "desktop_token_required") {
        return hasExistingContent
            ? "当前页面与桌面端连接已失效，已有内容仍然保留；请重启 BeefTV 或重新打开窗口。"
            : "当前页面与桌面端连接已失效，请重启 BeefTV 或重新打开窗口。";
    }
    return hasExistingContent
        ? "没能读取对话，已有内容仍然保留。请重新读取。"
        : "没能读取对话。请重新读取。";
}

export type HistoryRecoveryResolution =
    | { kind: "settled"; turn: AssistantTurn }
    | { kind: "active" }
    | { kind: "not_admitted" }
    | { kind: "abandoned" }
    | { kind: "pending" };

export const ADMITTED_NOT_FOUND_GRACE_MS = 12_000;

/** 根据权威历史快照判定当前挂起发送的真实状态，避免前端靠猜把输入框永久锁死。 */
export function resolveHistoryRecovery(
    pending: PendingAssistantRecovery | null,
    history: AssistantHistory,
    now = Date.now(),
): HistoryRecoveryResolution {
    const recovered = findRecoveredAssistantTurn(pending, history);
    if (recovered) return { kind: "settled", turn: recovered };
    if (history.active) return { kind: "active" };
    const sameSession = !pending?.sessionId || history.sessionId === pending.sessionId;
    if (pending && sameSession && (history.requestStatus === "not_found" || history.requestStatus === "settled")) {
        if (pending.admitted !== true && history.requestStatus === "not_found") {
            return { kind: "not_admitted" };
        }
        if (pending.admitted === true && typeof pending.notFoundSince === "number" && now - pending.notFoundSince >= ADMITTED_NOT_FOUND_GRACE_MS) {
            return { kind: "abandoned" };
        }
    }
    return { kind: "pending" };
}
