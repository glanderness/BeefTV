import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";
import { buildCanvasSpatialIndex, canvasNodeBounds, type CanvasSpatialIndex } from "@/lib/canvas/canvas-spatial-index";

export const FRAME_CHILD_HEADER_CLEARANCE = 28;
export const FRAME_HEADER_HEIGHT = 36;
export const FRAME_PADDING = 28;
export const FRAME_TOP_PADDING = FRAME_CHILD_HEADER_CLEARANCE + FRAME_PADDING;
export const FRAME_COLLAPSED_WIDTH = 240;
export const FRAME_COLLAPSED_HEIGHT = 144;
export const FOLDER_COLLAPSED_WIDTH = 360;
export const FOLDER_COLLAPSED_HEIGHT = 280;

export function isFrameNode(node?: CanvasNodeData | null): node is CanvasNodeData & { type: CanvasNodeType.Frame | CanvasNodeType.Workflow } {
    return node?.type === CanvasNodeType.Frame || node?.type === CanvasNodeType.Workflow;
}

export function isCanvasFolderNode(node?: CanvasNodeData | null) {
    return isFrameNode(node) && Boolean(node.metadata?.folder);
}

export function isLocalCanvasRegion(node?: CanvasNodeData | null) {
    return isFrameNode(node) && !node.metadata?.folder?.assetFolderId;
}

export function isExpandableLocalRegion(node?: CanvasNodeData | null) {
    return Boolean(
        node
        && isLocalCanvasRegion(node)
        && node.type !== CanvasNodeType.Workflow
        && !node.metadata?.frame?.collapsed
        && !node.metadata?.locked,
    );
}

export function canFrameContain(node: CanvasNodeData) {
    return !isFrameNode(node);
}

export function canFolderContain(node: CanvasNodeData) {
    return !isFrameNode(node);
}

export function canLinkedFolderArchive(node: CanvasNodeData) {
    return (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio || node.type === CanvasNodeType.Text) && Boolean(node.metadata?.assetId || node.metadata?.content?.trim());
}

export function getFrameChildren(frameId: string, nodes: CanvasNodeData[]) {
    return nodes.filter((node) => node.parentId === frameId);
}

export function getFrameChildIds(frameId: string, nodes: CanvasNodeData[]) {
    return new Set(getFrameChildren(frameId, nodes).map((node) => node.id));
}

export function getCollapsedParentFrame(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    if (!node.parentId) return null;
    const frame = nodes.find((item) => item.id === node.parentId && isFrameNode(item));
    return frame?.metadata?.frame?.collapsed ? frame : null;
}

export function isNodeHiddenByCollapsedFrame(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    return Boolean(getCollapsedParentFrame(node, nodes));
}

export function findFrameDropTarget(nodes: CanvasNodeData[], draggedNodeIds: Set<string>) {
    const dragged = nodes.filter((node) => draggedNodeIds.has(node.id));
    if (!dragged.length) return null;

    const childrenByFrame = new Map<string, CanvasNodeData[]>();
    for (const node of nodes) {
        if (!node.parentId) continue;
        const list = childrenByFrame.get(node.parentId);
        if (list) list.push(node);
        else childrenByFrame.set(node.parentId, [node]);
    }

    return (
        [...nodes]
            .reverse()
            .find((frame) => {
                if (!isFrameNode(frame)) return false;
                const bounds = resolveEffectiveFrameBounds(frame, childrenByFrame.get(frame.id) || []);
                const effectiveFrame = bounds.x === frame.position.x && bounds.y === frame.position.y && bounds.width === frame.width && bounds.height === frame.height
                    ? frame
                    : { ...frame, position: { x: bounds.x, y: bounds.y }, width: bounds.width, height: bounds.height };
                return isValidFrameDropTarget(effectiveFrame, dragged, draggedNodeIds);
            })?.id || null
    );
}

export type CanvasFrameDropIndex = CanvasSpatialIndex<CanvasNodeData>;

export function buildCanvasFrameDropIndex(nodes: CanvasNodeData[]): CanvasFrameDropIndex {
    const childrenByFrame = new Map<string, CanvasNodeData[]>();
    for (const node of nodes) {
        if (!node.parentId) continue;
        const list = childrenByFrame.get(node.parentId);
        if (list) list.push(node);
        else childrenByFrame.set(node.parentId, [node]);
    }
    return buildCanvasSpatialIndex(
        nodes.filter(isFrameNode).map((node) => {
            const bounds = resolveEffectiveFrameBounds(node, childrenByFrame.get(node.id) || []);
            const indexedNode = bounds.x === node.position.x && bounds.y === node.position.y && bounds.width === node.width && bounds.height === node.height
                ? node
                : { ...node, position: { x: bounds.x, y: bounds.y }, width: bounds.width, height: bounds.height };
            return { id: node.id, bounds: canvasNodeBounds(indexedNode), value: indexedNode };
        }),
    );
}

