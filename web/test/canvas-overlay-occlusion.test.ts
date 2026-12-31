import { describe, expect, test } from "bun:test";

import { computeNodeToolbarPosition } from "@/lib/canvas/canvas-viewport";

describe("computeNodeToolbarPosition", () => {
    test("tightens the gap above a node when slightly close to the topbar without overlapping title", () => {
        const pos = computeNodeToolbarPosition({
            node: { position: { x: 200, y: 112 }, width: 320, height: 240 },
            viewport: { x: 0, y: 0, k: 1 },
            containerWidth: 1200,
            containerHeight: 800,
            toolbarWidth: 360,
            toolbarHeight: 40,
            topSafe: 62,
            occluders: [],
        });

        expect(pos.top - 40).toBeGreaterThanOrEqual(62);
        expect(pos.top).toBeLessThanOrEqual(112 - 8);
    });

    test("flips toolbar below a node placed too close to the topbar instead of covering its title row", () => {
        const pos = computeNodeToolbarPosition({
            node: { position: { x: 470, y: 76 }, width: 280, height: 360 },
            viewport: { x: 0, y: 0, k: 1 },
            containerWidth: 780,
            containerHeight: 760,
            toolbarWidth: 440,
            toolbarHeight: 40,
            topSafe: 62,
            occluders: [],
        });

        expect(pos.top - 40).toBeGreaterThanOrEqual(76 + 360 + 8);
        expect(pos.left + 220).toBeLessThanOrEqual(770);
    });

    test("shifts left to clear the docked Agent sidebar so the rightmost Download button stays visible", () => {
        const pos = computeNodeToolbarPosition({
            node: { position: { x: 640, y: 200 }, width: 280, height: 240 },
            viewport: { x: 0, y: 0, k: 1 },
            containerWidth: 1200,
            containerHeight: 800,
            toolbarWidth: 360,
            toolbarHeight: 40,
            topSafe: 62,
            occluders: [{ left: 780, right: 1200, top: 0, bottom: 800 }],
        });

        expect(pos.left + 180).toBeLessThanOrEqual(780 - 8);
        expect(pos.left - 180).toBeGreaterThanOrEqual(10);
    });

    test("centers the toolbar instead of overflowing right when the narrowed canvas is smaller than the toolbar", () => {
        const pos = computeNodeToolbarPosition({
            node: { position: { x: 360, y: 200 }, width: 260, height: 200 },
            viewport: { x: 0, y: 0, k: 1 },
            containerWidth: 420,
            containerHeight: 760,
            toolbarWidth: 500,
            toolbarHeight: 40,
            topSafe: 62,
            occluders: [],
        });

        expect(pos.left).toBe(210);
    });

    test("clamps right-edge nodes inside the visible canvas strip even without an explicit occluder rect", () => {
        const pos = computeNodeToolbarPosition({
            node: { position: { x: 600, y: 180 }, width: 280, height: 240 },
            viewport: { x: 0, y: 0, k: 1 },
            containerWidth: 780,
            containerHeight: 760,
            toolbarWidth: 440,
            toolbarHeight: 40,
            topSafe: 62,
            occluders: [],
        });

        expect(pos.left + 220).toBeLessThanOrEqual(770);
        expect(pos.left - 220).toBeGreaterThanOrEqual(10);
    });

    test("handles unmeasured zero width and very short viewports without NaN or negative bounds", () => {
        const zero = computeNodeToolbarPosition({
            node: { position: { x: 100, y: 100 }, width: 200, height: 150 },
            viewport: { x: 0, y: 0, k: 1 },
            containerWidth: 0,
            containerHeight: 0,
            toolbarWidth: 0,
            toolbarHeight: 40,
            topSafe: 62,
            occluders: [],
        });
        expect(Number.isFinite(zero.left)).toBe(true);
        expect(Number.isFinite(zero.top)).toBe(true);

        const multi = computeNodeToolbarPosition({
            node: { position: { x: 460, y: 140 }, width: 280, height: 240 },
            viewport: { x: 0, y: 0, k: 1 },
            containerWidth: 1200,
            containerHeight: 760,
            toolbarWidth: 360,
            toolbarHeight: 40,
            topSafe: 62,
            occluders: [
                { left: 780, right: 1200, top: 0, bottom: 760 },
                { left: 400, right: 760, top: 90, bottom: 130 },
            ],
        });
        expect(multi.left + 180).toBeLessThanOrEqual(780 - 8);
    });
});
