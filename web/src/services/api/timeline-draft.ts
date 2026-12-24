import { http } from "@/services/api/request";
import type { TimelineProject } from "@/types/timeline";

export type TimelineDraftApp = "jianying" | "capcut";

export type TimelineCompanionExport = "none" | "fcpxml" | TimelineDraftApp;

export type TimelineDraftTarget = {
    app: TimelineDraftApp;
    label: string;
    installed: boolean;
    draftRoot?: string;
    draftRootOk: boolean;
    defaultFound: boolean;
};

export type TimelineDraftExportResult = {
    app: TimelineDraftApp;
    label: string;
    draftId: string;
    draftDir: string;
    draftRoot: string;
    name: string;
    durationMs: number;
    videoCount: number;
    audioCount: number;
    subtitleCount: number;
    materialCount: number;
    copiedBytes: number;
};

export async function getTimelineDraftTargets(signal?: AbortSignal): Promise<{
    targets: TimelineDraftTarget[];
    webModeDisabled: boolean;
}> {
    return http.get("/timeline/draft-targets", signal ? { signal } : undefined);
}

export async function exportTimelineDraft(
    canvasId: string,
    payload: {
        app: TimelineDraftApp;
        draftRoot?: string;
        title?: string;
        timeline?: TimelineProject;
    },
    signal?: AbortSignal,
): Promise<TimelineDraftExportResult> {
    return http.post<TimelineDraftExportResult>(
        `/canvases/${encodeURIComponent(canvasId)}/timeline/export-draft`,
        payload,
        signal ? { signal } : undefined,
    );
}
