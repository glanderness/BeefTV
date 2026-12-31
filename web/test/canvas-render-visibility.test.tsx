import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    isCanvasNodeLodEligible,
    resolveCanvasLodState,
} from "@/lib/canvas/canvas-lod";
import { isSoftwareWebGLRenderer } from "@/lib/canvas/canvas-lod-webgl";
import { shouldRefreshCanvasVirtualization } from "@/lib/canvas/canvas-viewport-render-sync";
import { useCanvasRenderModel } from "@/pages/canvas/use-canvas-render-model";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";

type RenderOptions = { selectedNodeIds?: Set<string>; pinned?: Set<string>; viewport?: ViewportTransform };

function renderModel(nodes: CanvasNodeData[], { selectedNodeIds = new Set<string>(), pinned, viewport = { x: 20, y: 20, k: 0.05 } }: RenderOptions = {}) {
    let result = { dom: [] as string[], lod: [] as string[], lodActive: false, lodDenseMode: false, lodRichPinnedIds: [] as string[] };
    function Probe() {
        const model = useCanvasRenderModel({
            nodes, connections: [], assets: [], viewport,
            viewportSize: { width: 1440, height: 900 }, mediaPerformanceMode: "auto",
            selectedNodeIds, hoveredNodeId: null, dragPreview: null,
            collapsingBatchIds: new Set(), addedSkills: [], infoNodeId: null,
            maskEditNodeId: null, annotationNodeId: null, splitNodeId: null,
            upscaleNodeId: null, angleNodeId: null, lightingNodeId: null,
            emotionNodeId: null, previewNodeId: null, contextMenu: null,
            versionCompareRootId: null, directorNodeId: null, scriptEditorNodeId: null,
            dialogNodeId: null, lodPinnedNodeIds: pinned,
        });
        result = {
            dom: model.visibleNodes.map(node => node.id),
            lod: model.lodNodes.map(node => node.id),
            lodActive: model.lodActive,
            lodDenseMode: model.lodDenseMode,
            lodRichPinnedIds: [...model.lodRichPinnedIds],
        };
        return null;
    }
    renderToStaticMarkup(<Probe />);
    return result;
}

/** Everything the user sees: DOM cards plus overview-canvas nodes. */
function displayedIds(nodes: CanvasNodeData[], options?: RenderOptions) {
    const { dom, lod } = renderModel(nodes, options);
    return new Set([...dom, ...lod]);
}

function nodes(count: number): CanvasNodeData[] {
    return Array.from({ length: count }, (_, i) => ({
        id: `node-${i}`, type: i % 5 ? CanvasNodeType.Image : CanvasNodeType.Video,
        title: `Media ${i}`, width: 320, height: 180,
        position: { x: i % 32 * 360, y: Math.floor(i / 32) * 240 },
    }));
}

for (const count of [80, 512]) {
    test(`overview displays every one of ${count} visible media nodes`, () => {
        const fixture = nodes(count);
        expect(displayedIds(fixture)).toEqual(new Set(fixture.map(node => node.id)));
    });
}

test("offscreen selection is retained without displacing visible nodes", () => {
    const fixture = nodes(512);
    const offscreen = { ...fixture[0], id: "selected-offscreen", position: { x: 100000, y: 100000 } };
    expect(displayedIds([...fixture, offscreen], { selectedNodeIds: new Set([offscreen.id]) }))
        .toEqual(new Set([...fixture, offscreen].map(node => node.id)));
});

test("readable zoom culls offscreen DOM cards", () => {
    const fixture = nodes(12);
    const offscreen = { ...fixture[0], id: "offscreen", position: { x: 100000, y: 100000 } };
    const model = renderModel([...fixture, offscreen], { viewport: { x: 0, y: 0, k: 1 } });
    expect(model.dom).not.toContain("offscreen");
});

