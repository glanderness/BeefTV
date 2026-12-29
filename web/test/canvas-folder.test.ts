import { describe, expect, test } from "bun:test";

import { applyFrameDrop, buildCanvasFrameDropIndex, canFolderContain, canLinkedFolderArchive, extractNodeFromCanvasFolder, findFrameDropTarget, findFrameDropTargetFromIndex, FRAME_PADDING, FRAME_TOP_PADDING, isCanvasFolderNode, packNodesIntoCollapsedFolder, refitParentFrames, resolveEffectiveFrameBounds, unpackCanvasFolder, withEffectiveFrameBounds, wrapNodesIntoRegion } from "@/lib/canvas/canvas-frame";
import { resolveCanvasFolderTheme, resolveCanvasFolderThemeCover } from "@/lib/canvas/canvas-folder-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function folder(id: string, linked = false): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Frame,
        title: linked ? "素材目录" : "我的文件",
        position: { x: 100, y: 100 },
        width: 360,
        height: 280,
        metadata: {
            frame: { collapsed: true, expandedWidth: 760, expandedHeight: 520 },
            folder: {
                style: "glass",
                createdAt: "2026-08-20T00:00:00.000Z",
                ...(linked ? { assetFolderId: "asset-folder", projectId: "project" } : {}),
            },
        },
    };
}

function image(id: string, content = "resource:image"): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Image,
        title: id,
        position: { x: 150, y: 150 },
        width: 180,
        height: 120,
        metadata: { content },
    };
}

