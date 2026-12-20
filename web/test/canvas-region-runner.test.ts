import { describe, expect, test } from "bun:test";

import { collectRunnableRegionPlan } from "@/lib/canvas/canvas-region-runner";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function makeNode(id: string, type: CanvasNodeType, x: number, extra: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return {
        id,
        type,
        title: id,
        position: { x, y: 100 },
        width: 300,
        height: 220,
        parentId: "region-1",
        metadata: {},
        ...extra,
    };
}

describe("collectRunnableRegionPlan", () => {
    test("orders connected generator nodes into topological waves and skips uploaded inputs", () => {
        const nodes: CanvasNodeData[] = [
            makeNode("region-1", CanvasNodeType.Frame, 0, { parentId: undefined }),
            makeNode("ref-upload", CanvasNodeType.Image, 100, { metadata: { nodeRole: "result", resultOrigin: "upload", content: "https://example.com/a.png" } }),
            makeNode("shot-img", CanvasNodeType.Image, 450, { metadata: { prompt: "赛博雨夜主角特写" } }),
            makeNode("shot-vid", CanvasNodeType.Video, 800, { metadata: { prompt: "镜头缓缓推进" } }),
            makeNode("bgm", CanvasNodeType.Audio, 450, { metadata: { prompt: "紧张弦乐" } }),
        ];
        const connections: CanvasConnection[] = [
            { id: "c1", fromNodeId: "ref-upload", toNodeId: "shot-img" },
            { id: "c2", fromNodeId: "shot-img", toNodeId: "shot-vid" },
        ];

        const plan = collectRunnableRegionPlan("region-1", nodes, connections);
        expect(plan.totalCount).toBe(3);
        expect(plan.waves).toEqual([["shot-img", "bgm"], ["shot-vid"]]);
        expect(plan.runnableNodeIds).toEqual(["shot-img", "bgm", "shot-vid"]);
    });

    test("breaks cycles deterministically without infinite loops", () => {
        const nodes: CanvasNodeData[] = [
            makeNode("a", CanvasNodeType.Image, 100, { metadata: { prompt: "A" } }),
            makeNode("b", CanvasNodeType.Image, 400, { metadata: { prompt: "B" } }),
        ];
        const connections: CanvasConnection[] = [
            { id: "c1", fromNodeId: "a", toNodeId: "b" },
            { id: "c2", fromNodeId: "b", toNodeId: "a" },
        ];
        const plan = collectRunnableRegionPlan("region-1", nodes, connections);
        expect(plan.runnableNodeIds).toEqual(["a", "b"]);
        expect(plan.waves.length).toBe(2);
    });
});
