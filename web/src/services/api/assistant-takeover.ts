import { http } from "./request";
import { assistantMutationConfig } from "./agent-assistant-session";

export type AssistantTakeoverTrigger = "manual" | "auto_edit";

export type AssistantPendingTakeover = {
    takeoverId: string;
    canvasId: string;
    sessionId: string;
    turnId: string;
    trigger: AssistantTakeoverTrigger;
    triggerNodeId?: string;
    triggerNodeTitle?: string;
    requestedAt: string;
    revisionBefore: number;
    parked: boolean;
    toolCallId?: string;
    toolName?: string;
    durableTaskId?: number;
};

export type AssistantTakeoverDiff = {
    changed: boolean;
    revisionBefore: number;
    revisionAfter: number;
    addedNodes?: string[];
    removedNodes?: string[];
    updatedNodes?: string[];
    addedEdges?: number;
    removedEdges?: number;
    summary: string;
};

export type AssistantTakeoverHandback = {
    takeoverId: string;
    action: "resume" | "cancel";
    canvasChanged: boolean;
    revisionBefore: number;
    revisionAfter: number;
    diffSummary: string;
    userNote: string;
    at: string;
};

export async function requestAssistantTakeover(input: {
    canvasId: string;
    sessionId?: string | null;
    trigger?: AssistantTakeoverTrigger;
    triggerNodeId?: string;
    triggerNodeTitle?: string;
}): Promise<{ ok: boolean; alreadyActive?: boolean; takeover: AssistantPendingTakeover }> {
    return http.post("/assistant/takeover", {
        canvasId: input.canvasId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        trigger: input.trigger ?? "manual",
        ...(input.triggerNodeId ? { triggerNodeId: input.triggerNodeId } : {}),
        ...(input.triggerNodeTitle ? { triggerNodeTitle: input.triggerNodeTitle } : {}),
    }, await assistantMutationConfig());
}

export async function handbackAssistantTakeover(input: {
    canvasId: string;
    sessionId?: string | null;
    takeoverId: string;
    action?: "resume" | "cancel";
    userNote?: string;
    revisionBefore?: number;
}): Promise<{ ok: boolean; mode?: string; handback: AssistantTakeoverHandback; diff?: AssistantTakeoverDiff }> {
    return http.post("/assistant/handback", {
        canvasId: input.canvasId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        takeoverId: input.takeoverId,
        action: input.action ?? "resume",
        ...(input.userNote?.trim() ? { userNote: input.userNote.trim() } : {}),
        ...(typeof input.revisionBefore === "number" ? { revisionBefore: input.revisionBefore } : {}),
    }, await assistantMutationConfig());
}
