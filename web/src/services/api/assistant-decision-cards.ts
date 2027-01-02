import { http } from "./request";
import { assistantMutationConfig } from "./agent-assistant-session";

export type AssistantDecisionCardType =
    | "question"
    | "asset_input"
    | "media_pick"
    | "media_compare"
    | "plan_choice"
    | "interactive_widget";

export type DecisionQuestionOption = {
    id: string;
    label: string;
    description?: string;
    recommended?: boolean;
};

export type DecisionQuestion = {
    id: string;
    prompt: string;
    multiSelect?: boolean;
    options: DecisionQuestionOption[];
};

export type DecisionMediaItem = {
    id: string;
    nodeId: string;
    label: string;
    caption?: string;
    recommended?: boolean;
};

export type DecisionPlanOption = {
    id: string;
    title: string;
    description: string;
    estimateText?: string;
    badge?: string;
    recommended?: boolean;
};

export type AssistantPendingDecisionCard = {
    cardId: string;
    cardType: AssistantDecisionCardType;
    title: string;
    summary?: string;
    canvasId?: string;
    sessionId?: string;
    turnId?: string;
    toolCallId?: string;
    toolName?: string;
    durableTaskId?: number;
    createdAt?: string;
    questions?: DecisionQuestion[];
    mediaKind?: "image" | "video" | "audio" | "any";
    minCount?: number;
    maxCount?: number;
    allowAiFallback?: boolean;
    fallbackLabel?: string;
    selectionMode?: "single" | "multi";
    minSelect?: number;
    maxSelect?: number;
    items?: DecisionMediaItem[];
    issueTags?: string[];
    options?: DecisionPlanOption[];
    widgetHtml?: string;
    widgetInitialState?: unknown;
    widgetHeight?: number;
};

export type AssistantResolvedDecisionCard = {
    cardId: string;
    cardType: AssistantDecisionCardType;
    title: string;
    action: "submit" | "cancel";
    summary: string;
    resolvedAt?: string;
};

export type DecisionCardSubmissionPayload = {
    action: "submit" | "cancel";
    answers?: Record<string, { selectedIds: string[]; customText?: string }>;
    source?: "upload" | "asset" | "canvas" | "ai_fallback";
    nodeIds?: string[];
    assetIds?: string[];
    selectedIds?: string[];
    itemNotes?: Record<string, string>;
    verdict?: "pick" | "rework";
    pickedId?: string;
    issueTags?: string[];
    optionId?: string;
    widgetData?: unknown;
    widgetSummary?: string;
    widgetError?: string;
    note?: string;
};

export async function submitAssistantDecisionCard(
    cardId: string,
    input: DecisionCardSubmissionPayload & {
        canvasId: string;
        sessionId?: string | null;
        durableTaskId?: number;
    },
): Promise<{ ok: boolean; cardId: string; action: "submit" | "cancel" }> {
    return http.post(
        `/assistant/decision-cards/${encodeURIComponent(cardId)}/submit`,
        input,
        await assistantMutationConfig(),
    );
}
