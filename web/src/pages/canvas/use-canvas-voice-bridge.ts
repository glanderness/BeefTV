import { useCallback, useEffect, useMemo, useRef } from "react";

import type { AssistantGenerationProposal, AssistantPendingApproval } from "@/services/api/agent-assistant";
import { describeAssistantApproval, formatMandateCny } from "./canvas-assistant-approval-card";
import { isAssistantTransientReason } from "./canvas-assistant-recovery";
import type { CanvasAssistantController } from "./use-canvas-assistant";
import { buildVoiceCanvasBrief, captureVisualSnapshot, type VoiceCanvasBrief, type VoicePlaybackBrief, type VoiceVisualSnapshot } from "@/services/voice-director/visual-context";
import { getActiveVoicePlaybackBrief, pauseActiveVoicePlayback } from "@/stores/canvas/use-canvas-playback-store";
import type { CanvasNodeData } from "@/types/canvas";

const PROPOSAL_KIND_LABEL: Record<string, string> = {
    image: "图片生成",
    video: "视频生成",
    audio: "配音音频",
    mixed: "混合生成",
};

const MILESTONE_THROTTLE_MS = 4_000;

export type VoiceBridgeDispatchCheck = {
    ok: boolean;
    reason?: string;
    mode: "new" | "steer";
};

export type VoiceBridgeSource = {
    canvasId: string;
    canvasTitle: string;
    nodes?: readonly CanvasNodeData[];
    selectedNodeIds?: readonly string[];
    readOnly?: boolean;
    assistant: Pick<
        CanvasAssistantController,
        | "canvasId"
        | "status"
        | "historyLoaded"
        | "historyError"
        | "streaming"
        | "sessionBusy"
        | "compacting"
        | "awaitingReceipt"
        | "canSupplement"
        | "supplementBusy"
        | "lifecycleNotice"
        | "plan"
        | "pendingApprovals"
        | "handledProposals"
        | "turns"
        | "send"
        | "stop"
    >;
    onLocateNodes?: (nodeIds: string[]) => void;
    onFillDraft?: (text: string) => void;
};

/**
 * Pure preflight check so voice director never fakes accepted=true when the
 * background assistant cannot actually accept a new turn or steer supplement.
 */
export function evaluateVoiceDispatchReadiness(source: {
    canvasId: string;
    readOnly?: boolean;
    assistant: Pick<
        CanvasAssistantController,
        "status" | "historyLoaded" | "historyError" | "streaming" | "sessionBusy" | "compacting" | "awaitingReceipt" | "canSupplement" | "supplementBusy"
    >;
}, preferSteer: boolean): VoiceBridgeDispatchCheck {
    const { assistant } = source;
    if (source.readOnly) return { ok: false, reason: "当前画布是只读模式，无法执行修改", mode: "new" };
    if (!source.canvasId) return { ok: false, reason: "还没打开画布，无法派发任务", mode: "new" };
    if (assistant.status && !assistant.status.available && assistant.status.reason !== "host_starting" && !isAssistantTransientReason(assistant.status.reason)) {
        return { ok: false, reason: "内置助手当前不可用，请先检查助手模型设置", mode: "new" };
    }
    if (assistant.historyError) return { ok: false, reason: "对话历史读取异常，请先点重新读取", mode: "new" };
    if (!assistant.historyLoaded) return { ok: false, reason: "助手对话还在加载中，稍等一秒再说", mode: "new" };
    if (assistant.compacting) return { ok: false, reason: "助手正在整理长对话上下文，稍后再派活", mode: "new" };
    if (assistant.sessionBusy) return { ok: false, reason: "助手正在切换会话，稍等一下", mode: "new" };
    if (assistant.awaitingReceipt) return { ok: false, reason: "上一轮结果正在回读，先稍等一下", mode: "new" };
    if (assistant.streaming) {
        if (assistant.supplementBusy) return { ok: false, reason: "上一条插话还在发送，请稍后再补充", mode: "steer" };
        if (!assistant.canSupplement) return { ok: false, reason: "助手刚启动当前任务，还不能插话，稍等一秒", mode: "steer" };
        return { ok: true, mode: "steer" };
    }
    if (preferSteer) return { ok: true, mode: "new" };
    return { ok: true, mode: "new" };
}

export function formatApprovalForVoice(approval: AssistantPendingApproval): string {
    const info = describeAssistantApproval(approval);
    const kindText = info.kindLabels.length ? info.kindLabels.join("、") : info.statusHeading;
    const countText = Array.isArray(approval.targets) && approval.targets.length > 0
        ? ` ${approval.targets.length} 项`
        : "";
    const costText = info.hasQuotedAmount
        ? `，预计 ${formatMandateCny(approval.estimatedCny!)}`
        : info.unquotedCount > 0
            ? `，含 ${info.unquotedCount} 项无报价`
            : "";
    return `${kindText}${countText}${costText}，请在画布点确认后再开跑。`;
}

