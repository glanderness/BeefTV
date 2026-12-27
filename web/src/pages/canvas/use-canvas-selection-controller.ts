import { useCallback, useEffect, useRef, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type SetStateAction } from "react";

import { applyCanvasNodeDragPreview, applyCanvasNodeSelectionPreview, applyCanvasSelectionPreview } from "@/lib/canvas/canvas-live-viewport";
import { calculateNodeAlignment, createNodeAlignmentContext, sameStringSet, type NodeAlignmentContext } from "@/lib/canvas/canvas-project-domain";
import { applyFrameDrop, buildCanvasFrameDropIndex, findFrameDropTargetFromIndex, getFrameChildIds, getFrameChildren, isFrameNode } from "@/lib/canvas/canvas-frame";
import { blurActiveCanvasTextInput } from "@/lib/canvas/canvas-keyboard-scope";
import { useCanvasEdgeAutoPan } from "./use-canvas-edge-auto-pan";
import { applyCanvasSelectionStrategy, canvasSelectionHitsBounds, createCanvasSelectionBounds, createCanvasSelectionSpatialIndexCache, resolveCanvasSelectionHitMode, resolveCanvasSelectionPreviewDelta, resolveCanvasSelectionStrategy } from "@/lib/canvas/canvas-selection";
import { canvasNodeBounds } from "@/lib/canvas/canvas-spatial-index";
import { useCanvasPickConnectStore } from "@/lib/canvas/canvas-text-mention";
import type { CanvasNodeData, Position, SelectionBox, ViewportTransform } from "@/types/canvas";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";

type UseCanvasSelectionControllerOptions = {
    pageUi: CanvasPageUiStoreHook;
    projectId: string;
    containerRef: RefObject<HTMLDivElement | null>;
    nodesRef: { current: CanvasNodeData[] };
    viewportRef: { current: ViewportTransform };
    selectedNodeIdsRef: { current: Set<string> };
    historyPausedRef: { current: boolean };
    screenToCanvas: (clientX: number, clientY: number) => Position;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    cancelPendingConnectionCreate: () => void;
    onCanvasSelectionStart: () => void;
    onNodeInteractionStart: (selectionModifier: boolean) => void;
    onNodeBringToFront?: (nodeId: string) => void;
    onNodeClick: (node: CanvasNodeData) => void;
    onNodeDragEnd?: (nodeId: string) => void;
    onAltDragDuplicate?: (nodeIds: string[], delta: Position) => void;
    onBatchConnectionTarget?: (event: ReactMouseEvent | ReactPointerEvent, nodeId: string) => boolean;
    onLinkedFolderDrop?: (folder: CanvasNodeData, nodes: CanvasNodeData[]) => void;
    onNodeDrop?: (nodeIds: string[], point: Position, clientPoint?: Position) => boolean;
    onNodeDropTarget?: (nodeIds: string[], point: Position, clientPoint?: Position) => string | undefined;
    panViewportBy?: (dx: number, dy: number) => void;
    commitLiveViewport?: () => void;
    canAutoPanAt?: (clientX: number, clientY: number) => boolean;
    onFrameDragBlocked?: (reason: string) => void;
    onFrameDetached?: (info: { count: number; removedEmptyCount: number }) => void;
    onDeselect: () => void;
    snapToGrid?: boolean;
};

type DragState = {
    isDraggingNode: boolean;
    hasMoved: boolean;
    altDuplicate?: boolean;
    openPanelOnClick: boolean;
    startX: number;
    startY: number;
    startWorldX: number;
    startWorldY: number;
    lastClientX: number;
    lastClientY: number;
    draggedNodeIds: string[];
    draggedRenderNodeIds: string[];
    draggedRenderNodeIdSet: Set<string>;
    initialSelectedNodes: Array<{ id: string; x: number; y: number }>;
};

type SelectionGestureState =
    | { phase: "idle" }
    | { phase: "pending" | "selecting"; initialSelection: Set<string>; selection: SelectionBox };

