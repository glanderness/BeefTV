export type CanvasWorkspaceProjectRecord = {
    id: string;
    createdAt: string;
    updatedAt: string;
    workspaceProjectId?: string;
    title?: string;
    canvasTitle?: string;
};

const PLACEHOLDER_PROJECT_TITLES = new Set(["未命名项目", "未命名画布", "未命名工作区"]);

function isMeaningfulTitle(value: string | undefined): value is string {
    const trimmed = value?.trim();
    return Boolean(trimmed && !PLACEHOLDER_PROJECT_TITLES.has(trimmed));
}

/** Collect media nodes from a single canvas project before choosing a cover. */
export function previewNodesForWorkspaceProject<T extends CanvasWorkspaceProjectRecord & { nodes: Array<{ type: string; metadata?: { storageKey?: string; content?: string; previewContent?: string; videoPreview?: { content?: string; storageKey?: string } } }> }>(canvases: readonly T[], projectId: string): T["nodes"] {
    const target = canvases.find((canvas) => canvas.id === projectId);
    if (!target) return [];
    return target.nodes.filter((node) => (
        (node.type === "image" || node.type === "video")
        && Boolean(node.metadata?.storageKey || node.metadata?.content || node.metadata?.previewContent || node.metadata?.videoPreview?.content || node.metadata?.videoPreview?.storageKey)
    )) as T["nodes"];
}

/**
 * Resolve a readable display title for any canvas project, including legacy
 * multi-canvas records whose `title` was left as a placeholder while the
 * specific name lived in `canvasTitle` or on the legacy root canvas.
 */
export function resolveCanvasProjectDisplayTitle<T extends Pick<CanvasWorkspaceProjectRecord, "id" | "workspaceProjectId" | "title" | "canvasTitle">>(
    canvas: T | null | undefined,
    allCanvases?: readonly T[],
    fallback = "未命名项目",
): string {
    if (!canvas) return fallback;
    const ownTitle = canvas.title?.trim() || "";
    const explicitCanvasTitle = canvas.canvasTitle?.trim() || "";
    const legacyGroupId = canvas.workspaceProjectId?.trim();
    const isLegacyChild = Boolean(legacyGroupId && legacyGroupId !== canvas.id);
    if (!isLegacyChild) {
        if (isMeaningfulTitle(ownTitle)) return ownTitle;
        if (explicitCanvasTitle) return explicitCanvasTitle;
        return ownTitle || fallback;
    }
    if (isMeaningfulTitle(ownTitle)) {
        return ownTitle;
    }
    const rootTitle = allCanvases?.find((item) => item.id === legacyGroupId)?.title?.trim() || "";
    if (explicitCanvasTitle) {
        if (isMeaningfulTitle(rootTitle) && !explicitCanvasTitle.includes(rootTitle)) {
            return `${rootTitle} · ${explicitCanvasTitle}`;
        }
        return explicitCanvasTitle;
    }
    if (isMeaningfulTitle(rootTitle)) {
        return `${rootTitle} · 画布`;
    }
    return ownTitle || fallback;
}

export function resolveCanvasWorkspaceProjectTitle<T extends Pick<CanvasWorkspaceProjectRecord, "id" | "workspaceProjectId" | "title" | "canvasTitle">>(
    canvases: readonly T[],
    canvasId: string,
    fallback = "未命名项目",
): string {
    const current = canvases.find((canvas) => canvas.id === canvasId);
    return resolveCanvasProjectDisplayTitle(current, canvases, fallback);
}