export function formatProposalForVoice(proposal: AssistantGenerationProposal): string {
    const kindLabel = PROPOSAL_KIND_LABEL[proposal.kind] || "生成任务";
    const count = proposal.nodeIds?.length || proposal.targets?.length || 0;
    const countPart = count > 0 ? ` ${count} 镜` : "";
    const costAmount = proposal.estimate?.amount;
    const costPart = typeof costAmount === "number" && Number.isFinite(costAmount) && costAmount > 0
        ? `，预计 ${formatMandateCny(costAmount)}`
        : proposal.estimate?.text
            ? `，${proposal.estimate.text}`
            : "";
    return `${kindLabel}${countPart}${costPart}，已在画布弹出确认卡，点确认后开跑。`;
}

export function sendWithVoiceAdmission(
    sendFn: VoiceBridgeSource["assistant"]["send"],
    instruction: string,
    nodeIds: string[],
    fallbackMode: "new" | "steer",
): Promise<{ accepted: boolean; mode: "new" | "steer"; reason?: string }> {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (result: { accepted: boolean; mode: "new" | "steer"; reason?: string }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => {
            finish({ accepted: false, mode: fallbackMode, reason: "等待后台助手确认接收超时" });
        }, 15_000);
        Promise.resolve(
            sendFn(instruction, nodeIds, [], { onAdmission: finish }),
        ).then(
            () => finish({ accepted: false, mode: fallbackMode, reason: "后台助手未确认接收该指令" }),
            (err) => finish({
                accepted: false,
                mode: fallbackMode,
                reason: err instanceof Error ? err.message : "派发失败",
            }),
        );
    });
}

export function resolveVoiceFocusNodeIds(nodes: readonly CanvasNodeData[], rawQueries: readonly string[]): string[] {
    if (!nodes.length || !rawQueries.length) return [];
    const matched: string[] = [];
    const seen = new Set<string>();
    const add = (id: string) => {
        if (!seen.has(id)) {
            seen.add(id);
            matched.push(id);
        }
    };
    for (const raw of rawQueries) {
        const q = raw.trim();
        if (!q) continue;
        const exactId = nodes.find((n) => n.id === q);
        if (exactId) {
            add(exactId.id);
            continue;
        }
        const lower = q.toLowerCase();
        const exactTitle = nodes.find((n) => (n.title || "").trim().toLowerCase() === lower);
        if (exactTitle) {
            add(exactTitle.id);
            continue;
        }
        const fuzzy = nodes.find((n) => (n.title || "").toLowerCase().includes(lower));
        if (fuzzy) add(fuzzy.id);
    }
    return matched;
}

