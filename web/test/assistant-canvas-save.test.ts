import { beforeEach, expect, mock, test } from "bun:test";
import type { CanvasUnconfirmedReason } from "@/lib/canvas/canvas-unconfirmed-edits";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

let release: () => void;
let diagnosticReason: CanvasUnconfirmedReason | undefined;
let syncCalls = 0;
let onSync: (() => void) | null = null;
let localSeq = 0;
let confirmedSeq = 0;
let liveDoc: CanvasProject | undefined;
let journalState: {
    confirmedSnapshot?: CanvasProject;
    confirmedRevision: number;
    inFlight?: unknown;
    pendingProjection?: unknown;
    pendingForceHistorySnapshotEpoch?: number;
};
const recordedConfirmedCommits: CanvasProject[] = [];
const recordedConfirmedSeqs: number[] = [];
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
    getCanvasLocalMutationSeq: () => localSeq,
}));
mock.module("@/services/diagnostics/client-diagnostics", () => ({
    recordDiagnosticEvent: (event: { code?: string; reason?: string; canvasId?: string }) => {
        recordedDiagnostics.push(event);
    },
}));
mock.module("@/services/canvas-operation-journal", () => ({
    loadCanvasOperationJournal: async () => journalState,
    peekCanvasOperationJournal: () => journalState,
    newCanvasCommitOperationId: () => "op-inline-test-1",
    recordConfirmedCanvasCommit: async (doc: CanvasProject) => {
        recordedConfirmedCommits.push(doc);
        journalState.confirmedSnapshot = doc;
        journalState.confirmedRevision = doc.revision ?? 0;
        return journalState;
    },
}));
mock.module("@/services/local-workspace-state", () => ({
    recordServerConfirmedCanvas: () => {},
}));
mock.module("@/services/local-workspace-repository", () => ({
    cancelScheduledCanvasBackendSync: () => {},
    awaitInFlightCanvasBackendSave: async () => {},
    openLocalCanvasProject: () => liveDoc,
    getCanvasConfirmedMutationSeq: () => confirmedSeq,
    recordConfirmedCanvasMutationSeq: (_id: string, seq: number) => {
        recordedConfirmedSeqs.push(seq);
        if (seq > confirmedSeq) confirmedSeq = seq;
    },
    syncLocalCanvasProjectToBackend: async () => {
        syncCalls += 1;
        onSync?.();
        await pending;
    },
    getUnconfirmedCanvasDiagnostic: () => (diagnosticReason ? { reason: diagnosticReason } : undefined),
}));

const {
    confirmInlineCanvasSync,
    prepareInlineCanvasSyncForAssistant,
    saveCanvasForAssistant,
} = await import("@/services/assistant-canvas-save");

beforeEach(() => {
    diagnosticReason = undefined;
    syncCalls = 0;
    onSync = null;
    localSeq = 0;
    confirmedSeq = 0;
    liveDoc = makeDoc("canvas", "initial", 1);
    journalState = {
        confirmedSnapshot: makeDoc("canvas", "initial", 1),
        confirmedRevision: 1,
    };
    recordedConfirmedCommits.length = 0;
    recordedConfirmedSeqs.length = 0;
    recordedDiagnostics.length = 0;
    pending = new Promise<void>((resolve) => { release = resolve; });
});

test("prepareInlineCanvasSyncForAssistant returns undefined when seq is already confirmed", async () => {
    localSeq = 2;
    confirmedSeq = 2;
    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeUndefined();
    expect(syncCalls).toBe(0);
});

test("prepareInlineCanvasSyncForAssistant builds inline patch and confirms seq after turn admission", async () => {
    localSeq = 3;
    confirmedSeq = 2;
    liveDoc = makeDoc("canvas", "edited right before send", 1);

    const prepared = await prepareInlineCanvasSyncForAssistant("canvas");
    expect(prepared).toBeDefined();
    expect(prepared?.targetSeq).toBe(3);
    expect(prepared?.payload.operationId).toBe("op-inline-test-1");
    expect(prepared?.payload.expectedRevision).toBe(1);
    expect(prepared?.payload.patch).toBeDefined();
    expect(syncCalls).toBe(0);

    await confirmInlineCanvasSync(prepared, 2);
    expect(recordedConfirmedCommits).toHaveLength(1);
    expect(recordedConfirmedCommits[0]?.revision).toBe(2);
    expect(confirmedSeq).toBe(3);
});

test("prepareInlineCanvasSyncForAssistant advances seq without payload when diff is empty", async () => {
    localSeq = 4;
    confirmedSeq = 3;
    // liveDoc structurally equals confirmedSnapshot (no-op mutation)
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
