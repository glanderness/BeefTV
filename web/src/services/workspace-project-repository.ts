import { setCanvasProjectArchived } from "@/services/api/workspace-data";
import { beginLocalCanvasProject, createLocalCanvasProject, deleteLocalCanvasProjects, syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import { loadCanvasProjectForEditing } from "@/services/local-workspace-sync";
import { isLocalWorkspaceMode } from "@/services/workspace-mode";
import { useCanvasHistoryStore } from "@/stores/canvas/use-canvas-history-store";
import { flushCanvasStorePersistence, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";

import type { LocalCanvasContent } from "@/services/local-workspace-state";

export { PartialCanvasDeleteError } from "@/services/local-workspace-delete";

/** Single project-storage boundary for workspace UI code. */
export async function createWorkspaceCanvasProject(title: string, projectId?: string, initialContent?: LocalCanvasContent) {
    return createLocalCanvasProject(title, projectId, initialContent);
}

export async function deleteWorkspaceCanvasProjects(ids: readonly string[]) {
    return deleteLocalCanvasProjects(ids);
}

export async function setWorkspaceCanvasProjectArchived(
    id: string,
    archived: boolean,
): Promise<{ archivedIds: string[]; archivedAt?: string }> {
    const cleanId = id.trim();
    if (!cleanId) throw new Error("缺少项目 ID");
    const response = await setCanvasProjectArchived(cleanId, archived);
    const archivedIds = Array.isArray(response.archivedIds) && response.archivedIds.length > 0
        ? response.archivedIds
        : [cleanId];
    const archivedAt = response.archivedAt || response.project?.archivedAt || undefined;
    useCanvasStore.getState().setProjectsArchived(archivedIds, archivedAt ?? null);
    useCanvasUiStore.getState().removeSelectedProjectIds(archivedIds);
    await flushCanvasStorePersistence();
    return { archivedIds, archivedAt };
}

export async function renameWorkspaceCanvasProject(id: string, title: string): Promise<string> {
    const cleanId = id.trim();
    const trimmed = title.trim();
    if (!cleanId || !trimmed) return "";
    const loaded = await loadCanvasProjectForEditing(cleanId);
    if (!loaded) throw new Error("项目已不存在，无法重命名");
    if (loaded.title === trimmed && !loaded.canvasTitle) return trimmed;
    useCanvasStore.getState().renameProject(cleanId, trimmed);
    await flushCanvasStorePersistence();
    await syncLocalCanvasProjectToBackend(cleanId);
    return trimmed;
}

export function extractDuplicatedCanvasContent(source: CanvasProject) {
    const {
        id: _id, revision: _revision, remoteContentHash: _remoteContentHash,
        workspaceProjectId: _workspaceProjectId, projectId: _projectId, title: _title, canvasTitle: _canvasTitle,
        createdAt: _createdAt, updatedAt: _updatedAt, archivedAt: _archivedAt,
        summaryOnly: _summaryOnly, summaryNodeCount: _summaryNodeCount, summaryMediaKeys: _summaryMediaKeys,
        ...content
    } = source;
    return structuredClone(content);
}

export async function duplicateWorkspaceCanvasProject(
    localProjects: readonly CanvasProject[],
    project: Pick<CanvasProject, "id" | "title">,
): Promise<{ workspaceProjectId: string; count: number }> {
    const unpersistedIds: string[] = [];
    try {
        const target = localProjects.find((item) => item.id === project.id);
        if (!target) throw new Error("项目不存在");
        const source = target.summaryOnly
            ? await loadCanvasProjectForEditing(target.id)
            : target;
        if (!source || source.summaryOnly) throw new Error("项目不存在或读取未完成");
        const { id, saved } = beginLocalCanvasProject(
            `${project.title || "未命名项目"} 副本`,
            source.projectId,
            extractDuplicatedCanvasContent(source),
        );
        unpersistedIds.push(id);
        await saved;
        unpersistedIds.pop();
        return { workspaceProjectId: id, count: 1 };
    } catch (error) {
        if (unpersistedIds.length > 0) {
            try {
                await deleteLocalCanvasProjects(unpersistedIds, { recordHistory: false });
            } catch (rollbackError) {
                const detail = error instanceof Error && error.message.trim() ? error.message.trim() : "复制失败";
                const rollbackDetail = rollbackError instanceof Error && rollbackError.message.trim()
                    ? rollbackError.message.trim()
                    : "后端不可用";
                throw new Error(`${detail}（副本回滚清理未确认：${rollbackDetail}）`);
            }
        }
        throw error;
    }
}

export function prepareRestoredDeletedCanvas(project: CanvasProject): CanvasProject {
    const {
        summaryOnly: _summaryOnly,
        summaryNodeCount: _summaryNodeCount,
        summaryMediaKeys: _summaryMediaKeys,
        remoteContentHash: _remoteContentHash,
        archivedAt: _archivedAt,
        ...rest
    } = project;
    return {
        ...rest,
        revision: 0,
        updatedAt: new Date().toISOString(),
    };
}

export async function restoreDeletedCanvasProjects(
    ids: readonly string[],
): Promise<{ restoredIds: string[]; failedIds: string[]; firstError?: unknown }> {
    const historyState = useCanvasHistoryStore.getState();
    const canvasState = useCanvasStore.getState();
    const candidates: CanvasProject[] = [];
    const skippedSummaryIds: string[] = [];
    for (const id of ids) {
        const item = historyState.deletedProjects.find((entry) => entry.id === id);
        if (!item) continue;
        if (!item.project || item.project.summaryOnly) {
            skippedSummaryIds.push(item.id);
            continue;
        }
        const restored = prepareRestoredDeletedCanvas(item.project);
        canvasState.restoreProject(restored);
        candidates.push(restored);
    }
    const summaryError = skippedSummaryIds.length > 0
        ? new Error("部分历史记录仅包含摘要，无法直接恢复")
        : undefined;
    if (candidates.length === 0) {
        return { restoredIds: [], failedIds: skippedSummaryIds, firstError: summaryError };
    }
    try {
        await flushCanvasStorePersistence();
    } catch (error) {
        useCanvasStore.getState().deleteProjects(candidates.map((item) => item.id));
        return {
            restoredIds: [],
            failedIds: [...candidates.map((item) => item.id), ...skippedSummaryIds],
            firstError: error,
        };
    }
    const restoredIds: string[] = [];
    const failedIds: string[] = [];
    let firstError: unknown;
    if (isLocalWorkspaceMode()) {
        for (const restored of candidates) {
            try {
                await syncLocalCanvasProjectToBackend(restored.id, { allowRestoreDeleted: true });
                restoredIds.push(restored.id);
            } catch (error) {
                failedIds.push(restored.id);
                if (firstError === undefined) firstError = error;
            }
        }
        if (failedIds.length > 0) {
            await deleteLocalCanvasProjects(failedIds, { recordHistory: false }).catch(() => {
                useCanvasStore.getState().deleteProjects(failedIds);
            });
        }
    } else {
        restoredIds.push(...candidates.map((item) => item.id));
    }
    const removeDeletedItem = useCanvasHistoryStore.getState().removeDeletedHistoryItem;
    for (const id of restoredIds) removeDeletedItem(id);
    if (skippedSummaryIds.length > 0) {
        failedIds.push(...skippedSummaryIds);
        if (firstError === undefined) firstError = summaryError;
    }
    return { restoredIds, failedIds, firstError };
}
