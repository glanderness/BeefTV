import { useCallback, useRef, useState } from "react";

import {
    handbackAssistantTakeover,
    requestAssistantTakeover,
    type AssistantPendingTakeover,
    type AssistantTakeoverHandback,
    type AssistantTakeoverTrigger,
} from "@/services/api/assistant-takeover";
import { ApiError } from "@/services/api/request";
import { syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import { workspaceCapabilities } from "@/services/workspace-mode";
import type { CanvasRun } from "./canvas-assistant-recovery";

type Options = {
    canvasId: string;
    namespaceRef: { current: string };
    activeCanvasRef: { current: string };
    runFor: (canvasId: string) => CanvasRun;
    isLiveRun: (expectedNs: string, canvasId: string, candidate: CanvasRun) => boolean;
    rerenderIfActive: (canvasId: string) => void;
    onStopTurn?: () => Promise<void> | void;
};

export function useAssistantTakeover({
    canvasId,
    namespaceRef,
    activeCanvasRef,
    runFor,
    isLiveRun,
    rerenderIfActive,
    onStopTurn,
}: Options) {
    const [takeoverBusy, setTakeoverBusy] = useState(false);
    const [takeoverFeedback, setTakeoverFeedback] = useState<string | null>(null);
    const inFlightRef = useRef(false);

    const requestTakeover = useCallback(async (input: {
        trigger?: AssistantTakeoverTrigger;
        triggerNodeId?: string;
        triggerNodeTitle?: string;
    } = {}) => {
        const targetCanvas = activeCanvasRef.current || canvasId;
        if (!targetCanvas || inFlightRef.current) return null;
        const originNs = namespaceRef.current;
        const run = runFor(targetCanvas);
        if (!run.streaming || !run.dispatched || run.pendingTakeover) return run.pendingTakeover;
        inFlightRef.current = true;
        setTakeoverBusy(true);
        setTakeoverFeedback(null);
        try {
            if (workspaceCapabilities().local) {
                await syncLocalCanvasProjectToBackend(targetCanvas).catch(() => undefined);
            }
            const res = await requestAssistantTakeover({
                canvasId: targetCanvas,
                sessionId: run.sessionId,
                trigger: input.trigger ?? "manual",
                triggerNodeId: input.triggerNodeId,
                triggerNodeTitle: input.triggerNodeTitle,
            });
            if (!isLiveRun(originNs, targetCanvas, run)) return null;
            run.pendingTakeover = res.takeover;
            run.lifecycleNotice = input.trigger === "auto_edit" && input.triggerNodeTitle
                ? `检测到你正在修改「${input.triggerNodeTitle}」，助手已暂停等待。`
                : "你已接管画布，助手已暂停等待。";
            rerenderIfActive(targetCanvas);
            return res.takeover;
        } catch (error) {
            if (isLiveRun(originNs, targetCanvas, run)) {
                const msg = error instanceof ApiError ? error.message : "暂时无法接管，请稍后再试。";
                setTakeoverFeedback(msg);
            }
            return null;
        } finally {
            inFlightRef.current = false;
            setTakeoverBusy(false);
        }
    }, [activeCanvasRef, canvasId, isLiveRun, namespaceRef, rerenderIfActive, runFor]);

    const handbackTakeover = useCallback(async (input: {
        action?: "resume" | "cancel";
        userNote?: string;
    } = {}): Promise<AssistantTakeoverHandback | null> => {
        const targetCanvas = activeCanvasRef.current || canvasId;
        if (!targetCanvas || inFlightRef.current) return null;
        const originNs = namespaceRef.current;
        const run = runFor(targetCanvas);
        const active: AssistantPendingTakeover | null = run.pendingTakeover;
        if (!active) return null;
        inFlightRef.current = true;
        setTakeoverBusy(true);
        setTakeoverFeedback(null);
        try {
            // 先把画布本地编辑同步到后端，确保 Go 侧拿到的画布版本与节点差分完整准确。
            if (workspaceCapabilities().local) {
                await syncLocalCanvasProjectToBackend(targetCanvas).catch(() => undefined);
            }
            const res = await handbackAssistantTakeover({
                canvasId: targetCanvas,
                sessionId: run.sessionId,
                takeoverId: active.takeoverId,
                action: input.action ?? "resume",
                userNote: input.userNote,
                revisionBefore: active.revisionBefore,
            });
            if (!isLiveRun(originNs, targetCanvas, run)) return null;
            run.pendingTakeover = null;
            if (res.handback) {
                const exists = run.takeoverHandbacks.some((item) => item.takeoverId === res.handback.takeoverId);
                if (!exists) {
                    run.takeoverHandbacks = [...run.takeoverHandbacks, res.handback];
                }
            }
            run.lifecycleNotice = input.action === "cancel" ? "已结束接管并取消当前步骤。" : "已交还画布，助手继续处理中…";
            rerenderIfActive(targetCanvas);
            if (input.action === "cancel" && onStopTurn) {
                await Promise.resolve(onStopTurn()).catch(() => undefined);
            }
            return res.handback ?? null;
        } catch (error) {
            if (isLiveRun(originNs, targetCanvas, run)) {
                const msg = error instanceof ApiError ? error.message : "交还助手失败，请稍后重试。";
                setTakeoverFeedback(msg);
            }
            return null;
        } finally {
            inFlightRef.current = false;
            setTakeoverBusy(false);
        }
    }, [activeCanvasRef, canvasId, isLiveRun, namespaceRef, onStopTurn, rerenderIfActive, runFor]);

    const applyTakeoverStreamState = useCallback((targetCanvas: string, originNs: string, run: CanvasRun, takeover: AssistantPendingTakeover | null) => {
        if (!isLiveRun(originNs, targetCanvas, run)) return;
        run.pendingTakeover = takeover;
        if (takeover) {
            run.lifecycleNotice = takeover.trigger === "auto_edit" && takeover.triggerNodeTitle
                ? `检测到你正在修改「${takeover.triggerNodeTitle}」，助手已暂停等待。`
                : "你已接管画布，助手已暂停等待。";
        }
        rerenderIfActive(targetCanvas);
    }, [isLiveRun, rerenderIfActive]);

    const applyTakeoverStreamResumed = useCallback((targetCanvas: string, originNs: string, run: CanvasRun, handback: AssistantTakeoverHandback | null) => {
        if (!isLiveRun(originNs, targetCanvas, run)) return;
        run.pendingTakeover = null;
        if (handback && !run.takeoverHandbacks.some((item) => item.takeoverId === handback.takeoverId)) {
            run.takeoverHandbacks = [...run.takeoverHandbacks, handback];
        }
        run.lifecycleNotice = handback?.action === "cancel" ? "已结束接管并取消当前步骤。" : "已交还画布，助手继续处理中…";
        rerenderIfActive(targetCanvas);
    }, [isLiveRun, rerenderIfActive]);

    return {
        takeoverBusy,
        takeoverFeedback,
        requestTakeover,
        handbackTakeover,
        applyTakeoverStreamState,
        applyTakeoverStreamResumed,
    };
}
