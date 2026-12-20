import { describe, expect, test } from "bun:test";

import {
    extractGroupTemplateSnapshot,
    instantiateGroupTemplate,
    parseGroupTemplateFile,
    serializeGroupTemplateFile,
} from "@/lib/canvas/canvas-group-template";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

describe("canvas-group-template", () => {
    const sampleNodes: CanvasNodeData[] = [
        {
            id: "grp-1",
            type: CanvasNodeType.Frame,
            title: "漫剧分镜模板",
            position: { x: 200, y: 120 },
            width: 960,
            height: 480,
            metadata: { frame: { collapsed: false, expandedWidth: 960, expandedHeight: 480 } },
        },
        {
            id: "txt-1",
            type: CanvasNodeType.Text,
            title: "镜头提示词",
            parentId: "grp-1",
            position: { x: 240, y: 180 },
            width: 300,
            height: 240,
            metadata: { content: "赛博雨夜主角特写" },
        },
        {
            id: "vid-1",
            type: CanvasNodeType.Video,
            title: "成片视频",
            parentId: "grp-1",
            position: { x: 600, y: 180 },
            width: 480,
            height: 270,
            metadata: {
                prompt: "镜头缓缓推进",
                content: "https://cdn.example.com/old.mp4",
                storageKey: "res-123",
                status: "success",
                taskId: "task-1",
            },
        },
        {
            id: "outside-1",
            type: CanvasNodeType.Text,
            title: "外部节点",
            position: { x: 1400, y: 180 },
            width: 240,
            height: 160,
            metadata: { content: "不应被纳入模板" },
        },
    ];
    const sampleConnections: CanvasConnection[] = [
        { id: "c-in", fromNodeId: "txt-1", toNodeId: "vid-1" },
        { id: "c-out", fromNodeId: "vid-1", toNodeId: "outside-1" },
    ];

    test("extracts normalized snapshot, strips generated outputs, preserves text/prompt, and drops external connections", () => {
        const tpl = extractGroupTemplateSnapshot("grp-1", sampleNodes, sampleConnections, {
            description: "漫剧起手",
            tags: ["漫剧", "视频", "漫剧"],
            clearGeneratedResults: true,
        });
        expect(tpl).not.toBeNull();
        expect(tpl!.nodeCount).toBe(2);
        expect(tpl!.connectionCount).toBe(1);
        expect(tpl!.runnableCount).toBe(1);
        expect(tpl!.tags).toEqual(["漫剧", "视频"]);
        expect(tpl!.group.position).toEqual({ x: 0, y: 0 });
        expect(tpl!.nodes[0].position).toEqual({ x: 40, y: 60 });
        expect(tpl!.nodes[0].metadata?.content).toBe("赛博雨夜主角特写");
        expect(tpl!.nodes[1].metadata?.content).toBeUndefined();
        expect(tpl!.nodes[1].metadata?.storageKey).toBeUndefined();
        expect(tpl!.nodes[1].metadata?.prompt).toBe("镜头缓缓推进");
    });

    test("instantiates with fresh IDs, remapped connections, and centered coordinates", () => {
        const tpl = extractGroupTemplateSnapshot("grp-1", sampleNodes, sampleConnections)!;
        const inst = instantiateGroupTemplate(tpl, { x: 1000, y: 600 });
        expect(inst.groupId).not.toBe("grp-1");
        expect(inst.nodes.length).toBe(3);
        expect(inst.connections.length).toBe(1);
        const [group, txt, vid] = inst.nodes;
        expect(group.position).toEqual({ x: 520, y: 360 });
        expect(txt.parentId).toBe(inst.groupId);
        expect(vid.parentId).toBe(inst.groupId);
        expect(inst.connections[0].fromNodeId).toBe(txt.id);
        expect(inst.connections[0].toNodeId).toBe(vid.id);
    });

    test("serializes and parses .beeftv-group.json share files cleanly and rejects malformed files", () => {
        const tpl = extractGroupTemplateSnapshot("grp-1", sampleNodes, sampleConnections)!;
        const raw = serializeGroupTemplateFile(tpl);
        const parsed = parseGroupTemplateFile(raw);
        expect(parsed.title).toBe(tpl.title);
        expect(parsed.nodeCount).toBe(2);
        expect(parsed.connectionCount).toBe(1);
        expect(parsed.id).not.toBe(tpl.id);

        expect(() => parseGroupTemplateFile("{bad json")).toThrow();
        expect(() => parseGroupTemplateFile(JSON.stringify({ group: { id: "g1", type: "frame" }, nodes: [{ id: "n1", type: "text" }] }))).toThrow();
        expect(() => parseGroupTemplateFile(JSON.stringify({ group: { id: "g1", type: "frame" }, nodes: [{ id: "n1", type: "frame", position: { x: 0, y: 0 } }] }))).toThrow();
    });

    test("preserves uploaded reference images when clearing generated outputs", () => {
        const refNode: CanvasNodeData = {
            id: "ref-1",
            type: CanvasNodeType.Image,
            title: "角色参考图",
            parentId: "grp-1",
            position: { x: 240, y: 180 },
            width: 300,
            height: 240,
            metadata: { resultOrigin: "upload", content: "https://cdn.example.com/ref.png", storageKey: "res-ref" },
        };
        const tpl = extractGroupTemplateSnapshot("grp-1", [sampleNodes[0], refNode], [], { clearGeneratedResults: true })!;
        expect(tpl.nodes[0].metadata?.content).toBe("https://cdn.example.com/ref.png");
        expect(tpl.nodes[0].metadata?.storageKey).toBe("res-ref");
    });
});
