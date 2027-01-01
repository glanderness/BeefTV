import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { l } from "@/i18n";

import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { resolveAssistantModel } from "@/lib/assistant-model";
import { createClientId } from "@/lib/client-id";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { emitPluginEvent } from "@/lib/plugins/plugin-events";
import { triggerSoundForCompletedAssistantTurn } from "@/lib/task-completion-sound";
import { ApiError } from "@/services/api/request";
import { getActiveUserScope, onStorageNamespaceChange, scopedLocalStorage } from "@/lib/user-scope";
import { flushModelConfig, getModelConfigPersistenceState } from "@/services/model-config-repository";
import { hydrateLocalModelConfig } from "@/services/local-model-config-hydrator";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { isDesktopStreamingAvailable } from "@/services/workspace-startup-state";
import { prepareInlineCanvasSyncForAssistant, runWithInlineCanvasSync, type PreparedInlineCanvasSync } from "@/services/assistant-canvas-save";
import { syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import { useConfigStore } from "@/stores/use-config-store";
import {
    isGenerationOrderApproval,
    useWorkspaceMultiProjectStore,
} from "@/stores/use-workspace-multi-project-store";
import {
    agentAssistantFailureText,
    agentAssistantTurnErrorText,
    assistantPermissionMode,
    assistantThinkingLevel,
    AgentTurnFailedError,
    AgentChatNotAdmittedError,
    AgentStreamDetachedError,
    cancelAgentChat,
    configureAssistantSession,
    createAssistantMandate,
    createAssistantSession,
    listAssistantMandates,
    observeAssistantTurnStreamWithReconnect,
    steerAgentChat,
    submitAssistantTurn,
    type AgentChatReference,
    type AgentTurnEnd,
    type AssistantAttachment,
    type AssistantPendingApproval,
    type AssistantSkillSelection,
    type AssistantPermissionMode,
    type AssistantThinkingLevel,
    type AssistantTurn,
    type CreateAssistantMandateInput,
} from "@/services/api/agent-assistant";
import { assistantChangedNodeIds, assistantLifecycleText } from "./canvas-assistant-copy";
import { createAssistantStreamRender } from "./assistant-stream-render";
import { waitForAssistant } from "./assistant-readiness";
import {
    ASSISTANT_DEFAULT_WIDTH,
    ASSISTANT_LIVE_TURN_KEY,
    ASSISTANT_MAX_WIDTH,
    ASSISTANT_MIN_WIDTH,
    ASSISTANT_STOPPED_UNPROCESSED_TEXT,
    DISMISSED_SCRIPTS_STORAGE_KEY,
    clampAssistantWidth,
    clearRunPendingDraft,
    createCanvasRun,
    markStoppedBeforeSend,
    readStoredDismissedScripts,
    resolveCanvasRightPanel,
    shouldSuppressAssistantHistoryError,
    turnMutatedModelConfig,
    type AssistantTurnStatus,
    type CanvasRightPanel,
    type CanvasRun,
} from "./canvas-assistant-recovery";
import { useAssistantHistory } from "./use-assistant-history";
import { ASSISTANT_DOCK_MIN_SHELL_WIDTH, useAssistantHostStatus, useCanvasAssistantDockable } from "./use-assistant-host-status";
import { useAssistantMandateActions } from "./use-assistant-mandates";
import { useAssistantSessionActions } from "./use-assistant-sessions";
import { useAssistantTakeover } from "./use-assistant-takeover";
import { useAssistantDecisionCards } from "./use-assistant-decision-cards";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";

export {
    ASSISTANT_DEFAULT_WIDTH,
    ASSISTANT_DOCK_MIN_SHELL_WIDTH,
    ASSISTANT_LIVE_TURN_KEY,
    ASSISTANT_MAX_WIDTH,
    ASSISTANT_MIN_WIDTH,
    clampAssistantWidth,
    resolveCanvasRightPanel,
    useCanvasAssistantDockable,
    type AssistantTurnStatus,
    type CanvasRightPanel,
};

const OPEN_STORAGE_KEY = "canvas:assistant-open";
const WIDTH_STORAGE_KEY = "canvas:assistant-width";
const PERMISSION_STORAGE_KEY = "canvas:assistant-permission";
const THINKING_STORAGE_KEY = "canvas:assistant-thinking";
const PROPOSAL_MEMORY = 200;
const ASSISTANT_UNCONFIRMED_OUTCOME_TEXT = "这一轮未能确认完成，可能已有改动。请先查看画布并重新读取对话，再决定下一步。";
const ASSISTANT_NOT_ADMITTED_CONFIRMED_TEXT = "这条消息没有被助手受理，未改动画布。请直接重新发送或点击重试。";

function readStoredThinkingLevel(): AssistantThinkingLevel | null {
    const raw = scopedLocalStorage.getItem(THINKING_STORAGE_KEY);
    return raw ? assistantThinkingLevel(raw) : null;
}

type Options = {
    canvasId: string;
    /** 页面模式（如 /create）常驻打开，不读写画布侧栏的展开偏好。 */
    alwaysOpen?: boolean;
    /** 回合落地后画布要立刻拉取最新内容，并把改动过的节点高亮出来。 */
    onCanvasChanged?: (canvasId: string, changedNodeIds: string[]) => Promise<void> | void;
};

/**
 * 画布内助手的全部状态。
 *
 * 每个画布各持一条运行记录：发送时冻结画布归属，异步结果只写回当时那条记录，
 * 切画布不会把回复落到别的画布上。已结束的回合来自服务端历史，刷新页面不丢。
 */
const readStoredOpen = (embedded: boolean) => !embedded && scopedLocalStorage.getItem(OPEN_STORAGE_KEY) !== "0";
const readStoredWidth = () => clampAssistantWidth(Number(scopedLocalStorage.getItem(WIDTH_STORAGE_KEY)) || ASSISTANT_DEFAULT_WIDTH);

export function useCanvasAssistant({ canvasId, alwaysOpen = false, onCanvasChanged }: Options) {
    const embedded = isEmbeddedRuntime();
    const [open, setOpenState] = useState(() => readStoredOpen(embedded));
    const effectiveOpen = alwaysOpen ? !embedded : open;
    const [width, setWidthState] = useState(readStoredWidth);
    const { status, setStatus, statusRef, statusBusy, refreshStatus, restartHost: restartHostStatus } = useAssistantHostStatus(effectiveOpen);
    const beefConnection = useOptionalBeefTVConnection();
    const connectionState = beefConnection?.connection?.state;
    const connectionCatalogRevision = beefConnection?.catalogConfigRevision ?? 0;
    const selectedAssistantModel = useConfigStore((state) => resolveAssistantModel(state.config));
    const lastObservedModelRef = useRef(selectedAssistantModel);
    useEffect(() => {
        const previous = lastObservedModelRef.current;
        lastObservedModelRef.current = selectedAssistantModel;
        if (!effectiveOpen || previous === selectedAssistantModel) return;
        if (!previous && selectedAssistantModel && statusRef.current?.reason === "model_not_configured") {
            const nextStatus = { available: false, reason: "host_starting" as const };
            statusRef.current = nextStatus;
            setStatus(nextStatus);
        }
        let cancelled = false;
        void flushModelConfig().catch(() => {}).finally(() => {
            if (!cancelled) void refreshStatus();
        });
        return () => { cancelled = true; };
    }, [effectiveOpen, selectedAssistantModel, refreshStatus, setStatus, statusRef]);
    const lastObservedConnectionRef = useRef<{ state?: string; revision: number } | null>(null);
    useEffect(() => {
        const previous = lastObservedConnectionRef.current;
        lastObservedConnectionRef.current = { state: connectionState, revision: connectionCatalogRevision };
        if (!effectiveOpen || previous === null) return;
        if (previous.state === connectionState && previous.revision === connectionCatalogRevision) return;
        void refreshStatus();
    }, [effectiveOpen, connectionState, connectionCatalogRevision, refreshStatus]);
    const [dismissedScriptProposals, setDismissedScriptProposals] = useState<Set<string>>(readStoredDismissedScripts);
    const [, forceRender] = useState(0);

    const namespace = useSyncExternalStore(onStorageNamespaceChange, getActiveUserScope, () => "guest");
    const namespaceRef = useRef(namespace);
    namespaceRef.current = namespace;
    const [preferredPermissionMode, setPreferredPermissionMode] = useState(() => assistantPermissionMode(scopedLocalStorage.getItem(PERMISSION_STORAGE_KEY)));
    const [preferredThinkingLevel, setPreferredThinkingLevel] = useState<AssistantThinkingLevel | null>(readStoredThinkingLevel);
    const preferredThinkingLevelRef = useRef<AssistantThinkingLevel | null>(preferredThinkingLevel);
    preferredThinkingLevelRef.current = preferredThinkingLevel;
    const thinkingRequestRef = useRef(0);
    const runsRef = useRef<Map<string, CanvasRun>>(new Map());
    const unmountedRef = useRef(false);
    const openRef = useRef(effectiveOpen);
    openRef.current = effectiveOpen;
    const activeCanvasRef = useRef(canvasId);
    activeCanvasRef.current = canvasId;
    const onCanvasChangedRef = useRef(onCanvasChanged);
    onCanvasChangedRef.current = onCanvasChanged;
    const notifyCanvasChanged = useCallback(async (targetCanvas: string, change: AssistantTurn["change"]) => {
        const callback = onCanvasChangedRef.current;
        if (!callback) return;
        const targets = change?.canvasChanges?.length
            ? change.canvasChanges.map((changed) => [changed.canvasId, assistantChangedNodeIds(changed)] as const)
            : [[targetCanvas, assistantChangedNodeIds(change)] as const];
        await Promise.allSettled(targets.map(([id, ids]) => Promise.resolve(callback(id, ids))));
    }, []);

    useEffect(() => {
        const prefix = `${namespace}:`;
        for (const [key, run] of runsRef.current) {
            if (key.startsWith(prefix)) continue;
            ++run.historyRequest;
            run.historyInFlight = 0;
            run.controller?.abort();
            runsRef.current.delete(key);
        }
        setOpenState(readStoredOpen(embedded));
        setWidthState(readStoredWidth());
        setDismissedScriptProposals(readStoredDismissedScripts());
        setPreferredPermissionMode(assistantPermissionMode(scopedLocalStorage.getItem(PERMISSION_STORAGE_KEY)));
        setPreferredThinkingLevel(readStoredThinkingLevel());
    }, [embedded, namespace]);

    const runFor = useCallback((id: string): CanvasRun => {
        const key = `${namespace}:${id}`;
        const existing = runsRef.current.get(key);
        if (existing) return existing;
        const created = createCanvasRun();
        runsRef.current.set(key, created);
        return created;
    }, [namespace]);

    const isLiveRun = useCallback((expectedNs: string, id: string, candidate: CanvasRun) =>
        !unmountedRef.current && namespaceRef.current === expectedNs && runsRef.current.get(`${expectedNs}:${id}`) === candidate, []);

    const rerenderIfActive = useCallback((id: string) => {
        if (!unmountedRef.current && activeCanvasRef.current === id) forceRender((value) => value + 1);
    }, []);

    const setPermissionMode = useCallback((mode: AssistantPermissionMode) => {
        const run = runFor(activeCanvasRef.current);
        if (run.streaming || run.recovery || run.sessionBusy || run.compacting) return;
        const selected = assistantPermissionMode(mode);
        scopedLocalStorage.setItem(PERMISSION_STORAGE_KEY, selected);
        setPreferredPermissionMode(selected);
    }, [runFor]);

    const setThinkingLevel = useCallback(async (level: AssistantThinkingLevel) => {
        const originNamespace = namespaceRef.current;
        const targetCanvas = activeCanvasRef.current;
        const selected = assistantThinkingLevel(level);
        if (!targetCanvas) {
            scopedLocalStorage.setItem(THINKING_STORAGE_KEY, selected);
            setPreferredThinkingLevel(selected);
            return;
        }
        const run = runFor(targetCanvas);
        if (run.streaming || run.recovery || run.sessionBusy || run.compacting) return;
        const previous = run.thinkingLevel;
        const requestSeq = ++thinkingRequestRef.current;
        if (!run.sessionId || !run.sessionId.startsWith("durable:")) {
            scopedLocalStorage.setItem(THINKING_STORAGE_KEY, selected);
            setPreferredThinkingLevel(selected);
            run.thinkingLevel = selected;
            rerenderIfActive(targetCanvas);
            return;
        }
        run.thinkingLevel = selected;
        rerenderIfActive(targetCanvas);
        const targetSessionId = run.sessionId;
        try {
            const configured = await configureAssistantSession(targetCanvas, selected, targetSessionId);
            if (!isLiveRun(originNamespace, targetCanvas, run) || run.sessionId !== targetSessionId || requestSeq !== thinkingRequestRef.current) return;
            const confirmed = configured.thinkingLevel ? assistantThinkingLevel(configured.thinkingLevel) : selected;
            scopedLocalStorage.setItem(THINKING_STORAGE_KEY, confirmed);
            setPreferredThinkingLevel(confirmed);
            run.thinkingLevel = confirmed;
            if (configured.contextUsage !== undefined) run.contextUsage = configured.contextUsage ?? null;
            rerenderIfActive(targetCanvas);
        } catch (error) {
            if (!isLiveRun(originNamespace, targetCanvas, run) || run.sessionId !== targetSessionId || requestSeq !== thinkingRequestRef.current) return;
            run.thinkingLevel = previous;
            const reason = error instanceof ApiError ? error.reason : undefined;
            run.error = agentAssistantFailureText(reason, "暂时没能更新思考深度，请稍后再试。");
            rerenderIfActive(targetCanvas);
        }
    }, [isLiveRun, rerenderIfActive, runFor]);

    useEffect(() => {
        unmountedRef.current = false;
        return () => {
            unmountedRef.current = true;
            for (const [key, run] of runsRef.current) {
                ++run.historyRequest;
                run.historyInFlight = 0;
                // Detach the old browser observer; durable work is stopped only by explicit Stop.
                run.controller?.abort();
                runsRef.current.delete(key);
            }
        };
    }, []);

    const setOpen = useCallback((next: boolean) => {
        if (embedded) return;
        setOpenState(next);
        scopedLocalStorage.setItem(OPEN_STORAGE_KEY, next ? "1" : "0");
    }, [embedded]);

    const setWidth = useCallback((next: number) => {
        const clamped = clampAssistantWidth(next);
        setWidthState(clamped);
        scopedLocalStorage.setItem(WIDTH_STORAGE_KEY, String(clamped));
    }, []);

    const { loadHistory, prepareHistory, compactContext } = useAssistantHistory({
        canvasId,
        effectiveOpen,
        status,
        statusRef,
        openRef,
        namespaceRef,
        activeCanvasRef,
        notifyCanvasChanged,
        runFor,
        isLiveRun,
        rerenderIfActive,
        unconfirmedOutcomeText: ASSISTANT_UNCONFIRMED_OUTCOME_TEXT,
        notAdmittedConfirmedText: ASSISTANT_NOT_ADMITTED_CONFIRMED_TEXT,
    });

    const stopRef = useRef<(() => Promise<void> | void) | null>(null);
    const { takeoverBusy, takeoverFeedback, requestTakeover, handbackTakeover, applyTakeoverStreamState, applyTakeoverStreamResumed } = useAssistantTakeover({
        canvasId,
        namespaceRef,
        activeCanvasRef,
        runFor,
        isLiveRun,
        rerenderIfActive,
        onStopTurn: () => stopRef.current?.(),
    });

    const { submittingCardIds, cardFeedback, submitDecisionCard, applyDecisionCardRequired, applyPendingDecisionCards } = useAssistantDecisionCards({
        canvasId,
        namespaceRef,
        activeCanvasRef,
        runFor,
        isLiveRun,
        rerenderIfActive,
    });

    const send = useCallback(async (text: string, selectedNodeIds: string[], references: AgentChatReference[] = [], input: { attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; permissionMode?: AssistantPermissionMode; canvasId?: string; initialMandate?: CreateAssistantMandateInput; optOutDefaultMandate?: boolean } = {}) => {
        if (unmountedRef.current) return;
        const message = text.trim();
        if (!message && !input.attachments?.length) return;
        // 发送时冻结归属：此后即使用户切到别的画布，结果也只写回这条记录。
        const originNamespace = namespaceRef.current;
        const targetCanvas = input.canvasId?.trim() || activeCanvasRef.current;
        if (!targetCanvas) return;
        if (input.canvasId?.trim()) activeCanvasRef.current = targetCanvas;
        const selectedSnapshot = [...selectedNodeIds];
        const referenceSnapshot = references.map((reference) => ({ ...reference }));
        const attachments = (input.attachments || []).map(item => ({ ...item }));
        const skills = (input.skills || []).map(item => ({ ...item }));
        const run = runFor(targetCanvas);
        if (run.streaming) {
            if (!run.dispatched || !run.sessionId || run.supplementBusy) return;
            const supplement = { text: message, attachments, skills, status: "sending" as "sending" | "accepted" | "unconfirmed" };
            run.supplements.push(supplement);
            run.supplementBusy = true;
            rerenderIfActive(targetCanvas);
            try {
                await steerAgentChat(targetCanvas, run.sessionId, message, { attachments, skills, references: referenceSnapshot });
                if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                supplement.status = "accepted";
            } catch {
                if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                supplement.status = "unconfirmed";
            } finally {
                run.supplementBusy = false;
                if (isLiveRun(originNamespace, targetCanvas, run)) rerenderIfActive(targetCanvas);
            }
            return;
        }
        if (run.recovery) return;
        if (run.sessionBusy || run.supplementBusy || run.compacting) return;
        run.compactNotice = null;
        const permissionMode = assistantPermissionMode(input.permissionMode ?? preferredPermissionMode);
        const controller = new AbortController();
        run.pendingUserText = message;
        run.pendingContinuationId = null;
        run.pendingSelectedNodeIds = selectedSnapshot;
        run.pendingAttachments = attachments;
        run.pendingPermissionMode = permissionMode;
        run.streamed = "";
        run.reasoning = [];
        delete run.reasoningOpen[ASSISTANT_LIVE_TURN_KEY];
        run.streaming = true;
        run.lifecycleNotice = null;
        run.pendingTakeover = null;
        run.pendingDecisionCards = [];
        run.takeoverHandbacks = [];
        run.toolPreviews = [];
        run.supplements = [];
        run.controller = controller;
        run.error = null;
        run.dispatched = false;
        run.backgroundActive = false;
        run.pausedTurnReason = null;
        run.pausedStatusKey = null;
        run.recovery = null;
        run.lastSent = { text: message, selectedNodeIds: selectedSnapshot, references: referenceSnapshot, attachments, skills, permissionMode, ...(input.initialMandate ? { initialMandate: { ...input.initialMandate } } : {}), ...(input.optOutDefaultMandate ? { optOutDefaultMandate: true } : {}) };
        // A new identity per send: Stop names exactly this one, and a retry is a new request.
        const requestId = createClientId();
        run.requestId = requestId;
        const streamRender = createAssistantStreamRender(() => {
            if (isLiveRun(originNamespace, targetCanvas, run)) rerenderIfActive(targetCanvas);
        });
        rerenderIfActive(targetCanvas);
        let turnEndPromise: Promise<void> | undefined;
        try {
            if (workspaceCapabilities().local) {
                await flushModelConfig();
                if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                const persistence = getModelConfigPersistenceState();
                if (persistence.dirty || persistence.status === "error") throw new Error("助手模型还没保存成功，请稍后重试");
            }
            controller.signal.throwIfAborted();
            const ready = await waitForAssistant(controller.signal);
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            setStatus(ready);
            if (!run.historyLoaded && !await loadHistory(targetCanvas)) throw new Error("对话还没读回来，请重新读取后再发送");
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            if (!run.sessionId) {
                run.sessionId = await createAssistantSession(targetCanvas);
                const preferredThinking = preferredThinkingLevelRef.current;
                if (run.sessionId && preferredThinking) {
                    try {
                        const configured = await configureAssistantSession(targetCanvas, preferredThinking, run.sessionId);
                        if (isLiveRun(originNamespace, targetCanvas, run)) {
                            run.thinkingLevel = configured.thinkingLevel ? assistantThinkingLevel(configured.thinkingLevel) : preferredThinking;
                        }
                    } catch {
                        // 首轮对话继续发送，思考深度使用宿主默认值。
                    }
                }
            }
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            if (input.optOutDefaultMandate && permissionMode !== "read-only") {
                run.activeMandate = null;
                run.hasPriorMandate = true;
                run.mandateLoaded = true;
                rerenderIfActive(targetCanvas);
            } else if (input.initialMandate && permissionMode !== "read-only" && !run.activeMandate && !run.hasPriorMandate) {
                try {
                    const created = await createAssistantMandate({ ...input.initialMandate, canvasId: targetCanvas });
                    if (isLiveRun(originNamespace, targetCanvas, run) && created.mandate) {
                        run.activeMandate = created.mandate;
                        run.hasPriorMandate = true;
                        run.mandateLoaded = true;
                        rerenderIfActive(targetCanvas);
                    }
                } catch {
                    if (isLiveRun(originNamespace, targetCanvas, run)) { run.compactNotice = "预算包暂未生效，本轮已按「生成前确认」继续，可在下方执行模式重新开启。"; rerenderIfActive(targetCanvas); }
                }
            }
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            controller.signal.throwIfAborted();
            run.recovery = { sessionId: run.sessionId, requestId, admitted: false, knownTurnIds: run.turns.map((turn) => turn.turnId), text: message, selectedNodeIds: selectedSnapshot };
            run.dispatched = true;
            if (run.turns.at(-1)?.errorReason === "turn_interrupted") recordDiagnosticEvent({ category: "task", level: "info", code: "assistant_continue_requested", reason: "manual_followup", message: "用户在助手中断后发送了新的处理请求", requestId, canvasId: targetCanvas, assistantSessionId: run.sessionId || undefined, assistantTurnId: run.turns.at(-1)?.turnId });
            const handleTurnEnd = async (end: AgentTurnEnd) => {
                if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                const turnId = end.turnId || `${targetCanvas}:${Date.now()}`;
                const turn: AssistantTurn = {
                    turnId,
                    requestId: end.requestId || requestId,
                    traceId: end.traceId,
                    continuationId: end.continuationId,
                    permissionMode: assistantPermissionMode(end.permissionMode),
                    userText: message,
                    selectedNodeIds: selectedSnapshot,
                    reply: typeof end.reply === "string" ? end.reply : "",
                    toolCalls: end.toolCalls || [],
                    // 宿主终态是权威值（含空数组）：照它替换，清掉流里可能已经过期的旧内容。
                    // 只有字段确实缺失（旧记录、旧宿主）才退回流里已收到的片段，且这一轮已结束，不再有「正在思考」。
                    reasoning: end.reasoning === undefined ? run.reasoning.map(segment => ({ ...segment, status: "done" as const })) : end.reasoning,
                    change: end.change ?? null,
                    proposals: end.proposals || [],
                    scriptProposals: end.scriptProposals || [],
                    resolvedDecisionCards: end.resolvedDecisionCards,
                    proposalsInvalidated: end.proposalsInvalidated,
                    outputs: end.outputs || [],
                    plan: end.plan ?? null,
                    error: end.error ? agentAssistantTurnErrorText(end.errorReason ?? undefined, end.error, "这一轮没有全部完成，请核对已经落地的改动。") : null,
                    errorReason: end.errorReason,
                    rawStopReason: end.rawStopReason,
                    cancelled: Boolean(end.cancelled),
                    supplements: end.supplements || run.supplements.filter(item => item.status === "accepted").map(item => item.text),
                    attachments: end.attachments || attachments,
                    skills: end.skills || skills,
                    supplementInputs: end.supplementInputs || run.supplements.filter(item => item.status === "accepted").map(item => ({ message: item.text, attachments: item.attachments, skills: item.skills })),
                    createdAt: new Date().toISOString(),
                };
                run.turns = [...run.turns, turn];
                // 进行中就被用户展开过：结算后把展开状态转到这条回合上，不折回。
                if (run.reasoningOpen[ASSISTANT_LIVE_TURN_KEY]) run.reasoningOpen[turnId] = true;
                delete run.reasoningOpen[ASSISTANT_LIVE_TURN_KEY];
                recordDiagnosticEvent({ category: "task", level: turn.error ? "warning" : "info", code: "assistant_turn_settled", reason: turn.errorReason || undefined, message: "助手执行回执已记录", requestId, traceId: turn.traceId, canvasId: targetCanvas, assistantSessionId: end.sessionId || run.sessionId || undefined, assistantTurnId: turn.turnId });
                emitPluginEvent("assistant.turnCompleted", { canvasId: targetCanvas ?? undefined, sessionId: end.sessionId || run.sessionId || undefined, turnId: turn.turnId, status: turn.cancelled ? "cancelled" : turn.error ? "failed" : "completed" });
                if (!turn.cancelled && !turn.error) {
                    triggerSoundForCompletedAssistantTurn(turn.turnId);
                }
                run.plan = end.plan ?? null;
                run.recovery = null;
                // 旧 JSONL 会话首次发消息会交接给新的 Durable 会话：后续回合都走它。
                if (end.sessionId && end.sessionId !== run.sessionId) run.sessionId = end.sessionId;
                run.backgroundActive = false;
                run.pendingTakeover = null;
                run.pendingDecisionCards = [];
                run.historyError = null;
                clearRunPendingDraft(run);
                useWorkspaceMultiProjectStore.getState().syncCanvasToolApprovals(targetCanvas, [], { mode: "replace", sessionId: run.sessionId });
                if (turnMutatedModelConfig(turn.toolCalls)) void hydrateLocalModelConfig().catch(() => undefined);
                // 回合结束后立即刷新预算包台账余额，避免用户看到过期的剩余/预留额度。
                void listAssistantMandates(targetCanvas, run.sessionId ?? undefined).then((mandateRes) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    useWorkspaceMultiProjectStore.getState().clearCanvasLatestMandate(targetCanvas);
                    run.activeMandate = mandateRes.activeMandate ?? null;
                    run.hasPriorMandate = Boolean(mandateRes.hasPriorMandate || mandateRes.activeMandate || mandateRes.mandates?.length);
                    rerenderIfActive(targetCanvas);
                }).catch(() => {});
                rerenderIfActive(targetCanvas);
                await notifyCanvasChanged(targetCanvas, turn.change);
            };
            const submitOptions = {
                signal: controller.signal,
                selectedNodeIds: selectedSnapshot,
                references: referenceSnapshot,
                sessionId: run.sessionId ?? undefined,
                requestId,
                attachments,
                skills,
                permissionMode,
            };
            const inlineCanvasSync: PreparedInlineCanvasSync | undefined = workspaceCapabilities().local
                ? await prepareInlineCanvasSyncForAssistant(targetCanvas)
                : undefined;
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            controller.signal.throwIfAborted();
            let submitted;
            let activeInlineSync = inlineCanvasSync;
            try {
                submitted = activeInlineSync
                    ? await runWithInlineCanvasSync(activeInlineSync, (pendingCanvasSync) =>
                        submitAssistantTurn(targetCanvas, message, { ...submitOptions, pendingCanvasSync }),
                    )
                    : await submitAssistantTurn(targetCanvas, message, submitOptions);
            } catch (submitErr) {
                if (
                    activeInlineSync &&
                    submitErr instanceof AgentChatNotAdmittedError &&
                    (submitErr.reason === "stale_revision" || submitErr.reason === "body_too_large")
                ) {
                    activeInlineSync = undefined;
                    await syncLocalCanvasProjectToBackend(targetCanvas);
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    controller.signal.throwIfAborted();
                    submitted = await submitAssistantTurn(targetCanvas, message, submitOptions);
                } else {
                    throw submitErr;
                }
            }
            useWorkspaceMultiProjectStore.getState().markCanvasHasConversation(targetCanvas);
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            const admittedSessionId = submitted.sessionId || run.sessionId;
            run.sessionId = admittedSessionId;
            run.recovery = {
                sessionId: admittedSessionId,
                turnId: submitted.turnId,
                requestId: submitted.requestId || requestId,
                admitted: true,
                knownTurnIds: run.turns.map((turn) => turn.turnId),
                text: message,
                selectedNodeIds: selectedSnapshot,
            };
            if (submitted.status === "queued") {
                run.lifecycleNotice = assistantLifecycleText({ phase: "queued", ...submitted.queue });
            }
            rerenderIfActive(targetCanvas);
            if (submitted.status === "settled") {
                if (submitted.record) {
                    await handleTurnEnd(submitted.record);
                } else {
                    clearRunPendingDraft(run);
                    useWorkspaceMultiProjectStore.getState().syncCanvasToolApprovals(targetCanvas, [], { mode: "replace", sessionId: run.sessionId });
                    run.recovery = null;
                    run.backgroundActive = false;
                    run.dispatched = false;
                    run.streaming = false;
                    rerenderIfActive(targetCanvas);
                }
                return;
            }
            if (!isDesktopStreamingAvailable()) {
                run.backgroundActive = true;
                run.lifecycleNotice = "已提交，正在读取最新进度…";
                rerenderIfActive(targetCanvas);
                return;
            }
            const applyAuthoritativePendingApprovals = (pendingApprovals: AssistantPendingApproval[]) => {
                useWorkspaceMultiProjectStore.getState().syncCanvasToolApprovals(
                    targetCanvas,
                    pendingApprovals,
                    { mode: "replace", sessionId: run.sessionId },
                );
                if (pendingApprovals.length > 0) {
                    run.lifecycleNotice = assistantLifecycleText("approval");
                } else if (run.lifecycleNotice === assistantLifecycleText("approval") || run.lifecycleNotice === "等待你确认继续执行。") {
                    run.lifecycleNotice = run.streaming ? assistantLifecycleText("generating") : null;
                }
                rerenderIfActive(targetCanvas);
            };
            await observeAssistantTurnStreamWithReconnect(targetCanvas, {
                sessionId: admittedSessionId ?? undefined,
                turnId: submitted.turnId,
                requestId: submitted.requestId || requestId,
            }, {
                onSession: (sessionId) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    run.sessionId = sessionId;
                    if (run.recovery) run.recovery.sessionId = sessionId;
                    rerenderIfActive(targetCanvas);
                },
                onDelta: (delta) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    run.streamed += delta;
                    streamRender.schedule();
                },
                onText: (text) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    run.streamed = text;
                    streamRender.schedule();
                },
                onReasoning: (segments) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    run.reasoning = segments;
                    streamRender.schedule();
                },
                onPlan: (plan) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    run.plan = plan;
                    rerenderIfActive(targetCanvas);
                },
                onToolPreviews: (items) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    run.toolPreviews = items;
                    rerenderIfActive(targetCanvas);
                },
                onLifecycle: (event) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    run.lifecycleNotice = assistantLifecycleText(event);
                    rerenderIfActive(targetCanvas);
                },
                onApprovalRequired: (approval) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    useWorkspaceMultiProjectStore.getState().syncCanvasToolApprovals(
                        targetCanvas,
                        [approval],
                        { mode: "upsert", sessionId: run.sessionId },
                    );
                    run.lifecycleNotice = assistantLifecycleText("approval");
                    rerenderIfActive(targetCanvas);
                },
                onPendingApprovals: (pendingApprovals) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    applyAuthoritativePendingApprovals(pendingApprovals);
                },
                onDecisionCardRequired: (card) => applyDecisionCardRequired(targetCanvas, originNamespace, run, card),
                onPendingDecisionCards: (cards) => applyPendingDecisionCards(targetCanvas, originNamespace, run, cards),
                onTakeoverState: (takeover) => applyTakeoverStreamState(targetCanvas, originNamespace, run, takeover),
                onTakeoverResumed: (handback) => applyTakeoverStreamResumed(targetCanvas, originNamespace, run, handback),
                onHeartbeat: ({ pendingApprovals, pendingDecisionCards }) => {
                    if (!isLiveRun(originNamespace, targetCanvas, run)) return;
                    if (Array.isArray(pendingApprovals)) applyAuthoritativePendingApprovals(pendingApprovals);
                    if (Array.isArray(pendingDecisionCards)) {
                        run.pendingDecisionCards = pendingDecisionCards;
                        rerenderIfActive(targetCanvas);
                    }
                },
                onTurnEnd: (end) => { turnEndPromise = handleTurnEnd(end); },
            }, controller.signal, {
                shouldRetry: () => !turnEndPromise && isLiveRun(originNamespace, targetCanvas, run),
            });
            if (turnEndPromise) await turnEndPromise;
        } catch (streamError) {
            if (turnEndPromise) await turnEndPromise;
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            // 发出前点了停止：不论停在哪一步（就绪检查、读取对话），都按「没有发出」收尾，不动服务端已挂起的审批。
            if (controller.signal.aborted && !run.dispatched) {
                markStoppedBeforeSend(run);
                rerenderIfActive(targetCanvas);
                return;
            }
            if (streamError instanceof AgentTurnFailedError) {
                // onTurnEnd 已保存真实失败及画布变化，不再额外显示「结果未知」或触发重放。
                run.error = null;
                rerenderIfActive(targetCanvas);
                return;
            }
            // 用户点「停止」会以 AbortError 结束这次请求：这是预期结果，不当成失败。
            const aborted = streamError instanceof DOMException && streamError.name === "AbortError";
            if (streamError instanceof AgentStreamDetachedError) {
                // 只是观察断开，这一轮仍在宿主上：保留已显示内容，在 finally 中读回进度与最终回执。
                run.error = null;
                onCanvasChangedRef.current?.(targetCanvas, []);
                rerenderIfActive(targetCanvas);
                return;
            }
            if (streamError instanceof AgentChatNotAdmittedError) {
                run.dispatched = false;
                run.recovery = null;
            }
            // 停止和断线都先保留已显示的内容；只在读取到本轮回执后替换。
            run.lifecycleNotice = null;
            run.error = aborted ? null : run.dispatched
                ? ASSISTANT_UNCONFIRMED_OUTCOME_TEXT
                : streamError instanceof Error ? streamError.message : String(streamError);
            if (run.dispatched) {
                onCanvasChangedRef.current?.(targetCanvas, []);
            }
            rerenderIfActive(targetCanvas);
        } finally {
            streamRender.cancel();
            // A new message invalidates older source turns on the server, even
            // if admission later fails. Reset stream transport first so
            // awaitingReceipt updates immediately while generation stays disabled
            // until authoritative readback finishes (without wiping active lifecycle).
            run.streaming = run.backgroundActive;
            run.lifecycleNotice = run.backgroundActive ? run.lifecycleNotice : null;
            run.controller = null;
            run.historyLoaded = false;
            if (isLiveRun(originNamespace, targetCanvas, run)) {
                rerenderIfActive(targetCanvas);
                await loadHistory(targetCanvas, run.sessionId ?? undefined);
            }
        }
    }, [applyDecisionCardRequired, applyPendingDecisionCards, applyTakeoverStreamResumed, applyTakeoverStreamState, isLiveRun, loadHistory, notifyCanvasChanged, preferredPermissionMode, rerenderIfActive, runFor]);

    // 停止只作用于当前正在查看的画布，不会取消别的画布。
    const stop = useCallback(async () => {
        const originNamespace = namespaceRef.current;
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        const sending = Boolean(run.controller);
        run.controller?.abort();
        if (!run.dispatched) {
            // 还没发出：没有要取消的回合，立刻清掉待发送内容，不等发送流程退出。
            if (sending) {
                markStoppedBeforeSend(run);
                rerenderIfActive(targetCanvas);
            }
            return;
        }
        try {
            const target = run.sessionId && run.requestId ? { sessionId: run.sessionId, requestId: run.requestId } : undefined;
            const hadRecovery = Boolean(run.recovery);
            const turnsBefore = run.turns.length;
            const state = await cancelAgentChat(targetCanvas, target);
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            await loadHistory(targetCanvas);
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            const settledMatching = Boolean(target?.requestId && run.turns.some((turn) => turn.requestId === target.requestId));
            // The assistant had not started on it and history holds no receipt for it:
            // it will not run, so end the wait here instead of polling for a receipt.
            if (state === "pending" && hadRecovery && !settledMatching && run.turns.length === turnsBefore && !run.backgroundActive && run.requestId === target?.requestId) {
                markStoppedBeforeSend(run, ASSISTANT_STOPPED_UNPROCESSED_TEXT);
                useWorkspaceMultiProjectStore.getState().syncCanvasToolApprovals(targetCanvas, [], { mode: "replace", sessionId: run.sessionId });
                run.dispatched = false;
                rerenderIfActive(targetCanvas);
            }
        } catch (cancelError) {
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            run.error = cancelError instanceof Error ? cancelError.message : String(cancelError);
            rerenderIfActive(targetCanvas);
        }
    }, [isLiveRun, loadHistory, rerenderIfActive, runFor]);

    const retryLast = useCallback(() => {
        const run = runFor(activeCanvasRef.current);
        if (!run.lastSent || run.dispatched) return;
        void send(run.lastSent.text, run.lastSent.selectedNodeIds, run.lastSent.references, { attachments: run.lastSent.attachments, skills: run.lastSent.skills, permissionMode: run.lastSent.permissionMode, ...(run.lastSent.initialMandate ? { initialMandate: run.lastSent.initialMandate } : {}), ...(run.lastSent.optOutDefaultMandate ? { optOutDefaultMandate: true } : {}) });
    }, [runFor, send]);

    const dismissError = useCallback(() => {
        const run = runFor(activeCanvasRef.current);
        run.error = null;
        if (!run.controller && !run.backgroundActive) {
            clearRunPendingDraft(run);
            run.recovery = null;
            run.dispatched = false;
            run.streaming = false;
        }
        rerenderIfActive(activeCanvasRef.current);
    }, [rerenderIfActive, runFor]);

    /**
     * 展开或收起某个回合的思考区域。
     *
     * 状态按回合记在运行记录里而不是组件里：回合列表重排或流式重渲染都不会丢，
     * 用户展开后也不会被自动折回。`key` 用回合 id，进行中的那一轮用 ASSISTANT_LIVE_TURN_KEY。
     */
    const setReasoningOpen = useCallback((key: string, nextOpen: boolean) => {
        const run = runFor(activeCanvasRef.current);
        if (run.reasoningOpen[key] === nextOpen) return;
        run.reasoningOpen = { ...run.reasoningOpen, [key]: nextOpen };
        rerenderIfActive(activeCanvasRef.current);
    }, [rerenderIfActive, runFor]);

    const rememberDismissedScript = useCallback((proposalId: string) => {
        const clean = proposalId.trim();
        if (!clean) return;
        setDismissedScriptProposals((current) => {
            if (current.has(clean)) return current;
            const next = new Set(current);
            next.add(clean);
            const kept = [...next].slice(-PROPOSAL_MEMORY);
            scopedLocalStorage.setItem(DISMISSED_SCRIPTS_STORAGE_KEY, JSON.stringify(kept));
            return new Set(kept);
        });
    }, []);
    const storePendingApprovals = useWorkspaceMultiProjectStore((state) => state.pendingApprovals);
    const storeDecidingProposalIds = useWorkspaceMultiProjectStore((state) => state.decidingProposalIds);
    const externallyDecidedProposals = useWorkspaceMultiProjectStore((state) => state.decidedProposals);
    const storeLatestMandate = useWorkspaceMultiProjectStore((state) => (canvasId ? state.latestMandateByCanvas[canvasId] : undefined));

    const {
        startNewSession,
        activateSession,
        forkSession,
        deleteSession,
        runScriptProposal,
        runningScriptProposalIds,
        scriptProposalFeedback,
    } = useAssistantSessionActions({
        namespace,
        namespaceRef,
        activeCanvasRef,
        onCanvasChangedRef,
        preferredThinkingLevelRef,
        runFor,
        isLiveRun,
        rerenderIfActive,
        loadHistory,
        onSessionFailure: () => { void refreshStatus(); },
    });

    const {
        approvalFeedback,
        mandateBusy,
        applyActiveMandate,
        refreshMandate,
        createMandate,
        revokeActiveMandate,
        optOutDefaultMandate,
        approvePendingTool,
        rejectPendingTool,
    } = useAssistantMandateActions({
        namespaceRef,
        activeCanvasRef,
        runFor,
        isLiveRun,
        rerenderIfActive,
    });

    const decidingApprovalIds = useMemo(
        () => new Set(Object.keys(storeDecidingProposalIds).filter((id) => storeDecidingProposalIds[id])),
        [storeDecidingProposalIds],
    );

    const run = runFor(canvasId);
    const canvasPendingApprovals = useMemo(() => {
        if (!canvasId) return [];
        return storePendingApprovals.filter((item) => {
            const pid = item.proposalId?.trim();
            if (!pid || externallyDecidedProposals[pid]) return false;
            if (isGenerationOrderApproval(item, pid)) return false;
            if (item.canvasId?.trim() !== canvasId) return false;
            if (run.sessionId && item.sessionId && item.sessionId !== run.sessionId) return false;
            return true;
        });
    }, [canvasId, externallyDecidedProposals, run.sessionId, storePendingApprovals]);

    // One-shot handoff: apply mandate created via left-sidebar approval popover and consume it so it cannot resurrect after revoke/exhaustion.
    useEffect(() => {
        if (!canvasId || !storeLatestMandate) return;
        const target = runFor(canvasId);
        useWorkspaceMultiProjectStore.getState().clearCanvasLatestMandate(canvasId);
        if (target.activeMandate?.id === storeLatestMandate.id) return;
        target.activeMandate = storeLatestMandate;
        target.hasPriorMandate = true;
        target.mandateLoaded = true;
        rerenderIfActive(canvasId);
    }, [canvasId, rerenderIfActive, runFor, storeLatestMandate]);

    // Clear stale "waiting for confirmation" status once the store has no pending approvals for this canvas.
    useEffect(() => {
        if (!canvasId || canvasPendingApprovals.length > 0) return;
        const target = runFor(canvasId);
        const approvalNotice = assistantLifecycleText("approval");
        if (target.lifecycleNotice !== approvalNotice && target.lifecycleNotice !== "等待你确认继续执行。") return;
        target.lifecycleNotice = target.streaming ? l("已处理待确认项，正在继续执行…", "Approval resolved — continuing…") : null;
        rerenderIfActive(canvasId);
    }, [canvasId, canvasPendingApprovals.length, rerenderIfActive, runFor]);

    // Hydrate canvas-scoped mandate immediately on canvas switch/reload without waiting for agent-host status.
    useEffect(() => {
        if (!canvasId) return;
        void refreshMandate();
    }, [canvasId, refreshMandate]);

    const restartHost = useCallback(async () => {
        await restartHostStatus();
        const targetCanvas = activeCanvasRef.current;
        if (!unmountedRef.current && targetCanvas && statusRef.current?.available) {
            runFor(targetCanvas).error = null;
            void loadHistory(targetCanvas);
        }
    }, [loadHistory, restartHostStatus, runFor, statusRef]);

    stopRef.current = stop;

    const nsPrefix = `${namespace}:`;

    return {
        canvasId,
        open: effectiveOpen,
        setOpen,
        width,
        setWidth,
        status,
        statusBusy,
        modelBusy: statusBusy || [...runsRef.current.entries()].some(([key, item]) => key.startsWith(nsPrefix) && (item.streaming || item.sessionBusy || item.compacting)),
        sessions: run.sessions,
        sessionId: run.sessionId,
        turns: run.turns,
        plan: run.plan,
        activeMandate: run.activeMandate,
        hasPriorMandate: run.hasPriorMandate,
        mandateLoaded: canvasId ? run.mandateLoaded : true,
        pendingApprovals: canvasPendingApprovals,
        pendingDecisionCards: run.pendingDecisionCards,
        submittingDecisionCardIds: submittingCardIds,
        decisionCardFeedback: cardFeedback,
        submitDecisionCard,
        pendingTakeover: run.pendingTakeover,
        takeoverHandbacks: run.takeoverHandbacks,
        takeoverBusy,
        takeoverFeedback,
        requestTakeover,
        handbackTakeover,
        liveToolPreviews: run.toolPreviews,
        decidingApprovalIds,
        approvalFeedback,
        mandateBusy,
        applyActiveMandate,
        refreshMandate,
        createMandate,
        revokeActiveMandate,
        optOutDefaultMandate,
        approvePendingTool,
        rejectPendingTool,
        historyLoaded: canvasId ? run.historyLoaded : true,
        historyLoading: canvasId ? run.historyInFlight > 0 : false,
        historyError: canvasId ? (shouldSuppressAssistantHistoryError(status, run) ? null : run.historyError) : null,
        prepareHistory,
        sessionBusy: run.sessionBusy,
        reloadHistory: () => { run.error = null; void refreshStatus(); return loadHistory(canvasId); },
        pendingUserText: run.pendingUserText,
        pendingContinuationId: run.pendingContinuationId,
        pendingSelectedNodeIds: run.pendingSelectedNodeIds,
        pendingAttachments: run.pendingAttachments,
        permissionMode: run.streaming || run.recovery ? run.pendingPermissionMode ?? "canvas" : preferredPermissionMode,
        permissionLocked: run.streaming || Boolean(run.recovery) || run.sessionBusy || run.compacting,
        setPermissionMode,
        thinkingLevel: run.thinkingLevel ?? preferredThinkingLevel ?? "low",
        setThinkingLevel,
        contextUsage: run.contextUsage,
        compacting: run.compacting,
        compactNotice: run.compactNotice,
        compactContext,
        streamed: run.streamed,
        reasoning: run.reasoning,
        reasoningOpen: run.reasoningOpen,
        setReasoningOpen,
        streaming: run.streaming,
        lifecycleNotice: run.lifecycleNotice,
        supplements: run.supplements,
        supplementBusy: run.supplementBusy,
        canSupplement: run.streaming && run.dispatched && Boolean(run.sessionId),
        awaitingReceipt: Boolean(run.recovery) && !run.streaming && !run.controller,
        error: run.error,
        canRetry: Boolean(run.lastSent) && !run.dispatched,
        turnStatus: run.turnStatus,
        dismissedScriptProposals,
        dismissScriptProposal: rememberDismissedScript,
        runScriptProposal,
        runningScriptProposalIds,
        scriptProposalFeedback,
        send,
        stop,
        retryLast,
        dismissError,
        startNewSession,
        activateSession,
        forkSession,
        deleteSession,
        handleDeleteSession: deleteSession,
        restartHost,
    };
}

export type CanvasAssistantController = Omit<ReturnType<typeof useCanvasAssistant>, "prepareHistory">;
