import { buildCanvasDocumentPatch } from "@/lib/canvas/canvas-document-patch";
import { sameCanvasDocument } from "@/lib/canvas/canvas-content";
import { settleInFlightGenerationOverlay } from "@/lib/canvas/canvas-document-rebase";
import { getActiveUserScope } from "@/lib/user-scope";
import {
    AgentChatNotAdmittedError,
    type AssistantPendingCanvasSync,
    type SubmittedAssistantTurn,
} from "@/services/api/agent-assistant-types";
import {
    abandonCanvasInFlight,
    loadCanvasOperationJournal,
    newCanvasCommitOperationId,
    updateCanvasOperationJournal,
} from "@/services/canvas-operation-journal";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import {
    applyInlineAcceptedCanvasSave,
    awaitInFlightCanvasBackendSave,
    cancelScheduledCanvasBackendSync,
    flushPendingCanvasOverlapWrite,
    getCanvasConfirmedMutationSeq,
    getUnconfirmedCanvasDiagnostic,
    hasConfirmedCanvasMutationSeq,
    openLocalCanvasProject,
    recordConfirmedCanvasMutationSeq,
    runWithCanvasBackendSaveLock,
    syncLocalCanvasProjectToBackend,
} from "@/services/local-workspace-repository";
import { getCanvasLocalMutationSeq } from "@/stores/canvas/canvas-local-mutation-seq";
import { flushCanvasStorePersistence, type CanvasProject } from "@/stores/canvas/use-canvas-store";

const MAX_ASSISTANT_SAVE_DRAIN_PASSES = 3;
const MAX_INLINE_PATCH_BYTES = 1_000_000;

export type PreparedInlineCanvasSync = {
    canvasId: string;
    scope: string;
    targetSeq: number;
    operationId: string;
    expectedRevision: number;
    ackedForceEpoch?: number;
    submittedDoc: CanvasProject;
    payload: AssistantPendingCanvasSync;
};

/**
 * Prepare an inline canvas sync payload to piggyback onto `POST /assistant/turns`
 * instead of blocking message send behind a separate async save gate.
 *
 * Returns `undefined` when the server already has the latest local edits (O(1) seq check
 * once verified in the current runtime session), or when initial create, pending projection,
 * full-document fallback, or oversized patch had to be flushed through the normal path.
 */
export async function prepareInlineCanvasSyncForAssistant(canvasId: string): Promise<PreparedInlineCanvasSync | undefined> {
    const scope = getActiveUserScope();
    cancelScheduledCanvasBackendSync(canvasId, scope);
    await awaitInFlightCanvasBackendSave(canvasId, scope);

    const live = openLocalCanvasProject(canvasId);
    if (!live || live.summaryOnly) return undefined;

    await flushPendingCanvasOverlapWrite(canvasId, scope);
    const journal = await loadCanvasOperationJournal(canvasId, scope);
    const localSeq = getCanvasLocalMutationSeq(canvasId, scope);
    const confirmedSeq = getCanvasConfirmedMutationSeq(canvasId, scope);

    // Only trust seq equality once this runtime session has verified parity against server.
    if (
        journal.confirmedSnapshot &&
        !journal.inFlight &&
        !journal.pendingProjection &&
        hasConfirmedCanvasMutationSeq(canvasId, scope) &&
        localSeq <= confirmedSeq
    ) {
        return undefined;
    }

    // Initial create (never saved to SQLite yet), in-flight retry, or incomplete projection:
    // flush once via standard repository path so server has a valid revision baseline.
    if (!journal.confirmedSnapshot || journal.inFlight || journal.pendingProjection) {
        await flushCanvasStorePersistence();
        await syncLocalCanvasProjectToBackend(canvasId);
        return undefined;
    }

    const settled = settleInFlightGenerationOverlay({
        base: journal.confirmedSnapshot,
        local: live,
        remote: journal.confirmedSnapshot,
    });
    if (sameCanvasDocument(journal.confirmedSnapshot, settled)) {
        recordConfirmedCanvasMutationSeq(canvasId, localSeq, scope);
        return undefined;
    }

    const expectedRevision = journal.confirmedRevision || settled.revision || 0;
    const operationId = newCanvasCommitOperationId();
    const forceEpoch = journal.pendingForceHistorySnapshotEpoch ?? 0;
    const patch = buildCanvasDocumentPatch(journal.confirmedSnapshot, settled, {
        forceHistorySnapshot: forceEpoch > 0,
    });

    // Full-document fallback or oversized patches exceed the 8 MiB turn body budget;
    // flush them through the 68 MiB ops commit endpoint before sending the turn.
    if (!patch || JSON.stringify(patch).length > MAX_INLINE_PATCH_BYTES) {
        await flushCanvasStorePersistence();
        await syncLocalCanvasProjectToBackend(canvasId);
        return undefined;
    }

    return {
        canvasId,
        scope,
        targetSeq: localSeq,
        operationId,
        expectedRevision,
        ...(forceEpoch > 0 ? { ackedForceEpoch: forceEpoch } : {}),
        submittedDoc: structuredClone(settled),
        payload: {
            operationId,
            expectedRevision,
            patch: structuredClone(patch) as unknown as Record<string, unknown>,
        },
    };
}

