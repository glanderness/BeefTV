import { buildCanvasDocumentPatch } from "@/lib/canvas/canvas-document-patch";
import { sameCanvasDocument } from "@/lib/canvas/canvas-content";
import { settleInFlightGenerationOverlay } from "@/lib/canvas/canvas-document-rebase";
import { getActiveUserScope } from "@/lib/user-scope";
import type { AssistantPendingCanvasSync } from "@/services/api/agent-assistant-types";
import {
    loadCanvasOperationJournal,
    newCanvasCommitOperationId,
    peekCanvasOperationJournal,
    recordConfirmedCanvasCommit,
} from "@/services/canvas-operation-journal";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import {
    awaitInFlightCanvasBackendSave,
    cancelScheduledCanvasBackendSync,
    getCanvasConfirmedMutationSeq,
    getUnconfirmedCanvasDiagnostic,
    openLocalCanvasProject,
    recordConfirmedCanvasMutationSeq,
    syncLocalCanvasProjectToBackend,
} from "@/services/local-workspace-repository";
import { recordServerConfirmedCanvas } from "@/services/local-workspace-state";
import { flushCanvasStorePersistence, getCanvasLocalMutationSeq, type CanvasProject } from "@/stores/canvas/use-canvas-store";

const MAX_ASSISTANT_SAVE_DRAIN_PASSES = 3;

export type PreparedInlineCanvasSync = {
    canvasId: string;
    scope: string;
    targetSeq: number;
    submittedDoc: CanvasProject;
    payload: AssistantPendingCanvasSync;
};

/**
 * Prepare an inline canvas sync payload to piggyback onto `POST /assistant/turns`
 * instead of blocking message send behind a separate async save gate.
 *
 * Returns `undefined` when the server already has the latest local edits (O(1) seq check)
 * or when initial create / pending projection had to be flushed through the normal path.
 */
export async function prepareInlineCanvasSyncForAssistant(canvasId: string): Promise<PreparedInlineCanvasSync | undefined> {
    const scope = getActiveUserScope();
    cancelScheduledCanvasBackendSync(canvasId, scope);
    await awaitInFlightCanvasBackendSave(canvasId, scope);

    const live = openLocalCanvasProject(canvasId);
    if (!live || live.summaryOnly) return undefined;

    const journal = await loadCanvasOperationJournal(canvasId, scope);
    const localSeq = getCanvasLocalMutationSeq(canvasId, scope);
    const confirmedSeq = getCanvasConfirmedMutationSeq(canvasId, scope);

    // Already confirmed on server with no pending journal operations.
    if (
        journal.confirmedSnapshot &&
        !journal.inFlight &&
        !journal.pendingProjection &&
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
    const forceSnapshot = (journal.pendingForceHistorySnapshotEpoch ?? 0) > 0;
    const patch = buildCanvasDocumentPatch(journal.confirmedSnapshot, settled, {
        forceHistorySnapshot: forceSnapshot,
    });

    const payload: AssistantPendingCanvasSync = patch
        ? { operationId, expectedRevision, patch: structuredClone(patch) as unknown as Record<string, unknown> }
        : { operationId, expectedRevision, document: structuredClone(settled) as unknown as Record<string, unknown> };

    return {
        canvasId,
        scope,
        targetSeq: localSeq,
        submittedDoc: structuredClone(settled),
        payload,
    };
}

export async function confirmInlineCanvasSync(
    prepared: PreparedInlineCanvasSync | undefined,
    canvasRevision?: number,
): Promise<void> {
    if (!prepared) return;
    const revision = typeof canvasRevision === "number" && canvasRevision > 0
        ? canvasRevision
        : (peekCanvasOperationJournal(prepared.canvasId, prepared.scope)?.confirmedRevision ?? 0);
    const confirmed = revision > 0
        ? { ...prepared.submittedDoc, revision }
        : prepared.submittedDoc;
    const journal = await recordConfirmedCanvasCommit(confirmed, prepared.scope);
    recordServerConfirmedCanvas(journal.confirmedSnapshot ?? confirmed, prepared.scope);
    recordConfirmedCanvasMutationSeq(prepared.canvasId, prepared.targetSeq, prepared.scope);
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
