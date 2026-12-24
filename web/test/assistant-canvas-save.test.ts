import { beforeEach, expect, mock, test } from "bun:test";
import type { CanvasUnconfirmedReason } from "@/lib/canvas/canvas-unconfirmed-edits";
import { bumpCanvasLocalMutationSeq, resetCanvasMutationSeqs } from "@/stores/canvas/canvas-local-mutation-seq";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { AgentChatNotAdmittedError, type SubmittedAssistantTurn } from "@/services/api/agent-assistant-types";

let release: () => void;
let diagnosticReason: CanvasUnconfirmedReason | undefined;
let syncCalls = 0;
let onSync: (() => void) | null = null;
let confirmedSeq = 0;
let seqVerified = false;
let liveDoc: CanvasProject | undefined;

function setLocalSeq(n: number) {
    resetCanvasMutationSeqs();
    for (let i = 0; i < n; i += 1) bumpCanvasLocalMutationSeq("canvas", "local");
}
let journalState: {
    confirmedSnapshot?: CanvasProject;
    confirmedRevision: number;
    inFlight?: unknown;
    pendingProjection?: unknown;
    pendingForceHistorySnapshotEpoch?: number;
};
const acceptedInlineSaves: Array<{ id: string; revision?: number; serverDoc?: CanvasProject; ackOp?: string; ackSeq?: number; ackForce?: number }> = [];
let abandonedInFlight = 0;
const recordedDiagnostics: Array<{ code?: string; reason?: string; canvasId?: string }> = [];
let pending: Promise<void>;

function makeDoc(id: string, prompt: string, revision = 1): CanvasProject {
    return {
        id,
        title: "Assistant Save Test",
        revision,
        nodes: [
            {
                id: "n1",
                type: "text",
                title: "Shot 1",
                position: { x: 0, y: 0 },
                metadata: { prompt },
            } as CanvasProject["nodes"][number],
        ],
        connections: [],
    } as CanvasProject;
}

mock.module("@/lib/user-scope", () => ({
    getActiveUserScope: () => "local",
}));
mock.module("@/stores/canvas/use-canvas-store", () => ({
    flushCanvasStorePersistence: async () => {},
}));
mock.module("@/services/diagnostics/client-diagnostics", () => ({
    recordDiagnosticEvent: (event: { code?: string; reason?: string; canvasId?: string }) => {
        recordedDiagnostics.push(event);
    },
}));
mock.module("@/services/canvas-operation-journal", () => ({
    loadCanvasOperationJournal: async () => journalState,
    updateCanvasOperationJournal: async (_id: string, _scope: string, updater: (cur: typeof journalState) => typeof journalState) => {
        journalState = updater(journalState);
        return journalState;
    },
    abandonCanvasInFlight: async () => {
        abandonedInFlight += 1;
        journalState.inFlight = undefined;
    },
    newCanvasCommitOperationId: () => "op-inline-test-1",
}));
mock.module("@/services/local-workspace-repository", () => ({
    cancelScheduledCanvasBackendSync: () => {},
    awaitInFlightCanvasBackendSave: async () => {},
    flushPendingCanvasOverlapWrite: async () => {},
    openLocalCanvasProject: () => liveDoc,
    hasConfirmedCanvasMutationSeq: () => seqVerified,
    getCanvasConfirmedMutationSeq: () => confirmedSeq,
    recordConfirmedCanvasMutationSeq: (_id: string, seq: number) => {
        seqVerified = true;
        if (seq > confirmedSeq) confirmedSeq = seq;
    },
    runWithCanvasBackendSaveLock: async <T,>(_id: string, _scope: string, fn: () => Promise<T>) => fn(),
    applyInlineAcceptedCanvasSave: async (
        id: string,
        _submitted: CanvasProject,
        saved: { revision?: number; serverDocument?: CanvasProject },
        options: { ackOperationId?: string; ackedMutationSeq?: number; ackedForceHistorySnapshotEpoch?: number },
    ) => {
        acceptedInlineSaves.push({
            id,
            revision: saved.revision,
            serverDoc: saved.serverDocument,
            ackOp: options.ackOperationId,
            ackSeq: options.ackedMutationSeq,
            ackForce: options.ackedForceHistorySnapshotEpoch,
        });
        if (typeof options.ackedMutationSeq === "number") {
            seqVerified = true;
            if (options.ackedMutationSeq > confirmedSeq) confirmedSeq = options.ackedMutationSeq;
        }
        journalState.inFlight = undefined;
    },
    syncLocalCanvasProjectToBackend: async () => {
        syncCalls += 1;
        onSync?.();
        await pending;
    },
    getUnconfirmedCanvasDiagnostic: () => (diagnosticReason ? { reason: diagnosticReason } : undefined),
}));

const {
    prepareInlineCanvasSyncForAssistant,
    runWithInlineCanvasSync,
    saveCanvasForAssistant,
} = await import("@/services/assistant-canvas-save");

beforeEach(() => {
    diagnosticReason = undefined;
    syncCalls = 0;
    onSync = null;
    resetCanvasMutationSeqs();
    confirmedSeq = 0;
    seqVerified = false;
    abandonedInFlight = 0;
    liveDoc = makeDoc("canvas", "initial", 1);
    journalState = {
        confirmedSnapshot: makeDoc("canvas", "initial", 1),
        confirmedRevision: 1,
    };
    acceptedInlineSaves.length = 0;
    recordedDiagnostics.length = 0;
    pending = new Promise<void>((resolve) => { release = resolve; });
});

