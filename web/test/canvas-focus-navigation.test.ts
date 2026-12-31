import { describe, expect, test } from "bun:test";
import {
    computeFocusedNodeViewport,
    formatCanvasReturnAnchorLabel,
    MAX_CANVAS_RETURN_STACK,
    popCanvasReturnAnchor,
    pruneRemovedNodesFromReturnStack,
    pushCanvasReturnAnchor,
    type CanvasReturnAnchor,
} from "../src/lib/canvas/canvas-focus-navigation";
import { createCanvasPageUiStore } from "../src/stores/canvas/use-canvas-page-ui-store";

function makeAnchor(overrides: Partial<CanvasReturnAnchor> = {}): CanvasReturnAnchor {
    return {
        viewport: { x: -120, y: 240, k: 0.9 },
        nodeId: "node-shot-1",
        nodeTitle: "镜头1",
        dialogNodeId: "node-shot-1",
        toolbarNodeId: null,
        targetNodeId: "node-img-1",
        ...overrides,
    };
}

describe("canvas focus navigation", () => {
    test("computeFocusedNodeViewport centers normally without prompt panel and shifts upward with headroom when prompt panel opens", () => {
        const node = { position: { x: 100, y: 200 }, width: 280, height: 180 };
        const desktop = { width: 1440, height: 900 };

        const centered = computeFocusedNodeViewport(node, desktop, 0.72, { openPromptPanel: false });
        const centeredNodeCenterY = centered.y + (node.position.y + node.height / 2) * centered.k;
        expect(centeredNodeCenterY).toBeCloseTo(desktop.height / 2, 2);

        const withPrompt = computeFocusedNodeViewport(node, desktop, 0.72, { openPromptPanel: true });
        const withPromptNodeCenterY = withPrompt.y + (node.position.y + node.height / 2) * withPrompt.k;
        const withPromptNodeTop = withPrompt.y + node.position.y * withPrompt.k;
        expect(withPromptNodeCenterY).toBeLessThan(centeredNodeCenterY - 80);
        expect(withPromptNodeTop).toBeGreaterThanOrEqual(120);

        const compact = { width: 800, height: 720 };
        const compactPrompt = computeFocusedNodeViewport(node, compact, 1, { openPromptPanel: true });
        const compactCenterY = compactPrompt.y + (node.position.y + node.height / 2) * compactPrompt.k;
        expect(compactCenterY).toBeLessThan(compact.height / 2 - 80);

        const tallNode = { position: { x: 0, y: 0 }, width: 320, height: 640 };
        const tallPrompt = computeFocusedNodeViewport(tallNode, { width: 1440, height: 820 }, 1, { openPromptPanel: true });
        const tallTop = tallPrompt.y + tallNode.position.y * tallPrompt.k;
        expect(tallTop).toBeGreaterThanOrEqual(90);
        expect(tallTop).toBeCloseTo((820 - 640) / 2, 2);

        const shortDesktop = { width: 1280, height: 720 };
        const shortPrompt = computeFocusedNodeViewport(node, shortDesktop, 1, { openPromptPanel: true });
        const shortTop = shortPrompt.y + node.position.y * shortPrompt.k;
        expect(shortTop).toBeGreaterThanOrEqual(156);
    });

    test("return anchor stack ignores self-jumps, deduplicates top, caps depth, normalizes blank titles, and pops multi-hop LIFO", () => {
        const selfStack = pushCanvasReturnAnchor([], makeAnchor({ nodeId: "a", targetNodeId: "a" }));
        expect(selfStack).toHaveLength(0);

        let stack = pushCanvasReturnAnchor([], makeAnchor({ nodeId: "shot-1", nodeTitle: "   ", targetNodeId: "img-1", viewport: { x: 10, y: 20, k: 1 } }));
        expect(stack[0]!.nodeTitle).toBeNull();
        expect(formatCanvasReturnAnchorLabel(stack[0]!)).toBe("返回上一位置");
        stack = pushCanvasReturnAnchor(stack, makeAnchor({ nodeId: "shot-1", nodeTitle: "镜头1", targetNodeId: "img-1", viewport: { x: 30, y: 40, k: 1 } }));
        expect(stack).toHaveLength(1);
        expect(stack[0]!.viewport.x).toBe(30);

        stack = pushCanvasReturnAnchor(stack, makeAnchor({ nodeId: "img-1", nodeTitle: "雨夜街角", targetNodeId: "txt-1", viewport: { x: 50, y: 60, k: 1 } }));
        expect(stack).toHaveLength(2);
        const hop1 = popCanvasReturnAnchor(stack);
        expect(hop1.anchor?.nodeId).toBe("img-1");
        const hop2 = popCanvasReturnAnchor(hop1.nextStack);
        expect(hop2.anchor?.nodeId).toBe("shot-1");
        expect(hop2.nextStack).toHaveLength(0);

        let capped = stack;
        for (let i = 0; i < MAX_CANVAS_RETURN_STACK + 3; i += 1) {
            capped = pushCanvasReturnAnchor(capped, makeAnchor({ nodeId: `origin-${i}`, nodeTitle: `节点${i}`, targetNodeId: `target-${i}` }));
        }
        expect(capped).toHaveLength(MAX_CANVAS_RETURN_STACK);
        expect(popCanvasReturnAnchor(capped).anchor?.nodeId).toBe(`origin-${MAX_CANVAS_RETURN_STACK + 2}`);
    });

    test("pruneRemovedNodesFromReturnStack clears deleted IDs independently while keeping saved viewport", () => {
        const initial = [makeAnchor({ nodeId: "shot-1", nodeTitle: "镜头1", dialogNodeId: "dlg-1", toolbarNodeId: "img-1" })];
        expect(formatCanvasReturnAnchorLabel(initial[0]!)).toBe("返回「镜头1」");

        const unchanged = pruneRemovedNodesFromReturnStack(initial, new Set(["unrelated"]));
        expect(unchanged).toBe(initial);

        const prunedToolbarOnly = pruneRemovedNodesFromReturnStack(initial, new Set(["img-1"]));
        expect(prunedToolbarOnly[0]!.nodeId).toBe("shot-1");
        expect(prunedToolbarOnly[0]!.dialogNodeId).toBe("dlg-1");
        expect(prunedToolbarOnly[0]!.toolbarNodeId).toBeNull();

        const prunedDialogOnly = pruneRemovedNodesFromReturnStack(prunedToolbarOnly, new Set(["dlg-1"]));
        expect(prunedDialogOnly[0]!.nodeId).toBe("shot-1");
        expect(prunedDialogOnly[0]!.dialogNodeId).toBeNull();

        const prunedOrigin = pruneRemovedNodesFromReturnStack(prunedDialogOnly, new Set(["shot-1"]));
        expect(prunedOrigin[0]!.nodeId).toBeNull();
        expect(prunedOrigin[0]!.nodeTitle).toBeNull();
        expect(prunedOrigin[0]!.viewport).toEqual(initial[0]!.viewport);
        expect(formatCanvasReturnAnchorLabel(prunedOrigin[0]!)).toBe("返回上一位置");
    });

    test("createCanvasPageUiStore manages jumpReturnStack across push, node removal, pop, clear, and project reset", () => {
        const store = createCanvasPageUiStore();
        store.getState().pushJumpReturnAnchor(makeAnchor());
        expect(store.getState().jumpReturnStack).toHaveLength(1);

        store.getState().clearRemovedNodes(new Set(["node-shot-1"]));
        expect(store.getState().jumpReturnStack[0]!.nodeId).toBeNull();
        expect(store.getState().jumpReturnStack[0]!.nodeTitle).toBeNull();

        const popped = store.getState().popJumpReturnAnchor();
        expect(popped?.viewport).toEqual({ x: -120, y: 240, k: 0.9 });
        expect(store.getState().jumpReturnStack).toHaveLength(0);

        store.getState().pushJumpReturnAnchor(makeAnchor());
        store.getState().clearJumpReturnStack();
        expect(store.getState().jumpReturnStack).toHaveLength(0);

        store.getState().pushJumpReturnAnchor(makeAnchor());
        store.getState().resetForProject();
        expect(store.getState().jumpReturnStack).toHaveLength(0);
    });
});