export function useCanvasVoiceBridge(
    source: VoiceBridgeSource,
    hooks: {
        active: boolean;
        onInjectProgress: (text: string, tag: "后台助手进度" | "后台确认卡") => void;
        onPushVisual: (snapshot: VoiceVisualSnapshot) => void;
    },
) {
    const sourceRef = useRef(source);
    sourceRef.current = source;
    const hooksRef = useRef(hooks);
    hooksRef.current = hooks;

    const prevBusyRef = useRef(source.assistant.streaming);
    const announcedTurnIdRef = useRef<string | null>(null);
    const announcedApprovalKeysRef = useRef<Set<string>>(new Set());
    const lastMilestoneTextRef = useRef("");
    const lastMilestoneAtRef = useRef(0);
    const prevCanvasIdRef = useRef(source.canvasId);

    useEffect(() => {
        if (prevCanvasIdRef.current !== source.canvasId) {
            prevCanvasIdRef.current = source.canvasId;
            announcedTurnIdRef.current = null;
            announcedApprovalKeysRef.current.clear();
            lastMilestoneTextRef.current = "";
            lastMilestoneAtRef.current = 0;
        }
    }, [source.canvasId]);

    const pendingSummary = (() => {
        const latestTurn = source.assistant.turns.at(-1);
        const approval = source.assistant.pendingApprovals[0];
        if (approval) return formatApprovalForVoice(approval);
        const proposal = latestTurn?.proposals?.find((p) => p.status === "pending" && !source.assistant.handledProposals.has(p.proposalId));
        if (proposal) return formatProposalForVoice(proposal);
        return "";
    })();
    const pendingSummaryRef = useRef(pendingSummary);
    pendingSummaryRef.current = pendingSummary;

    const buildBrief = useCallback((): VoiceCanvasBrief => {
        const cur = sourceRef.current;
        return buildVoiceCanvasBrief({
            canvasId: cur.canvasId,
            title: cur.canvasTitle,
            nodes: cur.nodes ?? [],
            selectedNodeIds: cur.selectedNodeIds ?? [],
            assistantBusy: cur.assistant.streaming,
            readOnly: Boolean(cur.readOnly),
            playback: getActiveVoicePlaybackBrief(),
            pendingApprovalSummary: pendingSummaryRef.current || undefined,
        });
    }, []);

    const requestVisualSnapshot = useCallback(async (): Promise<VoiceVisualSnapshot | null> => {
        const cur = sourceRef.current;
        return captureVisualSnapshot({
            nodes: cur.nodes ?? [],
            selectedNodeIds: cur.selectedNodeIds ?? [],
            playback: getActiveVoicePlaybackBrief(),
        });
    }, []);

    const dispatch = useCallback(async (instruction: string, targetNodeIds?: string[]) => {
        const clean = instruction.trim();
        if (!clean) return { accepted: false, summary: "指令为空" };
        const cur = sourceRef.current;
        const readiness = evaluateVoiceDispatchReadiness(cur, false);
        if (!readiness.ok) return { accepted: false, summary: readiness.reason || "当前无法派发任务" };
        const nodes = cur.nodes ?? [];
        const resolvedTargets = targetNodeIds?.length
            ? resolveVoiceFocusNodeIds(nodes, targetNodeIds)
            : [...(cur.selectedNodeIds ?? [])];
        const effectiveNodeIds = resolvedTargets.length ? resolvedTargets : [...(cur.selectedNodeIds ?? [])];
        const admission = await sendWithVoiceAdmission(cur.assistant.send, clean, effectiveNodeIds, readiness.mode);
        if (!admission.accepted) {
            return { accepted: false, summary: admission.reason || "后台助手未能接收该指令" };
        }
        return {
            accepted: true,
            summary: admission.mode === "steer"
                ? "后台助手正在执行，已作为补充要求插话"
                : effectiveNodeIds.length
                    ? `已带上 ${effectiveNodeIds.length} 个选中节点派给后台助手`
                    : "已派给后台助手",
        };
    }, []);

    const steer = useCallback(async (instruction: string) => {
        const clean = instruction.trim();
        if (!clean) return { accepted: false, summary: "补充内容为空" };
        const cur = sourceRef.current;
        const readiness = evaluateVoiceDispatchReadiness(cur, true);
        if (!readiness.ok) return { accepted: false, summary: readiness.reason || "当前无法插话" };
        const effectiveNodeIds = [...(cur.selectedNodeIds ?? [])];
        const admission = await sendWithVoiceAdmission(cur.assistant.send, clean, effectiveNodeIds, readiness.mode);
        if (!admission.accepted) {
            return { accepted: false, summary: admission.reason || "当前无法插话" };
        }
        return {
            accepted: true,
            summary: admission.mode === "steer" ? "已插话传达给正在执行的助手" : "助手空闲，已作为新任务派发",
        };
    }, []);

    const cancelTask = useCallback(async () => {
        const cur = sourceRef.current;
        await cur.assistant.stop();
        return { cancelled: true, summary: "已停止当前后台任务" };
    }, []);

    const focusNodes = useCallback((rawIds: string[]) => {
        const cur = sourceRef.current;
        if (!cur.onLocateNodes) return { focused: false, count: 0, summary: "当前视图不支持画布聚焦" };
        const nodes = cur.nodes ?? [];
        const matched = resolveVoiceFocusNodeIds(nodes, rawIds);
        if (!matched.length) return { focused: false, count: 0, summary: "没有找到对应节点" };
        cur.onLocateNodes(matched);
        const titles = matched.map((id) => nodes.find((n) => n.id === id)?.title || id).slice(0, 3);
        return { focused: true, count: matched.length, summary: `已聚焦 ${titles.join("、")}` };
    }, []);

    const captureReviewPoint = useCallback(async (pause: boolean): Promise<{
        ok: boolean;
        summary: string;
        playback?: VoicePlaybackBrief;
        visual?: VoiceVisualSnapshot | null;
    }> => {
        const cur = sourceRef.current;
        const playback = pause ? pauseActiveVoicePlayback() : getActiveVoicePlaybackBrief();
        const visual = await captureVisualSnapshot({
            nodes: cur.nodes ?? [],
            selectedNodeIds: cur.selectedNodeIds ?? [],
            playback,
        });
        if (!playback && !visual) {
            return { ok: false, summary: "当前没有正在播放的视频或选中的视觉节点" };
        }
        const summary = playback
            ? `已定位到「${playback.activeClipTitle || playback.title}」${playback.formattedTime}${playback.subtitleText ? `（字幕：${playback.subtitleText}）` : ""}`
            : `已抓取「${visual!.label}」画面`;
        return { ok: true, summary, ...(playback ? { playback } : {}), visual };
    }, []);

    // Push visual snapshot when canvas selection changes during an active voice session (debounced).
    const selectionKey = (source.selectedNodeIds ?? []).join(",");
    useEffect(() => {
        if (!hooks.active || !selectionKey) return;
        let cancelled = false;
        const timer = setTimeout(() => {
            void requestVisualSnapshot().then((snapshot) => {
                if (!cancelled && snapshot) hooksRef.current.onPushVisual(snapshot);
            }).catch(() => {});
        }, 400);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [hooks.active, requestVisualSnapshot, selectionKey]);

    // Announce pending approval cards with real item counts & estimated cost (deduplicated).
    const approvals = source.assistant.pendingApprovals;
    const latestTurn = source.assistant.turns.at(-1);
    const pendingProposals = useMemo(
        () => latestTurn?.proposals?.filter(
            (p) => p.status === "pending" && !source.assistant.handledProposals.has(p.proposalId),
        ) ?? [],
        [latestTurn?.proposals, source.assistant.handledProposals],
    );
    useEffect(() => {
        if (!hooks.active) return;
        for (const approval of approvals) {
            const key = `ap:${approval.proposalId}`;
            if (announcedApprovalKeysRef.current.has(key)) continue;
            announcedApprovalKeysRef.current.add(key);
            hooksRef.current.onInjectProgress(formatApprovalForVoice(approval), "后台确认卡");
        }
        for (const proposal of pendingProposals) {
            const key = `gp:${proposal.proposalId}`;
            if (announcedApprovalKeysRef.current.has(key)) continue;
            announcedApprovalKeysRef.current.add(key);
            hooksRef.current.onInjectProgress(formatProposalForVoice(proposal), "后台确认卡");
        }
    }, [approvals, hooks.active, pendingProposals]);

    // Announce meaningful lifecycle / plan milestones (throttled and deduplicated).
    const activePlanItem = source.assistant.plan?.items.find((i) => i.status === "doing" || i.status === "blocked");
    const milestoneCandidate = activePlanItem
        ? (activePlanItem.status === "blocked" ? `遇到阻塞：${activePlanItem.title}` : `正在推进：${activePlanItem.title}`)
        : source.assistant.lifecycleNotice && !source.assistant.lifecycleNotice.includes("等待你确认") && !source.assistant.lifecycleNotice.includes("正在处理")
            ? source.assistant.lifecycleNotice
            : "";
    useEffect(() => {
        if (!hooks.active || !source.assistant.streaming || !milestoneCandidate) return;
        const clean = milestoneCandidate.trim();
        if (!clean || clean === lastMilestoneTextRef.current) return;
        const now = Date.now();
        if (now - lastMilestoneAtRef.current < MILESTONE_THROTTLE_MS) return;
        lastMilestoneTextRef.current = clean;
        lastMilestoneAtRef.current = now;
        hooksRef.current.onInjectProgress(clean, "后台助手进度");
    }, [hooks.active, milestoneCandidate, source.assistant.streaming]);

    // Announce turn settlement once streaming ends.
    useEffect(() => {
        if (prevBusyRef.current && !source.assistant.streaming && hooks.active) {
            const turnId = latestTurn?.turnId || null;
            if (turnId && announcedTurnIdRef.current === turnId) {
                prevBusyRef.current = source.assistant.streaming;
                return;
            }
            if (turnId) announcedTurnIdRef.current = turnId;
            if (pendingProposals.length > 0 || approvals.length > 0) {
                prevBusyRef.current = source.assistant.streaming;
                return;
            }
            let summary = "";
            if (latestTurn?.cancelled) summary = "刚才的任务已停止。";
            else if (latestTurn?.error) summary = `后台助手出错：${latestTurn.error.slice(0, 120)}`;
            else if (latestTurn?.reply?.trim()) summary = latestTurn.reply.trim().slice(0, 200);
            if (summary) hooksRef.current.onInjectProgress(summary, "后台助手进度");
        }
        prevBusyRef.current = source.assistant.streaming;
    }, [approvals.length, hooks.active, latestTurn, pendingProposals.length, source.assistant.streaming]);

    return {
        buildBrief,
        requestVisualSnapshot,
        dispatch,
        steer,
        cancelTask,
        focusNodes,
        captureReviewPoint,
    };
}