test("prepareInlineCanvasSyncForAssistant returns undefined when verified seq is already confirmed", async () => {
    setLocalSeq(2);
    confirmedSeq = 2;
    seqVerified = true;
    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeUndefined();
    expect(syncCalls).toBe(0);
});

test("cold reload with unverified seq=0 still detects unsaved local edits", async () => {
    setLocalSeq(0);
    confirmedSeq = 0;
    seqVerified = false;
    liveDoc = makeDoc("canvas", "unsaved local edit from IndexedDB", 1);
    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeDefined();
    expect(prepared?.payload.patch).toBeDefined();
});

test("prepareInlineCanvasSyncForAssistant builds inline patch and runWithInlineCanvasSync journals + commits server merge", async () => {
    setLocalSeq(3);
    confirmedSeq = 2;
    seqVerified = true;
    journalState.pendingForceHistorySnapshotEpoch = 7;
    liveDoc = makeDoc("canvas", "edited right before send", 1);

    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeDefined();
    expect(prepared?.targetSeq).toBe(3);
    expect(prepared?.ackedForceEpoch).toBe(7);

    const serverMerged = makeDoc("canvas", "merged", 2);
    const submitted = await runWithInlineCanvasSync(prepared!, async () => {
        expect(journalState.inFlight).toBeDefined();
        return {
            admitted: true,
            sessionId: "s1",
            turnId: "t1",
            requestId: "r1",
            canvasRevision: 2,
            canvasServerAdvanced: true,
            canvasDocument: serverMerged as unknown as Record<string, unknown>,
            status: "running",
        } satisfies SubmittedAssistantTurn;
    });
    expect(submitted.canvasRevision).toBe(2);
    expect(acceptedInlineSaves).toHaveLength(1);
    expect(acceptedInlineSaves[0]?.ackOp).toBe("op-inline-test-1");
    expect(acceptedInlineSaves[0]?.ackSeq).toBe(3);
    expect(acceptedInlineSaves[0]?.ackForce).toBe(7);
    expect(acceptedInlineSaves[0]?.serverDoc).toEqual(serverMerged);
    expect(journalState.inFlight).toBeUndefined();
});

test("runWithInlineCanvasSync abandons inFlight on explicit pre-commit rejection", async () => {
    setLocalSeq(2);
    confirmedSeq = 1;
    seqVerified = true;
    liveDoc = makeDoc("canvas", "edited", 1);
    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    await expect(
        runWithInlineCanvasSync(prepared!, async () => {
            throw new AgentChatNotAdmittedError("stale", "stale_revision");
        }),
    ).rejects.toThrow("stale");
    expect(abandonedInFlight).toBe(1);
    expect(journalState.inFlight).toBeUndefined();
});

test("oversized patch falls back to standard sync endpoint instead of 8 MiB turn body", async () => {
    setLocalSeq(2);
    confirmedSeq = 1;
    seqVerified = true;
    liveDoc = makeDoc("canvas", "x".repeat(1_100_000), 1);
    release();
    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeUndefined();
    expect(syncCalls).toBe(1);
});

test("prepareInlineCanvasSyncForAssistant advances seq without payload when diff is empty", async () => {
    setLocalSeq(4);
    confirmedSeq = 3;
    seqVerified = true;
    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeUndefined();
    expect(confirmedSeq).toBe(4);
});

test("prepareInlineCanvasSyncForAssistant flushes via standard path when baseline is missing", async () => {
    journalState = { confirmedSnapshot: undefined, confirmedRevision: 0 };
    release();
    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeUndefined();
    expect(syncCalls).toBe(1);
});

test("assistant admission waits for the backend save acknowledgement", async () => {
    let ready = false;
    const save = saveCanvasForAssistant("canvas").then(() => { ready = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(ready).toBe(false);
    release(); await save;
    expect(ready).toBe(true);
});

for (const drainable of ["pending", "confirmed-diff", "durable-diff"] as const) {
    test(`drains a ${drainable} follow-up sync without blocking`, async () => {
        diagnosticReason = drainable;
        onSync = () => {
            if (syncCalls === 2) diagnosticReason = undefined;
        };
        release();
        await saveCanvasForAssistant("canvas");
        expect(syncCalls).toBe(2);
        expect(recordedDiagnostics).toHaveLength(0);
    });
}

for (const nonDrainable of ["inFlight", "pendingProjection", "no-baseline"] as const) {
    test(`blocks immediately on non-drainable ${nonDrainable} and records diagnostic`, async () => {
        diagnosticReason = nonDrainable;
        release();
        await expect(saveCanvasForAssistant("canvas")).rejects.toThrow("画布还有未保存的修改");
        expect(syncCalls).toBe(1);
        expect(recordedDiagnostics).toHaveLength(1);
        expect(recordedDiagnostics[0]?.code).toBe("assistant_canvas_save_blocked");
        expect(recordedDiagnostics[0]?.reason).toBe(nonDrainable);
        expect(recordedDiagnostics[0]?.canvasId).toBe("canvas");
    });
}
