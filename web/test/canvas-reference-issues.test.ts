import { expect, test } from "bun:test";
import { canvasReferenceIssues, removeCanvasReferenceTokens, replaceCanvasReferenceToken } from "../src/lib/canvas/canvas-reference-issues";
import { buildCanvasNodeMentionReferenceMap, type CanvasResourceReference } from "../src/lib/canvas/canvas-resource-references";
import { inspectNodeGenerationMentions } from "../src/components/canvas/canvas-node-generation";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";
import type { Asset } from "../src/stores/use-asset-store";

const image: CanvasResourceReference = { id: "image", nodeId: "image", kind: "image", label: "图片1", title: "人物照片", previewUrl: "data:image/png;base64,AA", active: true };
const nodes: CanvasNodeData[] = [
    { id: "image", type: CanvasNodeType.Image, title: "人物照片", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: "data:image/png;base64,AA" } },
    { id: "target", type: CanvasNodeType.Video, title: "生成视频", position: { x: 0, y: 200 }, width: 100, height: 100, metadata: {} },
];
const connections = [{ id: "edge", fromNodeId: "image", toNodeId: "target" }];

test("UI issue descriptions consume the same unresolved bindings as submission", () => {
    const asset: Asset = { id: "a", kind: "image", title: "素材库图片", status: "confirmed", coverUrl: "", tags: [], createdAt: "", updatedAt: "", data: { dataUrl: "data:image/png;base64,AA", width: 1, height: 1, mimeType: "image/png", bytes: 1 } };
    expect(inspectNodeGenerationMentions("target", nodes, connections, "使用 @[node:image]、@图片1 和 @[asset:a]。", [asset]).unresolved).toEqual([]);
    const unresolved = inspectNodeGenerationMentions("target", nodes, [], "使用 @[node:image] 和 @图片9。", []).unresolved;
    const issues = canvasReferenceIssues(unresolved, [{ ...image, active: false }], nodes);
    expect(issues.map((issue) => issue.title)).toEqual(["人物照片", "图片9"]);
    expect(issues[0].nodeId).toBe("image");
    expect(issues[0].reason).toBe("未连接到当前生成节点");

    const emptyUpstreamNodes: CanvasNodeData[] = [
        { id: "hero", type: CanvasNodeType.Image, title: "精修高清首帧", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {} },
        nodes[1],
    ];
    const emptyConns = [{ id: "edge-hero", fromNodeId: "hero", toNodeId: "target" }];
    const emptyUnresolved = inspectNodeGenerationMentions("target", emptyUpstreamNodes, emptyConns, "参考 @[node:hero]", []).unresolved;
    const pendingIssues = canvasReferenceIssues(emptyUnresolved, [], emptyUpstreamNodes, new Set(["hero"]));
    expect(pendingIssues).toHaveLength(1);
    expect(pendingIssues[0].title).toBe("精修高清首帧");
    expect(pendingIssues[0].reason).toBe("上游节点尚未生成内容，请先生成该节点");
});

test("missing IDs get deduplicated readable labels without leaking IDs", () => {
    const [issue] = canvasReferenceIssues(["@[asset:opaque-id]", "@[asset:opaque-id]"], []);
    expect(issue.title).toBe("素材库引用 1");
    expect(issue.reason).not.toContain("opaque-id");
    expect(canvasReferenceIssues(["@图片1abc", "@图片1"], [])).toHaveLength(1);
});

test("preview availability does not define generation eligibility", () => {
    const unresolved = inspectNodeGenerationMentions("target", nodes, connections, "参考 @[node:image] 和 @图片1|", []).unresolved;
    expect(canvasReferenceIssues(unresolved, [{ ...image, previewUrl: undefined }], nodes)).toEqual([]);
});

test("reselect replaces every occurrence of one binding and leaves other bindings and prose untouched", () => {
    const prompt = "@[asset:a] 与 @[asset:ab]，然后 @[asset:a]。IMAGE 1 不改";
    expect(replaceCanvasReferenceToken(prompt, "@[asset:a]", "@[node:image]")).toBe("@[node:image] 与 @[asset:ab]，然后 @[node:image]。IMAGE 1 不改");
    expect(replaceCanvasReferenceToken("@图片1abc @图片1。@图片10", "@图片1", "@[asset:a]")).toBe("@图片1abc @[asset:a]。@图片10");
});

test("removeCanvasReferenceTokens removes only targeted tokens and preserves line breaks", () => {
    const prompt = "参考 @[node:dead-1] @[node:dead-2] ，保留 @[node:live-1]\n  第二行保留缩进 @[node:dead-1] 继续。";
    expect(removeCanvasReferenceTokens(prompt, ["@[node:dead-1]", "@[node:dead-2]"])).toBe(
        "参考，保留 @[node:live-1]\n  第二行保留缩进 继续。",
    );
    expect(removeCanvasReferenceTokens("@[node:live-1] 正常提示词", [])).toBe("@[node:live-1] 正常提示词");
});

test("batch child inherits upstream references from linked batch root without false disconnected warnings", () => {
    const refNodes: CanvasNodeData[] = [
        { id: "ref-1", type: CanvasNodeType.Image, title: "主角正脸", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: "data:image/png;base64,AA" } },
        { id: "ref-2", type: CanvasNodeType.Image, title: "雨夜街景", position: { x: 0, y: 120 }, width: 100, height: 100, metadata: { content: "data:image/png;base64,BB" } },
        { id: "root", type: CanvasNodeType.Image, title: "批量主图", position: { x: 200, y: 0 }, width: 100, height: 100, metadata: { content: "data:image/png;base64,CC", isBatchRoot: true } },
        { id: "child-1", type: CanvasNodeType.Image, title: "批量子图 1", position: { x: 400, y: 0 }, width: 100, height: 100, metadata: { content: "data:image/png;base64,DD", batchRootId: "root" } },
    ];
    const batchConns = [
        { id: "c1", fromNodeId: "ref-1", toNodeId: "root" },
        { id: "c2", fromNodeId: "ref-2", toNodeId: "root" },
        { id: "c3", fromNodeId: "root", toNodeId: "child-1" },
    ];
    expect(inspectNodeGenerationMentions("child-1", refNodes, batchConns, "参考 @[node:ref-1] 和 @[node:ref-2] 与 @[node:root]", []).unresolved).toEqual([]);
    const mapRefs = buildCanvasNodeMentionReferenceMap(refNodes, batchConns, [refNodes[3]]).get("child-1") || [];
    expect(mapRefs.map((ref) => `${ref.label}:${ref.nodeId}`)).toEqual(["图片1:ref-1", "图片2:ref-2", "图片3:root"]);
    const deletedRefUnresolved = inspectNodeGenerationMentions("child-1", refNodes, batchConns, "参考 @[node:ref-1] 和 @[node:gone]", []).unresolved;
    expect(deletedRefUnresolved).toEqual(["@[node:gone]"]);
    const [issue] = canvasReferenceIssues(deletedRefUnresolved, [], refNodes);
    expect(issue.title).toBe("已失效的节点引用");
});
