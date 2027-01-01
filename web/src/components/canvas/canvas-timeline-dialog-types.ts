import type { MutableRefObject } from "react";
import type { CanvasNodeData } from "@/types/canvas";
import type { SrtEntry, TimelineDirectMedia, TimelineProject, TimelineSubtitleOutputStyle } from "@/types/timeline";

export type ExternalTimelineSeekRequest = {
    seq: number;
    timeMs: number;
    play?: boolean;
};

export type PendingTimelineNodesRequest = {
    seq: number;
    canvasId: string;
    nodeIds: string[];
};

export type TimelineExportedVideo = {
    resourceId: string;
    fileName: string;
    title: string;
    durationMs?: number;
    width?: number;
    height?: number;
    size?: number;
};

export type CanvasTimelineDialogProps = {
    projectId?: string;
    node?: CanvasNodeData | null;
    open: boolean;
    nodes: CanvasNodeData[];
    timeline: TimelineProject | null;
    externalSeekRequest?: ExternalTimelineSeekRequest | null;
    onConsumeExternalSeek?: (seq: number) => void;
    pendingNodesRequest?: PendingTimelineNodesRequest | null;
    onConsumePendingNodes?: (seq: number) => void;
    onClose: () => void;
    onOpenSubtitleDialog?: (nodeId: string) => void;
    onSave: (timeline: TimelineProject) => void | Promise<void>;
    onSaveSubtitles: (nodeId: string, entries: SrtEntry[], subtitleStyle?: TimelineSubtitleOutputStyle, updatedAt?: string) => void;
    onOpenAssetLibrary?: () => void;
    onOpenProjectAssets?: () => void;
    onUploadLocalFiles: (files: File[]) => Promise<TimelineDirectMedia[]>;
    onAddExportedVideo?: (video: TimelineExportedVideo) => Promise<boolean> | boolean;
    addNodeToTimelineRef?: MutableRefObject<((node: CanvasNodeData) => void) | null>;
    addMediaToTimelineRef?: MutableRefObject<((media: TimelineDirectMedia) => void) | null>;
    onRequestAgentEdit?: (prompt: string) => void;
    onRequestRegionComment?: () => void;
};
