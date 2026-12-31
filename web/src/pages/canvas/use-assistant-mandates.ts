import { useCallback, useState, type MutableRefObject } from "react";
import { l } from "@/i18n";
import { ApiError } from "@/services/api/request";
import {
    agentAssistantFailureText,
    createAssistantMandate,
    listAssistantMandates,
    optOutAssistantMandate,
    revokeAssistantMandate,
    type AssistantProductionMandate,
    type CreateAssistantMandateInput,
} from "@/services/api/agent-assistant";
import { useWorkspaceMultiProjectStore } from "@/stores/use-workspace-multi-project-store";
import { assistantLifecycleText } from "./canvas-assistant-copy";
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
            useWorkspaceMultiProjectStore.getState().clearCanvasLatestMandate(targetCanvas);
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
            useWorkspaceMultiProjectStore.getState().clearCanvasLatestMandate(targetCanvas);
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
            useWorkspaceMultiProjectStore.getState().clearCanvasLatestMandate(targetCanvas);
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
        useWorkspaceMultiProjectStore.getState().clearCanvasLatestMandate(targetCanvas);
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
        setApprovalFeedback((cur) => ({ ...cur, [proposalId]: "" }));
        const createMandatePayload = options?.createMandate
            ? {
                ...options.createMandate,
                canvasId: options.createMandate.canvasId || targetCanvas,
                ...(options.createMandate.sessionId ? { sessionId: options.createMandate.sessionId } : {}),
            }
            : undefined;
        const outcome = await useWorkspaceMultiProjectStore.getState().decideApprovalInPlace(
            proposalId,
            decision,
            {
                ...(targetCanvas ? { canvasId: targetCanvas } : {}),
                ...(options?.reason ? { reason: options.reason } : {}),
                ...(createMandatePayload ? { createMandate: createMandatePayload } : {}),
            },
        );
        if (!isLiveRun(originNamespace, targetCanvas, run)) return;
        if (!outcome.ok) {
            const error = outcome.error;
            const reason = error instanceof ApiError ? error.reason : undefined;
            const text = agentAssistantFailureText(reason, error instanceof Error ? error.message : l("审批提交失败，请重试。", "Failed to submit approval. Please try again."));
            setApprovalFeedback((cur) => ({ ...cur, [proposalId]: text }));
            return;
        }
        if (outcome.mandate) {
            run.activeMandate = outcome.mandate;
            run.hasPriorMandate = true;
        }
        if (!outcome.signaled) {
            run.error = l("审批已记录，但后台助手未能自动唤醒，请重新发送或让助手重试。", "Approval saved, but the agent could not resume automatically. Please resend or ask it to retry.");
            rerenderIfActive(targetCanvas);
            return;
        }
        const approvalNotice = assistantLifecycleText("approval");
        if (run.lifecycleNotice === approvalNotice || run.lifecycleNotice === "等待你确认继续执行。") {
            run.lifecycleNotice = decision === "approve"
                ? l("已确认，正在继续执行…", "Approved — continuing…")
                : l("已拒绝该操作，等待助手回应…", "Declined — waiting for agent response…");
        }
        rerenderIfActive(targetCanvas);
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
