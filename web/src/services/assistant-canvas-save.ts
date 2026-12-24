import { flushCanvasStorePersistence } from "@/stores/canvas/use-canvas-store";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import {
    getUnconfirmedCanvasDiagnostic,
    syncLocalCanvasProjectToBackend,
} from "@/services/local-workspace-repository";

const MAX_ASSISTANT_SAVE_DRAIN_PASSES = 3;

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
