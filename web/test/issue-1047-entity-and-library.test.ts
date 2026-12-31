import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
    buildAssetMentionReferences,
    buildCanvasAgentMentionReferences,
    buildCanvasResourceReferences,
    canvasResourceMentionToken,
} from "@/lib/canvas/canvas-resource-references";
import { connectCanvasResourceMention } from "@/lib/canvas/canvas-text-mention";
import {
    buildSyncCanvasAssetNode,
    estimateMentionAssetNodeSize,
    findMentionAssetNodePosition,
} from "@/pages/canvas/canvas-upload-asset-payload";
import { GenerationHistoryBatchBar } from "@/pages/assets/assets-generation-history";
import { AssetsBatchBar, buildAssetCardMenuItems } from "@/pages/assets/assets-grid-cards";
import {
    buildRemovedFromPersonalLibraryAsset,
    isWorkspaceGeneratedHistoryAsset,
    isWorkspacePersonalLibraryAsset,
} from "@/services/workspace-asset-read";
import type { AudioAsset, EntityAsset, ImageAsset, TextAsset, VideoAsset } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const entityAsset: EntityAsset = {
    id: "entity-linwan",
    kind: "entity",
    category: "character",
    status: "confirmed",
    title: "林晚",
    coverUrl: "https://cdn.example.com/linwan.png",
    tags: ["主角"],
    createdAt: "2026-12-30T00:00:00Z",
    updatedAt: "2026-12-30T00:00:00Z",
    data: {
        version: 1,
        definition: { consistencyPrompt: "黑色短发" },
        representations: [
            { id: "r1", role: "primary", url: "https://cdn.example.com/linwan.png" },
            { id: "r2", role: "side", url: "https://cdn.example.com/linwan-side.png" },
        ],
    },
};

const generatedSavedAsset: ImageAsset = {
    id: "gen-1",
    kind: "image",
    category: "environment",
    status: "confirmed",
    title: "雨夜街角",
    source: "生成任务",
    folderId: "folder-custom",
    coverUrl: "https://cdn.example.com/scene.png",
    tags: [],
    createdAt: "2026-12-30T00:00:00Z",
    updatedAt: "2026-12-30T00:00:00Z",
    metadata: {
        generationEffectKey: "fx-1",
        taskId: "task-1",
        savedToLibrary: true,
        favorite: true,
        source: "canvas-manual",
        projectName: "测试项目",
    },
    data: {
        dataUrl: "https://cdn.example.com/scene.png",
        width: 1280,
        height: 720,
        bytes: 2048,
        mimeType: "image/png",
    },
};

const sampleVideoAsset: VideoAsset = {
    id: "vid-1",
    kind: "video",
    category: "other",
    status: "confirmed",
    title: "雨夜空镜",
    tags: [],
    createdAt: "2026-12-30T00:00:00Z",
    updatedAt: "2026-12-30T00:00:00Z",
    data: {
        url: "https://cdn.example.com/rain.mp4",
        width: 1280,
        height: 720,
        durationMs: 5000,
        bytes: 4096,
        mimeType: "video/mp4",
    },
};

const sampleAudioAsset: AudioAsset = {
    id: "aud-1",
    kind: "audio",
    category: "other",
    status: "confirmed",
    title: "林晚旁白",
    tags: [],
    createdAt: "2026-12-30T00:00:00Z",
    updatedAt: "2026-12-30T00:00:00Z",
    data: {
        url: "https://cdn.example.com/voice.mp3",
        durationMs: 3200,
        bytes: 1024,
        mimeType: "audio/mpeg",
    },
};

const sampleTextAsset: TextAsset = {
    id: "txt-1",
    kind: "text",
    category: "other",
    status: "confirmed",
    title: "开场台词",
    tags: [],
    createdAt: "2026-12-30T00:00:00Z",
    updatedAt: "2026-12-30T00:00:00Z",
    data: {
        content: "雨停之前，我们必须离开。",
    },
};

