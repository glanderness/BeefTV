import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectionPath, hitTestCanvasConnection } from "@/components/canvas/canvas-connections";
import { CanvasScriptNodeContent } from "@/components/canvas/canvas-script-node";
import { applyCanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import { CANVAS_LOD_OVERSCAN_PX, resolveCanvasLodPreviewTransform } from "@/lib/canvas/canvas-lod";
import { createStoryboardRow } from "@/lib/canvas/canvas-project-domain";
import { resolveStoryboardVisibleRowWindow, STORYBOARD_ROW_HEIGHT } from "@/lib/canvas/canvas-storyboard-layout";
import { deriveStoryboardPipelineProgress } from "@/lib/canvas/canvas-storyboard-progress";
import { CanvasNodeType, type CanvasDisplayConnection, type CanvasNodeData } from "@/types/canvas";

function createDragNodeMock(id: string) {
    const props = new Map<string, string>();
    const dataset: Record<string, string | undefined> = { nodeId: id };
    return {
        dataset,
        props,
        element: {
            isConnected: true,
            dataset,
            style: {
                transform: "",
                transformOrigin: "",
                setProperty: (name: string, value: string) => props.set(name, value),
                removeProperty: (name: string) => {
                    props.delete(name);
                    return "";
                },
            },
        },
    };
}

describe("canvas gesture performance invariants", () => {
    test("applyCanvasNodeDragPreview tags only actively dragged nodes and cleans up on release", () => {
        const dragged = createDragNodeMock("shot-1");
        const idle = createDragNodeMock("shot-2");
        const container = Object.assign(new EventTarget(), {
            dataset: {} as Record<string, string | undefined>,
            querySelectorAll: (selector: string) => (selector === "[data-node-id]" ? [dragged.element, idle.element] : []),
            querySelector: () => null,
        }) as unknown as HTMLDivElement;

        applyCanvasNodeDragPreview(container, { nodeIds: new Set(["shot-1"]), x: 48, y: -12 });

        expect(container.dataset.canvasNodeDragging).toBe("true");
        expect(dragged.dataset.canvasDraggingNode).toBe("true");
        expect(dragged.props.get("translate")).toBe("48px -12px");
        expect(idle.dataset.canvasDraggingNode).toBeUndefined();
        expect(idle.props.has("translate")).toBe(false);

        applyCanvasNodeDragPreview(container, null);

        expect(container.dataset.canvasNodeDragging).toBeUndefined();
        expect(dragged.dataset.canvasDraggingNode).toBeUndefined();
        expect(dragged.props.has("translate")).toBe(false);
    });

    test("CanvasScriptNodeContent renders column selector without a native <select> inside the transformed canvas world", () => {
        const noop = () => {};
        const node: CanvasNodeData = {
            id: "script-1",
            type: CanvasNodeType.Script,
            title: "35镜分镜脚本",
            width: 860,
            height: 680,
            position: { x: 0, y: 0 },
            metadata: {
                storyboard: {
                    rows: [createStoryboardRow(1, { videoMotionPrompt: "镜头推近" })],
                    referenceNodeIds: [],
                    visibleColumns: [],
                },
            },
        };
        const html = renderToStaticMarkup(
            <QueryClientProvider client={new QueryClient()}>
                <CanvasScriptNodeContent
                    node={node}
                    nodes={[node]}
                    pipeline={deriveStoryboardPipelineProgress(node, [node], [])}
                    scale={0.55}
                    mentionReferences={[]}
                    onOpen={noop}
                    onCreateImageNodes={noop}
                    onCreateVideoNodes={noop}
                    onGenerateImages={noop}
                    onGenerateVideos={noop}
                    onVideoInputModeChange={noop}
                    onMergeVideos={noop}
                    onCreateActionBoards={noop}
                    onRetryBatch={noop}
                    onRetryBatchItem={noop}
                    onStopBatch={noop}
                    onAddRow={noop}
                    onRemoveRow={noop}
                    onUpdateRow={noop}
                    onPromptChange={noop}
                    onGenerateScript={noop}
                    onModelChange={noop}
                    onShotDurationChange={noop}
                    onShotCountChange={noop}
                    onComposerHeightChange={noop}
                    onConnectStart={noop}
                    onScrollTopChange={noop}
                />
            </QueryClientProvider>,
        );

        expect(html).toContain('aria-label="分镜内容列"');
        expect(html).not.toContain("<select");
    });

    test("ConnectionPath scales stroke width in world space without non-scaling-stroke", () => {
        const fromNode: CanvasNodeData = {
            id: "img-1",
            type: CanvasNodeType.Image,
            title: "首帧",
            width: 320,
            height: 180,
            position: { x: 0, y: 0 },
            metadata: {},
        };
        const toNode: CanvasNodeData = {
            id: "vid-1",
            type: CanvasNodeType.Video,
            title: "视频",
            width: 320,
            height: 180,
            position: { x: 460, y: 0 },
            metadata: {},
        };
        const html = renderToStaticMarkup(
            <svg>
                <ConnectionPath
                    connection={{ id: "edge-1", fromNodeId: "img-1", toNodeId: "vid-1" }}
                    from={fromNode}
                    to={toNode}
                    viewportScale={0.5}
                    active={false}
                    onSelect={() => {}}
                />
            </svg>,
        );

        expect(html).toContain('data-canvas-connection-id="edge-1"');
        expect(html).not.toContain("non-scaling-stroke");
        expect(html).toContain('stroke-width="3"');
        expect(html).toContain("--connection-hover-width:5.6px");
        expect(html).toContain("--connection-flow-offset:-88");
        expect(html).toContain("--connection-comet-offset:-268");
    });

    test("CanvasScriptNodeContent virtualizes large storyboard tables while preserving full scroll height", () => {
        const noop = () => {};
        const rows = Array.from({ length: 35 }, (_, idx) => createStoryboardRow(idx + 1, { videoMotionPrompt: `第 ${idx + 1} 镜运镜` }));
        const node: CanvasNodeData = {
            id: "script-35",
            type: CanvasNodeType.Script,
            title: "35镜分镜脚本",
            width: 860,
            height: 680,
            position: { x: 0, y: 0 },
            metadata: {
                storyboard: {
                    rows,
                    referenceNodeIds: [],
                    visibleColumns: [],
                },
            },
        };
        const html = renderToStaticMarkup(
            <QueryClientProvider client={new QueryClient()}>
                <CanvasScriptNodeContent
                    node={node}
                    nodes={[node]}
                    pipeline={deriveStoryboardPipelineProgress(node, [node], [])}
                    scale={0.55}
                    mentionReferences={[]}
                    onOpen={noop}
                    onCreateImageNodes={noop}
                    onCreateVideoNodes={noop}
                    onGenerateImages={noop}
                    onGenerateVideos={noop}
                    onVideoInputModeChange={noop}
                    onMergeVideos={noop}
                    onCreateActionBoards={noop}
                    onRetryBatch={noop}
                    onRetryBatchItem={noop}
                    onStopBatch={noop}
                    onAddRow={noop}
                    onRemoveRow={noop}
                    onUpdateRow={noop}
                    onPromptChange={noop}
                    onGenerateScript={noop}
                    onModelChange={noop}
                    onShotDurationChange={noop}
                    onShotCountChange={noop}
                    onComposerHeightChange={noop}
                    onConnectStart={noop}
                    onScrollTopChange={noop}
                />
            </QueryClientProvider>,
        );

        expect(html).toContain(`height:${35 * STORYBOARD_ROW_HEIGHT}px`);
        expect(html).toContain("第 1 镜运镜");
        // Row 35 is well outside the initial viewport + overscan window and must not mount.
        expect(html).not.toContain("第 35 镜运镜");
    });

    test("hitTestCanvasConnection matches cubic bezier curves, rejects far points, and follows drag preview", () => {
        const fromNode: CanvasNodeData = {
            id: "img-1",
            type: CanvasNodeType.Image,
            title: "首帧",
            width: 200,
            height: 100,
            position: { x: 0, y: 0 },
            metadata: {},
        };
        const toNode: CanvasNodeData = {
            id: "vid-1",
            type: CanvasNodeType.Video,
            title: "视频",
            width: 200,
            height: 100,
            position: { x: 400, y: 0 },
            metadata: {},
        };
        const edges: CanvasDisplayConnection[] = [
            { connection: { id: "edge-1", fromNodeId: "img-1", toNodeId: "vid-1" }, from: fromNode, to: toNode },
        ];

        // Straight horizontal bezier from (200, 50) to (400, 50): midpoint (300, 50) hits.
        expect(hitTestCanvasConnection(300, 54, edges, 10)?.connection.id).toBe("edge-1");
        expect(hitTestCanvasConnection(300, 90, edges, 10)).toBeNull();

        // Dragging both endpoints down by +100px moves the curve to y = 150.
        const drag = { nodeIds: new Set(["img-1", "vid-1"]), x: 0, y: 100 };
        expect(hitTestCanvasConnection(300, 50, edges, 10, {}, drag)).toBeNull();
        expect(hitTestCanvasConnection(300, 150, edges, 10, {}, drag)?.connection.id).toBe("edge-1");

        // Long backward S-curve (endX < startX, 2000px span): adaptive sampling hits the curve midpoint.
        const rightNode: CanvasNodeData = { ...fromNode, id: "right", position: { x: 2000, y: 0 } };
        const leftNode: CanvasNodeData = { ...toNode, id: "left", position: { x: 0, y: 400 } };
        const longEdge: CanvasDisplayConnection[] = [
            { connection: { id: "edge-s", fromNodeId: "right", toNodeId: "left" }, from: rightNode, to: leftNode },
        ];
        // Cubic midpoint at t=0.5 for symmetric horizontal handles is exact average of endpoints: (1100, 250).
        expect(hitTestCanvasConnection(1100, 250, longEdge, 8)?.connection.id).toBe("edge-s");
        expect(hitTestCanvasConnection(1100, 290, longEdge, 8)).toBeNull();
    });

    test("resolveStoryboardVisibleRowWindow clamps stale scrollTop when row count shrinks", () => {
        // Previously scrolled to bottom of a 35-row table (~1264px), then rows shrink to 20 (960px total).
        const shrunk = resolveStoryboardVisibleRowWindow(20, 1400, 416);
        expect(shrunk.virtualized).toBe(true);
        expect(shrunk.effectiveScrollTop).toBe(20 * STORYBOARD_ROW_HEIGHT - 416);
        expect(shrunk.start).toBeLessThan(shrunk.end);
        expect(shrunk.end).toBe(20);
    });

    test("resolveCanvasLodPreviewTransform shifts within 256px overscan and requests rebase beyond it", () => {
        const base = { x: 100, y: 50, k: 0.5 };
        // Short pan inside 256px overscan uses pure GPU translate3d.
        expect(resolveCanvasLodPreviewTransform({
            viewport: { x: 220, y: -30, k: 0.5 },
            rasterViewport: base,
            width: 1440,
            height: 960,
        })).toBe("translate3d(120px, -80px, 0)");

        // Pan exceeding overscan on either left or right forces a raster rebase (null).
        expect(resolveCanvasLodPreviewTransform({
            viewport: { x: 100 + CANVAS_LOD_OVERSCAN_PX + 1, y: 50, k: 0.5 },
            rasterViewport: base,
            width: 1440,
            height: 960,
        })).toBeNull();
        expect(resolveCanvasLodPreviewTransform({
            viewport: { x: 100 - CANVAS_LOD_OVERSCAN_PX - 1, y: 50, k: 0.5 },
            rasterViewport: base,
            width: 1440,
            height: 960,
        })).toBeNull();

        // Gentle zoom (ratio = 1.1) shifts and scales from the overscan origin.
        const gentle = resolveCanvasLodPreviewTransform({
            viewport: { x: 110, y: 55, k: 0.55 },
            rasterViewport: base,
            width: 1440,
            height: 960,
        });
        expect(gentle).toContain("scale(1.1)");
        expect(gentle).toContain("translate3d(");

        // Large zoom ratio change exceeding shouldRebaseCanvasRaster forces rebase.
        expect(resolveCanvasLodPreviewTransform({
            viewport: { x: 100, y: 50, k: 0.8 },
            rasterViewport: base,
            width: 1440,
            height: 960,
        })).toBeNull();
    });
});
