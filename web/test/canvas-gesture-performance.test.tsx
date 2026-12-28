import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectionPath } from "@/components/canvas/canvas-connections";
import { CanvasScriptNodeContent } from "@/components/canvas/canvas-script-node";
import { applyCanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import { createStoryboardRow } from "@/lib/canvas/canvas-project-domain";
import { deriveStoryboardPipelineProgress } from "@/lib/canvas/canvas-storyboard-progress";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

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
});