/** Finds a drop target using the drag preview offset without rebuilding all node positions. */
export function findFrameDropTargetFromIndex(index: CanvasFrameDropIndex, draggedNodes: CanvasNodeData[], draggedNodeIds: Set<string>, offset: Position) {
    if (!draggedNodes.length) return null;
    const left = Math.min(...draggedNodes.map((node) => node.position.x + offset.x)) - 0.01;
    const top = Math.min(...draggedNodes.map((node) => node.position.y + offset.y)) - 0.01;
    const right = Math.max(...draggedNodes.map((node) => node.position.x + offset.x + node.width)) + 0.01;
    const bottom = Math.max(...draggedNodes.map((node) => node.position.y + offset.y + node.height)) + 0.01;
    return [...index.query({ left, top, right, bottom })]
        .reverse()
        .find((frame) => isValidFrameDropTarget(frame, draggedNodes, draggedNodeIds, offset))?.id || null;
}

function isValidFrameDropTarget(frame: CanvasNodeData, dragged: CanvasNodeData[], draggedNodeIds: Set<string>, offset: Position = { x: 0, y: 0 }) {
    if (frame.type === CanvasNodeType.Workflow) return false;
    if (!isFrameNode(frame) || draggedNodeIds.has(frame.id)) return false;
    // Locked frames reject new nodes, but keep existing unlocked children attached when dragged within bounds.
    if (frame.metadata?.locked && !dragged.every((node) => node.parentId === frame.id)) return false;
    const canContain = frame.metadata?.folder?.assetFolderId ? canLinkedFolderArchive : canFrameContain;
    if (!dragged.every(canContain)) return false;
    const collapsedCard = Boolean(frame.metadata?.frame?.collapsed);
    const left = frame.position.x;
    const top = frame.position.y;
    const right = frame.position.x + frame.width;
    const bottom = frame.position.y + frame.height;
    if (collapsedCard) {
        return dragged.some((node) => {
            const nodeLeft = node.position.x + offset.x;
            const nodeTop = node.position.y + offset.y;
            const nodeRight = nodeLeft + node.width;
            const nodeBottom = nodeTop + node.height;
            const centerX = nodeLeft + node.width / 2;
            const centerY = nodeTop + node.height / 2;
            const overlapX = Math.max(0, Math.min(right, nodeRight) - Math.max(left, nodeLeft));
            const overlapY = Math.max(0, Math.min(bottom, nodeBottom) - Math.max(top, nodeTop));
            return (centerX >= left && centerX <= right && centerY >= top && centerY <= bottom)
                || (overlapX >= Math.min(node.width, frame.width) * 0.35 && overlapY >= Math.min(node.height, frame.height) * 0.35);
        });
    }
    return dragged.every((node) => {
        const centerX = node.position.x + offset.x + node.width / 2;
        const centerY = node.position.y + offset.y + node.height / 2;
        return centerX >= left && centerX <= right && centerY >= top && centerY <= bottom;
    });
}

export function computeFrameBoundsForChildren(children: Array<Pick<CanvasNodeData, "position" | "width" | "height">>) {
    const left = Math.min(...children.map((node) => node.position.x)) - FRAME_PADDING;
    const top = Math.min(...children.map((node) => node.position.y)) - FRAME_TOP_PADDING;
    const right = Math.max(...children.map((node) => node.position.x + node.width)) + FRAME_PADDING;
    const bottom = Math.max(...children.map((node) => node.position.y + node.height)) + FRAME_PADDING;
    return {
        x: left,
        y: top,
        width: Math.max(360, right - left),
        height: Math.max(240, bottom - top),
    };
}

/**
 * Returns the effective visual/interactive bounds for an expanded, unlocked local region:
 * the union of its stored rectangle and its padded children bounds.
 * Pure & read-only so passive media decode never needs to mutate or patch parent frames.
 */
