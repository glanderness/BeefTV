import { expect, test } from "bun:test";
import { resolveInitialCanvasViewport } from "@/pages/canvas/use-canvas-viewport-state";
import type { CanvasNodeData } from "@/types/canvas";

function makeNode(id: string, x: number, y: number, width = 420, height = 280): CanvasNodeData {
    return {
        id,
        type: "image",
        title: id,
        position: { x, y },
        width,
        height,
        data: {},
    } as CanvasNodeData;
}

test("default origin viewport centers a single node on first open", () => {
    const next = resolveInitialCanvasViewport(
        { x: 0, y: 0, k: 1 },
        [makeNode("hero", 120, 120, 420, 280)],
        { width: 1000, height: 700 },
    );
    expect(next).not.toBeNull();
    // Node center is (330, 260); viewport center should map to (500, 350).
    expect(next!.k).toBe(1);
    expect(Math.round(330 * next!.k + next!.x)).toBe(500);
    expect(Math.round(260 * next!.k + next!.y)).toBe(350);
});

test("off-screen saved viewport (<25% overlap) re-centers on nodes", () => {
    const next = resolveInitialCanvasViewport(
        { x: -2400, y: -1800, k: 1 },
        [makeNode("hero", 0, 0, 400, 300)],
        { width: 1200, height: 800 },
    );
    expect(next).not.toBeNull();
    expect(Math.round(200 * next!.k + next!.x)).toBe(600);
    expect(Math.round(150 * next!.k + next!.y)).toBe(400);
});

test("visible saved viewport stays untouched", () => {
    const next = resolveInitialCanvasViewport(
        { x: 300, y: 200, k: 1 },
        [makeNode("hero", 0, 0, 400, 300)],
        { width: 1200, height: 800 },
    );
    expect(next).toBeNull();
});

test("empty canvas at origin centers the coordinate origin", () => {
    const next = resolveInitialCanvasViewport(
        { x: 0, y: 0, k: 1 },
        [],
        { width: 1200, height: 800 },
    );
    expect(next).toEqual({ x: 600, y: 400, k: 1 });
});