describe("Issue #1047 unified @ mention auto-node placement and personal library decoupling", () => {
    test("buildSyncCanvasAssetNode places all personal-library asset kinds without overlapping and connects edges", () => {
        const targetNode: CanvasNodeData = {
            id: "vid-target",
            type: CanvasNodeType.Video,
            title: "镜头 1",
            position: { x: 800, y: 200 },
            width: 360,
            height: 220,
        };
        const assets = [entityAsset, generatedSavedAsset, sampleVideoAsset, sampleAudioAsset, sampleTextAsset] as const;
        let nodes: CanvasNodeData[] = [targetNode];
        let connections = [] as ReturnType<typeof connectCanvasResourceMention>["connections"];

        assets.forEach((asset, index) => {
            const size = estimateMentionAssetNodeSize(asset);
            const position = findMentionAssetNodePosition(targetNode, size, nodes);
            const created = buildSyncCanvasAssetNode(asset, position);
            expect(created.position).toEqual(position);
            expect(created.width).toBe(size.width);
            expect(created.height).toBe(size.height);

            // Ensure no overlap with any already-placed node on the canvas.
            for (const other of nodes) {
                const overlaps =
                    created.position.x < other.position.x + other.width &&
                    created.position.x + created.width > other.position.x &&
                    created.position.y < other.position.y + other.height &&
                    created.position.y + created.height > other.position.y;
                expect(overlaps).toBe(false);
            }

            const linked = connectCanvasResourceMention([...nodes, created], connections, targetNode.id, created.id, `edge-${index}`);
            nodes = linked.nodes;
            connections = linked.connections;
            expect(linked.reference.nodeId).toBe(created.id);
            expect(canvasResourceMentionToken(linked.reference)).toBe(`@[node:${created.id}]`);
        });

        expect(connections).toHaveLength(assets.length);
        const canvasRefs = buildCanvasResourceReferences(nodes, connections, targetNode.id);
        expect(canvasRefs.find((ref) => ref.boundAssetId === entityAsset.id)?.active).toBe(true);
        expect(canvasRefs.find((ref) => ref.boundAssetId === generatedSavedAsset.id)?.active).toBe(true);
        expect(canvasRefs.find((ref) => ref.boundAssetId === sampleVideoAsset.id)?.active).toBe(true);
        expect(canvasRefs.find((ref) => ref.boundAssetId === sampleAudioAsset.id)?.active).toBe(true);
        expect(canvasRefs.find((ref) => ref.boundAssetId === sampleTextAsset.id)?.active).toBe(true);

        const agentRefs = buildCanvasAgentMentionReferences(nodes);
        expect(agentRefs.find((ref) => ref.boundAssetId === generatedSavedAsset.id)?.nodeId).toBeDefined();
        expect(agentRefs.find((ref) => ref.boundAssetId === entityAsset.id)?.nodeId).toBeDefined();
    });

    test("buildAssetMentionReferences maps personal-library entity cards cleanly without duplicates", () => {
        const refs = buildAssetMentionReferences([entityAsset]);
        expect(refs).toHaveLength(1);
        expect(refs[0]?.kind).toBe("character");
        expect(refs[0]?.assetId).toBe("entity-linwan");
    });

    test("buildRemovedFromPersonalLibraryAsset clears all personal flags while preserving generation history", () => {
        expect(isWorkspaceGeneratedHistoryAsset(generatedSavedAsset)).toBe(true);
        expect(isWorkspacePersonalLibraryAsset(generatedSavedAsset)).toBe(true);

        const removed = buildRemovedFromPersonalLibraryAsset(generatedSavedAsset);
        expect(removed.folderId).toBeUndefined();
        expect(removed.metadata?.savedToLibrary).toBeUndefined();
        expect(removed.metadata?.favorite).toBeUndefined();
        expect(removed.metadata?.source).toBeUndefined();
        expect(removed.metadata?.generationEffectKey).toBe("fx-1");
        expect(removed.metadata?.taskId).toBe("task-1");
        expect(removed.metadata?.projectName).toBe("测试项目");
        expect(isWorkspaceGeneratedHistoryAsset(removed)).toBe(true);
        expect(isWorkspacePersonalLibraryAsset(removed)).toBe(false);
    });

    test("GenerationHistoryBatchBar switches to enabled remove action when all selected items are saved", () => {
        const html = renderToStaticMarkup(
            createElement(GenerationHistoryBatchBar, {
                count: 2,
                allSelected: false,
                onSelectAll: () => undefined,
                allSaved: true,
                onSaveAll: () => undefined,
                onRemoveAll: () => undefined,
                onDownloadAll: () => undefined,
                onDeleteAll: () => undefined,
                onClear: () => undefined,
            }),
        );
        expect(html).toContain("移出资产库");
        expect(html).not.toContain('disabled=""');
    });

    test("buildAssetCardMenuItems includes permanent delete warning item only when onHardDelete is provided", () => {
        const withHardDelete = buildAssetCardMenuItems({
            asset: generatedSavedAsset,
            folderOptions: [{ label: "未分类", value: "" }],
            pluginItemActions: [],
            onStartRename: () => undefined,
            onCopy: () => undefined,
            onDownload: () => undefined,
            onMoveToFolder: () => undefined,
            onHardDelete: () => undefined,
        });
        expect(withHardDelete.some((item) => item && "key" in item && item.key === "hard-delete")).toBe(true);

        const withoutHardDelete = buildAssetCardMenuItems({
            asset: generatedSavedAsset,
            folderOptions: [{ label: "未分类", value: "" }],
            pluginItemActions: [],
            onStartRename: () => undefined,
            onCopy: () => undefined,
            onDownload: () => undefined,
            onMoveToFolder: () => undefined,
        });
        expect(withoutHardDelete.some((item) => item && "key" in item && item.key === "hard-delete")).toBe(false);
    });

    test("AssetsBatchBar labels remove action clearly for pure vs mixed selections", () => {
        const pureHtml = renderToStaticMarkup(
            createElement(AssetsBatchBar, {
                count: 2,
                allSelected: false,
                generatedSelectedCount: 2,
                onSelectAll: () => undefined,
                onClear: () => undefined,
                onRemoveFromLibrary: () => undefined,
                onExport: () => undefined,
                onDelete: () => undefined,
                folderOptions: [{ label: "未分类", value: "" }],
                onMoveToFolder: () => undefined,
            }),
        );
        expect(pureHtml).toContain("移出资产库");

        const mixedHtml = renderToStaticMarkup(
            createElement(AssetsBatchBar, {
                count: 3,
                allSelected: false,
                generatedSelectedCount: 1,
                onSelectAll: () => undefined,
                onClear: () => undefined,
                onRemoveFromLibrary: () => undefined,
                onExport: () => undefined,
                onDelete: () => undefined,
                folderOptions: [{ label: "未分类", value: "" }],
                onMoveToFolder: () => undefined,
            }),
        );
        expect(mixedHtml).toContain("移出生成图 (1)");
    });
});
