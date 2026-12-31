import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { updateCanvasNode, updateCanvasNodes } from "@/lib/canvas/canvas-node-timestamps";
import { repairOverlappingImageBatches } from "@/lib/canvas/canvas-generation-layout";
import { clampDecodedGrowthAgainstNeighbors } from "@/lib/canvas/canvas-node-size";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import { createCanvasMediaOperation } from "./canvas-media-operation";

export const MEDIA_NODE_CONTENT_FLUSH_MS = 120;

export function queueMediaNodeContentUpdate(
    pending: Map<string, (node: CanvasNodeData) => CanvasNodeData>,
    nodeId: string,
    update: (node: CanvasNodeData) => CanvasNodeData,
) {
    const previous = pending.get(nodeId);
    pending.set(nodeId, previous ? (node) => update(previous(node)) : update);
}

export type PassiveMediaNodeChange = { prev: CanvasNodeData; next: CanvasNodeData };

function sameNodeSnapshot(left: CanvasNodeData, right: CanvasNodeData): boolean {
    return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Fold passive DOM decode measurements (`naturalWidth`, `naturalHeight`,
 * `durationMs`, decoded auto-fit) into the editor's observed baseline so they
 * never trigger a post-turn `canvas.document.patch` that breaks Undo (409).
 * User edits on the same node are preserved untouched.
 */
export function foldPassiveMediaUpdates(
    observedNodes: CanvasNodeData[],
    liveNodes: CanvasNodeData[],
    passiveChanges: Map<string, PassiveMediaNodeChange>,
): { nodes: CanvasNodeData[]; changed: boolean; foldedById: Map<string, CanvasNodeData> } {
    const foldedById = new Map<string, CanvasNodeData>();
    if (!passiveChanges.size) return { nodes: observedNodes, changed: false, foldedById };
    const liveById = new Map(liveNodes.map((node) => [node.id, node]));
    let changed = false;
    const nextObservedNodes = observedNodes.map((obsNode) => {
        const change = passiveChanges.get(obsNode.id);
        if (!change) return obsNode;
        const liveNode = liveById.get(obsNode.id);
        if (!liveNode || !sameNodeSnapshot(liveNode, change.next)) return obsNode;
        if (!sameNodeSnapshot(obsNode, change.prev)) return obsNode;
        changed = true;
        foldedById.set(obsNode.id, liveNode);
        return liveNode;
    });
    passiveChanges.clear();
    return { nodes: changed ? nextObservedNodes : observedNodes, changed, foldedById };
}

type UseCanvasNodeContentOptions = {
    canvasId: string;
    nodesRef: { current: CanvasNodeData[] };
    setNodesState: Dispatch<SetStateAction<CanvasNodeData[]>>;
    passiveMediaUpdatesRef?: { current: Map<string, PassiveMediaNodeChange> };
};

export function useCanvasNodeContent({ canvasId, nodesRef, setNodesState, passiveMediaUpdatesRef }: UseCanvasNodeContentOptions) {
    const pendingMediaUpdatesRef = useRef(new Map<string, (node: CanvasNodeData) => CanvasNodeData>());
    const mediaUpdateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const canvasIdRef = useRef(canvasId);
    canvasIdRef.current = canvasId;
    const { lifetime, mountedRef, userScope } = useCanvasOwnerLifetime(canvasId);
    const pendingOwnerRef = useRef<ReturnType<typeof createCanvasMediaOperation> | null>(null);
    const clearPending = useCallback(() => {
        if (mediaUpdateTimerRef.current) clearTimeout(mediaUpdateTimerRef.current);
        mediaUpdateTimerRef.current = null;
        pendingMediaUpdatesRef.current.clear();
        pendingOwnerRef.current = null;
    }, []);
    useLayoutEffect(clearPending, [canvasId, userScope, clearPending]);

    const updateNodeFromContent = useCallback((nodeId: string, update: (node: CanvasNodeData) => CanvasNodeData) => {
        setNodesState((current) => {
            const next = updateCanvasNode(current, nodeId, update);
            nodesRef.current = next;
            return next;
        });
    }, [nodesRef, setNodesState]);

    const updateMediaNodeFromContent = useCallback((nodeId: string, update: (node: CanvasNodeData) => CanvasNodeData) => {
        if (pendingOwnerRef.current && !pendingOwnerRef.current.isCurrent()) clearPending();
        if (!pendingOwnerRef.current) pendingOwnerRef.current = createCanvasMediaOperation(lifetime, canvasId, () => canvasIdRef.current, () => mountedRef.current);
        queueMediaNodeContentUpdate(pendingMediaUpdatesRef.current, nodeId, update);
        if (mediaUpdateTimerRef.current) return;
        const owner = pendingOwnerRef.current;
        mediaUpdateTimerRef.current = setTimeout(() => {
            const updates = pendingMediaUpdatesRef.current;
            pendingMediaUpdatesRef.current = new Map();
            mediaUpdateTimerRef.current = null;
            pendingOwnerRef.current = null;
            if (!updates.size || !owner.isCurrent()) return;
            setNodesState((current) => {
                if (!owner.isCurrent()) return current;
                const next = repairOverlappingImageBatches(
                    clampDecodedGrowthAgainstNeighbors(current, updateCanvasNodes(current, updates)),
                );
                if (passiveMediaUpdatesRef && next !== current) {
                    const currentById = new Map(current.map((node) => [node.id, node]));
                    for (const node of next) {
                        const prev = currentById.get(node.id);
                        if (!prev || prev === node) continue;
                        const existing = passiveMediaUpdatesRef.current.get(node.id);
                        passiveMediaUpdatesRef.current.set(node.id, { prev: existing ? existing.prev : prev, next: node });
                    }
                }
                nodesRef.current = next;
                return next;
            });
        }, MEDIA_NODE_CONTENT_FLUSH_MS);
    }, [nodesRef, setNodesState, canvasId, clearPending, lifetime, mountedRef]);

    useEffect(() => clearPending, [clearPending]);

    const updateNodeMetadataFromContent = useCallback(
        (nodeId: string, patch: CanvasNodeMetadata) => {
            updateNodeFromContent(nodeId, (node) => ({ ...node, metadata: { ...node.metadata, ...patch } }));
        },
        [updateNodeFromContent],
    );

    return {
        updateNodeFromContent,
        updateMediaNodeFromContent,
        updateNodeMetadataFromContent,
    };
}
