import { describe, expect, test } from "bun:test";

import {
    extractGroupTemplateSnapshot,
    GROUP_TEMPLATE_HEADER_HEADROOM,
    instantiateGroupTemplate,
    parseGroupTemplateFile,
    placeGroupTemplateWithoutOverlap,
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

    test("extracts, serializes, and instantiates external fillable input slots with boundary connections", () => {
        const nodes: CanvasNodeData[] = [
            {
                id: "hero",
                type: CanvasNodeType.Image,
                title: "主角定妆图",
                position: { x: 0, y: 120 },
                width: 240,
                height: 240,
                metadata: { resultOrigin: "upload", content: "https://cdn.example.com/hero.png" },
            },
            {
                id: "dragon",
                type: CanvasNodeType.Image,
                title: "对手巨龙",
                position: { x: 0, y: 400 },
                width: 240,
                height: 240,
                metadata: { resultOrigin: "upload", content: "https://cdn.example.com/dragon.png" },
            },
            {
                id: "grp-fill",
                type: CanvasNodeType.Frame,
                title: "可填空爆款模板",
                position: { x: 400, y: 100 },
                width: 900,
                height: 500,
                metadata: { frame: { collapsed: false, expandedWidth: 900, expandedHeight: 500 } },
            },
            { id: "v1", type: CanvasNodeType.Video, title: "镜头1", parentId: "grp-fill", position: { x: 440, y: 140 }, width: 260, height: 180, metadata: { prompt: "p1" } },
            { id: "v2", type: CanvasNodeType.Video, title: "镜头2", parentId: "grp-fill", position: { x: 720, y: 140 }, width: 260, height: 180, metadata: { prompt: "p2" } },
            { id: "v3", type: CanvasNodeType.Video, title: "镜头3", parentId: "grp-fill", position: { x: 1000, y: 140 }, width: 260, height: 180, metadata: { prompt: "p3" } },
        ];
        const conns: CanvasConnection[] = [
            { id: "e1", fromNodeId: "hero", toNodeId: "v1" },
            { id: "e2", fromNodeId: "hero", toNodeId: "v2" },
            { id: "e3", fromNodeId: "hero", toNodeId: "v3" },
            { id: "e4", fromNodeId: "dragon", toNodeId: "v1" },
            { id: "e5", fromNodeId: "dragon", toNodeId: "v2" },
            { id: "e6", fromNodeId: "dragon", toNodeId: "v3" },
        ];

        const tpl = extractGroupTemplateSnapshot("grp-fill", nodes, conns)!;
        expect(tpl.inputSlotCount).toBe(2);
        expect(tpl.inputSlots?.length).toBe(2);
        expect(tpl.connectionCount).toBe(6);

        const parsed = parseGroupTemplateFile(serializeGroupTemplateFile(tpl));
        expect(parsed.inputSlotCount).toBe(2);
        expect(parsed.connectionCount).toBe(6);

        const inst = instantiateGroupTemplate(parsed, { x: 1200, y: 600 });
        expect(inst.slotNodeIds.length).toBe(2);
        expect(inst.nodes.length).toBe(6); // 1 group + 2 slots + 3 children
        expect(inst.connections.length).toBe(6);
        const slotNodes = inst.nodes.filter((n) => inst.slotNodeIds.includes(n.id));
        for (const slot of slotNodes) {
            expect(slot.parentId).toBeUndefined();
            expect(slot.title.startsWith("[待替换]")).toBe(true);
            expect(slot.metadata?.templateSlot).toBe(true);
        }
        const childIdSet = new Set(inst.nodes.filter((n) => n.parentId === inst.groupId).map((n) => n.id));
        const slotIdSet = new Set(inst.slotNodeIds);
        for (const c of inst.connections) {
            expect(slotIdSet.has(c.fromNodeId)).toBe(true);
            expect(childIdSet.has(c.toNodeId)).toBe(true);
        }
    });

    test("normalizes drawing, colorgrade, and media-conversion external slots to canonical slot node types", () => {
        const nodes: CanvasNodeData[] = [
            { id: "draw-1", type: CanvasNodeType.Drawing, title: "草图参考", position: { x: 0, y: 0 }, width: 240, height: 240, metadata: {} },
            { id: "cg-1", type: CanvasNodeType.ColorGrade, title: "调色参考", position: { x: 0, y: 260 }, width: 240, height: 240, metadata: {} },
            {
                id: "mc-vid",
                type: CanvasNodeType.MediaConversion,
                title: "转码参考视频",
                position: { x: 0, y: 520 },
                width: 320,
                height: 200,
                metadata: { mediaConversion: { outputKind: "video" } } as CanvasNodeData["metadata"],
            },
            {
                id: "grp-ext",
                type: CanvasNodeType.Frame,
                title: "多类型槽位组",
                position: { x: 400, y: 0 },
                width: 600,
                height: 400,
                metadata: { frame: { collapsed: false, expandedWidth: 600, expandedHeight: 400 } },
            },
            { id: "out-v", type: CanvasNodeType.Video, title: "生成视频", parentId: "grp-ext", position: { x: 440, y: 60 }, width: 260, height: 180, metadata: { prompt: "go" } },
        ];
        const conns: CanvasConnection[] = [
            { id: "c1", fromNodeId: "draw-1", toNodeId: "out-v" },
            { id: "c2", fromNodeId: "cg-1", toNodeId: "out-v" },
            { id: "c3", fromNodeId: "mc-vid", toNodeId: "out-v" },
        ];
        const tpl = extractGroupTemplateSnapshot("grp-ext", nodes, conns)!;
        expect(tpl.inputSlotCount).toBe(3);
        expect(tpl.inputSlots?.map((s) => s.nodeType)).toEqual([
            CanvasNodeType.Image,
            CanvasNodeType.Image,
            CanvasNodeType.Video,
        ]);
    });

    test("instantiating built-in viral clone template creates [待替换] slots and remaps node mentions", () => {
        const builtinTpl: CanvasGroupTemplate = {
            id: "builtin-clone-happywan-swap",
            builtIn: true,
            title: "爆款换主角/商品（HappyWan 45s）",
            nodeCount: 1,
            connectionCount: 2,
            runnableCount: 1,
            inputSlotCount: 2,
            inputSlots: [
                { slotId: "slot_ref_video", title: "原参考视频（≤45s）", nodeType: CanvasNodeType.Video, offsetX: -416, offsetY: 0, width: 320, height: 210 },
                { slotId: "slot_hero_image", title: "新主角/商品图", nodeType: CanvasNodeType.Image, offsetX: -336, offsetY: 252, width: 240, height: 240 },
            ],
            createdAt: "2026-12-28T00:00:00Z",
            updatedAt: "2026-12-28T00:00:00Z",
            group: {
                id: "tpl_group_hw",
                type: CanvasNodeType.Frame,
                title: "爆款换主角/商品（HappyWan 45s）",
                position: { x: 0, y: 0 },
                width: 480,
                height: 380,
                metadata: { workflowKind: "viral-clone", frame: { collapsed: false, expandedWidth: 480, expandedHeight: 380 } },
            },
            nodes: [
                {
                    id: "tpl_vid_hw",
                    type: CanvasNodeType.Video,
                    parentId: "tpl_group_hw",
                    title: "换皮试样 · HappyWan",
                    position: { x: 40, y: 80 },
                    width: 400,
                    height: 250,
                    metadata: {
                        model: "happywan",
                        vquality: "480p",
                        prompt: "将 @[node:slot_ref_video] 的主角替换为 @[node:slot_hero_image]",
                        videoReferenceOrder: ["slot_ref_video", "slot_hero_image"],
                    },
                },
            ],
            connections: [
                { id: "c_ref", fromNodeId: "slot_ref_video", toNodeId: "tpl_vid_hw" },
                { id: "c_hero", fromNodeId: "slot_hero_image", toNodeId: "tpl_vid_hw" },
            ],
        };

        const out = instantiateGroupTemplate(builtinTpl, { x: 500, y: 300 });
        expect(out.slotNodeIds).toHaveLength(2);
        expect(out.connections).toHaveLength(2);
        const childVideo = out.nodes.find((n) => n.parentId === out.groupId && n.type === CanvasNodeType.Video)!;
        expect(childVideo.metadata?.vquality).toBe("480p");
        expect(childVideo.metadata?.prompt).not.toContain("slot_ref_video");
        expect(childVideo.metadata?.prompt).not.toContain("slot_hero_image");
        for (const slotId of out.slotNodeIds) {
            const slotNode = out.nodes.find((n) => n.id === slotId)!;
            expect(slotNode.title.startsWith("[待替换]")).toBe(true);
            expect(childVideo.metadata?.videoReferenceOrder).toContain(slotId);
            expect(childVideo.metadata?.prompt).toContain(`@[node:${slotId}]`);
        }
    });

    test("placeGroupTemplateWithoutOverlap reserves headroom for floating Frame header pills", () => {
        const existing: CanvasNodeData[] = [
            {
                id: "existing-group",
                type: CanvasNodeType.Frame,
                title: "爆款复刻 · seedance-2.5 (480p 试样)",
                position: { x: 1296, y: 160 },
                width: 1608,
                height: 1451,
                metadata: { frame: { collapsed: false, expandedWidth: 1608, expandedHeight: 1451 } },
            },
        ];
        const template: CanvasGroupTemplate = {
            id: "builtin-clone-happywan-swap",
            builtIn: true,
            title: "爆款换主角/商品（HappyWan 45s）",
            nodeCount: 1,
            connectionCount: 2,
            runnableCount: 1,
            inputSlotCount: 2,
            inputSlots: [
                { slotId: "slot_ref_video", title: "原参考视频（≤45s）", nodeType: CanvasNodeType.Video, offsetX: -416, offsetY: 0, width: 320, height: 210 },
                { slotId: "slot_hero_image", title: "新主角/商品图", nodeType: CanvasNodeType.Image, offsetX: -336, offsetY: 252, width: 240, height: 240 },
            ],
            createdAt: "2026-12-28T00:00:00Z",
            updatedAt: "2026-12-28T00:00:00Z",
            group: {
                id: "tpl_group_hw",
                type: CanvasNodeType.Frame,
                title: "爆款换主角/商品（HappyWan 45s）",
                position: { x: 0, y: 0 },
                width: 480,
                height: 380,
                metadata: { workflowKind: "viral-clone", frame: { collapsed: false, expandedWidth: 480, expandedHeight: 380 } },
            },
            nodes: [
                {
                    id: "tpl_vid_hw",
                    type: CanvasNodeType.Video,
                    parentId: "tpl_group_hw",
                    title: "换皮试样 · HappyWan",
                    position: { x: 40, y: 80 },
                    width: 400,
                    height: 250,
                    metadata: { model: "happywan", vquality: "480p", prompt: "swap" },
                },
            ],
            connections: [],
        };

        const inst = instantiateGroupTemplate(template, { x: 1512, y: 1560 });
        const placed = placeGroupTemplateWithoutOverlap(existing, inst.nodes);
        const newMinY = Math.min(...placed.map((n) => n.position.y));
        const newMinX = Math.min(...placed.map((n) => n.position.x));
        const clearsBelow = newMinY >= 1611 + GROUP_TEMPLATE_HEADER_HEADROOM + 36;
        const clearsRight = newMinX >= 2904 + 36;
        expect(clearsBelow || clearsRight).toBe(true);
    });
});
