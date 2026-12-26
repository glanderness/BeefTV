import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasGenerationMode } from "@/types/canvas";

export type RegionRunPlan = {
    regionId: string;
    runnableNodeIds: string[];
    waves: string[][];
    totalCount: number;
    pendingCount: number;
    blockedSlotTitles?: string[];
};

export function isUnfilledTemplateSlotNode(node: CanvasNodeData): boolean {
    if (!node.metadata?.templateSlot) return false;
    if (node.metadata.templateSlotKind === "entity" || node.metadata.workflowKind === "character") {
        return !String(node.metadata.characterAssetId || "").trim();
    }
    if (node.type === CanvasNodeType.Text) {
        return !String(node.metadata.content || node.metadata.prompt || "").trim();
    }
    return !String(node.metadata.storageKey || node.metadata.content || node.metadata.providerAsset?.uri || "").trim();
}

export function collectUnfilledTemplateSlotTitles(
    targetNodeIds: Iterable<string>,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
): string[] {
    const targetSet = new Set(targetNodeIds);
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const titles: string[] = [];
    const seen = new Set<string>();
    for (const conn of connections) {
        if (!targetSet.has(conn.toNodeId)) continue;
        const src = nodeById.get(conn.fromNodeId);
        if (!src || !isUnfilledTemplateSlotNode(src) || seen.has(src.id)) continue;
        seen.add(src.id);
        titles.push(src.title || "未命名槽位");
    }
    return titles;
}

export function resolveRegionNodeGenerationMode(node: CanvasNodeData): CanvasGenerationMode | null {
    if (node.type === CanvasNodeType.Image) return "image";
    if (node.type === CanvasNodeType.Video) return "video";
    if (node.type === CanvasNodeType.Audio) return "audio";
    if (node.type === CanvasNodeType.Text) return "text";
    return null;
}

export function resolveRegionNodePrompt(node: CanvasNodeData): string {
    return String(node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim();
}

export function isRunnableRegionChildNode(node: CanvasNodeData, incomingNodeIds: ReadonlySet<string>): boolean {
    const mode = resolveRegionNodeGenerationMode(node);
    if (!mode) return false;
    if (node.metadata?.locked) return false;
    const origin = node.metadata?.resultOrigin;
    if (origin === "upload" || origin === "library" || origin === "imported" || origin === "derived") return false;
    // Completed generated nodes stay re-runnable (e.g. re-running a group after editing prompts or rolling another take);
    // only static/non-generated result nodes without generation origin are excluded.
    if (
        node.metadata?.nodeRole === "result"
        && origin !== "generated"
        && node.metadata?.generationResultPlacement !== "replace-node"
    ) {
        return false;
    }
    const prompt = resolveRegionNodePrompt(node);
    if (prompt.length > 0) return true;
    // Allow generator nodes that have upstream connections inside or entering the region
    return mode !== "text" && incomingNodeIds.has(node.id);
}

/**
 * Computes deterministic topological execution waves for any set of runnable generator nodes.
 * Unconnected nodes run in parallel in wave 1; connected nodes run upstream-to-downstream.
 * Any cycles are broken cleanly by left-to-right, top-to-bottom canvas reading order.
 */
export function collectRunnableNodesPlan(
    targetNodeIds: Iterable<string>,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    scopeId = "selection",
): RegionRunPlan {
    const targetSet = new Set(targetNodeIds);
    const safeNodes = Array.isArray(nodes) ? nodes : [];
    const safeConnections = Array.isArray(connections) ? connections : [];
    const candidates = safeNodes.filter((node) => targetSet.has(node.id));
    const incomingSet = new Set(safeConnections.map((conn) => conn.toNodeId));
    const runnable = candidates
        .filter((node) => isRunnableRegionChildNode(node, incomingSet))
        .sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y);

    if (runnable.length === 0) {
        return { regionId: scopeId, runnableNodeIds: [], waves: [], totalCount: 0, pendingCount: 0 };
    }

    const runnableById = new Map(runnable.map((node) => [node.id, node]));
    const inDegree = new Map<string, number>();
    const outgoing = new Map<string, string[]>();
    for (const node of runnable) {
        inDegree.set(node.id, 0);
        outgoing.set(node.id, []);
    }

    for (const conn of safeConnections) {
        if (conn.fromNodeId === conn.toNodeId) continue;
        if (!runnableById.has(conn.fromNodeId) || !runnableById.has(conn.toNodeId)) continue;
        const targets = outgoing.get(conn.fromNodeId)!;
        if (!targets.includes(conn.toNodeId)) {
            targets.push(conn.toNodeId);
            inDegree.set(conn.toNodeId, (inDegree.get(conn.toNodeId) || 0) + 1);
        }
    }

    const remaining = new Set(runnable.map((node) => node.id));
    const waves: string[][] = [];

    const sortByReadingOrder = (ids: string[]) =>
        ids.sort((a, b) => {
            const na = runnableById.get(a)!;
            const nb = runnableById.get(b)!;
            return na.position.x - nb.position.x || na.position.y - nb.position.y;
        });

    while (remaining.size > 0) {
        const ready = sortByReadingOrder([...remaining].filter((id) => (inDegree.get(id) || 0) === 0));
        const wave = ready.length > 0 ? ready : [sortByReadingOrder([...remaining])[0]];
        waves.push(wave);
        for (const id of wave) {
            remaining.delete(id);
            for (const nextId of outgoing.get(id) || []) {
                if (remaining.has(nextId)) {
                    inDegree.set(nextId, Math.max(0, (inDegree.get(nextId) || 0) - 1));
                }
            }
        }
    }

    const runnableNodeIds = waves.flat();
    const pendingCount = runnable.filter((node) => node.metadata?.status !== "success").length;
    const blockedSlotTitles = collectUnfilledTemplateSlotTitles(runnableNodeIds, safeNodes, safeConnections);
    return {
        regionId: scopeId,
        runnableNodeIds,
        waves,
        totalCount: runnableNodeIds.length,
        pendingCount,
        ...(blockedSlotTitles.length > 0 ? { blockedSlotTitles } : {}),
    };
}

/**
 * Computes deterministic topological execution waves for runnable generator nodes inside a canvas group.
 */
export function collectRunnableRegionPlan(
    regionId: string,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
): RegionRunPlan {
    const childIds = nodes.filter((node) => node.parentId === regionId).map((node) => node.id);
    return collectRunnableNodesPlan(childIds, nodes, connections, regionId);
}
