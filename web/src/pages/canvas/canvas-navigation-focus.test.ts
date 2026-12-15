import assert from "node:assert/strict";
import test from "node:test";
import { parseCanvasNavigationState, shouldAutoFitCanvasOnOpen } from "./canvas-navigation-focus";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function makeNode(id: string, x: number, y: number, width = 320, height = 220): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Text,
        position: { x, y },
        width,
        height,
        title: id,
    };
}

test("parseCanvasNavigationState extracts valid flags, focusNodeIds, launchpadSubmission, and handoffSourceRect", () => {
    const parsed = parseCanvasNavigationState({
        openAssistant: true,
        fromLaunchpad: true,
        autoFollow: true,
        focusNodeIds: ["n1", "", "n2"],
        launchpadSubmission: { text: "hello", autoSend: true },
        handoffSourceRect: { left: 340, top: 210, width: 760, height: 148, borderRadius: 20 },
    });
    assert.equal(parsed.openAssistant, true);
    assert.equal(parsed.fromLaunchpad, true);
    assert.equal(parsed.autoFollow, true);
    assert.deepEqual(parsed.focusNodeIds, ["n1", "n2"]);
    assert.equal(parsed.launchpadSubmission?.text, "hello");
    assert.deepEqual(parsed.handoffSourceRect, { left: 340, top: 210, width: 760, height: 148, borderRadius: 20 });
    assert.equal(parseCanvasNavigationState({ handoffSourceRect: { left: 0, top: 0, width: 0, height: 100 } }).handoffSourceRect, undefined);
    assert.deepEqual(parseCanvasNavigationState(null), {});
});

test("shouldAutoFitCanvasOnOpen fits overflowing default-viewport canvases and preserves user-panned viewports", () => {
    const wideNodes = [makeNode("n1", 0, 0), makeNode("n2", 900, 300)];
    assert.equal(
        shouldAutoFitCanvasOnOpen({
            savedViewport: { x: 0, y: 0, k: 1 },
            nodes: wideNodes,
            viewportSize: { width: 920, height: 720 },
        }),
        true,
    );
    assert.equal(
        shouldAutoFitCanvasOnOpen({
            savedViewport: { x: -180, y: 40, k: 0.72 },
            nodes: wideNodes,
            viewportSize: { width: 920, height: 720 },
        }),
        false,
    );
    assert.equal(
        shouldAutoFitCanvasOnOpen({
            savedViewport: { x: -180, y: 40, k: 0.72 },
            nodes: wideNodes,
            viewportSize: { width: 920, height: 720 },
            fromLaunchpad: true,
        }),
        true,
    );
});