/**
 * Execute an inline-sync assistant turn serialized on the canvas backend save lock
 * and journaled as `inFlight` so concurrent autosaves cannot race with it and
 * ambiguous network failures preserve idempotent replay.
 */
export async function runWithInlineCanvasSync(
    prepared: PreparedInlineCanvasSync,
    submit: (payload: AssistantPendingCanvasSync) => Promise<SubmittedAssistantTurn>,
): Promise<SubmittedAssistantTurn> {
    return runWithCanvasBackendSaveLock(prepared.canvasId, prepared.scope, async () => {
        await updateCanvasOperationJournal(prepared.canvasId, prepared.scope, (current) => ({
            ...current,
            inFlight: {
                operationId: prepared.operationId,
                expectedRevision: prepared.expectedRevision,
                payload: {
                    canvasId: prepared.canvasId,
                    expectedRevision: prepared.expectedRevision,
                    document: structuredClone(prepared.submittedDoc),
                    ...(prepared.payload.patch ? { patch: structuredClone(prepared.payload.patch) as unknown as NonNullable<import("@/services/canvas-operation-journal").CanvasCommitPayload["patch"]> } : {}),
                    ...(prepared.ackedForceEpoch ? { forceHistorySnapshotEpoch: prepared.ackedForceEpoch } : {}),
                },
            },
        }));
        try {
            const submitted = await submit(prepared.payload);
            const serverDoc = submitted.canvasServerAdvanced && submitted.canvasDocument
                ? (submitted.canvasDocument as unknown as CanvasProject)
                : undefined;
            await applyInlineAcceptedCanvasSave(
                prepared.canvasId,
                prepared.submittedDoc,
                {
                    ...(submitted.canvasRevision != null ? { revision: submitted.canvasRevision } : {}),
                    ...(serverDoc ? { serverDocument: serverDoc } : {}),
                },
                {
                    ackOperationId: prepared.operationId,
                    ackedForceHistorySnapshotEpoch: prepared.ackedForceEpoch,
                    ackedMutationSeq: prepared.targetSeq,
                    scope: prepared.scope,
                },
            );
            return submitted;
        } catch (error) {
            if (error instanceof AgentChatNotAdmittedError) {
                await abandonCanvasInFlight(prepared.canvasId, prepared.scope);
            }
            throw error;
        }
    });
}

export async function saveCanvasForAssistant(canvasId: string) {
    await flushCanvasStorePersistence();
    await syncLocalCanvasProjectToBackend(canvasId);
    let diagnostic = getUnconfirmedCanvasDiagnostic(canvasId);
    for (let pass = 0; pass < MAX_ASSISTANT_SAVE_DRAIN_PASSES; pass += 1) {
        if (!diagnostic) return;
        if (
            diagnostic.reason !== "pending" &&
            diagnostic.reason !== "confirmed-diff" &&
            diagnostic.reason !== "durable-diff"
        ) {
            break;
        }
        await flushCanvasStorePersistence();
        await syncLocalCanvasProjectToBackend(canvasId);
        diagnostic = getUnconfirmedCanvasDiagnostic(canvasId);
    }
    if (diagnostic) {
        recordDiagnosticEvent({
            level: "warning",
            category: "action",
            code: "assistant_canvas_save_blocked",
            reason: diagnostic.reason,
            canvasId,
            message: "发送助手消息前画布仍有未确认修改",
        });
        throw new Error("画布还有未保存的修改，请保存成功后再发送消息。");
    }
}