describe("canvas folders", () => {
    test("文件夹统一解析默认流光封面并兼容自定义封面", () => {
        expect(resolveCanvasFolderTheme("ember")).toBe("aurora");
        expect(resolveCanvasFolderTheme("unknown")).toBe("aurora");
        expect(resolveCanvasFolderThemeCover("obsidian")).toContain("folder-default-cover.webp");
        expect(resolveCanvasFolderThemeCover("pearl", "resource:custom-cover")).toBe("resource:custom-cover");
    });

    test("识别文件夹并允许非容器节点进入本地文件夹", () => {
        const target = folder("folder");
        expect(isCanvasFolderNode(target)).toBe(true);
        expect(canFolderContain(image("image"))).toBe(true);
        expect(canFolderContain(folder("nested"))).toBe(false);
    });

    test("折叠文件夹仍可成为拖放目标并保存展开布局", () => {
        const target = folder("folder");
        const dragged = image("image");
        const nodes = [target, dragged];

        expect(findFrameDropTarget(nodes, new Set([dragged.id]))).toBe(target.id);
        const next = applyFrameDrop(nodes, new Set([dragged.id]), target.id);
        const nextFolder = next.find((node) => node.id === target.id)!;
        const nextImage = next.find((node) => node.id === dragged.id)!;

        expect(nextImage.parentId).toBe(target.id);
        expect(nextFolder.metadata?.frame?.collapsed).toBe(true);
        expect(nextFolder.metadata?.frame?.expandedWidth).toBeGreaterThan(dragged.width);
        expect(nextFolder.metadata?.frame?.expandedHeight).toBeGreaterThan(dragged.height);
    });

    test("空间索引画框落点与常规落点一致", () => {
        const target = folder("folder");
        const dragged = image("image");
        const nodes = [target, dragged];
        const index = buildCanvasFrameDropIndex(nodes);

        expect(findFrameDropTargetFromIndex(index, [dragged], new Set([dragged.id]), { x: 0, y: 0 })).toBe(findFrameDropTarget(nodes, new Set([dragged.id])));
        expect(findFrameDropTargetFromIndex(index, [dragged], new Set([dragged.id]), { x: 400, y: 400 })).toBeNull();
    });

    test("素材库链接文件夹只接收可归档的真实内容节点", () => {
        const target = folder("linked", true);
        const ready = image("ready");
        const empty = image("empty", "");
        const existing = { ...image("existing", ""), metadata: { content: "", assetId: "asset-existing" } };
        const config: CanvasNodeData = { id: "config", type: CanvasNodeType.Config, title: "配置", position: { x: 150, y: 150 }, width: 180, height: 120 };

        expect(canLinkedFolderArchive(ready)).toBe(true);
        expect(canLinkedFolderArchive(empty)).toBe(false);
        expect(canLinkedFolderArchive(existing)).toBe(true);
        expect(canLinkedFolderArchive(config)).toBe(false);
        expect(findFrameDropTarget([target, ready], new Set([ready.id]))).toBe(target.id);
        expect(findFrameDropTarget([target, empty], new Set([empty.id]))).toBeNull();
    });

    test("拖出本地文件夹会解除父子关系", () => {
        const child = { ...image("image"), parentId: "folder" };
        const next = applyFrameDrop([folder("folder"), child], new Set([child.id]), null);
        expect(next.find((node) => node.id === child.id)?.parentId).toBeUndefined();
    });

    test("多选分散节点拖向折叠文件夹时只要有任一节点命中即可归入", () => {
        const target = folder("folder");
        const hitNode = { ...image("hit"), position: { x: 140, y: 140 } };
        const farNode = { ...image("far"), position: { x: 920, y: 680 } };
        const nodes = [target, hitNode, farNode];
        const draggedIds = new Set([hitNode.id, farNode.id]);
        const index = buildCanvasFrameDropIndex(nodes);

        expect(findFrameDropTarget(nodes, draggedIds)).toBe(target.id);
        expect(findFrameDropTargetFromIndex(index, [hitNode, farNode], draggedIds, { x: 0, y: 0 })).toBe(target.id);
    });

    test("一键将选中节点收纳进新建折叠文件夹", () => {
        const first = { ...image("first"), position: { x: 200, y: 180 } };
        const second = { ...image("second"), position: { x: 640, y: 420 } };
        const packed = packNodesIntoCollapsedFolder([first, second], new Set([first.id, second.id]), (position) => ({
            ...folder("packed-folder"),
            position,
        }));

        expect(packed).not.toBeNull();
        expect(packed?.folderId).toBe("packed-folder");
        expect(packed?.count).toBe(2);
        const packedChildren = packed!.nodes.filter((node) => node.parentId === "packed-folder");
        expect(packedChildren).toHaveLength(2);

        const singleWithContainer = packNodesIntoCollapsedFolder([first, folder("existing-folder")], new Set([first.id, "existing-folder"]), (position) => ({
            ...folder("packed-folder-2"),
            position,
        }));
        expect(singleWithContainer).toBeNull();
    });

    test("解散文件夹会将内部节点按均衡多列网格排回画布并移除文件夹外壳", () => {
        const target = folder("folder-16");
        const children = Array.from({ length: 16 }, (_, index) => ({
            ...image(`img-${index + 1}`),
            parentId: target.id,
            position: { x: 100 + index * 10, y: 100 + index * 10 },
        }));
        const unpacked = unpackCanvasFolder([target, ...children], target.id);
        expect(unpacked).not.toBeNull();
        expect(unpacked?.unpackedIds).toHaveLength(16);
        expect(unpacked?.nodes.some((node) => node.id === target.id)).toBe(false);
        expect(unpacked?.nodes.every((node) => node.parentId === undefined)).toBe(true);

        const uniqueColumns = new Set(unpacked?.nodes.map((node) => node.position.x));
        const uniqueRows = new Set(unpacked?.nodes.map((node) => node.position.y));
        expect(uniqueColumns.size).toBe(4);
        expect(uniqueRows.size).toBe(4);
    });

    test("从文件夹单独移出某个节点会放到文件夹右侧并保持其余节点收纳", () => {
        const target = folder("folder-extract");
        const first = { ...image("first"), parentId: target.id };
        const second = { ...image("second"), parentId: target.id };
        const extracted = extractNodeFromCanvasFolder([target, first, second], first.id);

        expect(extracted).not.toBeNull();
        const nextFirst = extracted!.nodes.find((node) => node.id === first.id)!;
        const nextSecond = extracted!.nodes.find((node) => node.id === second.id)!;
        expect(nextFirst.parentId).toBeUndefined();
        expect(nextFirst.position.x).toBeGreaterThan(target.position.x + target.width);
        expect(nextSecond.parentId).toBe(target.id);
    });

    test("将画布中较早创建的节点拖入文件夹时会追加到末尾，保证封面展示最新拖入项", () => {
        const earlier = image("earlier");
        const target = folder("folder-recency");
        const existing1 = { ...image("existing-1"), parentId: target.id };
        const existing2 = { ...image("existing-2"), parentId: target.id };
        const existing3 = { ...image("existing-3"), parentId: target.id };

        const next = applyFrameDrop([earlier, target, existing1, existing2, existing3], new Set([earlier.id]), target.id);
        const children = next.filter((node) => node.parentId === target.id);
        expect(children.map((node) => node.id)).toEqual(["existing-1", "existing-2", "existing-3", "earlier"]);
        expect(children.slice(-3).map((node) => node.id)).toEqual(["existing-2", "existing-3", "earlier"]);
    });

    test("解散空文件夹或百项大文件夹时正确处理边界与最多 8 列上限", () => {
        const emptyFolder = folder("empty-folder");
        const emptyResult = unpackCanvasFolder([emptyFolder], emptyFolder.id);
        expect(emptyResult?.unpackedIds).toEqual([]);
        expect(emptyResult?.nodes).toEqual([]);

        const bigFolder = folder("big-folder");
        const manyChildren = Array.from({ length: 80 }, (_, index) => ({
            ...image(`img-${index + 1}`),
            parentId: bigFolder.id,
        }));
        const bigResult = unpackCanvasFolder([bigFolder, ...manyChildren], bigFolder.id);
        const uniqueColumns = new Set(bigResult?.nodes.map((node) => node.position.x));
        const uniqueRows = new Set(bigResult?.nodes.map((node) => node.position.y));
        expect(uniqueColumns.size).toBe(8);
        expect(uniqueRows.size).toBe(10);
    });

    test("框选创建分组顶部预留标题高度、重复框选原地复用不叠框、拆分旧分组自动收紧或清理空框", () => {
        const a = { ...image("a"), position: { x: 200, y: 200 } };
        const b = { ...image("b"), position: { x: 460, y: 200 } };
        const c = { ...image("c"), position: { x: 720, y: 200 } };
        const makeRegion = (id: string) => (bounds: { x: number; y: number; width: number; height: number }): CanvasNodeData => ({
            id,
            type: CanvasNodeType.Frame,
            title: id,
            position: { x: bounds.x, y: bounds.y },
            width: bounds.width,
            height: bounds.height,
            metadata: { frame: { collapsed: false, expandedWidth: bounds.width, expandedHeight: bounds.height } },
        });

        // 1. 首次创建分组：顶部留足 FRAME_TOP_PADDING (56px = 28px 子节点标题 + 28px 边距) 避开子节点外置标题栏
        const wrapped1 = wrapNodesIntoRegion([a, b], new Set(["a", "b"]), makeRegion("r1"))!;
        expect(wrapped1.reused).toBe(false);
        const r1 = wrapped1.nodes.find((n) => n.id === "r1")!;
        expect(r1.position.y).toBe(a.position.y - FRAME_TOP_PADDING);
        expect(r1.position.x).toBe(a.position.x - FRAME_PADDING);

        // 2. 再次框选同一个分组的全部子节点：不叠建重复分组框
        const wrappedSame = wrapNodesIntoRegion(wrapped1.nodes, new Set(["a", "b"]), makeRegion("r-dup"))!;
        expect(wrappedSame.reused).toBe(true);
        expect(wrappedSame.regionId).toBe("r1");
        expect(wrappedSame.nodes.some((n) => n.id === "r-dup")).toBe(false);

        // 3. 把整个旧分组全部拆进新分组：旧空框自动移除
        const wrappedMoveAll = wrapNodesIntoRegion([...wrapped1.nodes, c], new Set(["a", "b", "c"]), makeRegion("r2"))!;
        expect(wrappedMoveAll.reused).toBe(false);
        expect(wrappedMoveAll.nodes.some((n) => n.id === "r1")).toBe(false);
        expect(wrappedMoveAll.nodes.find((n) => n.id === "a")?.parentId).toBe("r2");

        // 4. 从旧分组只拆走部分子节点：旧框收紧到剩余节点，避免大面积覆盖新框
        const splitOut = wrapNodesIntoRegion(wrappedMoveAll.nodes, new Set(["c"]), makeRegion("r3"))!;
        const r2After = splitOut.nodes.find((n) => n.id === "r2")!;
        const r3After = splitOut.nodes.find((n) => n.id === "r3")!;
        expect(r2After.position.x + r2After.width).toBeLessThan(r3After.position.x);

        // 5. 保护只读素材库链接文件夹、折叠分组与 reusable-workflow 容器：不得拆出或删除
        const linkedFolder = folder("linked-ro", true);
        const linkedChild = { ...image("linked-child"), parentId: linkedFolder.id };
        const collapsedFrame = folder("collapsed-local", false);
        const collapsedChild = { ...image("collapsed-child"), parentId: collapsedFrame.id };
        const workflowNode: CanvasNodeData = {
            id: "wf-1",
            type: CanvasNodeType.Workflow,
            title: "工作流",
            position: { x: 100, y: 100 },
            width: 360,
            height: 280,
            metadata: { frame: { collapsed: false, expandedWidth: 360, expandedHeight: 280 } },
        };
        const workflowChild = { ...image("wf-child"), parentId: workflowNode.id };

        expect(wrapNodesIntoRegion([linkedFolder, linkedChild], new Set([linkedChild.id]), makeRegion("r-bad-1"))).toBeNull();
        expect(wrapNodesIntoRegion([collapsedFrame, collapsedChild], new Set([collapsedChild.id]), makeRegion("r-bad-2"))).toBeNull();
        const wfWrapped = wrapNodesIntoRegion([workflowNode, workflowChild], new Set([workflowChild.id]), makeRegion("r-wf"))!;
        expect(wfWrapped.nodes.some((n) => n.id === "wf-1")).toBe(true);
    });

    test("展开态未锁定区域按子节点并集派生包围框（不穿框、保留手动留白、不影响锁定或折叠区域）", () => {
        const region: CanvasNodeData = {
            id: "region-auto",
            type: CanvasNodeType.Frame,
            title: "角色与场景定妆",
            position: { x: 100, y: 100 },
            width: 900,
            height: 360,
            metadata: { frame: { collapsed: false, expandedWidth: 900, expandedHeight: 360 } },
        };
        const tallPortrait: CanvasNodeData = {
            ...image("portrait"),
            parentId: region.id,
            position: { x: 140, y: 160 },
            width: 240,
            height: 430,
        };
        const widePlaceholder: CanvasNodeData = {
            ...image("landscape", ""),
            parentId: region.id,
            position: { x: 520, y: 160 },
            width: 420,
            height: 236,
        };

        // 1. 子节点底部溢出时，派生边界自动向下撑开并保留 FRAME_PADDING
        const bounds = resolveEffectiveFrameBounds(region, [tallPortrait, widePlaceholder]);
        expect(bounds.x).toBe(100);
        expect(bounds.y).toBe(100);
        expect(bounds.width).toBe(900); // 手动更宽的留白保持不变
        expect(bounds.y + bounds.height).toBe(tallPortrait.position.y + tallPortrait.height + FRAME_PADDING);

        // 2. withEffectiveFrameBounds 不改原对象，且仅在有溢出时克隆
        const nodes = [region, tallPortrait, widePlaceholder];
        const effective = withEffectiveFrameBounds(nodes);
        expect(effective).not.toBe(nodes);
        expect(region.height).toBe(360);
        expect(effective[0].height).toBe(bounds.height);
        expect(effective[1]).toBe(tallPortrait);

        const fittingRegion: CanvasNodeData = { ...region, height: 600 };
        const fittingNodes = [fittingRegion, tallPortrait, widePlaceholder];
        expect(withEffectiveFrameBounds(fittingNodes)).toBe(fittingNodes);

        // 3. 拖放空间索引同样命中自动撑开的可视区域
        const droppedOutsideOldRect: CanvasNodeData = {
            ...image("drop-in"),
            position: { x: 520, y: 450 },
            width: 120,
            height: 100,
        };
        const dropIndex = buildCanvasFrameDropIndex(nodes);
        expect(findFrameDropTargetFromIndex(dropIndex, [droppedOutsideOldRect], new Set([droppedOutsideOldRect.id]), { x: 0, y: 0 })).toBe(region.id);

        // 4. 锁定、折叠、链接文件夹或 Workflow 容器保持原尺寸，不做自动撑开或 refit
        const lockedRegion: CanvasNodeData = { ...region, metadata: { ...region.metadata, locked: true } };
        expect(resolveEffectiveFrameBounds(lockedRegion, [tallPortrait]).height).toBe(360);
        const collapsedRegion: CanvasNodeData = { ...region, metadata: { frame: { collapsed: true, expandedWidth: 900, expandedHeight: 360 } } };
        expect(resolveEffectiveFrameBounds(collapsedRegion, [tallPortrait]).height).toBe(360);
        const linkedRegion: CanvasNodeData = { ...folder("linked-no-grow", true), height: 360, metadata: { frame: { collapsed: false, expandedWidth: 900, expandedHeight: 360 }, folder: { style: "glass", createdAt: "2026-08-20T00:00:00.000Z", assetFolderId: "af-1", projectId: "p-1" } } };
        expect(resolveEffectiveFrameBounds(linkedRegion, [tallPortrait]).height).toBe(360);
        const workflowRegion: CanvasNodeData = { ...region, id: "wf-no-grow", type: CanvasNodeType.Workflow };
        const workflowChild: CanvasNodeData = { ...tallPortrait, id: "wf-child-tall", parentId: workflowRegion.id };
        expect(resolveEffectiveFrameBounds(workflowRegion, [workflowChild]).height).toBe(360);
        expect(refitParentFrames([workflowRegion, workflowChild], new Set([workflowChild.id]), { shrink: true })[0].height).toBe(360);
    });
});