export function resolveEffectiveFrameBounds(
    frame: Pick<CanvasNodeData, "type" | "position" | "width" | "height" | "metadata">,
    children: ReadonlyArray<Pick<CanvasNodeData, "position" | "width" | "height">>,
) {
    if (!children.length || !isExpandableLocalRegion(frame as CanvasNodeData)) {
        return { x: frame.position.x, y: frame.position.y, width: frame.width, height: frame.height };
    }
    const minLeft = Math.min(...children.map((node) => node.position.x - FRAME_PADDING));
    const minTop = Math.min(...children.map((node) => node.position.y - FRAME_TOP_PADDING));
    const maxRight = Math.max(...children.map((node) => node.position.x + node.width + FRAME_PADDING));
    const maxBottom = Math.max(...children.map((node) => node.position.y + node.height + FRAME_PADDING));
    const left = Math.min(frame.position.x, minLeft);
    const top = Math.min(frame.position.y, minTop);
    const right = Math.max(frame.position.x + frame.width, maxRight);
    const bottom = Math.max(frame.position.y + frame.height, maxBottom);
    return {
        x: left,
        y: top,
        width: Math.max(360, right - left),
        height: Math.max(240, bottom - top),
    };
}

export function withEffectiveFrameBounds(
    nodes: CanvasNodeData[],
    childrenByFrame?: ReadonlyMap<string, CanvasNodeData[]>,
): CanvasNodeData[] {
    let map = childrenByFrame;
    if (!map) {
        const built = new Map<string, CanvasNodeData[]>();
        for (const node of nodes) {
            if (!node.parentId) continue;
            const list = built.get(node.parentId);
            if (list) list.push(node);
            else built.set(node.parentId, [node]);
        }
        map = built;
    }
    let next: CanvasNodeData[] | null = null;
    for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        if (!isExpandableLocalRegion(node)) continue;
        const children = map.get(node.id);
        if (!children?.length) continue;
        const bounds = resolveEffectiveFrameBounds(node, children);
        if (bounds.x === node.position.x && bounds.y === node.position.y && bounds.width === node.width && bounds.height === node.height) continue;
        if (!next) next = nodes.slice();
        next[i] = { ...node, position: { x: bounds.x, y: bounds.y }, width: bounds.width, height: bounds.height };
    }
    return next || nodes;
}

function isWrapOwnedLocalFrame(node?: CanvasNodeData | null): boolean {
    return Boolean(node && node.type === CanvasNodeType.Frame && !node.metadata?.folder?.assetFolderId);
}

/**
 * 对标 Figma Section（Shift+S / Wrap in Section）：
 * 把选中的任意 1 个或多个非容器节点原地框成一片展开态区域，保持所有子节点原本坐标与连线不变。
 * - 顶部留足 FRAME_TOP_PADDING (28px 子节点外置标题 + 28px 留白 = 56px)，避免遮盖内部节点外置标题栏；
 * - 不从只读素材库链接文件夹或折叠分组中强行拆出节点，也不改动 reusable-workflow 容器；
 * - 若选中节点恰好就是某现有本地分组的全部子节点，直接原地适配并返回 reused: true，不叠建重复框；
 * - 若从旧本地分组拆出一部分节点，自动收紧旧分组边界；旧分组变空则移除，避免残留重叠。
 */
