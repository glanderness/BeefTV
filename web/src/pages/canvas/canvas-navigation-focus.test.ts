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

test("parseCanvasNavigationState extracts valid flags, focusNodeIds, and launchpadSubmission", () => {
    const parsed = parseCanvasNavigationState({
        openAssistant: true,
        fromLaunchpad: true,
        focusNodeIds: ["n1", "", "n2"],
        launchpadSubmission: { text: "hello", autoSend: true },
    });
    assert.equal(parsed.openAssistant, true);
    assert.equal(parsed.fromLaunchpad, true);
    assert.deepEqual(parsed.focusNodeIds, ["n1", "n2"]);
    assert.equal(parsed.launchpadSubmission?.text, "hello");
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