const EMPTY_DRAG_STATE: DragState = {
    isDraggingNode: false,
    hasMoved: false,
    altDuplicate: false,
    openPanelOnClick: true,
    startX: 0,
    startY: 0,
    startWorldX: 0,
    startWorldY: 0,
    lastClientX: 0,
    lastClientY: 0,
    draggedNodeIds: [],
    draggedRenderNodeIds: [],
    draggedRenderNodeIdSet: new Set(),
    initialSelectedNodes: [],
};

function snapCanvasOffsetToGrid(offset: Position, anchor: { x: number; y: number }, gridSize: number): Position {
    return {
        x: Math.round((anchor.x + offset.x) / gridSize) * gridSize - anchor.x,
        y: Math.round((anchor.y + offset.y) / gridSize) * gridSize - anchor.y,
    };
}

export function useCanvasSelectionController({
    pageUi,
    projectId,
    containerRef,
    nodesRef,
    viewportRef,
    selectedNodeIdsRef,
    historyPausedRef,
    screenToCanvas,
    setNodes,
    cancelPendingConnectionCreate,
    onCanvasSelectionStart,
    onNodeInteractionStart,
    onNodeBringToFront,
    onNodeClick,
    onNodeDragEnd,
    onAltDragDuplicate,
    onBatchConnectionTarget,
    onLinkedFolderDrop,
    onNodeDrop,
    onNodeDropTarget,
    panViewportBy,
    commitLiveViewport,
    canAutoPanAt,
    onFrameDragBlocked,
    onFrameDetached,
    onDeselect,
    snapToGrid = false,
}: UseCanvasSelectionControllerOptions) {
    const { updateEdgeAutoPan, stopEdgeAutoPan } = useCanvasEdgeAutoPan({
        containerRef,
        panViewportBy,
        commitLiveViewport,
        canAutoPanAt,
    });
    const dragFrameRef = useRef<number | null>(null);
    const alignmentContextRef = useRef<NodeAlignmentContext | null>(null);
    const lastFrameDropCheckRef = useRef(0);
    const selectionFrameRef = useRef<number | null>(null);
    const selectionBoundsElementRef = useRef<HTMLDivElement>(null);
    const selectionSpatialIndexCacheRef = useRef(createCanvasSelectionSpatialIndexCache());
    const pendingSelectionClientPointRef = useRef<Position | null>(null);
    const selectionGestureRef = useRef<SelectionGestureState>({ phase: "idle" });
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<DragState>({ ...EMPTY_DRAG_STATE });
    const frameDropIndexRef = useRef(buildCanvasFrameDropIndex([]));
    const draggedNodesRef = useRef<CanvasNodeData[]>([]);
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [frameDropTargetId, setFrameDropTargetId] = useState<string | null>(null);
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [nodeDropTargetId, setNodeDropTargetId] = useState<string | undefined>();
    const [dragPreview, setDragPreview] = useState<{ x: number; y: number; nodeIds: Set<string> } | null>(null);
    const [alignmentGuides, setAlignmentGuides] = useState<{ vertical?: number; horizontal?: number }>({});

    const resetSelectionBox = useCallback(() => {
        selectionGestureRef.current = { phase: "idle" };
        pendingSelectionClientPointRef.current = null;
        if (selectionFrameRef.current) cancelAnimationFrame(selectionFrameRef.current);
        selectionFrameRef.current = null;
        applyCanvasNodeSelectionPreview(containerRef.current, null);
        setSelectionBox(null);
    }, [containerRef]);

    const cancelSelectionBox = useCallback(() => {
        stopEdgeAutoPan({ commit: true });
        const gesture = selectionGestureRef.current;
        const initialSelection = gesture.phase === "selecting" ? gesture.initialSelection : null;
        resetSelectionBox();
        if (!initialSelection) return;
        const restoredSelection = new Set(initialSelection);
        if (sameStringSet(restoredSelection, selectedNodeIdsRef.current)) return;
        selectedNodeIdsRef.current = restoredSelection;
        pageUi.getState().setSelectedNodeIds(restoredSelection);
    }, [pageUi, projectId, resetSelectionBox, selectedNodeIdsRef, stopEdgeAutoPan]);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        cancelSelectionBox();
        const emptySelection = new Set<string>();
        selectedNodeIdsRef.current = emptySelection;
        pageUi.getState().setSelectedNodeIds(emptySelection);
        pageUi.getState().setSelectedConnectionId(null);
        onDeselect();
    }, [pageUi, projectId, cancelPendingConnectionCreate, cancelSelectionBox, onDeselect, selectedNodeIdsRef]);

    const handleCanvasMouseDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
        cancelPendingConnectionCreate();
        onCanvasSelectionStart();
        if (event.button !== 0) return;
        const world = screenToCanvas(event.clientX, event.clientY);
        const strategy = resolveCanvasSelectionStrategy(event);
        const initialSelection = new Set(selectedNodeIdsRef.current);
        const nextSelectionBox: SelectionBox = {
            startWorldX: world.x,
            startWorldY: world.y,
            currentWorldX: world.x,
            currentWorldY: world.y,
            strategy,
            hitMode: "intersect",
            initialSelectedNodeIds: Array.from(initialSelection),
        };
        selectionGestureRef.current = { phase: "pending", initialSelection, selection: nextSelectionBox };
        selectionSpatialIndexCacheRef.current.get(nodesRef.current);
        pageUi.getState().setSelectedConnectionId(null);
    }, [pageUi, projectId, cancelPendingConnectionCreate, nodesRef, onCanvasSelectionStart, screenToCanvas, selectedNodeIdsRef]);

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent | ReactPointerEvent, nodeId: string) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        if (onBatchConnectionTarget?.(event, nodeId)) return;
        const currentNodes = nodesRef.current;
        const clickedNode = currentNodes.find((node) => node.id === nodeId);
        const pickTargetId = useCanvasPickConnectStore.getState().pickConnectTargetNodeId;
        if (pickTargetId && pickTargetId !== nodeId && pickTargetId === pageUi.getState().dialogNodeId) {
            // Only source nodes are picked. The prompt's own node can still be dragged.
            blurActiveCanvasTextInput(event.target);
            event.preventDefault();
            if (clickedNode) onNodeClick(clickedNode);
            return;
        }
        // Paint order is session-local UI state. Update it once at the start
        // of a real node interaction so dragging also survives deselection.
        onNodeBringToFront?.(nodeId);
        pageUi.getState().setSelectedConnectionId(null);
        const nextSelected = new Set(selectedNodeIdsRef.current);
        const isAltDuplicate = event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey && !clickedNode?.metadata?.locked;
        const isSubtractClick = event.altKey && !isAltDuplicate;
        const isMultiSelectClick = !isSubtractClick && (event.shiftKey || event.metaKey || event.ctrlKey);
        const isSelectionModifier = isSubtractClick || isMultiSelectClick;
        onNodeInteractionStart(isSelectionModifier);

        if (isSubtractClick) nextSelected.delete(nodeId);
        else if (isMultiSelectClick) {
            if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
            else nextSelected.add(nodeId);
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }

        selectedNodeIdsRef.current = nextSelected;
        pageUi.getState().setSelectedNodeIds(nextSelected);
        if (isSelectionModifier && !nextSelected.has(nodeId)) {
            dragRef.current = { ...EMPTY_DRAG_STATE, openPanelOnClick: false };
            return;
        }

        if (clickedNode?.metadata?.locked) {
            dragRef.current = { ...EMPTY_DRAG_STATE };
            onNodeClick(clickedNode);
            return;
        }

        const blockedFrameIds = new Set<string>();
        currentNodes.forEach((node) => {
            if (!nextSelected.has(node.id) || node.metadata?.locked || !isFrameNode(node)) return;
            if (getFrameChildren(node.id, currentNodes).some((child) => child.metadata?.locked)) {
                blockedFrameIds.add(node.id);
            }
        });
        if (blockedFrameIds.size > 0 && blockedFrameIds.has(nodeId)) {
            dragRef.current = { ...EMPTY_DRAG_STATE };
            onFrameDragBlocked?.("分组内含锁定节点，请先解锁再移动分组");
            if (clickedNode) onNodeClick(clickedNode);
            return;
        }
        const draggedNodeIds = currentNodes.filter((node) => nextSelected.has(node.id) && !node.metadata?.locked && !blockedFrameIds.has(node.id) && !(node.parentId && nextSelected.has(node.parentId))).map((node) => node.id);
        const dragIds = new Set(draggedNodeIds);
        currentNodes.forEach((node) => {
            if (dragIds.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => dragIds.add(childId));
            if (dragIds.has(node.id) && isFrameNode(node)) getFrameChildIds(node.id, currentNodes).forEach((childId) => dragIds.add(childId));
        });
        currentNodes.forEach((node) => {
            if (dragIds.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => dragIds.add(childId));
        });
        const initialSelectedNodes = currentNodes.filter((node) => dragIds.has(node.id) && !node.metadata?.locked).map((node) => ({ id: node.id, x: node.position.x, y: node.position.y }));
        if (!initialSelectedNodes.length) return;

        frameDropIndexRef.current = buildCanvasFrameDropIndex(currentNodes);
        draggedNodesRef.current = currentNodes.filter((node) => dragIds.has(node.id) && !node.metadata?.locked);
        const draggedRenderNodeIds = initialSelectedNodes.map((item) => item.id);
        const draggedRenderNodeIdSet = new Set(draggedRenderNodeIds);
        const startWorld = screenToCanvas(event.clientX, event.clientY);
        dragRef.current = { isDraggingNode: true, hasMoved: false, altDuplicate: isAltDuplicate, openPanelOnClick: !isMultiSelectClick, startX: event.clientX, startY: event.clientY, startWorldX: startWorld.x, startWorldY: startWorld.y, lastClientX: event.clientX, lastClientY: event.clientY, draggedNodeIds, draggedRenderNodeIds, draggedRenderNodeIdSet, initialSelectedNodes };
        historyPausedRef.current = true;
        nodeDraggingRef.current = true;
        alignmentContextRef.current = createNodeAlignmentContext(currentNodes, initialSelectedNodes);
        lastFrameDropCheckRef.current = 0;
        setIsNodeDragging(true);
        if (containerRef.current) containerRef.current.dataset.canvasNodeDragging = "true";
        setAlignmentGuides({});
        setDragPreview({ x: 0, y: 0, nodeIds: draggedRenderNodeIdSet });
        applyCanvasNodeDragPreview(containerRef.current, { x: 0, y: 0, nodeIds: draggedRenderNodeIdSet });
    }, [pageUi, projectId, containerRef, historyPausedRef, nodesRef, onBatchConnectionTarget, onFrameDragBlocked, onNodeBringToFront, onNodeClick, onNodeInteractionStart, screenToCanvas, selectedNodeIdsRef]);

    const applyNodeDragAtClientPoint = useCallback((clientX: number, clientY: number) => {
        if (!dragRef.current.isDraggingNode) return;
        const world = screenToCanvas(clientX, clientY);
        const latestRaw = { x: world.x - dragRef.current.startWorldX, y: world.y - dragRef.current.startWorldY };
        const aligned = calculateNodeAlignment(alignmentContextRef.current, latestRaw, 7 / viewportRef.current.k);
        const latest = aligned.offset;
        const now = performance.now();
        if (now - lastFrameDropCheckRef.current >= 100) {
            lastFrameDropCheckRef.current = now;
            const draggedNodeIds = new Set(dragRef.current.draggedNodeIds);
            setFrameDropTargetId(findFrameDropTargetFromIndex(frameDropIndexRef.current, draggedNodesRef.current, draggedNodeIds, latest));
            setNodeDropTargetId(onNodeDropTarget?.(dragRef.current.draggedNodeIds, world, { x: clientX, y: clientY }));
        }
        applyCanvasNodeDragPreview(containerRef.current, {
            x: latest.x,
            y: latest.y,
            nodeIds: dragRef.current.draggedRenderNodeIdSet,
        });
        const nextGuides = dragRef.current.hasMoved ? aligned.guides : {};
        setAlignmentGuides((current) => current.vertical === nextGuides.vertical && current.horizontal === nextGuides.horizontal ? current : nextGuides);
    }, [containerRef, onNodeDropTarget, screenToCanvas, viewportRef]);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (dragFrameRef.current) {
            cancelAnimationFrame(dragFrameRef.current);
            dragFrameRef.current = null;
        }
        stopEdgeAutoPan({ commit: true });
        if (!dragRef.current.isDraggingNode) return;
        const shouldOpenPanelOnClick = dragRef.current.openPanelOnClick;
        const wasClick = shouldOpenPanelOnClick && !dragRef.current.hasMoved && dragRef.current.draggedNodeIds.length === 1;
        const clickedNodeId = dragRef.current.draggedNodeIds[0];
        const currentViewport = viewportRef.current;
        const rawOffset = clientX == null || clientY == null
            ? { x: 0, y: 0 }
            : (() => {
                const world = screenToCanvas(clientX, clientY);
                return { x: world.x - dragRef.current.startWorldX, y: world.y - dragRef.current.startWorldY };
            })();
        const initialPositions = dragRef.current.initialSelectedNodes;
        const initialById = new Map(initialPositions.map((item) => [item.id, item]));
        const alignedOffset = calculateNodeAlignment(alignmentContextRef.current, rawOffset, 7 / currentViewport.k).offset;
        const { x: dx, y: dy } = snapToGrid
            ? snapCanvasOffsetToGrid(alignedOffset, initialPositions[0], 16)
            : alignedOffset;

        historyPausedRef.current = false;
        nodeDraggingRef.current = false;
        applyCanvasNodeDragPreview(containerRef.current, null);
        delete containerRef.current?.dataset.canvasNodeDragging;
        setIsNodeDragging(false);
        setDragPreview(null);
        setAlignmentGuides({});
        const cancelled = clientX == null || clientY == null;
        const consumed = !cancelled && !dragRef.current.altDuplicate && dragRef.current.hasMoved && onNodeDrop?.(dragRef.current.draggedNodeIds, screenToCanvas(clientX, clientY), { x: clientX, y: clientY });
        if (!cancelled && dragRef.current.hasMoved && !consumed) {
            if (dragRef.current.altDuplicate && onAltDragDuplicate) {
                const restored = nodesRef.current.map((node) => {
                    const initial = initialById.get(node.id);
                    return initial && (node.position.x !== initial.x || node.position.y !== initial.y) ? { ...node, position: { x: initial.x, y: initial.y } } : node;
                });
                nodesRef.current = restored;
                setNodes(restored);
                onAltDragDuplicate(dragRef.current.draggedNodeIds, { x: dx, y: dy });
            } else {
                const draggedNodeIds = new Set(dragRef.current.draggedNodeIds);
                const positioned = nodesRef.current.map((node) => {
                    const initial = initialById.get(node.id);
                    return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                });
                const targetId = findFrameDropTargetFromIndex(frameDropIndexRef.current, draggedNodesRef.current, draggedNodeIds, { x: dx, y: dy });
                const target = targetId ? positioned.find((node) => node.id === targetId) : undefined;
                const linkedFolder = target?.metadata?.folder?.assetFolderId ? target : undefined;
                const nextNodes = linkedFolder ? positioned : applyFrameDrop(positioned, draggedNodeIds, targetId);
                // 素材库文件夹只建立归档关系，不把画布节点变成其本地子节点。
                setNodes(nextNodes);
                if (!linkedFolder) {
                    const detachedCount = positioned.filter((node) => draggedNodeIds.has(node.id) && node.parentId && !nextNodes.find((item) => item.id === node.id)?.parentId).length;
                    const prevFrameIds = new Set(positioned.filter(isFrameNode).map((node) => node.id));
                    const nextFrameIds = new Set(nextNodes.filter(isFrameNode).map((node) => node.id));
                    let removedEmptyCount = 0;
                    prevFrameIds.forEach((id) => {
                        if (!nextFrameIds.has(id)) removedEmptyCount += 1;
                    });
                    if (detachedCount > 0 || removedEmptyCount > 0) {
                        onFrameDetached?.({ count: detachedCount, removedEmptyCount });
                    }
                }
                if (linkedFolder) onLinkedFolderDrop?.(linkedFolder, positioned.filter((node) => draggedNodeIds.has(node.id)));
                if (clickedNodeId) onNodeDragEnd?.(clickedNodeId);
            }
        }
        setFrameDropTargetId(null);
        setNodeDropTargetId(undefined);
        alignmentContextRef.current = null;
        draggedNodesRef.current = [];
        dragRef.current = { ...EMPTY_DRAG_STATE };
        if (wasClick && clickedNodeId) {
            const clickedNode = nodesRef.current.find((node) => node.id === clickedNodeId);
            if (clickedNode) onNodeClick(clickedNode);
        }
    }, [containerRef, historyPausedRef, nodesRef, onAltDragDuplicate, onFrameDetached, onLinkedFolderDrop, onNodeClick, onNodeDragEnd, onNodeDrop, screenToCanvas, setNodes, snapToGrid, stopEdgeAutoPan, viewportRef]);

    const handleNodeDragMove = useCallback((event: MouseEvent | PointerEvent) => {
        if (!dragRef.current.isDraggingNode) return;
        dragRef.current.lastClientX = event.clientX;
        dragRef.current.lastClientY = event.clientY;
        if (Math.abs(event.clientX - dragRef.current.startX) > 3 || Math.abs(event.clientY - dragRef.current.startY) > 3) dragRef.current.hasMoved = true;
        updateEdgeAutoPan(event.clientX, event.clientY, applyNodeDragAtClientPoint, dragRef.current.hasMoved);
        if (dragFrameRef.current) return;
        dragFrameRef.current = requestAnimationFrame(() => {
            dragFrameRef.current = null;
            applyNodeDragAtClientPoint(dragRef.current.lastClientX, dragRef.current.lastClientY);
        });
    }, [applyNodeDragAtClientPoint, updateEdgeAutoPan]);

    const updateSelectionPreview = useCallback((world: Position, commit: boolean) => {
        let gesture = selectionGestureRef.current;
        if (gesture.phase === "idle") return false;
        let selection = gesture.selection;
        if (gesture.phase === "pending") {
            const threshold = 4 / viewportRef.current.k;
            if (Math.hypot(world.x - selection.startWorldX, world.y - selection.startWorldY) < threshold) return false;
            selection = { ...selection, currentWorldX: world.x, currentWorldY: world.y, hitMode: resolveCanvasSelectionHitMode(selection.startWorldX, world.x) };
            gesture = { phase: "selecting", initialSelection: gesture.initialSelection, selection };
            selectionGestureRef.current = gesture;
            // React only learns that a gesture exists. All subsequent geometry
            // and node feedback stays outside React until pointer-up.
            setSelectionBox(selection);
        }
        const bounds = createCanvasSelectionBounds(selection.startWorldX, selection.startWorldY, world.x, world.y);
        selection = { ...selection, currentWorldX: world.x, currentWorldY: world.y, hitMode: resolveCanvasSelectionHitMode(selection.startWorldX, world.x) };
        selectionGestureRef.current = { phase: "selecting", initialSelection: gesture.initialSelection, selection };
        applyCanvasSelectionPreview(containerRef.current, selection);
        const queryBounds = { ...bounds, right: Math.max(bounds.right, bounds.left + 0.01), bottom: Math.max(bounds.bottom, bounds.top + 0.01) };
        const hitNodeIds = new Set(selectionSpatialIndexCacheRef.current
            .get(nodesRef.current)
            .query(queryBounds)
            .filter((node) => canvasSelectionHitsBounds(queryBounds, canvasNodeBounds(node), selection.hitMode))
            .map((node) => node.id));
        applyCanvasNodeSelectionPreview(containerRef.current, resolveCanvasSelectionPreviewDelta(gesture.initialSelection, hitNodeIds, selection.strategy));
        if (!commit) return true;
        const nextSelected = applyCanvasSelectionStrategy(gesture.initialSelection, hitNodeIds, selection.strategy);
        if (!sameStringSet(nextSelected, selectedNodeIdsRef.current)) {
            selectedNodeIdsRef.current = nextSelected;
            pageUi.getState().setSelectedNodeIds(nextSelected);
        }
        return true;
    }, [pageUi, projectId, containerRef, nodesRef, selectedNodeIdsRef, viewportRef]);

    const handlePointerMove = useCallback((event: PointerEvent) => {
        if (dragRef.current.isDraggingNode) {
            handleNodeDragMove(event);
            return;
        }
        const currentGesture = selectionGestureRef.current;
        if (currentGesture.phase === "idle") return;
        pendingSelectionClientPointRef.current = { x: event.clientX, y: event.clientY };
        updateEdgeAutoPan(
            event.clientX,
            event.clientY,
            (x, y) => {
                updateSelectionPreview(screenToCanvas(x, y), false);
            },
            currentGesture.phase === "selecting",
        );
        if (selectionFrameRef.current) return;
        selectionFrameRef.current = requestAnimationFrame(() => {
            selectionFrameRef.current = null;
            const point = pendingSelectionClientPointRef.current;
            if (point) updateSelectionPreview(screenToCanvas(point.x, point.y), false);
        });
    }, [handleNodeDragMove, screenToCanvas, updateEdgeAutoPan, updateSelectionPreview]);

    const finishSelection = useCallback((clientX: number, clientY: number) => {
        stopEdgeAutoPan({ commit: true });
        const gesture = selectionGestureRef.current;
        const hadPendingSelection = gesture.phase !== "idle";
        const strategy = gesture.phase === "idle" ? null : gesture.selection.strategy;
        if (selectionFrameRef.current) cancelAnimationFrame(selectionFrameRef.current);
        selectionFrameRef.current = null;
        const wasSelection = hadPendingSelection && updateSelectionPreview(screenToCanvas(clientX, clientY), true);
        resetSelectionBox();
        if (hadPendingSelection && !wasSelection && strategy === "replace") deselectCanvas();
    }, [deselectCanvas, resetSelectionBox, screenToCanvas, stopEdgeAutoPan, updateSelectionPreview]);

    // 重渲染只更新回调，不能拆掉进行中的手势监听并清除 iframe 保护层 / 待执行帧。
    const gestureHandlersRef = useRef({ finishNodeDrag, finishSelection, cancelSelectionBox, handleNodeDragMove, handlePointerMove });
    useEffect(() => {
        gestureHandlersRef.current = { finishNodeDrag, finishSelection, cancelSelectionBox, handleNodeDragMove, handlePointerMove };
    });

    useEffect(() => {
        const handleMouseUp = (event: MouseEvent) => {
            gestureHandlersRef.current.finishNodeDrag(event.clientX, event.clientY);
        };
        const handlePointerUp = (event: PointerEvent) => {
            gestureHandlersRef.current.finishNodeDrag(event.clientX, event.clientY);
            gestureHandlersRef.current.finishSelection(event.clientX, event.clientY);
        };
        const cancel = () => {
            gestureHandlersRef.current.finishNodeDrag();
            gestureHandlersRef.current.cancelSelectionBox();
        };
        const onMouseMove = (event: MouseEvent) => gestureHandlersRef.current.handleNodeDragMove(event);
        const onPointerMove = (event: PointerEvent) => gestureHandlersRef.current.handlePointerMove(event);
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseup", handleMouseUp);
        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancel);
        window.addEventListener("blur", cancel);
        return () => {
            if (dragFrameRef.current) cancelAnimationFrame(dragFrameRef.current);
            if (selectionFrameRef.current) cancelAnimationFrame(selectionFrameRef.current);
            applyCanvasNodeDragPreview(containerRef.current, null);
            delete containerRef.current?.dataset.canvasNodeDragging;
            window.removeEventListener("mousemove", onMouseMove);
            window.removeEventListener("mouseup", handleMouseUp);
            window.removeEventListener("pointermove", onPointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancel);
            window.removeEventListener("blur", cancel);
        };
    }, [containerRef]);

    return {
        alignmentGuides,
        cancelSelectionBox,
        deselectCanvas,
        dragPreview,
        frameDropTargetId,
        nodeDropTargetId,
        handleCanvasMouseDown,
        handleNodeMouseDown,
        isNodeDragging,
        nodeDraggingRef,
        selectionBoundsElementRef,
        selectionBox,
    };
}
