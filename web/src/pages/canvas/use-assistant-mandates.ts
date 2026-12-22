import { useCallback, useState, type MutableRefObject } from "react";
import { ApiError } from "@/services/api/request";
import {
    agentAssistantFailureText,
    createAssistantMandate,
    decideAssistantApproval,
    listAssistantMandates,
    optOutAssistantMandate,
    revokeAssistantMandate,
    type AssistantProductionMandate,
    type CreateAssistantMandateInput,
} from "@/services/api/agent-assistant";
import type { CanvasRun } from "./canvas-assistant-recovery";

type MandateActionDeps = {
    namespaceRef: MutableRefObject<string>;
    activeCanvasRef: MutableRefObject<string>;
    runFor: (id: string) => CanvasRun;
    isLiveRun: (expectedNs: string, id: string, candidate: CanvasRun) => boolean;
    rerenderIfActive: (id: string) => void;
};

/** 助手预算包与付费工具待审批动作管理。 */
export function useAssistantMandateActions({
    namespaceRef,
    activeCanvasRef,
    runFor,
    isLiveRun,
    rerenderIfActive,
}: MandateActionDeps) {
    const [decidingApprovalIds, setDecidingApprovalIds] = useState<ReadonlySet<string>>(() => new Set());
    const [approvalFeedback, setApprovalFeedback] = useState<Record<string, string>>({});
    const [mandateBusy, setMandateBusy] = useState(false);

    const applyActiveMandate = useCallback((mandate: AssistantProductionMandate | null) => {
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        run.activeMandate = mandate;
        if (mandate) run.hasPriorMandate = true;
        rerenderIfActive(targetCanvas);
    }, [activeCanvasRef, rerenderIfActive, runFor]);

    const refreshMandate = useCallback(async () => {
        const originNamespace = namespaceRef.current;
        const targetCanvas = activeCanvasRef.current;
        if (!targetCanvas) return;
        const run = runFor(targetCanvas);
        try {
            const res = await listAssistantMandates(targetCanvas);
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            run.activeMandate = res.activeMandate ?? null;
            run.hasPriorMandate = Boolean(res.hasPriorMandate || res.activeMandate || res.mandates?.length);
            run.mandateLoaded = true;
            rerenderIfActive(targetCanvas);
        } catch {
            // 预算包查询失败不打断当前对话展示
        }
    }, [activeCanvasRef, isLiveRun, namespaceRef, rerenderIfActive, runFor]);

    const createMandate = useCallback(async (input: CreateAssistantMandateInput) => {
        const originNamespace = namespaceRef.current;
        const targetCanvas = input.canvasId?.trim() || activeCanvasRef.current;
        if (!targetCanvas) return null;
        const run = runFor(targetCanvas);
        setMandateBusy(true);
        try {
            const res = await createAssistantMandate({
                ...input,
                canvasId: targetCanvas,
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            });
            if (!isLiveRun(originNamespace, targetCanvas, run)) return null;
            run.activeMandate = res.mandate ?? null;
            if (res.mandate) run.hasPriorMandate = true;
            run.mandateLoaded = true;
            rerenderIfActive(targetCanvas);
            return res.mandate ?? null;
        } catch (error) {
            if (isLiveRun(originNamespace, targetCanvas, run)) {
                const reason = error instanceof ApiError ? error.reason : undefined;
                run.error = agentAssistantFailureText(reason, error instanceof Error ? error.message : "没能启用预算包，请稍后重试。");
                rerenderIfActive(targetCanvas);
            }
            return null;
        } finally {
            setMandateBusy(false);
        }
    }, [activeCanvasRef, isLiveRun, namespaceRef, rerenderIfActive, runFor]);

    const revokeActiveMandate = useCallback(async () => {
        const originNamespace = namespaceRef.current;
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        const mandateId = run.activeMandate?.id;
        if (!mandateId) return;
        setMandateBusy(true);
        try {
            await revokeAssistantMandate(mandateId);
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            run.activeMandate = null;
            run.hasPriorMandate = true;
            run.mandateLoaded = true;
            rerenderIfActive(targetCanvas);
        } catch (error) {
            if (isLiveRun(originNamespace, targetCanvas, run)) {
                const reason = error instanceof ApiError ? error.reason : undefined;
                run.error = agentAssistantFailureText(reason, error instanceof Error ? error.message : "没能撤销预算包，请稍后重试。");
                rerenderIfActive(targetCanvas);
            }
        } finally {
            setMandateBusy(false);
        }
    }, [activeCanvasRef, isLiveRun, namespaceRef, rerenderIfActive, runFor]);

    const optOutDefaultMandate = useCallback(async () => {
        const originNamespace = namespaceRef.current;
        const targetCanvas = activeCanvasRef.current;
        if (!targetCanvas) return;
        const run = runFor(targetCanvas);
        const prevMandate = run.activeMandate;
        const prevHasPrior = run.hasPriorMandate;
        run.activeMandate = null;
        run.hasPriorMandate = true;
        run.mandateLoaded = true;
        setMandateBusy(true);
        rerenderIfActive(targetCanvas);
        try {
            await optOutAssistantMandate(targetCanvas);
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            run.activeMandate = null;
            run.hasPriorMandate = true;
            run.mandateLoaded = true;
            rerenderIfActive(targetCanvas);
        } catch (error) {
            if (isLiveRun(originNamespace, targetCanvas, run)) {
                run.activeMandate = prevMandate;
                run.hasPriorMandate = prevHasPrior;
                const reason = error instanceof ApiError ? error.reason : undefined;
                run.error = agentAssistantFailureText(reason, "没能切换为生成前确认，请稍后重试。");
                rerenderIfActive(targetCanvas);
            }
        } finally {
            setMandateBusy(false);
        }
    }, [activeCanvasRef, isLiveRun, namespaceRef, rerenderIfActive, runFor]);

    const decidePendingApproval = useCallback(async (
        proposalId: string,
        decision: "approve" | "reject",
        options?: { createMandate?: CreateAssistantMandateInput; reason?: string },
    ) => {
        const originNamespace = namespaceRef.current;
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        setDecidingApprovalIds((cur) => new Set(cur).add(proposalId));
        setApprovalFeedback((cur) => ({ ...cur, [proposalId]: "" }));
        try {
            const createMandatePayload = options?.createMandate
                ? {
                    ...options.createMandate,
                    canvasId: options.createMandate.canvasId || targetCanvas,
                    ...(options.createMandate.sessionId || run.sessionId
                        ? { sessionId: options.createMandate.sessionId || run.sessionId || undefined }
                        : {}),
                }
                : undefined;
            const res = await decideAssistantApproval(proposalId, {
                decision,
                ...(options?.reason ? { reason: options.reason } : {}),
                ...(createMandatePayload ? { createMandate: createMandatePayload } : {}),
            });
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            if (res.mandate) {
                run.activeMandate = res.mandate;
                run.hasPriorMandate = true;
            }
            if (res.signaled === false) {
                setApprovalFeedback((cur) => ({ ...cur, [proposalId]: "审批已失效，请让助手重试。" }));
                rerenderIfActive(targetCanvas);
                return;
            }
            run.pendingApprovals = run.pendingApprovals.filter((item) => item.proposalId !== proposalId);
            if (run.pendingApprovals.length === 0 && run.lifecycleNotice === "等待你确认继续执行。") {
                run.lifecycleNotice = decision === "approve" ? "已确认，正在继续执行…" : "已拒绝该操作，等待助手回应…";
            }
            rerenderIfActive(targetCanvas);
        } catch (error) {
            if (!isLiveRun(originNamespace, targetCanvas, run)) return;
            const reason = error instanceof ApiError ? error.reason : undefined;
            const text = agentAssistantFailureText(reason, error instanceof Error ? error.message : "审批提交失败，请重试。");
            setApprovalFeedback((cur) => ({ ...cur, [proposalId]: text }));
        } finally {
            setDecidingApprovalIds((cur) => {
                const next = new Set(cur);
                next.delete(proposalId);
                return next;
            });
        }
    }, [activeCanvasRef, isLiveRun, namespaceRef, rerenderIfActive, runFor]);

    const approvePendingTool = useCallback(
        (proposalId: string, options?: { createMandate?: CreateAssistantMandateInput }) =>
            decidePendingApproval(proposalId, "approve", options),
        [decidePendingApproval],
    );

    const rejectPendingTool = useCallback(
        (proposalId: string, reason?: string) =>
            decidePendingApproval(proposalId, "reject", { reason }),
        [decidePendingApproval],
    );

    return {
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
    };
}
