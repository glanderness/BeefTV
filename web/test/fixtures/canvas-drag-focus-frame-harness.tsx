import React, { useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { InfiniteCanvas } from "@/components/canvas/infinite-canvas";
import { applyFrameDrop, buildCanvasFrameDropIndex, findFrameDropTargetFromIndex, refitParentFrames } from "@/lib/canvas/canvas-frame";
import { useCanvasSelectionController } from "@/pages/canvas/use-canvas-selection-controller";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";

const pageUi = createCanvasPageUiStore("drag-focus-frame-fixture");

function Harness() {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [nodes, setNodes] = useState<CanvasNodeData[]>([]);
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [boxSelectEnabled, setBoxSelectEnabled] = useState(true);
    const [blockedReason, setBlockedReason] = useState<string | null>(null);
    const [detachedInfo, setDetachedInfo] = useState<{ count: number; removedEmptyCount: number } | null>(null);
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const selectedNodeIdsRef = useRef<Set<string>>(new Set());
    const historyPausedRef = useRef(false);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const v = viewportRef.current;
        return { x: (clientX - (rect?.left || 0) - v.x) / v.k, y: (clientY - (rect?.top || 0) - v.y) / v.k };
    }, []);

    const panViewportBy = useCallback((dx: number, dy: number) => {
        const current = viewportRef.current;
        const next = { x: current.x - dx, y: current.y - dy, k: current.k };
        viewportRef.current = next;
        setViewport(next);
    }, []);

    const commitLiveViewport = useCallback(() => {
        setViewport({ ...viewportRef.current });
    }, []);

    const selection = useCanvasSelectionController({
        pageUi,
        projectId: "drag-focus-frame-fixture",
        containerRef,
        nodesRef,
        viewportRef,
        selectedNodeIdsRef,
        historyPausedRef,
        screenToCanvas,
        setNodes,
        cancelPendingConnectionCreate: () => undefined,
        onCanvasSelectionStart: () => undefined,
        onNodeInteractionStart: () => undefined,
        onNodeClick: () => undefined,
        onDeselect: () => undefined,
        panViewportBy,
        commitLiveViewport,
        onFrameDragBlocked: (reason) => setBlockedReason(reason),
        onFrameDetached: (info) => setDetachedInfo(info),
    });

    (window as unknown as Record<string, unknown>).__fixture = {
        getState: () => ({
            nodes: nodesRef.current.map((n) => ({
                id: n.id,
                parentId: n.parentId ?? null,
                x: n.position.x,
                y: n.position.y,
                width: n.width,
                height: n.height,
                locked: Boolean(n.metadata?.locked),
            })),
            viewport: viewportRef.current,
            activeElementId: (document.activeElement as HTMLElement | null)?.id ?? null,
            spacePressedAttr: containerRef.current?.dataset.canvasSpacePressed ?? null,
            blockedReason,
            detachedInfo,
        }),
        setBoxSelectEnabled,
        setSelectedIds: (ids: string[]) => {
            const next = new Set(ids);
            selectedNodeIdsRef.current = next;
            pageUi.getState().setSelectedNodeIds(next);
        },
        reset: (nextNodes: CanvasNodeData[]) => {
            nodesRef.current = nextNodes;
            setNodes(nextNodes);
            const nextVp = { x: 0, y: 0, k: 1 };
            viewportRef.current = nextVp;
            setViewport(nextVp);
            selectedNodeIdsRef.current = new Set();
            pageUi.getState().setSelectedNodeIds(new Set());
            setBlockedReason(null);
            setDetachedInfo(null);
        },
        checkLockedFrameDrop: () => {
            const list: CanvasNodeData[] = [
                { id: "frame-locked", type: CanvasNodeType.Frame, title: "locked", position: { x: 100, y: 100 }, width: 360, height: 260, metadata: { locked: true, frame: { collapsed: false, expandedWidth: 360, expandedHeight: 260 } } },
                { id: "free-1", type: CanvasNodeType.Image, title: "free", position: { x: 180, y: 160 }, width: 120, height: 90, metadata: {} },
                { id: "own-child", type: CanvasNodeType.Image, title: "own", parentId: "frame-locked", position: { x: 180, y: 160 }, width: 120, height: 90, metadata: {} },
            ];
            const index = buildCanvasFrameDropIndex(list);
            const freeTargetId = findFrameDropTargetFromIndex(index, [list[1]], new Set(["free-1"]), { x: 0, y: 0 });
            const appliedFree = applyFrameDrop(list, new Set(["free-1"]), "frame-locked");
            const ownTargetId = findFrameDropTargetFromIndex(index, [list[2]], new Set(["own-child"]), { x: 10, y: 0 });
            return {
                targetId: freeTargetId,
                attachedParentId: appliedFree.find((n) => n.id === "free-1")?.parentId ?? null,
                ownTargetId,
            };
        },
        checkRefitParentFrames: () => {
            const list: CanvasNodeData[] = [
                { id: "f1", type: CanvasNodeType.Frame, title: "group", position: { x: 100, y: 100 }, width: 360, height: 240, metadata: { frame: { collapsed: false, expandedWidth: 360, expandedHeight: 240 } } },
                { id: "c1", type: CanvasNodeType.Image, title: "img", parentId: "f1", position: { x: 600, y: 400 }, width: 200, height: 150, metadata: {} },
            ];
            const expanded = refitParentFrames(list, new Set(["c1"]));
            const f = expanded.find((n) => n.id === "f1")!;
            return { x: f.position.x, y: f.position.y, right: f.position.x + f.width, bottom: f.position.y + f.height };
        },
    };

    return (
        <div style={{ display: "flex", width: "100vw", height: "100vh" }}>
            <div style={{ flex: 1, position: "relative" }}>
                <InfiniteCanvas
                    containerRef={containerRef}
                    viewport={viewport}
                    boxSelectEnabled={boxSelectEnabled}
                    onViewportChange={setViewport}
                    onCanvasMouseDown={selection.handleCanvasMouseDown}
                >
                    {nodes.map((node) => (
                        <div
                            key={node.id}
                            data-node-id={node.id}
                            onMouseDown={(e) => selection.handleNodeMouseDown(e, node.id)}
                            style={{
                                position: "absolute",
                                left: node.position.x,
                                top: node.position.y,
                                width: node.width,
                                height: node.height,
                                zIndex: node.type === CanvasNodeType.Frame ? 0 : 1,
                            }}
                        >
                            {node.title}
                        </div>
                    ))}
                </InfiniteCanvas>
            </div>
            <div data-canvas-no-zoom style={{ width: 240, padding: 8 }}>
                <textarea id="agent-textarea" defaultValue="你好" />
                <div id="agent-contenteditable" role="textbox" contentEditable suppressContentEditableWarning>
                    你好
                </div>
                <input id="non-text-checkbox" type="checkbox" />
            </div>
        </div>
    );
}

createRoot(document.getElementById("root")!).render(<Harness />);
