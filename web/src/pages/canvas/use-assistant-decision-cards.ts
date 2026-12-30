import { useCallback, useState } from "react";

import { l } from "@/i18n";
import {
    submitAssistantDecisionCard,
    type DecisionCardSubmissionPayload,
} from "@/services/api/assistant-decision-cards";
import { ApiError } from "@/services/api/request";
import type { CanvasRun } from "./canvas-assistant-recovery";

type Options = {
    canvasId: string;
    namespaceRef: { current: string };
    activeCanvasRef: { current: string };
    runFor: (canvasId: string) => CanvasRun;
    isLiveRun: (expectedNs: string, canvasId: string, candidate: CanvasRun) => boolean;
    rerenderIfActive: (canvasId: string) => void;
};

export function useAssistantDecisionCards({
    canvasId,
    namespaceRef,
    activeCanvasRef,
    runFor,
    isLiveRun,
    rerenderIfActive,
}: Options) {
    const [submittingCardIds, setSubmittingCardIds] = useState<Set<string>>(() => new Set());
    const [cardFeedback, setCardFeedback] = useState<Record<string, string>>({});

    const submitDecisionCard = useCallback(async (cardId: string, payload: DecisionCardSubmissionPayload) => {
        const targetCanvas = activeCanvasRef.current || canvasId;
        if (!targetCanvas || !cardId) return false;
        const originNs = namespaceRef.current;
        const run = runFor(targetCanvas);
        const card = run.pendingDecisionCards.find((item) => item.cardId === cardId);
        setSubmittingCardIds((prev) => new Set(prev).add(cardId));
        setCardFeedback((prev) => {
            if (!prev[cardId]) return prev;
            const next = { ...prev };
            delete next[cardId];
            return next;
        });
        try {
            await submitAssistantDecisionCard(cardId, {
                ...payload,
                canvasId: targetCanvas,
                sessionId: run.sessionId,
                durableTaskId: card?.durableTaskId,
            });
            if (!isLiveRun(originNs, targetCanvas, run)) return true;
            run.pendingDecisionCards = run.pendingDecisionCards.filter((item) => item.cardId !== cardId);
            run.lifecycleNotice = payload.action === "cancel"
                ? l("已跳过选择，等待你的自由回复…", "Skipped — waiting for your reply…")
                : l("已收到你的选择，助手继续处理中…", "Choice received — continuing…");
            rerenderIfActive(targetCanvas);
            return true;
        } catch (error) {
            if (isLiveRun(originNs, targetCanvas, run)) {
                const msg = error instanceof ApiError ? error.message : l("提交失败，请重试。", "Failed to submit. Please try again.");
                setCardFeedback((prev) => ({ ...prev, [cardId]: msg }));
            }
            return false;
        } finally {
            setSubmittingCardIds((prev) => {
                if (!prev.has(cardId)) return prev;
                const next = new Set(prev);
                next.delete(cardId);
                return next;
            });
        }
    }, [activeCanvasRef, canvasId, isLiveRun, namespaceRef, rerenderIfActive, runFor]);

    const applyDecisionCardRequired = useCallback((targetCanvas: string, originNs: string, run: CanvasRun, card: import("@/services/api/assistant-decision-cards").AssistantPendingDecisionCard) => {
        if (!isLiveRun(originNs, targetCanvas, run)) return;
        const exists = run.pendingDecisionCards.some((item) => item.cardId === card.cardId);
        run.pendingDecisionCards = exists
            ? run.pendingDecisionCards.map((item) => (item.cardId === card.cardId ? card : item))
            : [...run.pendingDecisionCards, card];
        run.lifecycleNotice = l("等待你确认选择…", "Waiting for your selection…");
        rerenderIfActive(targetCanvas);
    }, [isLiveRun, rerenderIfActive]);

    const applyPendingDecisionCards = useCallback((targetCanvas: string, originNs: string, run: CanvasRun, cards: import("@/services/api/assistant-decision-cards").AssistantPendingDecisionCard[]) => {
        if (!isLiveRun(originNs, targetCanvas, run)) return;
        run.pendingDecisionCards = cards;
        rerenderIfActive(targetCanvas);
    }, [isLiveRun, rerenderIfActive]);

    return {
        submittingCardIds,
        cardFeedback,
        submitDecisionCard,
        applyDecisionCardRequired,
        applyPendingDecisionCards,
    };
}
