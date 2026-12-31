import { beforeEach, describe, expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CANVAS_MAIN_DOCK_CLEARANCE, getNodePanelPosition } from "@/lib/canvas/canvas-viewport";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { createCanvasStageOverlayProps, makeCanvasNode } from "./helpers/canvas-stage-overlays-fixture";

const mediaNode = {
    id: "image-node",
    type: CanvasNodeType.Image,
    position: { x: 240, y: 580 },
    width: 480,
    height: 160,
} as CanvasNodeData;

const panelOverlayCalls: Array<Record<string, unknown>> = [];
const toolbarCalls: Array<{ onToggleDialog: (node: CanvasNodeData) => void }> = [];

mock.module("@/components/canvas/canvas-workspace-overlays", () => ({
    CanvasNodePanelOverlay: (props: Record<string, unknown>) => {
        panelOverlayCalls.push(props);
        return null;
    },
    CanvasConnectionCreateMenu: () => null,
    CanvasSelectionToolbar: () => null,
}));
mock.module("@/components/canvas/canvas-node-toolbar", () => ({
    CanvasNodeToolbar: (props: { onToggleDialog: (node: CanvasNodeData) => void }) => {
        toolbarCalls.push(props);
        return null;
    },
}));
mock.module("@/components/canvas/canvas-overlay-layer", () => ({ CanvasOverlayLayerContainer: () => null }));
mock.module("@/components/canvas/canvas-asset-tray", () => ({ CanvasAssetTray: () => null }));
mock.module("@/components/canvas/canvas-zoom-controls", () => ({ CanvasZoomControls: () => null }));

const { CanvasProjectStageOverlays } = await import("@/pages/canvas/canvas-project-overlays");

beforeEach(() => {
    panelOverlayCalls.length = 0;
    toolbarCalls.length = 0;
});