test("overview canvas receives offscreen nodes so camera previews need no React refresh", () => {
    const fixture = nodes(80);
    const offscreen = { ...fixture[0], id: "offscreen", position: { x: 100000, y: 100000 } };
    const model = renderModel([...fixture, offscreen]);
    expect(model.lodActive).toBe(true);
    expect(model.lod).toContain("offscreen");
    expect(model.dom).not.toContain("offscreen");
});

test("far zoom draws cards in the overview canvas and mounts only pinned DOM cards", () => {
    const fixture = nodes(512);
    const model = renderModel(fixture, { pinned: new Set(["node-3", "node-7"]) });
    expect(model.lodActive).toBe(true);
    expect(model.lod).toHaveLength(512);
    expect(new Set(model.dom)).toEqual(new Set(["node-3", "node-7"]));
});

test("playing or editing nodes remain mounted when panned outside the overview window", () => {
    const fixture = nodes(80);
    const offscreen = { ...fixture[0], id: "playing-offscreen", position: { x: 100000, y: 100000 } };
    const model = renderModel([...fixture, offscreen], { pinned: new Set([offscreen.id]) });
    expect(model.lodActive).toBe(true);
    expect(model.dom).toContain(offscreen.id);
});

test("readable zoom keeps full DOM cards and no overview canvas", () => {
    const fixture = nodes(12);
    const model = renderModel(fixture, { viewport: { x: 0, y: 0, k: 1 } });
    expect(model.lodActive).toBe(false);
    expect(model.lod).toHaveLength(0);
    expect(model.dom.length).toBeGreaterThan(0);
});

test("idle frames render in the overview canvas while selected or pinned frames keep DOM controls", () => {
    const frame: CanvasNodeData = { id: "frame", type: CanvasNodeType.Frame, title: "Group", width: 2000, height: 1200, position: { x: 0, y: 0 } };
    const idleModel = renderModel([frame, ...nodes(80)]);
    expect(idleModel.lodActive).toBe(true);
    expect(idleModel.lod[0]).toBe("frame");
    expect(idleModel.dom).not.toContain("frame");

    const selectedModel = renderModel([frame, ...nodes(80)], { selectedNodeIds: new Set(["frame"]) });
    expect(selectedModel.lodActive).toBe(true);
    expect(selectedModel.dom).toContain("frame");
    expect(selectedModel.lod).toContain("frame");

    const pinnedModel = renderModel([frame, ...nodes(80)], { pinned: new Set(["frame"]) });
    expect(pinnedModel.lodActive).toBe(true);
    expect(pinnedModel.dom).toContain("frame");

    const collapsed: CanvasNodeData = {
        id: "folder-collapsed",
        type: CanvasNodeType.Frame,
        title: "Collapsed",
        width: 320,
        height: 220,
        position: { x: 0, y: 0 },
        metadata: { frame: { collapsed: true } },
    };
    const collapsedModel = renderModel([collapsed, ...nodes(80)]);
    expect(collapsedModel.lodActive).toBe(true);
    expect(collapsedModel.dom).toContain("folder-collapsed");
    expect(collapsedModel.lod).not.toContain("folder-collapsed");

    const workflowFrame: CanvasNodeData = {
        id: "workflow-frame",
        type: CanvasNodeType.Workflow,
        title: "Workflow",
        width: 1180,
        height: 1030,
        position: { x: 0, y: 0 },
    };
    const workflowModel = renderModel([workflowFrame, ...nodes(80)]);
    expect(workflowModel.lodActive).toBe(true);
    expect(workflowModel.lod[0]).toBe("workflow-frame");
    expect(workflowModel.dom).not.toContain("workflow-frame");
});

