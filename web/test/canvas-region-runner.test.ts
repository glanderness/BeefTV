import { describe, expect, test } from "bun:test";

import { collectRunnableNodesPlan, collectRunnableRegionPlan } from "@/lib/canvas/canvas-region-runner";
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

    test("collectRunnableNodesPlan schedules arbitrary multi-selected nodes in parallel or waves", () => {
        const nodes: CanvasNodeData[] = [
            makeNode("n1", CanvasNodeType.Image, 100, { parentId: undefined, metadata: { prompt: "镜头1" } }),
            makeNode("n2", CanvasNodeType.Image, 420, { parentId: undefined, metadata: { prompt: "镜头2" } }),
            makeNode("n3", CanvasNodeType.Video, 740, { parentId: undefined, metadata: { prompt: "动画化镜头1" } }),
            makeNode("n4", CanvasNodeType.Image, 1060, { parentId: undefined, metadata: { prompt: "未选中节点" } }),
        ];
        const connections: CanvasConnection[] = [
            { id: "c1", fromNodeId: "n1", toNodeId: "n3" },
        ];
        const plan = collectRunnableNodesPlan(["n1", "n2", "n3"], nodes, connections);
        expect(plan.totalCount).toBe(3);
        expect(plan.waves).toEqual([["n1", "n2"], ["n3"]]);
    });

    test("keeps completed generated nodes re-runnable while excluding static uploads and derived outputs", () => {
        const nodes: CanvasNodeData[] = [
            makeNode("region-1", CanvasNodeType.Frame, 0, { parentId: undefined }),
            makeNode("ref-upload", CanvasNodeType.Image, 100, { metadata: { nodeRole: "result", resultOrigin: "upload", content: "https://example.com/a.png" } }),
            makeNode("derived-crop", CanvasNodeType.Image, 220, { metadata: { nodeRole: "result", resultOrigin: "derived", prompt: "crop" } }),
            makeNode("gen-img", CanvasNodeType.Image, 450, { metadata: { nodeRole: "result", resultOrigin: "generated", prompt: "赛博雨夜首帧", content: "https://example.com/gen.png" } }),
            makeNode("gen-vid", CanvasNodeType.Video, 800, { metadata: { nodeRole: "result", resultOrigin: "generated", prompt: "缓缓推镜", content: "https://example.com/gen.mp4" } }),
        ];
        const connections: CanvasConnection[] = [
            { id: "c1", fromNodeId: "ref-upload", toNodeId: "gen-img" },
            { id: "c2", fromNodeId: "gen-img", toNodeId: "gen-vid" },
        ];

        const plan = collectRunnableRegionPlan("region-1", nodes, connections);
        expect(plan.totalCount).toBe(2);
        expect(plan.waves).toEqual([["gen-img"], ["gen-vid"]]);
    });
});
