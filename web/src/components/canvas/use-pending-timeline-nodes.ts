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
            let addedCount = 0;
            commitDraft((current) => {
                let nextTimeline = current;
                const existingNodeIds = new Set(
                    current.clips.filter((clip) => clip.kind !== "subtitle").map((clip) => clip.nodeId),
                );
                for (const targetNode of targetNodes) {
                    if (existingNodeIds.has(targetNode.id)) continue;
                    const appended = appendNodeClipToTimeline(nextTimeline, targetNode);
                    if (appended) {
                        nextTimeline = appended.timeline;
                        existingNodeIds.add(targetNode.id);
                        addedCount += 1;
                    }
                }
                return addedCount > 0 ? nextTimeline : current;
            });
            if (addedCount > 0) {
                message.success(`已添加 ${addedCount} 个视频到时间线`);
            } else {
                message.info("组内视频已在时间线中");
            }
        }
        onConsumePendingNodes?.(pendingNodesRequest.seq);
    }, [commitDraft, draftHydrated, message, nodes, onConsumePendingNodes, open, pendingNodesRequest, projectId]);
}