test("isCanvasNodeLodEligible keeps rich, active, error, and collapsed nodes in DOM", () => {
    const base = { width: 320, height: 180, position: { x: 0, y: 0 }, title: "Card" };
    expect(isCanvasNodeLodEligible({ ...base, id: "img", type: CanvasNodeType.Image })).toBe(true);
    expect(isCanvasNodeLodEligible({ ...base, id: "vid", type: CanvasNodeType.Video })).toBe(true);
    expect(isCanvasNodeLodEligible({ ...base, id: "frame", type: CanvasNodeType.Frame, metadata: { frame: { collapsed: false } } })).toBe(true);
    expect(isCanvasNodeLodEligible({ ...base, id: "char", type: CanvasNodeType.Text, metadata: { workflowKind: "character", characterAssetId: "c1", characterCoverUrl: "https://example.com/c.png" } })).toBe(true);
    expect(isCanvasNodeLodEligible({ ...base, id: "char-no-cover", type: CanvasNodeType.Text, metadata: { workflowKind: "character", characterAssetId: "c2" } })).toBe(false);

    expect(isCanvasNodeLodEligible({ ...base, id: "img-load", type: CanvasNodeType.Image, metadata: { status: "loading" } })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "img-err", type: CanvasNodeType.Image, metadata: { status: "error" } })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "img-run", type: CanvasNodeType.Image, metadata: { taskStatus: "running" } })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "collapsed", type: CanvasNodeType.Frame, metadata: { frame: { collapsed: true } } })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "script", type: CanvasNodeType.Script })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "text", type: CanvasNodeType.Text, metadata: { content: "hi" } })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "audio", type: CanvasNodeType.Audio })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "director", type: CanvasNodeType.Image, metadata: { directorSceneId: "s1" } })).toBe(false);
    expect(isCanvasNodeLodEligible({ ...base, id: "upscale", type: CanvasNodeType.Upscale })).toBe(false);
});

test("resolveCanvasLodState applies dense-viewport hysteresis and keeps rich nodes pinned at working zoom", () => {
    expect(resolveCanvasLodState({ previous: false, typicalExtent: 320, scale: 0.6, deferExit: false, visibleEligibleCount: 23 })).toEqual({ active: false, overviewByScale: false, denseMode: false });
    expect(resolveCanvasLodState({ previous: false, typicalExtent: 320, scale: 0.6, deferExit: false, visibleEligibleCount: 24 })).toEqual({ active: true, overviewByScale: false, denseMode: true });
    expect(resolveCanvasLodState({ previous: true, previousDenseMode: true, typicalExtent: 320, scale: 0.6, deferExit: false, visibleEligibleCount: 18 })).toEqual({ active: true, overviewByScale: false, denseMode: true });
    expect(resolveCanvasLodState({ previous: true, previousDenseMode: true, typicalExtent: 320, scale: 0.6, deferExit: false, visibleEligibleCount: 17 })).toEqual({ active: false, overviewByScale: false, denseMode: false });
    // Zooming out of far overview past exit threshold holds denseMode=false until gesture ends.
    expect(resolveCanvasLodState({ previous: true, previousDenseMode: false, typicalExtent: 320, scale: 0.6, deferExit: true, visibleEligibleCount: 0 })).toEqual({ active: true, overviewByScale: false, denseMode: false });
    expect(resolveCanvasLodState({ previous: true, previousDenseMode: true, typicalExtent: 320, scale: 0.6, deferExit: true, visibleEligibleCount: 0 })).toEqual({ active: true, overviewByScale: false, denseMode: true });

    const denseMedia: CanvasNodeData[] = Array.from({ length: 30 }, (_, i) => ({
        id: `m-${i}`, type: CanvasNodeType.Image, title: `M${i}`, width: 320, height: 180,
        position: { x: (i % 6) * 360, y: Math.floor(i / 6) * 220 },
    }));
    const script: CanvasNodeData = { id: "script-rich", type: CanvasNodeType.Script, title: "Script", width: 800, height: 600, position: { x: 0, y: 0 } };
    const loading: CanvasNodeData = { id: "loading-card", type: CanvasNodeType.Image, title: "Loading", width: 320, height: 180, position: { x: 400, y: 0 }, metadata: { status: "loading" } };
    const workflowRichFrame: CanvasNodeData = { id: "wf-rich", type: CanvasNodeType.Frame, title: "WF", width: 600, height: 400, position: { x: 0, y: 0 }, metadata: { reusableWorkflow: { version: 1, label: "WF", inputs: [], outputs: [] } } as CanvasNodeData["metadata"] };
    const model = renderModel([script, loading, workflowRichFrame, ...denseMedia], { viewport: { x: 0, y: 0, k: 0.55 }, pinned: new Set(["m-0"]) });
    expect(model.lodActive).toBe(true);
    expect(model.lodDenseMode).toBe(true);
    expect(model.dom).toContain("script-rich");
    expect(model.dom).toContain("loading-card");
    expect(model.dom).toContain("wf-rich");
    expect(model.dom).toContain("m-0");
    expect(model.dom).not.toContain("m-1");
    expect(model.lodRichPinnedIds).toContain("script-rich");
    expect(model.lodRichPinnedIds).toContain("loading-card");
    expect(model.lod).not.toContain("script-rich");
    expect(model.lod).not.toContain("loading-card");
    expect(model.lod).not.toContain("wf-rich");
    expect(model.lod).toContain("m-1");
});