export function wrapNodesIntoRegion(
    nodes: CanvasNodeData[],
    selectedNodeIds: ReadonlySet<string>,
    createRegionNode: (bounds: { x: number; y: number; width: number; height: number }, count: number) => CanvasNodeData,
) {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const candidates = nodes.filter((node) => {
        if (!selectedNodeIds.has(node.id) || node.metadata?.locked || !canFrameContain(node)) return false;
        if (node.parentId) {
            const parent = nodeById.get(node.parentId);
            if (parent) {
                if (parent.metadata?.folder?.assetFolderId) return false;
                if (parent.metadata?.frame?.collapsed) return false;
            }
        }
        return true;
    });
    if (candidates.length < 1) return null;
    const candidateIds = new Set(candidates.map((node) => node.id));
    const bounds = computeFrameBoundsForChildren(candidates);

    const parentIds = new Set(candidates.map((node) => node.parentId).filter((pid): pid is string => Boolean(pid)));
    if (parentIds.size === 1 && candidates.every((node) => Boolean(node.parentId))) {
        const onlyParentId = Array.from(parentIds)[0]!;
        const existingParent = nodeById.get(onlyParentId);
        if (isWrapOwnedLocalFrame(existingParent) && !existingParent!.metadata?.frame?.collapsed) {
            const parentChildren = getFrameChildren(onlyParentId, nodes);
            if (parentChildren.length === candidates.length) {
                const fittedNodes = nodes.map((node) =>
                    node.id === onlyParentId
                        ? {
                              ...node,
                              position: { x: bounds.x, y: bounds.y },
                              width: bounds.width,
                              height: bounds.height,
                              metadata: {
                                  ...node.metadata,
                                  frame: {
                                      ...node.metadata?.frame,
                                      collapsed: false,
                                      expandedWidth: bounds.width,
                                      expandedHeight: bounds.height,
                                  },
                              },
                          }
                        : node,
                );
                return { nodes: fittedNodes, regionId: onlyParentId, count: candidates.length, reused: true };
            }
        }
    }

    const region = createRegionNode(bounds, candidates.length);
    const affectedOldParentIds = new Set<string>();
    for (const pid of parentIds) {
        const oldFrame = nodeById.get(pid);
        if (isWrapOwnedLocalFrame(oldFrame)) {
            affectedOldParentIds.add(pid);
        }
    }

    const reassigned = nodes.map((node) => (candidateIds.has(node.id) ? { ...node, parentId: region.id } : node));
    const removedFrameIds = new Set<string>();
    const refitByFrameId = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const oldParentId of affectedOldParentIds) {
        const remainingChildren = getFrameChildren(oldParentId, reassigned);
        if (remainingChildren.length === 0) {
            removedFrameIds.add(oldParentId);
        } else {
            const oldFrame = reassigned.find((node) => node.id === oldParentId);
            if (oldFrame && !oldFrame.metadata?.frame?.collapsed) {
                refitByFrameId.set(oldParentId, computeFrameBoundsForChildren(remainingChildren));
            }
        }
    }

    const nextNodes = [
        region,
        ...reassigned
            .filter((node) => !removedFrameIds.has(node.id))
            .map((node) => {
                const nextBounds = refitByFrameId.get(node.id);
                if (!nextBounds) return node;
                return {
                    ...node,
                    position: { x: nextBounds.x, y: nextBounds.y },
                    width: nextBounds.width,
                    height: nextBounds.height,
                    metadata: {
                        ...node.metadata,
                        frame: {
                            ...node.metadata?.frame,
                            collapsed: false,
                            expandedWidth: nextBounds.width,
                            expandedHeight: nextBounds.height,
                        },
                    },
                };
            }),
    ];
    return { nodes: nextNodes, regionId: region.id, count: candidates.length, reused: false };
}

export function packNodesIntoCollapsedFolder(
    nodes: CanvasNodeData[],
    selectedNodeIds: ReadonlySet<string>,
    createFolderNode: (position: Position, count: number) => CanvasNodeData,
) {
    const candidates = nodes
        .filter((node) => selectedNodeIds.has(node.id) && !node.metadata?.locked && canFolderContain(node))
        .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
    if (candidates.length < 2) return null;
    const left = Math.min(...candidates.map((node) => node.position.x));
    const top = Math.min(...candidates.map((node) => node.position.y));
    const folder = createFolderNode({ x: left, y: top }, candidates.length);
    const nextNodes = applyFrameDrop([...nodes, folder], new Set(candidates.map((node) => node.id)), folder.id);
    return { nodes: nextNodes, folderId: folder.id, count: candidates.length };
}

/**
 * Keeps expanded, unlocked local frames enclosing their children after child
 * nodes are resized or repositioned (arrange / align / spread / reset size).
 * By default it only expands; pass { shrink: true } for explicit layout actions.
 */
export function refitParentFrames(
    nodes: CanvasNodeData[],
    affectedNodeIds: ReadonlySet<string>,
    options?: { shrink?: boolean },
): CanvasNodeData[] {
    if (!affectedNodeIds.size) return nodes;
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const parentIds = new Set<string>();
    for (const id of affectedNodeIds) {
        const node = nodeById.get(id);
        if (!node?.parentId) continue;
        const parent = nodeById.get(node.parentId);
        if (!parent || !isExpandableLocalRegion(parent)) continue;
        parentIds.add(parent.id);
    }
    if (!parentIds.size) return nodes;
    const updates = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const parentId of parentIds) {
        const frame = nodeById.get(parentId)!;
        const children = getFrameChildren(parentId, nodes);
        if (!children.length) continue;
        const minLeft = Math.min(...children.map((node) => node.position.x - FRAME_PADDING));
        const minTop = Math.min(...children.map((node) => node.position.y - FRAME_TOP_PADDING));
        const maxRight = Math.max(...children.map((node) => node.position.x + node.width + FRAME_PADDING));
        const maxBottom = Math.max(...children.map((node) => node.position.y + node.height + FRAME_PADDING));
        const left = options?.shrink ? minLeft : Math.min(frame.position.x, minLeft);
        const top = options?.shrink ? minTop : Math.min(frame.position.y, minTop);
        const right = options?.shrink ? maxRight : Math.max(frame.position.x + frame.width, maxRight);
        const bottom = options?.shrink ? maxBottom : Math.max(frame.position.y + frame.height, maxBottom);
        const width = Math.max(360, right - left);
        const height = Math.max(240, bottom - top);
        if (left === frame.position.x && top === frame.position.y && width === frame.width && height === frame.height) continue;
        updates.set(parentId, { x: left, y: top, width, height });
    }
    if (!updates.size) return nodes;
    return nodes.map((node) => {
        const next = updates.get(node.id);
        if (!next) return node;
        return {
            ...node,
            position: { x: next.x, y: next.y },
            width: next.width,
            height: next.height,
            metadata: {
                ...node.metadata,
                frame: {
                    ...node.metadata?.frame,
                    collapsed: false,
                    expandedWidth: next.width,
                    expandedHeight: next.height,
                },
            },
        };
    });
}

