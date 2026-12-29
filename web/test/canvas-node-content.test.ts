import { expect, test } from "bun:test";

import { foldPassiveMediaUpdates, queueMediaNodeContentUpdate, type PassiveMediaNodeChange } from "@/pages/canvas/use-canvas-node-content";
import { canvasDocumentMatchesFields } from "@/lib/canvas/canvas-document-equality";
import { createCanvasHistoryPatch } from "@/pages/canvas/use-canvas-history";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

test("composes pending media updates for the same node instead of dropping the earlier patch", () => {
    const pending = new Map<string, (node: CanvasNodeData) => CanvasNodeData>();
    queueMediaNodeContentUpdate(pending, "video-1", (node) => ({ ...node, metadata: { ...node.metadata, durationMs: 1200 } }));
    queueMediaNodeContentUpdate(pending, "video-1", (node) => ({ ...node, metadata: { ...node.metadata, hasAudio: true } }));
    const current: CanvasNodeData = {
        id: "video-1",
        type: CanvasNodeType.Video,
        title: "视频",
        position: { x: 0, y: 0 },
        width: 720,
        height: 405,
        metadata: {},
    };
    expect(pending.get("video-1")?.(current).metadata).toMatchObject({ durationMs: 1200, hasAudio: true });
});

test("folds passive decode updates into observed baseline without suppressing genuine user edits", () => {
    const videoPrev: CanvasNodeData = {
        id: "video-1",
        type: CanvasNodeType.Video,
        title: "视频",
        position: { x: 0, y: 0 },
        width: 420,
        height: 236,
        metadata: { status: "success" },
    };
    const videoDecoded: CanvasNodeData = {
        ...videoPrev,
        width: 480,
        height: 480,
        metadata: { status: "success", durationMs: 5000 },
    };
    const textPrev: CanvasNodeData = {
        id: "text-1",
        type: CanvasNodeType.Text,
        title: "文案",
        position: { x: 500, y: 0 },
        width: 300,
        height: 180,
        content: "旧文案",
        metadata: {},
    };
    // 1. Pure passive decode matches baseline -> no patch emitted & no undo step created.
    const changes1 = new Map<string, PassiveMediaNodeChange>([["video-1", { prev: videoPrev, next: videoDecoded }]]);
    const folded1 = foldPassiveMediaUpdates([videoPrev, textPrev], [videoDecoded, textPrev], changes1);
    expect(folded1.changed).toBe(true);
    expect(folded1.foldedById.get("video-1")).toBe(videoDecoded);
    expect(changes1.size).toBe(0);
    expect(canvasDocumentMatchesFields({ nodes: folded1.nodes }, { nodes: [videoDecoded, textPrev] })).toBe(true);
    expect(createCanvasHistoryPatch(
        { nodes: folded1.nodes, connections: [], chatSessions: [], activeChatId: null },
        { nodes: [videoDecoded, textPrev], connections: [], chatSessions: [], activeChatId: null },
    )).toBeNull();

    // 2. Concurrent user edit on another node stays dirty and persists normally (history records only user edit).
    const textEdited: CanvasNodeData = { ...textPrev, content: "用户修改" };
    const changes2 = new Map<string, PassiveMediaNodeChange>([["video-1", { prev: videoPrev, next: videoDecoded }]]);
    const folded2 = foldPassiveMediaUpdates([videoPrev, textPrev], [videoDecoded, textEdited], changes2);
    expect(folded2.changed).toBe(true);
    expect(canvasDocumentMatchesFields({ nodes: folded2.nodes }, { nodes: [videoDecoded, textEdited] })).toBe(false);
    const patch2 = createCanvasHistoryPatch(
        { nodes: folded2.nodes, connections: [], chatSessions: [], activeChatId: null },
        { nodes: [videoDecoded, textEdited], connections: [], chatSessions: [], activeChatId: null },
    );
    expect(patch2).not.toBeNull();
    expect(patch2?.nodes?.changes.map((item) => item.id)).toEqual(["text-1"]);

    // 3. Concurrent user edit on the same video node is never swallowed.
    const videoUserMoved: CanvasNodeData = { ...videoDecoded, position: { x: 100, y: 50 } };
    const changes3 = new Map<string, PassiveMediaNodeChange>([["video-1", { prev: videoPrev, next: videoDecoded }]]);
    const folded3 = foldPassiveMediaUpdates([videoPrev, textPrev], [videoUserMoved, textPrev], changes3);
    expect(folded3.changed).toBe(false);
    expect(canvasDocumentMatchesFields({ nodes: folded3.nodes }, { nodes: [videoUserMoved, textPrev] })).toBe(false);
});