test("isSoftwareWebGLRenderer rejects software rasterizers for hardware WebGL2 fallback", () => {
    expect(isSoftwareWebGLRenderer("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)))")).toBe(true);
    expect(isSoftwareWebGLRenderer("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(true);
    expect(isSoftwareWebGLRenderer("Microsoft Basic Render Driver")).toBe(true);
    expect(isSoftwareWebGLRenderer("ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)")).toBe(false);
    expect(isSoftwareWebGLRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)")).toBe(false);
});

test("zooming out reuses pre-rendered margin until exceeded, then mounts newly visible cards above LOD", () => {
    const size = { width: 1440, height: 900 };
    const rendered: ViewportTransform = { x: 0, y: 0, k: 1 };
    // A small zoom-out centered on the viewport stays within the 128px pre-rendered margin.
    expect(shouldRefreshCanvasVirtualization(rendered, { x: 57.6, y: 36, k: 0.92 }, 0, 100, size, 128)).toBe(false);
    // A larger zoom-out above the LOD threshold expands past the 128px margin and triggers a refresh.
    const zoomedOut: ViewportTransform = { x: 360, y: 225, k: 0.5 };
    expect(shouldRefreshCanvasVirtualization(rendered, zoomedOut, 0, 100, size, 128)).toBe(true);

    const centerNode: CanvasNodeData = { id: "center", type: CanvasNodeType.Image, title: "Center", width: 720, height: 480, position: { x: 100, y: 100 } };
    const edgeNode: CanvasNodeData = { id: "edge", type: CanvasNodeType.Image, title: "Edge", width: 720, height: 480, position: { x: 1800, y: 100 } };
    const farNode: CanvasNodeData = { id: "far", type: CanvasNodeType.Image, title: "Far", width: 720, height: 480, position: { x: 6000, y: 100 } };
    const initial = renderModel([centerNode, edgeNode, farNode], { viewport: rendered });
    expect(initial.lodActive).toBe(false);
    expect(initial.dom).toEqual(["center"]);

    const refreshed = renderModel([centerNode, edgeNode, farNode], { viewport: zoomedOut });
    expect(refreshed.lodActive).toBe(false);
    expect(refreshed.dom).toEqual(["center", "edge"]);
});

test("hovering or selecting a visible node never reorders mounted DOM nodes", () => {
    const fixture = nodes(12);
    const viewport = { x: 0, y: 0, k: 1 };
    const idle = renderModel(fixture, { viewport });
    expect(idle.dom.length).toBeGreaterThan(4);
    const middleId = idle.dom[Math.floor(idle.dom.length / 2)];
    const hovered = renderModel(fixture, { viewport, pinned: new Set([middleId]) });
    const selected = renderModel(fixture, { viewport, selectedNodeIds: new Set([middleId]), pinned: new Set([middleId]) });
    expect(hovered.dom).toEqual(idle.dom);
    expect(selected.dom).toEqual(idle.dom);
});
