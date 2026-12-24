import { beforeEach, expect, mock, test } from "bun:test";
import type { CanvasUnconfirmedReason } from "@/lib/canvas/canvas-unconfirmed-edits";

let release: () => void;
let diagnosticReason: CanvasUnconfirmedReason | undefined;
let syncCalls = 0;
let onSync: (() => void) | null = null;
const recordedDiagnostics: Array<{ code?: string; reason?: string; canvasId?: string }> = [];
let pending: Promise<void>;
mock.module("@/stores/canvas/use-canvas-store", () => ({ flushCanvasStorePersistence: async () => {} }));
mock.module("@/services/diagnostics/client-diagnostics", () => ({
    recordDiagnosticEvent: (event: { code?: string; reason?: string; canvasId?: string }) => {
        recordedDiagnostics.push(event);
    },
}));
mock.module("@/services/local-workspace-repository", () => ({
    syncLocalCanvasProjectToBackend: async () => {
        syncCalls += 1;
        onSync?.();
        await pending;
    },
    getUnconfirmedCanvasDiagnostic: () => (diagnosticReason ? { reason: diagnosticReason } : undefined),
}));
const { saveCanvasForAssistant } = await import("@/services/assistant-canvas-save");
beforeEach(() => {
    diagnosticReason = undefined;
    syncCalls = 0;
    onSync = null;
    recordedDiagnostics.length = 0;
    pending = new Promise<void>(resolve => { release = resolve; });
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
