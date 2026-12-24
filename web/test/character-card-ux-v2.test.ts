import { describe, expect, test } from "bun:test";

import { buildEntityCardSaveCandidate } from "@/components/assets/entity-card-save";
import { buildCanvasNodeOutlineGroups } from "@/lib/canvas/canvas-node-outline";
import {
    buildEntityCardDraftFromNode,
    buildEntityDefinitionDraft,
    entityCardSummaryLine,
} from "@/lib/entity-card";
import type { EntityAsset } from "@/stores/asset-types";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

describe("character card UX v2 real-creation fixes", () => {
    test("buildEntityCardDraftFromNode writes prompt to unified consistencyPrompt for characters", () => {
        const node: CanvasNodeData = {
            id: "img-1",
            type: CanvasNodeType.Image,
            title: "图片节点 1",
            position: { x: 0, y: 0 },
            width: 320,
            height: 180,
            metadata: {
                prompt: "25岁东亚女性，黑色齐耳波波头短发，米黑色长风衣",
                storageKey: "resource:res-portrait",
                content: "/api/resources/res-portrait/file",
            },
        };
        const draft = buildEntityCardDraftFromNode(node, "character");
        expect(draft.definition?.consistencyPrompt).toBe("25岁东亚女性，黑色齐耳波波头短发，米黑色长风衣");
        expect(draft.definition?.appearance).toBeUndefined();
    });

    test("buildEntityDefinitionDraft lifts legacy appearance into consistencyPrompt and clears duplicate on save", () => {
        const legacyDef = {
            appearance: "旧版生图提示词：短发女角色",
            role: "女主",
        };
        const draft = buildEntityDefinitionDraft(legacyDef);
        expect(draft.consistencyPrompt).toBe("旧版生图提示词：短发女角色");
        expect(draft.appearance).toBe("");

        const liveAsset: EntityAsset = {
            id: "entity-linwan",
            kind: "entity",
            category: "character",
            status: "confirmed",
            title: "林晚",
            coverUrl: "",
            tags: [],
            data: {
                version: 1,
                locked: true,
                definition: legacyDef,
            },
            createdAt: "2026-12-24T00:00:00Z",
            updatedAt: "2026-12-24T00:00:00Z",
        };
        const { candidate } = buildEntityCardSaveCandidate({
            mode: "edit",
            liveAsset,
            targetId: liveAsset.id,
            category: "character",
            title: "林晚",
            folderId: "",
            projectName: "",
            tags: [],
            definition: { ...draft, consistencyPrompt: "深红色防水风衣，黑色齐耳波波头" },
            baselineDraft: draft,
            representations: [],
            voice: {},
            locked: true,
            projectExclusive: false,
            unlockedFromLocked: false,
        });
        expect(candidate.data.definition?.consistencyPrompt).toBe("深红色防水风衣，黑色齐耳波波头");
        expect(candidate.data.definition?.appearance).toBeUndefined();
        expect(entityCardSummaryLine(candidate)).toContain("深红色防水风衣");
    });

    test("buildEntityDefinitionDraft merges divergent legacy appearance and drops aliases when cleared", () => {
        const legacyDef = {
            appearance: "左侧泪痣",
            外貌: "乌黑短发",
            consistencyPrompt: "深灰色茶馆围裙",
        };
        const draft = buildEntityDefinitionDraft(legacyDef);
        expect(draft.consistencyPrompt).toContain("深灰色茶馆围裙");
        expect(draft.consistencyPrompt).toContain("左侧泪痣");
        expect(draft.appearance).toBe("");

        const liveAsset: EntityAsset = {
            id: "entity-linwan-legacy",
            kind: "entity",
            category: "character",
            status: "confirmed",
            title: "林晚",
            coverUrl: "",
            tags: [],
            data: {
                version: 1,
                locked: true,
                definition: legacyDef,
            },
            createdAt: "2026-12-24T00:00:00Z",
            updatedAt: "2026-12-24T00:00:00Z",
        };
        const { candidate } = buildEntityCardSaveCandidate({
            mode: "edit",
            liveAsset,
            targetId: liveAsset.id,
            category: "character",
            title: "林晚",
            folderId: "",
            projectName: "",
            tags: [],
            definition: { ...draft, consistencyPrompt: "" },
            baselineDraft: draft,
            representations: [],
            voice: {},
            locked: true,
            projectExclusive: false,
            unlockedFromLocked: false,
        });
        expect(candidate.data.definition?.consistencyPrompt).toBeUndefined();
        expect(candidate.data.definition?.appearance).toBeUndefined();
        expect(candidate.data.definition?.["外貌"]).toBeUndefined();
    });

    test("entityCardSummaryLine prioritizes consistencyPrompt over legacy appearance", () => {
        const card: EntityAsset = {
            id: "entity-1",
            kind: "entity",
            category: "character",
            status: "confirmed",
            title: "林晚",
            coverUrl: "",
            tags: [],
            data: {
                version: 2,
                definition: {
                    appearance: "旧提示词不应覆盖",
                    consistencyPrompt: "最新外观：深红色防水风衣",
                },
            },
            createdAt: "",
            updatedAt: "",
        };
        expect(entityCardSummaryLine(card)).toContain("最新外观：深红色防水风衣");
        expect(entityCardSummaryLine(card)).not.toContain("旧提示词不应覆盖");
    });

    test("saving legacy appearance card without editing appearance preserves it in consistencyPrompt and drops legacy key", () => {
        const legacyDef = {
            appearance: "旧版唯一外观描述",
            role: "女主",
        };
        const draft = buildEntityDefinitionDraft(legacyDef);
        const liveAsset: EntityAsset = {
            id: "entity-untouched-legacy",
            kind: "entity",
            category: "character",
            status: "confirmed",
            title: "林晚",
            coverUrl: "",
            tags: [],
            data: { version: 1, locked: true, definition: legacyDef },
            createdAt: "2026-12-24T00:00:00Z",
            updatedAt: "2026-12-24T00:00:00Z",
        };
        const { candidate } = buildEntityCardSaveCandidate({
            mode: "edit",
            liveAsset,
            targetId: liveAsset.id,
            category: "character",
            title: "林晚",
            folderId: "",
            projectName: "",
            tags: ["主角"],
            definition: draft,
            baselineDraft: draft,
            representations: [],
            voice: {},
            locked: true,
            projectExclusive: false,
            unlockedFromLocked: false,
        });
        expect(candidate.data.definition?.consistencyPrompt).toBe("旧版唯一外观描述");
        expect(candidate.data.definition?.appearance).toBeUndefined();
    });

    test("canvas outline groups bound entity cards under 主体卡 in type mode", () => {
        const charNode: CanvasNodeData = {
            id: "char-1",
            type: CanvasNodeType.Text,
            title: "林晚",
            position: { x: 0, y: 0 },
            width: 280,
            height: 320,
            metadata: {
                workflowKind: "character",
                characterAssetId: "entity-linwan",
                entityCategory: "character",
            },
        };
        const textNode: CanvasNodeData = {
            id: "txt-1",
            type: CanvasNodeType.Text,
            title: "旁白",
            position: { x: 0, y: 400 },
            width: 280,
            height: 160,
            metadata: { content: "雨声" },
        };
        const groups = buildCanvasNodeOutlineGroups([charNode, textNode], { mode: "type" });
        expect(groups.find((g) => g.label === "主体卡")?.items.map((i) => i.node.id)).toEqual(["char-1"]);
        expect(groups.find((g) => g.label === "剧本与文本")?.items.map((i) => i.node.id)).toEqual(["txt-1"]);
    });

    test("canvas outline labels bound entity cards by entity category instead of text node", () => {
        const charNode: CanvasNodeData = {
            id: "char-1",
            type: CanvasNodeType.Text,
            title: "林晚",
            position: { x: 0, y: 0 },
            width: 280,
            height: 320,
            metadata: {
                workflowKind: "character",
                characterAssetId: "entity-linwan",
                entityCategory: "character",
            },
        };
        const propNode: CanvasNodeData = {
            id: "prop-1",
            type: CanvasNodeType.Text,
            title: "青瓷茶杯",
            position: { x: 0, y: 400 },
            width: 280,
            height: 320,
            metadata: {
                workflowKind: "character",
                characterAssetId: "entity-cup",
                entityCategory: "prop",
            },
        };
        const groups = buildCanvasNodeOutlineGroups([charNode, propNode], { mode: "group" });
        const items = groups.flatMap((group) => group.items);
        expect(items.find((item) => item.node.id === "char-1")?.typeLabel).toBe("角色卡");
        expect(items.find((item) => item.node.id === "char-1")?.subtitle).toBe("角色卡");
        expect(items.find((item) => item.node.id === "prop-1")?.typeLabel).toBe("道具卡");
    });
});
