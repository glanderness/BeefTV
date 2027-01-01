import { l } from "@/i18n";
import { resolveEffectiveOutputOptions } from "@/lib/timeline/timeline-output-presets";
import { getVisibleMediaClips } from "@/lib/timeline/timeline-to-ffmpeg";
import { normalizeTimelineProject } from "@/lib/timeline/timeline-tracks";
import { ownedResourceIdFromMediaRef, resourceIdFromStorageKey } from "@/services/api/resources";
import { cancelGenerationTask } from "@/services/api/task-center";
import {
    beginLocalExecutorSession,
    isLocalExecutorSessionStop,
    nextLocalExecutorClientOperationId,
    runOwnedTimelineRender,
} from "@/services/local-executor-session";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip, TimelineProject } from "@/types/timeline";

export {
    TIMELINE_FPS_OPTIONS,
    TIMELINE_OUTPUT_PRESETS,
    applyOutputPreset,
    getOutputPresetKey,
    resolveEffectiveOutputOptions,
    type TimelineOutputPresetKey,
} from "@/lib/timeline/timeline-output-presets";

function clipHasBackendResource(clip: TimelineClip, nodes: CanvasNodeData[]): boolean {
    if (clip.directMedia) {
        return Boolean(resourceIdFromStorageKey(clip.directMedia.storageKey));
    }
    const node = nodes.find((item) => item.id === clip.nodeId);
    if (!node) return false;
    return Boolean(
        resourceIdFromStorageKey(node.metadata?.storageKey)
        || ownedResourceIdFromMediaRef(node.metadata?.storageKey, node.metadata?.content),
    );
}

/** 仅当存在画布/项目 ID、存在可见媒体片段，且全部非字幕片段均有后端资源归属（与后端 Resolve 对齐）时，走 Go 原生 ffmpeg 渲染。 */
export function canUseNativeTimelineRender(
    projectId: string | undefined,
    draft: TimelineProject,
    nodes: CanvasNodeData[],
): boolean {
    if (!projectId?.trim()) return false;
    if (!getVisibleMediaClips(draft).length) return false;
    const allMediaClips = draft.clips.filter((clip) => clip.kind !== "subtitle");
    return allMediaClips.length > 0 && allMediaClips.every((clip) => clipHasBackendResource(clip, nodes));
}

export type TimelineRenderOutcome = {
    mode: "native";
    resourceId: string;
    fileName: string;
    durationMs?: number;
    width?: number;
    height?: number;
    size?: number;
};

export async function executeTimelineRender(params: {
    projectId?: string;
    draft: TimelineProject;
    nodes: CanvasNodeData[];
    controller: AbortController;
    onProgress: (percent: number, detail: string) => void;
}): Promise<TimelineRenderOutcome> {
    const { projectId, draft, nodes, controller, onProgress } = params;
    const normalized = normalizeTimelineProject(draft);
    const mediaClips = getVisibleMediaClips(normalized);
    if (!mediaClips.length) throw new Error(l("时间线没有可渲染的媒体片段", "No media clips to render on the timeline"));
    const effectiveOptions = resolveEffectiveOutputOptions(normalized, nodes);

    if (!canUseNativeTimelineRender(projectId, normalized, nodes)) {
        throw new Error(isWebWorkspaceMode()
            ? l("时间线云端导出需要先将所有素材上传到云空间", "Upload all timeline clips to cloud storage before exporting")
            : l("请先保存画布并确保所有素材已保存到本地资源库后再导出成片", "Save the canvas and ensure all clips are stored locally before exporting"));
    }
    const ownedProjectId = projectId!.trim();
    const webMode = isWebWorkspaceMode();
    let createdTaskId = "";
    const onAbort = () => {
        if (createdTaskId) void cancelGenerationTask(createdTaskId).catch(() => undefined);
    };
    controller.signal.addEventListener("abort", onAbort, { once: true });
    try {
        onProgress(5, webMode ? l("提交云端媒体合成任务…", "Submitting cloud render…") : l("提交本地原生渲染任务…", "Submitting local render…"));
        const session = beginLocalExecutorSession(ownedProjectId, {
            controller,
            getLiveProjectId: () => ownedProjectId,
        });
        const { result } = await runOwnedTimelineRender({
            session,
            projectId: ownedProjectId,
            timeline: normalized,
            options: effectiveOptions,
            clientOperationId: nextLocalExecutorClientOperationId(null),
            intervalMs: 1000,
            onCreated: (task) => {
                createdTaskId = task.id;
                if (controller.signal.aborted) {
                    void cancelGenerationTask(task.id).catch(() => undefined);
                    return;
                }
                onProgress(Math.max(5, task.progress || 5), task.stage ? l(task.stage, "Render queued…") : l("时间线渲染任务已进入队列", "Render queued…"));
            },
            onTaskUpdate: (task) => {
                onProgress(
                    Math.min(99, Math.max(5, task.progress || 5)),
                    task.stage ? l(task.stage, webMode ? "Rendering in the cloud…" : "Rendering locally…") : (webMode ? l("正在云端合成渲染…", "Rendering in the cloud…") : l("正在本地渲染…", "Rendering locally…")),
                );
            },
        });
        onProgress(100, webMode ? l("云端合成完成", "Cloud render complete") : l("本地渲染完成", "Render complete"));
        return {
            mode: "native",
            resourceId: result.resourceId,
            fileName: result.fileName || "timeline-render.mp4",
            durationMs: result.durationMs,
            width: effectiveOptions.width,
            height: effectiveOptions.height,
            size: result.size,
        };
    } catch (error) {
        if (controller.signal.aborted || isLocalExecutorSessionStop(error)) {
            throw new DOMException(l("导出已取消", "Export cancelled"), "AbortError");
        }
        throw error;
    } finally {
        controller.signal.removeEventListener("abort", onAbort);
    }
}
