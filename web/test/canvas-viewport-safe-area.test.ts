import { expect, test } from "bun:test";

import { boundsVisibleViewport, connectedNodeVisibleViewport } from "@/pages/canvas/canvas-viewport-safe-area";
import { CANVAS_COMPACT_DOCK_CLEARANCE, CANVAS_MAIN_DOCK_CLEARANCE, getNodePanelPosition } from "@/lib/canvas/canvas-viewport";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function box(id: string, x: number, y: number, width = 720, height = 405): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Image,
        title: id,
        position: { x, y },
        width,
        height,
    };
}

test("returns null when the canvas has not been measured", () => {
    expect(connectedNodeVisibleViewport({
        node: box("target", 900, 40),
        nodes: [box("source", 0, 40)],
        connections: [],
        viewport: { x: 0, y: 0, k: 1 },
        canvasWidth: 0,
        canvasHeight: 720,
    })).toBeNull();
});

test("returns null when the newly connected node is already inside the safe area", () => {
    const source = box("source", 100, 120, 320, 200);
    const target = box("target", 500, 120, 320, 200);
    expect(connectedNodeVisibleViewport({
        node: target,
        sourceNodeId: "source",
        nodes: [source, target],
        connections: [{ id: "c1", fromNodeId: "source", toNodeId: "target" }],
        viewport: { x: 0, y: 0, k: 1 },
        canvasWidth: 1200,
        canvasHeight: 720,
    })).toBeNull();
});

test("never zooms in when zoomed out on a large storyboard canvas (k = 0.2)", () => {
    const source = box("source", 1000, 1000, 720, 405);
    const target = box("target", 5800, 1000, 720, 405);
    const next = connectedNodeVisibleViewport({
        node: target,
        sourceNodeId: "source",
        nodes: [source, target],
        connections: [{ id: "c1", fromNodeId: "source", toNodeId: "target" }],
        viewport: { x: 0, y: 0, k: 0.2 },
        canvasWidth: 1200,
        canvasHeight: 720,
    });
    expect(next).not.toBeNull();
    expect(next!.k).toBeLessThanOrEqual(0.2);
});

test("pans minimally into the safe area when the node overflows to the right/bottom", () => {
    const source = box("source", 100, 100, 300, 200);
    const target = box("target", 950, 480, 300, 200);
    const next = connectedNodeVisibleViewport({
        node: target,
        sourceNodeId: "source",
        nodes: [source, target],
        connections: [{ id: "c1", fromNodeId: "source", toNodeId: "target" }],
        viewport: { x: 0, y: 0, k: 1 },
        canvasWidth: 1200,
        canvasHeight: 720,
    });
    expect(next).toEqual({
        x: 1176 - 1250,
        y: 648 - 680,
        k: 1,
    });
});

test("pans the viewport and leaves node world positions unchanged", () => {
    const source = box("source", 0, 40);
    const target = box("target", 2000, 40);
    const next = connectedNodeVisibleViewport({
        node: target,
        sourceNodeId: "source",
        nodes: [source, target],
        connections: [{ id: "c1", fromNodeId: "source", toNodeId: "target" }],
        viewport: { x: 0, y: 0, k: 1 },
        canvasWidth: 1200,
        canvasHeight: 720,
    });
    expect(next).not.toBeNull();
    expect(target.position).toEqual({ x: 2000, y: 40 });
    expect(source.position).toEqual({ x: 0, y: 40 });
    expect(next?.k).toBeLessThan(1);
});

test("reserves extra bottom dock clearance on narrow canvas viewports where the bottom toolbar wraps", () => {
    const node = box("target", 200, 260, 400, 260);
    const panelHeight = 220;
    const viewportHeight = 760;
    const narrow = getNodePanelPosition(
        node,
        { x: 0, y: 0, k: 1 },
        { width: 786, height: viewportHeight },
        660,
        panelHeight,
        null,
        true,
        true,
    );
    const wide = getNodePanelPosition(
        node,
        { x: 0, y: 0, k: 1 },
        { width: 1200, height: viewportHeight },
        660,
        panelHeight,
        null,
        true,
        true,
    );
    expect(narrow.top).toBeLessThanOrEqual(viewportHeight - panelHeight - CANVAS_COMPACT_DOCK_CLEARANCE);
    expect(wide.top).toBeLessThanOrEqual(viewportHeight - panelHeight - CANVAS_MAIN_DOCK_CLEARANCE);
    expect(narrow.top).toBeLessThan(wide.top);
});

test("boundsVisibleViewport returns null when target bounds are already inside the safe area at 11% zoom", () => {
    expect(boundsVisibleViewport({
        bounds: { left: 100, top: 100, right: 700, bottom: 500 },
        current: { x: 200, y: 150, k: 0.11 },
        viewportSize: { width: 1440, height: 900 },
        padding: 64,
    })).toBeNull();
});

test("boundsVisibleViewport pans only and preserves k=0.11 when pasted target is off-screen", () => {
    const inView = boundsVisibleViewport({
        bounds: { left: 1800, top: -100, right: 2440, bottom: 260 },
        current: { x: 520, y: 380, k: 0.11 },
        viewportSize: { width: 1440, height: 900 },
        padding: 64,
    });
    expect(inView).toBeNull();
    const offScreen = boundsVisibleViewport({
        bounds: { left: 10500, top: -100, right: 11140, bottom: 260 },
        current: { x: 520, y: 380, k: 0.11 },
        viewportSize: { width: 1440, height: 900 },
        padding: 64,
    });
    expect(offScreen).not.toBeNull();
    expect(offScreen!.k).toBe(0.11);
    expect(offScreen!.x).toBeLessThan(520);
});

test("boundsVisibleViewport zooms out only when target group exceeds viewport width", () => {
    const next = boundsVisibleViewport({
        bounds: { left: 0, top: 0, right: 3000, bottom: 1000 },
        current: { x: 0, y: 0, k: 1 },
        viewportSize: { width: 1000, height: 800 },
        padding: 100,
    });
    expect(next).not.toBeNull();
    expect(next!.k).toBeLessThan(1);
    expect(next!.k).toBeCloseTo(800 / 3000, 4);
});

test("boundsVisibleViewport handles invalid sizes, negative coords, chrome clearance, and min-scale clamp", () => {
    expect(boundsVisibleViewport({
        bounds: { left: 0, top: 0, right: 100, bottom: 100 },
        current: { x: 0, y: 0, k: 1 },
        viewportSize: { width: Number.NaN, height: 800 },
    })).toBeNull();
    expect(boundsVisibleViewport({
        bounds: { left: -200, top: -100, right: 0, bottom: 0 },
        current: { x: 100, y: 50, k: 0.5 },
        viewportSize: { width: 1200, height: 800 },
        padding: 64,
        paddingTop: 112,
        paddingBottom: 96,
    })).not.toBeNull();
    const tinyJitter = boundsVisibleViewport({
        bounds: { left: 63.5, top: 100, right: 200, bottom: 200 },
        current: { x: 0, y: 0, k: 1 },
        viewportSize: { width: 1000, height: 800 },
        padding: 64,
    });
    expect(tinyJitter).toBeNull();
    const huge = boundsVisibleViewport({
        bounds: { left: 0, top: 0, right: 50_000, bottom: 40_000 },
        current: { x: 0, y: 0, k: 1 },
        viewportSize: { width: 1000, height: 800 },
        padding: 64,
    });
    expect(huge).not.toBeNull();
    expect(huge!.k).toBe(0.05);
});
