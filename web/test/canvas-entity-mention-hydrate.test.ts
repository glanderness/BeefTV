import { describe, expect, test } from "bun:test";

import { buildNodeGenerationContext, hydrateNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { canOpenCanvasNodePromptPanel } from "@/lib/canvas/canvas-node-semantics";
import { fitImageNodeToDecodedSize } from "@/lib/canvas/canvas-node-size";
import { buildAssetMentionReferences, buildCanvasResourceReferences, canvasGenerationMentionMatches } from "@/lib/canvas/canvas-resource-references";
import { resolveCanvasStyleExecution } from "@/lib/canvas/canvas-style-execution";
import { compileBoundMediaReferences, renderCharacterReferenceBindings } from "@/lib/canvas/generation-reference-contract";
import { createStyleProfileSnapshot, serializeStyleProfile } from "@/lib/canvas/style-profile";
import { BATCH_UPLOAD_COLUMN_GAP, buildCanvasAssetPayloadNodes } from "@/pages/canvas/canvas-upload-asset-payload";
import type { EntityAsset } from "@/stores/asset-types";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const characterEntity: EntityAsset = {
    id: "entity-hero",
    kind: "entity",
    category: "character",
    status: "confirmed",
    title: "林晚",
    coverUrl: "https://cdn.example.com/linwan-main.png",
    tags: ["主角"],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    data: {
        definition: {
            role: "女主",
            aliases: ["晚晚"],
            appearance: "黑色短发，银框眼镜",
            clothing: "深灰风衣",
        },
        representations: [
            { id: "r1", role: "primary", url: "https://cdn.example.com/linwan-main.png" },
            { id: "r2", role: "side", url: "https://cdn.example.com/linwan-side.png" },
        ],
        voice: {
            voiceKey: "nova",
            voiceName: "冷静女声",
            language: "普通话",
            timbre: "清冷",
            instructions: "克制低语",
        },
    },
};

const envEntity: EntityAsset = {
    id: "entity-store",
    kind: "entity",
    category: "environment",
    status: "confirmed",
    title: "雨夜便利店",
    coverUrl: "https://cdn.example.com/store.png",
    tags: ["场景"],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    data: {
        definition: {
            description: "霓虹闪烁的街角便利店",
            lighting: "青橙霓虹反光",
        },
        representations: [
            { id: "e1", role: "primary", url: "https://cdn.example.com/store.png" },
        ],
    },
};

const propEntity: EntityAsset = {
    id: "entity-watch",
    kind: "entity",
    category: "prop",
    status: "confirmed",
    title: "旧怀表",
    coverUrl: "https://cdn.example.com/watch.png",
    tags: ["道具"],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    data: {
        definition: {
            material: "做旧黄铜",
            sizeScale: "掌心大小",
        },
        representations: [
            { id: "p1", role: "primary", url: "https://cdn.example.com/watch.png" },
        ],
    },
};

describe("direct @entity mention and freeform hydration", () => {
    test("a manually chosen main image precedes a turnaround sheet even with one video reference slot", async () => {
        const asset = {
            ...characterEntity,
            data: {
                ...characterEntity.data,
                representations: [
                    { id: "sheet", role: "turnaround_sheet", url: "https://cdn.example.com/sheet.png" },
                    ...characterEntity.data.representations!,
                ],
            },
        };
        const target: CanvasNodeData = {
            id: "video", type: CanvasNodeType.Video, title: "镜头", position: { x: 0, y: 0 }, width: 320, height: 240, metadata: {},
        };
        const base = buildNodeGenerationContext(target.id, [target], [], "@[asset:entity-hero] 走进房间", [asset], true);
        const hydrated = await hydrateNodeGenerationContext(base, "canvas", undefined, "video", false, false,
            { maxImages: 1, maxVideos: 0, maxAudios: 0 }, [asset]);
        expect(hydrated.referenceImages.map(image => image.dataUrl)).toEqual([characterEntity.coverUrl]);
    });

    test("direct @[asset:<entityId>] mentions resolve character, environment, and prop cards without placing nodes or domainProjectId", async () => {
        const mentionRefs = buildAssetMentionReferences([characterEntity, envEntity, propEntity]);
        expect(mentionRefs).toHaveLength(3);
        expect(mentionRefs[0]?.category).toBe("character");
        expect(mentionRefs[0]?.text).not.toContain("\n");
        expect(mentionRefs[0]?.searchText).toContain("晚晚");
        expect(mentionRefs[1]?.category).toBe("environment");
        expect(mentionRefs[2]?.category).toBe("prop");

        const targetNode: CanvasNodeData = {
            id: "img-target",
            type: CanvasNodeType.Image,
            title: "分镜1",
            position: { x: 0, y: 0 },
            width: 320,
            height: 240,
            metadata: {},
        };
        const prompt = "中景镜头，@[asset:entity-hero] 拿着 @[asset:entity-watch] 推门走进 @[asset:entity-store]";
        const baseContext = buildNodeGenerationContext(
            targetNode.id,
            [targetNode],
            [],
            prompt,
            [characterEntity, envEntity, propEntity],
            false,
        );
        expect(baseContext.characterReferences.map((item) => item.assetId)).toEqual(["entity-hero", "entity-watch", "entity-store"]);
        expect(baseContext.prompt).toContain("@角色1");
        expect(baseContext.prompt).toContain("@道具1");
        expect(baseContext.prompt).toContain("@场景1");

        const hydrated = await hydrateNodeGenerationContext(
            baseContext,
            "freeform-canvas-1",
            undefined,
            "image",
            false,
            true,
            { maxImages: 4, maxVideos: 0, maxAudios: 0 },
            [characterEntity, envEntity, propEntity],
        );

        // All 3 primary images + 1 supplemental side view fit within maxImages = 4.
        expect(hydrated.referenceImages.length).toBe(4);
        expect(hydrated.prompt).toContain("【角色卡：林晚】");
        expect(hydrated.prompt).toContain("【道具卡：旧怀表】");
        expect(hydrated.prompt).toContain("【场景卡：雨夜便利店】");
        expect(hydrated.resolvedCharacterVoices).toHaveLength(1);
        expect(hydrated.resolvedCharacterVoices[0]?.voiceKey).toBe("nova");

        const compiled = compileBoundMediaReferences(hydrated);
        expect(compiled.prompt).not.toContain("@[asset:");
    });

    test("project-linked canvas falls back to bare text-only unified character card when not linked in project", async () => {
        const bareCharacter: EntityAsset = {
            id: "entity-bare-draft",
            kind: "entity",
            category: "character",
            status: "confirmed",
            title: "草稿路人甲",
            coverUrl: "",
            tags: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            data: {
                definition: { appearance: "灰色鸭舌帽，背帆布包" },
                representations: [],
            },
        };
        const targetNode: CanvasNodeData = {
            id: "img-target-proj",
            type: CanvasNodeType.Image,
            title: "分镜2",
            position: { x: 0, y: 0 },
            width: 320,
            height: 240,
            metadata: {},
        };
        const baseContext = buildNodeGenerationContext(
            targetNode.id,
            [targetNode],
            [],
            "特写镜头，@[asset:entity-bare-draft] 回头张望",
            [bareCharacter],
            false,
        );
        const hydrated = await hydrateNodeGenerationContext(
            baseContext,
            "project-canvas-1",
            "domain-proj-1",
            "image",
            false,
            true,
            { maxImages: 4, maxVideos: 0, maxAudios: 0 },
            [bareCharacter],
        );
        expect(hydrated.prompt).toContain("【角色卡：草稿路人甲】");
        expect(hydrated.prompt).toContain("灰色鸭舌帽");
        expect(hydrated.referenceImages).toHaveLength(0);
    });

    test("video mode bindings render matching @角色/@场景/@道具 wording", async () => {
        const targetNode: CanvasNodeData = {
            id: "vid-target",
            type: CanvasNodeType.Video,
            title: "镜头1",
            position: { x: 0, y: 0 },
            width: 320,
            height: 240,
            metadata: {},
        };
        const baseContext = buildNodeGenerationContext(
            targetNode.id,
            [targetNode],
            [],
            "@[asset:entity-hero] 拿着 @[asset:entity-watch] 走过 @[asset:entity-store]",
            [characterEntity, envEntity, propEntity],
            true,
            { preserveMediaBindings: true },
        );
        const hydrated = await hydrateNodeGenerationContext(
            baseContext,
            "freeform-canvas-1",
            undefined,
            "video",
            false,
            false,
            { maxImages: 4, maxVideos: 0, maxAudios: 2 },
            [characterEntity, envEntity, propEntity],
        );
        expect(hydrated.characterReferenceBindings).toHaveLength(3);
        const rendered = renderCharacterReferenceBindings(hydrated.characterReferenceBindings!, hydrated);
        expect(rendered).toContain("@角色1 与「林晚」指同一角色");
        expect(rendered).toContain("主定妆");
        expect(rendered).toContain("侧面");
        expect(rendered).toContain("@道具1 与「旧怀表」指同一道具");
        expect(rendered).toContain("@场景1 与「雨夜便利店」指同一场景");
    });

    test("video hydration injects streamlined visual anchor and speaking style even without a voice sample, while dropping clothing/props noise", async () => {
        const styleOnlyCharacter: EntityAsset = {
            id: "entity-style-only",
            kind: "entity",
            category: "character",
            status: "confirmed",
            title: "林晚",
            coverUrl: "https://cdn.example.com/linwan-main.png",
            tags: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            data: {
                definition: {
                    role: "不应注入的职业身份",
                    appearance: "黑色短发，左眼角泪痣，冷调电影实拍质感",
                    clothing: "不应注入的固定风衣",
                    props: "不应注入的黑伞",
                },
                representations: [
                    { id: "r2", role: "turnaround_sheet", label: "三视图", url: "https://cdn.example.com/linwan-turn.png" },
                    { id: "r1", role: "primary", label: "主定妆", url: "https://cdn.example.com/linwan-main.png" },
                ],
                voice: {
                    instructions: "普通话标准，青年女声，低沉冷静、语速偏慢",
                },
            },
        };
        const targetNode: CanvasNodeData = {
            id: "vid-target-2",
            type: CanvasNodeType.Video,
            title: "镜头2",
            position: { x: 0, y: 0 },
            width: 320,
            height: 240,
            metadata: {},
        };
        const baseContext = buildNodeGenerationContext(
            targetNode.id,
            [targetNode],
            [],
            "@[asset:entity-style-only] 在便利店门口轻声说：进来避雨吧。",
            [styleOnlyCharacter],
            true,
            { preserveMediaBindings: true },
        );
        const hydrated = await hydrateNodeGenerationContext(
            baseContext,
            "freeform-canvas-2",
            undefined,
            "video",
            true,
            true,
            { maxImages: 4, maxVideos: 0, maxAudios: 2 },
            [styleOnlyCharacter],
        );
        // Preferred image ordering puts primary ahead of turnaround_sheet.
        expect(hydrated.referenceImages.map((img) => img.url)).toEqual([
            "https://cdn.example.com/linwan-main.png",
            "https://cdn.example.com/linwan-turn.png",
        ]);
        expect(hydrated.prompt).toContain("【角色卡：林晚】");
        expect(hydrated.prompt).toContain("左眼角泪痣");
        expect(hydrated.prompt).not.toContain("不应注入");
        // Speaking style works without a bound audio sample or voiceKey.
        expect(hydrated.resolvedCharacterVoices).toHaveLength(1);
        expect(hydrated.prompt).toContain("【角色声音：林晚】\n说话风格：普通话标准，青年女声，低沉冷静、语速偏慢");
        const renderedBindings = renderCharacterReferenceBindings(hydrated.characterReferenceBindings!, hydrated);
        expect(renderedBindings).toContain("@图片1 为主定妆、@图片2 为三视图");

        // Muted video omits speaking style block while retaining streamlined visual anchor.
        const mutedHydrated = await hydrateNodeGenerationContext(
            baseContext,
            "freeform-canvas-2",
            undefined,
            "video",
            false,
            true,
            { maxImages: 4, maxVideos: 0, maxAudios: 2 },
            [styleOnlyCharacter],
            undefined,
            { includeCharacterVoiceStyle: false },
        );
        expect(mutedHydrated.prompt).toContain("【角色卡：林晚】");
        expect(mutedHydrated.prompt).not.toContain("【角色声音：");
        expect(mutedHydrated.referenceAudios).toHaveLength(0);
    });

    test("batch image insertion keeps width strictly uniform across 9:16, 4:3, 2:3, 16:9, and ultra-wide panoramas without column overlap", async () => {
        const nodes = await buildCanvasAssetPayloadNodes(
            [
                { kind: "image", title: "9:16竖屏", dataUrl: "", url: "https://cdn.example.com/v.png", width: 1080, height: 1920 },
                { kind: "image", title: "4:3横屏", dataUrl: "", url: "https://cdn.example.com/f.png", width: 1200, height: 900 },
                { kind: "image", title: "3:1超宽全景", dataUrl: "", url: "https://cdn.example.com/p.png", width: 3000, height: 1000 },
                { kind: "image", title: "2:3定妆", dataUrl: "", url: "https://cdn.example.com/c.png", width: 800, height: 1200 },
                { kind: "image", title: "16:9宽屏", dataUrl: "", url: "https://cdn.example.com/w.png", width: 1920, height: 1080 },
            ],
            { x: 400, y: 300 },
        );
        expect(nodes).toHaveLength(5);
        const expectedDims: Array<[number, number, number]> = [
            [1080, 1920, 569],
            [1200, 900, 240],
            [3000, 1000, 120],
            [800, 1200, 480],
            [1920, 1080, 180],
        ];
        nodes.forEach((node, index) => {
            const [naturalW, naturalH, expectedH] = expectedDims[index]!;
            expect(node.width).toBe(320);
            expect(node.height).toBe(expectedH);
            expect(node.width).toBeLessThan(BATCH_UPLOAD_COLUMN_GAP);
            // Image decode callback must preserve the uniform 320px width (including 3:1 panorama and 9:16 portrait).
            const afterDecode = fitImageNodeToDecodedSize(node, naturalW, naturalH);
            expect(afterDecode.width).toBe(320);
            expect(afterDecode.height).toBe(expectedH);
        });
        // Verify zero horizontal overlap between columns in row 0.
        expect(nodes[0]!.position.x + nodes[0]!.width).toBeLessThan(nodes[1]!.position.x);
        expect(nodes[1]!.position.x + nodes[1]!.width).toBeLessThan(nodes[2]!.position.x);
    });

    test("canvas Scene and Prop nodes resolve @[node:...] and @场景1/@道具1 mentions cleanly with per-category numbering", async () => {
        const charNode: CanvasNodeData = {
            id: "node-char-1",
            type: CanvasNodeType.Text,
            title: "林晚",
            position: { x: 0, y: 0 },
            width: 240,
            height: 280,
            metadata: {
                workflowKind: "character",
                entityCategory: "character",
                characterAssetId: characterEntity.id,
                characterName: characterEntity.title,
                characterCoverUrl: characterEntity.coverUrl,
            },
        };
        const envNode: CanvasNodeData = {
            id: "node-env-1",
            type: CanvasNodeType.Text,
            title: "雨夜便利店",
            position: { x: 300, y: 0 },
            width: 240,
            height: 280,
            metadata: {
                workflowKind: "character",
                entityCategory: "environment",
                characterAssetId: envEntity.id,
                characterName: envEntity.title,
                characterCoverUrl: envEntity.coverUrl,
            },
        };
        const propNode: CanvasNodeData = {
            id: "node-prop-1",
            type: CanvasNodeType.Text,
            title: "旧怀表",
            position: { x: 600, y: 0 },
            width: 240,
            height: 280,
            metadata: {
                workflowKind: "character",
                entityCategory: "prop",
                characterAssetId: propEntity.id,
                characterName: propEntity.title,
                characterCoverUrl: propEntity.coverUrl,
            },
        };
        const targetNode: CanvasNodeData = {
            id: "img-gen-1",
            type: CanvasNodeType.Image,
            title: "分镜图",
            position: { x: 900, y: 0 },
            width: 320,
            height: 240,
            metadata: {},
        };

        const refs = buildCanvasResourceReferences([charNode, envNode, propNode, targetNode], [], targetNode.id);
        expect(refs.map((r) => `${r.label}:${r.category}`)).toEqual([
            "角色1:character",
            "场景1:environment",
            "道具1:prop",
        ]);
        expect(canvasGenerationMentionMatches("@角色1 在 @场景1 拿起 @道具1").map((m) => m[0])).toEqual([
            "@角色1",
            "@场景1",
            "@道具1",
        ]);

        const connections = [
            { id: "c-char", fromNodeId: charNode.id, toNodeId: targetNode.id },
            { id: "c-env", fromNodeId: envNode.id, toNodeId: targetNode.id },
            { id: "c-prop", fromNodeId: propNode.id, toNodeId: targetNode.id },
        ];

        // Connected @[node:...] picks on an Image node must rewrite and hydrate without leaking tokens.
        const ctxByNodeToken = buildNodeGenerationContext(
            targetNode.id,
            [charNode, envNode, propNode, targetNode],
            connections,
            "@[node:node-char-1] 在 @[node:node-env-1] 举起 @[node:node-prop-1]",
            [characterEntity, envEntity, propEntity],
            false,
        );
        expect(ctxByNodeToken.characterReferences.map((item) => item.assetId)).toEqual([
            characterEntity.id,
            envEntity.id,
            propEntity.id,
        ]);
        expect(ctxByNodeToken.prompt).toBe("@角色1 在 @场景1 举起 @道具1");

        // Typing @场景1 and @道具1 directly also resolves cleanly.
        const ctxBySlotLabel = buildNodeGenerationContext(
            targetNode.id,
            [charNode, envNode, propNode, targetNode],
            connections,
            "@场景1 里 @道具1 特写",
            [characterEntity, envEntity, propEntity],
            false,
        );
        expect(ctxBySlotLabel.characterReferences.map((item) => item.assetId)).toEqual([
            envEntity.id,
            propEntity.id,
        ]);
    });

    test("styleboard and Skill carrier nodes never open the text-rewrite composer, and style applies to both image and video", () => {
        const styleProfile = createStyleProfileSnapshot({
            presetId: "ink-narrative",
            title: "水墨叙事",
            description: "宣纸留白",
            tags: ["水墨"],
            prompt: "中国传统水墨叙事动画质感，宣纸留白，焦墨勾线与少量朱砂点色",
            source: "builtin",
            revision: 1,
        });
        const styleNode: CanvasNodeData = {
            id: "node-style-1",
            type: CanvasNodeType.Text,
            title: "画风 · 水墨叙事",
            position: { x: 0, y: 0 },
            width: 420,
            height: 220,
            metadata: {
                workflowKind: "styleboard",
                stylePresetId: "ink-narrative",
                styleProfileJson: serializeStyleProfile(styleProfile),
                content: styleProfile.prompt,
            },
        };
        const skillNode: CanvasNodeData = {
            id: "node-skill-1",
            type: CanvasNodeType.Skill,
            title: "分镜拆解技能",
            position: { x: 0, y: 300 },
            width: 280,
            height: 160,
            metadata: {},
        };
        const videoNode: CanvasNodeData = {
            id: "node-vid-1",
            type: CanvasNodeType.Video,
            title: "视频1",
            position: { x: 400, y: 0 },
            width: 320,
            height: 200,
            metadata: {},
        };
        expect(canOpenCanvasNodePromptPanel(styleNode)).toBe(false);
        expect(canOpenCanvasNodePromptPanel(skillNode)).toBe(false);

        const minimalConfig = { model: "seedance-2.5", apiFormat: "openai-video" } as unknown as AiConfig;
        const imgRuntime = resolveCanvasStyleExecution([styleNode, videoNode], videoNode, "竹林剑客", minimalConfig, "image");
        const vidRuntime = resolveCanvasStyleExecution([styleNode, videoNode], videoNode, "竹林剑客缓缓收剑", minimalConfig, "video");
        expect(imgRuntime?.prompt).toContain("【项目画风】");
        expect(imgRuntime?.prompt).toContain("宣纸留白");
        expect(vidRuntime?.prompt).toContain("【项目画风】");
        expect(vidRuntime?.prompt).toContain("宣纸留白");
        expect(vidRuntime?.prompt).not.toContain("负面");
    });
});
