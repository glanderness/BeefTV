import { describe, expect, test } from "bun:test";

import { buildNodeGenerationContext, compileNodeGenerationReferences, finalizeNodeGenerationContext, hydrateNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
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

    test("Image node preserves all connected ordinary images (1-N order) when mixed with @entity mention and emits image entity binding header", async () => {
        const charNode: CanvasNodeData = {
            id: "node-char-linwan",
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
        const img1: CanvasNodeData = {
            id: "node-ref-1",
            type: CanvasNodeType.Image,
            title: "雨夜老街",
            position: { x: 0, y: 320 },
            width: 240,
            height: 240,
            metadata: { content: "https://cdn.example.com/ref1.png" },
        };
        const img2: CanvasNodeData = {
            id: "node-ref-2",
            type: CanvasNodeType.Image,
            title: "深夜拉面灯牌",
            position: { x: 0, y: 600 },
            width: 240,
            height: 240,
            metadata: { content: "https://cdn.example.com/ref2.png" },
        };
        const img3: CanvasNodeData = {
            id: "node-ref-3",
            type: CanvasNodeType.Image,
            title: "青花瓷热茶杯",
            position: { x: 0, y: 880 },
            width: 240,
            height: 240,
            metadata: { content: "https://cdn.example.com/ref3.png" },
        };
        const targetNode: CanvasNodeData = {
            id: "node-gen-image",
            type: CanvasNodeType.Image,
            title: "混合参考生图",
            position: { x: 500, y: 0 },
            width: 320,
            height: 320,
            metadata: {},
        };
        // Character connected FIRST before ordinary images!
        const connections = [
            { id: "e-char", fromNodeId: charNode.id, toNodeId: targetNode.id },
            { id: "e-1", fromNodeId: img1.id, toNodeId: targetNode.id },
            { id: "e-2", fromNodeId: img2.id, toNodeId: targetNode.id },
            { id: "e-3", fromNodeId: img3.id, toNodeId: targetNode.id },
        ];
        const nodes = [charNode, img1, img2, img3, targetNode];

        // Case A: @林晚 + handwritten 图1/图3
        const baseContext = buildNodeGenerationContext(
            targetNode.id,
            nodes,
            connections,
            "@[node:node-char-linwan] 站在图1的雨夜老街，拿着图3的茶杯",
            [characterEntity],
            false,
        );
        expect(baseContext.referenceImages.map((img) => img.id)).toEqual([img1.id, img2.id, img3.id]);
        expect(baseContext.characterReferences.map((ref) => ref.assetId)).toEqual([characterEntity.id]);

        const hydrated = await hydrateNodeGenerationContext(
            baseContext,
            "canvas-img-mixed",
            undefined,
            "image",
            false,
            true,
            { maxImages: 6, maxVideos: 0, maxAudios: 0 },
            [characterEntity],
        );
        expect(hydrated.imageEntityBindingHeader).toBe(true);
        const compiled = compileNodeGenerationReferences(hydrated, { model: "dola-seedream-5-0-flash-260915", channels: [] } as unknown as AiConfig);
        expect(compiled.referenceImages.map((img) => img.id)).toEqual([
            img1.id,
            img2.id,
            img3.id,
            "character-reference-1",
            "character-reference-2",
        ]);
        expect(compiled.prompt).toContain("@角色1 与「林晚」指同一角色");
        expect(compiled.prompt).toContain("@图片4");
        expect(compiled.prompt).toContain("@图片5");
        expect(compiled.prompt).toContain("图1的雨夜老街");
        expect(compiled.prompt).toContain("图3的茶杯");

        // Case B: @林晚 + explicit @图片2 keeps all 3 ordinary images and preserves @图片2 numbering
        const mixedExplicit = buildNodeGenerationContext(
            targetNode.id,
            nodes,
            connections,
            "@[node:node-char-linwan] 旁边的 @图片2 灯牌发光",
            [characterEntity],
            false,
        );
        expect(mixedExplicit.referenceImages.map((img) => img.id)).toEqual([img1.id, img2.id, img3.id]);
        expect(mixedExplicit.characterReferences.map((ref) => ref.assetId)).toEqual([characterEntity.id]);
        expect(mixedExplicit.prompt).toBe("@角色1 旁边的 @图片2 灯牌发光");

        // finalizeNodeGenerationContext shares identical binding compilation across image, video, and audio
        const finalizedImage = finalizeNodeGenerationContext({
            context: hydrated,
            mode: "image",
            config: { model: "dola-seedream-5-0-flash-260915", channels: [] } as unknown as AiConfig,
        });
        expect(finalizedImage.prompt).toContain("@角色1 与「林晚」指同一角色");
        expect(finalizedImage.prompt).toContain("@图片4");
        expect(finalizedImage.prompt).toContain("@图片5");

        const finalizedAudio = finalizeNodeGenerationContext({
            context: {
                prompt: "你好",
                referenceImages: [],
                referenceVideos: [],
                referenceAudios: [{ id: "aud-1", name: "a.mp3", type: "audio/mpeg", url: "https://cdn.example.com/a.mp3" }],
                characterReferences: [],
                resolvedCharacterVersions: [],
                resolvedCharacterVoices: [],
                characterReferenceBindings: [{ role: 1, name: "林晚", imageIds: [], audioIds: ["aud-1"] }],
                textCount: 0,
                imageCount: 0,
                videoCount: 0,
                audioCount: 1,
            },
            mode: "audio",
            config: { model: "seed-audio-1.5", channels: [] } as unknown as AiConfig,
            prependAudioCharacterBindings: true,
        });
        expect(finalizedAudio.prompt).toContain("@角色1");
        expect(finalizedAudio.prompt).toContain("@音频1");
        expect(finalizedAudio.prompt).toContain("你好");

        const finalizedAudioNoHeader = finalizeNodeGenerationContext({
            context: {
                prompt: "你好",
                referenceImages: [],
                referenceVideos: [],
                referenceAudios: [{ id: "aud-1", name: "a.mp3", type: "audio/mpeg", url: "https://cdn.example.com/a.mp3" }],
                characterReferences: [],
                resolvedCharacterVersions: [],
                resolvedCharacterVoices: [],
                characterReferenceBindings: [{ role: 1, name: "林晚", imageIds: [], audioIds: ["aud-1"] }],
                textCount: 0,
                imageCount: 0,
                videoCount: 0,
                audioCount: 1,
            },
            mode: "audio",
            config: { model: "qwen3-tts-beeftv", channels: [] } as unknown as AiConfig,
            prependAudioCharacterBindings: false,
        });
        expect(finalizedAudioNoHeader.prompt).toBe("你好");

        // Regression: image mode with imageEntityBindingHeader=true and boundMediaMentions=undefined
        // (e.g. an explicitly referenced text node containing @[node:img-1]) must NOT throw strict missing-media error.
        const finalizedImageWithoutBoundMentions = finalizeNodeGenerationContext({
            context: {
                ...hydrated,
                boundMediaMentions: undefined,
                prompt: "@角色1 参考构图 @[node:img-1]",
            },
            mode: "image",
            config: { model: "dola-seedream-5-0-flash-260915", channels: [] } as unknown as AiConfig,
        });
        expect(finalizedImageWithoutBoundMentions.prompt).toContain("@角色1 与「林晚」指同一角色");
        expect(finalizedImageWithoutBoundMentions.prompt).toContain("@[node:img-1]");

        // Regression: video mode with omniVideoReferences prepends renderCharacterReferenceBindings.
        const finalizedVideoOmni = finalizeNodeGenerationContext({
            context: {
                ...hydrated,
                boundMediaMentions: undefined,
                prompt: "@角色1 回眸微笑",
            },
            mode: "video",
            videoOperation: "reference_to_video",
            config: {
                model: "beeftv::omni-video",
                channels: [
                    {
                        id: "beeftv",
                        name: "BeefTV",
                        baseUrl: "https://beeftv.cn/v1",
                        apiKey: "k",
                        models: ["omni-video"],
                        modelProfiles: [
                            {
                                model: "omni-video",
                                capability: "video",
                                protocol: "openai-videos",
                                videoCapabilitiesVersion: "v1",
                                capabilityConfig: {
                                    version: 1,
                                    video: {
                                        references: { promptMaxChars: 2000, minImages: 0, maxImages: 9, maxImageBytes: 1024, maxVideos: 1, maxVideoBytes: 1024, maxVideoDurationSeconds: 10, maxAudios: 0, maxAudioBytes: 0, maxAudioDurationSeconds: 0 },
                                        duration: { selection: "range", min: 4, max: 10, step: 1, default: 5 },
                                        ratios: ["16:9"],
                                        defaultRatio: "16:9",
                                        resolutions: ["720p"],
                                        defaultResolution: "720p",
                                        generateAudio: { supported: false, default: false },
                                        watermark: { supported: false, default: false },
                                        operations: ["reference_to_video"],
                                        defaultOperation: "reference_to_video",
                                    },
                                },
                            },
                        ],
                    },
                ],
            } as unknown as AiConfig,
        });
        expect(finalizedVideoOmni.prompt).toContain("@角色1 与「林晚」指同一角色");

        // Regression: text mode returns context unchanged.
        const textContext = {
            prompt: "一段分镜说明",
            referenceImages: [],
            referenceVideos: [],
            referenceAudios: [],
            characterReferences: [],
            resolvedCharacterVersions: [],
            resolvedCharacterVoices: [],
            characterReferenceBindings: [{ role: 1, name: "林晚", imageIds: ["img-1"], audioIds: [] }],
            textCount: 0,
            imageCount: 0,
            videoCount: 0,
            audioCount: 0,
        };
        const finalizedText = finalizeNodeGenerationContext({
            context: textContext,
            mode: "text",
            config: { model: "deepseek-v4.1-flash", channels: [] } as unknown as AiConfig,
        });
        expect(finalizedText.prompt).toBe("一段分镜说明");

        // Regression: Image node mentioning ONLY an ordinary image (no character mention) keeps subset filtering.
        const fiveImgs: CanvasNodeData[] = Array.from({ length: 5 }, (_, idx) => ({
            id: `subset-img-${idx + 1}`,
            type: CanvasNodeType.Image,
            title: `图${idx + 1}`,
            position: { x: idx * 140, y: 0 },
            width: 120,
            height: 80,
            metadata: { content: `https://example.com/subset-${idx + 1}.png` },
        }));
        const subsetTarget: CanvasNodeData = {
            id: "subset-target",
            type: CanvasNodeType.Image,
            title: "局部重绘",
            position: { x: 0, y: 140 },
            width: 320,
            height: 180,
            metadata: {},
        };
        const subsetCtx = buildNodeGenerationContext(
            subsetTarget.id,
            [subsetTarget, ...fiveImgs],
            fiveImgs.map((img, i) => ({ id: `subset-e-${i}`, fromNodeId: img.id, toNodeId: subsetTarget.id })),
            "@[node:subset-img-1] 局部重绘",
            [],
            false,
        );
        expect(subsetCtx.imageCount).toBe(1);
    });
});