export function applyFrameDrop(
    nodes: CanvasNodeData[],
    draggedNodeIds: Set<string>,
    frameId: string | null,
    options?: { removeEmptyLocalFrames?: boolean },
) {
    const target = frameId ? nodes.find((node) => node.id === frameId && isFrameNode(node)) : null;
    if (target?.metadata?.locked) return nodes;
    const canContain = target?.metadata?.folder?.assetFolderId ? canLinkedFolderArchive : target && isCanvasFolderNode(target) ? canFolderContain : canFrameContain;
    const vacatedParentIds = new Set<string>();
    const droppedIntoFrame: CanvasNodeData[] = [];
    const remaining: CanvasNodeData[] = [];
    for (const node of nodes) {
        if (!draggedNodeIds.has(node.id)) {
            remaining.push(node);
            continue;
        }
        if (!frameId) {
            if (node.parentId) vacatedParentIds.add(node.parentId);
            remaining.push(node.parentId ? { ...node, parentId: undefined } : node);
            continue;
        }
        if (target && canContain(node)) {
            if (node.parentId && node.parentId !== frameId) vacatedParentIds.add(node.parentId);
            droppedIntoFrame.push({ ...node, parentId: frameId });
        } else {
            remaining.push(node);
        }
    }
    let next = [...remaining, ...droppedIntoFrame];
    if (options?.removeEmptyLocalFrames !== false && vacatedParentIds.size > 0) {
        const emptyIds = new Set<string>();
        for (const oldParentId of vacatedParentIds) {
            const oldFrame = next.find((node) => node.id === oldParentId);
            if (!oldFrame || !isWrapOwnedLocalFrame(oldFrame) || oldFrame.metadata?.frame?.collapsed || oldFrame.metadata?.locked) continue;
            if (getFrameChildren(oldParentId, next).length === 0) emptyIds.add(oldParentId);
        }
        if (emptyIds.size > 0) next = next.filter((node) => !emptyIds.has(node.id));
    }
    if (!frameId) return next;

    const children = getFrameChildren(frameId, next);
    if (!children.length) return next;
    const frame = next.find((node) => node.id === frameId);
    if (!frame || !isFrameNode(frame)) return next;

    if (isLocalCanvasRegion(frame) && frame.metadata?.frame?.collapsed) {
        return layoutCollapsedFolderChildren(next, frame);
    }

    const left = Math.min(frame.position.x, ...children.map((node) => node.position.x - FRAME_PADDING));
    const top = Math.min(frame.position.y, ...children.map((node) => node.position.y - FRAME_TOP_PADDING));
    const right = Math.max(frame.position.x + frame.width, ...children.map((node) => node.position.x + node.width + FRAME_PADDING));
    const bottom = Math.max(frame.position.y + frame.height, ...children.map((node) => node.position.y + node.height + FRAME_PADDING));

    return next.map((node) =>
        node.id === frameId
            ? {
                  ...node,
                  position: { x: left, y: top },
                  width: right - left,
                  height: bottom - top,
                  metadata: {
                      ...node.metadata,
                      frame: {
                          collapsed: false,
                          expandedWidth: right - left,
                          expandedHeight: bottom - top,
                      },
                  },
              }
            : node,
    );
}

const FOLDER_GRID_GAP = 24;

