import { useEffect, useRef } from "react";

import type { PendingTimelineNodesRequest } from "@/components/canvas/canvas-timeline-dialog-types";
import { appendNodeClipToTimeline } from "@/lib/timeline/timeline-build";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineProject } from "@/types/timeline";

type UsePendingTimelineNodesParams = {
    open: boolean;
    draftHydrated: boolean;
    projectId?: string;
    nodes: CanvasNodeData[];
    draft: TimelineProject;
    pendingNodesRequest?: PendingTimelineNodesRequest | null;
    onConsumePendingNodes?: (seq: number) => void;
    commitDraft: (updater: (current: TimelineProject) => TimelineProject) => void;
    message: {
        success: (content: string) => void;
        info: (content: string) => void;
    };
};

export function usePendingTimelineNodes({
    open,
    draftHydrated,
    projectId,
    nodes,
    draft,
    pendingNodesRequest,
    onConsumePendingNodes,
    commitDraft,
    message,
}: UsePendingTimelineNodesParams) {
    const consumedSeqRef = useRef<number | null>(null);
    useEffect(() => {
        if (!open || !draftHydrated || !pendingNodesRequest) return;
        if (pendingNodesRequest.canvasId !== (projectId || "")) return;
        if (consumedSeqRef.current === pendingNodesRequest.seq) return;
        consumedSeqRef.current = pendingNodesRequest.seq;

        const targetNodes = pendingNodesRequest.nodeIds
            .map((id) => nodes.find((item) => item.id === id))
            .filter((item): item is CanvasNodeData => Boolean(item && (item.type === "video" || item.type === "audio" || item.type === "image")));
        if (targetNodes.length > 0) {
            const existingNodeIds = new Set(
                draft.clips.filter((clip) => clip.kind !== "subtitle").map((clip) => clip.nodeId),
            );
            const toAppend = targetNodes.filter((item) => !existingNodeIds.has(item.id));
            if (toAppend.length > 0) {
                commitDraft((current) => {
                    let nextTimeline = current;
                    const seenIds = new Set(
                        current.clips.filter((clip) => clip.kind !== "subtitle").map((clip) => clip.nodeId),
                    );
                    const addedIds = new Set<string>();
                    for (const targetNode of toAppend) {
                        if (seenIds.has(targetNode.id)) continue;
                        const appended = appendNodeClipToTimeline(nextTimeline, targetNode);
                        if (appended) {
                            nextTimeline = appended.timeline;
                            seenIds.add(targetNode.id);
                            addedIds.add(targetNode.id);
                        }
                    }
                    if (addedIds.size > 0 && nextTimeline.dismissedNodeIds?.length) {
                        const remaining = nextTimeline.dismissedNodeIds.filter((id) => !addedIds.has(id));
                        nextTimeline = { ...nextTimeline, dismissedNodeIds: remaining.length > 0 ? remaining : undefined };
                    }
                    return nextTimeline;
                });
                message.success(`已添加 ${toAppend.length} 个视频到时间线`);
            } else {
                message.info("组内视频已在时间线中");
            }
        }
        onConsumePendingNodes?.(pendingNodesRequest.seq);
    }, [commitDraft, draft.clips, draftHydrated, message, nodes, onConsumePendingNodes, open, pendingNodesRequest, projectId]);
}
