import { resourceFileUrl, resourceIdFromStorageKey } from "@/services/api/resources";
import type { DirectorStageSpec } from "@/lib/director-v2/types";
import type { CanvasNodeData } from "@/types/canvas";

function mediaUrlFromNode(node: CanvasNodeData | undefined): string | undefined {
    if (!node?.metadata) return undefined;
    const direct = typeof node.metadata.content === "string" ? node.metadata.content.trim() : "";
    if (direct) return direct;
    const resId = resourceIdFromStorageKey(node.metadata.storageKey);
    return resId ? resourceFileUrl(resId) : undefined;
}

/**
 * Resolve the preview thumbnail URL for a 3D Director's Desk node card.
 * Checks candidate node IDs in priority order and skips stale/deleted references
 * before falling back to director cover metadata.
 */
export function resolveDirectorNodePreviewUrl(
    node: CanvasNodeData,
    spec: DirectorStageSpec,
    nodes: readonly CanvasNodeData[],
): string | undefined {
    const activeShot = spec.shots.find((shot) => shot.id === spec.activeShotId) || spec.shots[0];
    const candidateIds: Array<string | undefined> = [
        spec.stage.sourceImageNodeId,
        activeShot?.exported?.firstFrameNodeId,
        activeShot?.exported?.heroFrameNodeId,
        ...spec.shots.map((shot) => shot.exported?.firstFrameNodeId),
    ];

    const seen = new Set<string>();
    for (const rawId of candidateIds) {
        const id = rawId?.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const url = mediaUrlFromNode(nodes.find((item) => item.id === id));
        if (url) return url;
    }

    const coverUrl = typeof node.metadata?.directorCoverUrl === "string" ? node.metadata.directorCoverUrl.trim() : "";
    if (coverUrl) return coverUrl;

    const coverKey = node.metadata?.directorCoverStorageKey || node.metadata?.directorFirstFrameStorageKey;
    const coverResId = resourceIdFromStorageKey(coverKey);
    return coverResId ? resourceFileUrl(coverResId) : undefined;
}