describe("canvas media prompt panel placement", () => {
    test("keeps the panel below the node even when it extends past the viewport", () => {
        const position = getNodePanelPosition(
            mediaNode,
            { x: 0, y: 0, k: 1 },
            { width: 1200, height: 700 },
            660,
            190,
            undefined,
            true,
        );

        expect(position.placement).toBe("below");
        expect(position.top).toBe(756);
    });

    test("wires the fixed-below policy to all media prompt panels", () => {
        for (const [type, expected] of [
            [CanvasNodeType.Image, true],
            [CanvasNodeType.Video, true],
            [CanvasNodeType.Audio, true],
            [CanvasNodeType.Text, false],
        ] as const) {
            panelOverlayCalls.length = 0;
            const node = makeCanvasNode(`node-${type}`, type);
            renderToStaticMarkup(
                createElement(CanvasProjectStageOverlays, createCanvasStageOverlayProps({ dialogNode: node })),
            );
            expect(panelOverlayCalls).toHaveLength(1);
            expect(panelOverlayCalls[0]?.keepBelowNode).toBe(expected);
        }
    });

    test("opening image generation settings does not change the result placement", () => {
        const node = makeCanvasNode("generated-image", CanvasNodeType.Image, {
            status: "success",
            resultOrigin: "generated",
            generationResultPlacement: "new-version",
        });
        let dialogNodeId: string | null = null;
        const props = createCanvasStageOverlayProps({
            toolbarNode: node,
            setDialogNodeId: (next) => { dialogNodeId = typeof next === "function" ? next(dialogNodeId) : next; },
        });
        const change = mock(() => undefined);
        props.mediaSelection.nodeEditor.handleConfigNodeChange = change;

        renderToStaticMarkup(createElement(CanvasProjectStageOverlays, props));
        toolbarCalls[0]!.onToggleDialog(node);

        expect(dialogNodeId).toBe(node.id);
        expect(change).not.toHaveBeenCalled();
    });

    test("video trim panel stays above the main dock without flipping over the node", () => {
        const videoNode = {
            id: "video-1790252932340-pga5v",
            type: CanvasNodeType.Video,
            position: { x: 200, y: 420 },
            width: 720,
            height: 360,
        } as CanvasNodeData;
        const position = getNodePanelPosition(
            videoNode,
            { x: 0, y: 0, k: 1 },
            { width: 1440, height: 900 },
            540,
            104,
            undefined,
            true,
            true,
        );

        expect(position.placement).toBe("below");
        expect(position.top).toBe(900 - 104 - CANVAS_MAIN_DOCK_CLEARANCE);
        expect(position.top + 104).toBeLessThanOrEqual(900 - CANVAS_MAIN_DOCK_CLEARANCE);
    });

    test("flips an expanded prompt panel above a compact lower node instead of burying card buttons", () => {
        const audioNode = {
            id: "audio-1",
            type: CanvasNodeType.Audio,
            position: { x: 240, y: 420 },
            width: 420,
            height: 180,
        } as CanvasNodeData;
        const position = getNodePanelPosition(
            audioNode,
            { x: 0, y: 0, k: 1 },
            { width: 1280, height: 800 },
            660,
            260,
            undefined,
            true,
            true,
            { flipAboveOnOverlap: true, aboveTopClearance: 56 },
        );

        expect(position.placement).toBe("above");
        expect(position.top + 260).toBeLessThanOrEqual(audioNode.position.y - 16);
    });

    test("places tall portrait media prompt panels cleanly beside the node when below and above lack room", () => {
        const tallNode = {
            id: "image-tall",
            type: CanvasNodeType.Image,
            position: { x: 240, y: 120 },
            width: 320,
            height: 640,
        } as CanvasNodeData;
        const position = getNodePanelPosition(
            tallNode,
            { x: 0, y: 0, k: 1 },
            { width: 1440, height: 900 },
            660,
            220,
            undefined,
            true,
            true,
            { flipAboveOnOverlap: true, preventNodeOverlap: true, aboveTopClearance: 56, topClearance: 64 },
        );

        expect(position.placement).toBe("right");
        expect(position.left).toBeGreaterThanOrEqual(tallNode.position.x + tallNode.width + 16);
        expect(position.top + 220).toBeLessThanOrEqual(900 - CANVAS_MAIN_DOCK_CLEARANCE);
        expect(position.top).toBeGreaterThanOrEqual(64);
    });

    test("falls back below a zoomed full-width node without overlapping preview or dropping onto the toolbar", () => {
        const zoomedNode = {
            id: "video-zoomed",
            type: CanvasNodeType.Video,
            position: { x: 240, y: 300 },
            width: 960,
            height: 540,
        } as CanvasNodeData;
        const position = getNodePanelPosition(
            zoomedNode,
            { x: 0, y: 0, k: 1 },
            { width: 1440, height: 900 },
            660,
            260,
            undefined,
            true,
            true,
            { flipAboveOnOverlap: true, preventNodeOverlap: true, aboveTopClearance: 56, topClearance: 64 },
        );

        expect(position.placement).toBe("below");
        expect(position.top).toBe(zoomedNode.position.y + zoomedNode.height + 16);
    });

    test("places media composer beside a zoomed node on the wider side when one side has >= 440px room", () => {
        const zoomedNode = {
            id: "video-zoomed-side",
            type: CanvasNodeType.Video,
            position: { x: 240, y: 300 },
            width: 600,
            height: 337.5,
        } as CanvasNodeData;
        // rightSpace = 1440 - 840 - 32 = 568 (>= 440); leftSpace = 240 - 32 = 208
        const position = getNodePanelPosition(
            zoomedNode,
            { x: 0, y: 0, k: 1 },
            { width: 1440, height: 900 },
            660,
            260,
            undefined,
            true,
            true,
            { flipAboveOnOverlap: true, preventNodeOverlap: true, aboveTopClearance: 56, topClearance: 64 },
        );

        expect(position.placement).toBe("right");
        expect(position.width).toBe(568);
        expect(position.left).toBe(856);
        expect(position.top + 260).toBeLessThanOrEqual(900 - CANVAS_MAIN_DOCK_CLEARANCE);
    });

    test("wires preventNodeOverlap to media prompt panels", () => {
        for (const [type, expected] of [
            [CanvasNodeType.Image, true],
            [CanvasNodeType.Video, true],
            [CanvasNodeType.Audio, true],
            [CanvasNodeType.Text, false],
        ] as const) {
            panelOverlayCalls.length = 0;
            const node = makeCanvasNode(`node-no-overlap-${type}`, type);
            renderToStaticMarkup(
                createElement(CanvasProjectStageOverlays, createCanvasStageOverlayProps({ dialogNode: node })),
            );
            expect(panelOverlayCalls[0]?.preventNodeOverlap).toBe(expected);
        }
    });

    test("keeps tall portrait media prompt panels attached below near the bottom dock", () => {
        const tallNode = {
            id: "image-tall",
            type: CanvasNodeType.Image,
            position: { x: 240, y: 140 },
            width: 320,
            height: 520,
        } as CanvasNodeData;
        const position = getNodePanelPosition(
            tallNode,
            { x: 0, y: 0, k: 1 },
            { width: 1280, height: 800 },
            660,
            220,
            undefined,
            true,
            true,
            { flipAboveOnOverlap: true },
        );

        expect(position.placement).toBe("below");
        expect(position.top).toBe(800 - 220 - CANVAS_MAIN_DOCK_CLEARANCE);
    });
});