// 折叠和解散共用同一套网格：列数、格子大小和每个子节点的落点都从这里算，
// 两处各写一份时改了一边就会让折叠预览和解散后的排布对不上。
function folderGrid(children: CanvasNodeData[]) {
    const columns = Math.min(8, Math.ceil(Math.sqrt(children.length)));
    return {
        columns,
        rows: Math.ceil(children.length / columns),
        cellWidth: Math.max(...children.map((node) => node.width)),
        cellHeight: Math.max(...children.map((node) => node.height)),
    };
}

function folderGridPosition(origin: { x: number; y: number }, grid: ReturnType<typeof folderGrid>, index: number, node: CanvasNodeData) {
    const column = index % grid.columns;
    const row = Math.floor(index / grid.columns);
    return {
        x: origin.x + column * (grid.cellWidth + FOLDER_GRID_GAP) + (grid.cellWidth - node.width) / 2,
        y: origin.y + row * (grid.cellHeight + FOLDER_GRID_GAP) + (grid.cellHeight - node.height) / 2,
    };
}

function layoutCollapsedFolderChildren(nodes: CanvasNodeData[], folder: CanvasNodeData) {
    const children = getFrameChildren(folder.id, nodes);
    if (!children.length) return nodes;
    const padding = FRAME_PADDING;
    const grid = folderGrid(children);
    const expandedWidth = padding * 2 + grid.columns * grid.cellWidth + Math.max(grid.columns - 1, 0) * FOLDER_GRID_GAP;
    const expandedHeight = FRAME_HEADER_HEIGHT + padding * 2 + grid.rows * grid.cellHeight + Math.max(grid.rows - 1, 0) * FOLDER_GRID_GAP;
    const indexById = new Map(children.map((node, index) => [node.id, index]));
    const origin = { x: folder.position.x + padding, y: folder.position.y + FRAME_HEADER_HEIGHT + padding };

    return nodes.map((node) => {
        if (node.id === folder.id) {
            return {
                ...node,
                metadata: {
                    ...node.metadata,
                    frame: { collapsed: true, expandedWidth, expandedHeight },
                },
            };
        }
        const index = indexById.get(node.id);
        if (index === undefined) return node;
        return { ...node, position: folderGridPosition(origin, grid, index, node) };
    });
}

export function unpackCanvasFolder(nodes: CanvasNodeData[], folderId: string) {
    const folder = nodes.find((node) => node.id === folderId && isLocalCanvasRegion(node));
    if (!folder) return null;
    const children = getFrameChildren(folderId, nodes);
    if (!children.length) {
        return { nodes: nodes.filter((node) => node.id !== folderId), unpackedIds: [] as string[] };
    }
    const collapsed = Boolean(folder.metadata?.frame?.collapsed);
    const grid = collapsed ? folderGrid(children) : null;
    const indexById = new Map(children.map((node, index) => [node.id, index]));
    const nextNodes = nodes
        .filter((node) => node.id !== folderId)
        .map((node) => {
            const index = indexById.get(node.id);
            if (index === undefined) return node;
            return {
                ...node,
                parentId: undefined,
                position: grid ? folderGridPosition(folder.position, grid, index, node) : node.position,
            };
        });
    return { nodes: nextNodes, unpackedIds: children.map((node) => node.id) };
}

export const unpackCanvasRegion = unpackCanvasFolder;

export function extractNodeFromCanvasFolder(nodes: CanvasNodeData[], nodeId: string) {
    const child = nodes.find((node) => node.id === nodeId);
    const folder = child?.parentId ? nodes.find((node) => node.id === child.parentId && isCanvasFolderNode(node)) : null;
    if (!child || !folder) return null;
    const nextPosition = {
        x: folder.position.x + folder.width + 36,
        y: folder.position.y + Math.max(0, (folder.height - child.height) / 2),
    };
    const detached = nodes.map((node) => (node.id === nodeId ? { ...node, parentId: undefined, position: nextPosition } : node));
    return {
        nodes: layoutCollapsedFolderChildren(detached, folder),
        folderId: folder.id,
        nodeId: child.id,
    };
}

export function resolveFrameConnection(connection: CanvasConnection, nodes: CanvasNodeData[]) {
    const from = nodes.find((node) => node.id === connection.fromNodeId);
    const to = nodes.find((node) => node.id === connection.toNodeId);
    if (!from || !to) return null;

    const displayFrom = getCollapsedParentFrame(from, nodes) || from;
    const displayTo = getCollapsedParentFrame(to, nodes) || to;
    if (displayFrom.id === displayTo.id) return null;
    return { from: displayFrom, to: displayTo };
}
