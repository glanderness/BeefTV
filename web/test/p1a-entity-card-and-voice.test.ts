import { describe, expect, test } from "bun:test";
import { hydrateNodeGenerationContext } from "../src/components/canvas/canvas-node-generation-hydrate";
import { audioModelReferenceLimits, resolveEffectiveAudioNodeState } from "../src/lib/audio-mode-bundle";
import { renderAudioCharacterVoiceBindings } from "../src/lib/canvas/generation-reference-contract";
import { buildEntityCardDraftFromNode, buildEntityCardGeneratePrompt } from "../src/lib/entity-card";
import { useAssetStore } from "../src/stores/use-asset-store";
import type { EntityAsset } from "../src/stores/asset-types";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

describe("P1-A 主体卡与角色音色注入", () => {
    test("从画布图片节点提取主体卡初始草稿并过滤通用节点标题", () => {
        const genericNode: CanvasNodeData = {
            id: "img-1",
            type: CanvasNodeType.Image,
            title: "图片节点 1",
            position: { x: 0, y: 0 },
            width: 320,
            height: 480,
            metadata: {
                prompt: "26岁短发女性，穿米白色风衣，雨夜冷色调写实人像",
                content: "/api/resources/res-1/file",
                storageKey: "resource:res-1",
                naturalWidth: 1024,
                naturalHeight: 1536,
            },
        };
        const charDraft = buildEntityCardDraftFromNode(genericNode, "character");
        expect(charDraft.title).toBe("");
        expect(charDraft.definition?.appearance).toContain("米白色风衣");
        expect(charDraft.definition?.consistencyPrompt).toContain("米白色风衣");
        expect(charDraft.representation?.storageKey).toBe("resource:res-1");
        expect(charDraft.representation?.role).toBe("primary");

        const namedPropNode: CanvasNodeData = { ...genericNode, title: "旧黄铜怀表" };
        const propDraft = buildEntityCardDraftFromNode(namedPropNode, "prop");
        expect(propDraft.title).toBe("旧黄铜怀表");
        expect(propDraft.definition?.description).toContain("米白色风衣");
    });

    test("AI 出图预设为定妆主图与三视图分别生成对应提示词", () => {
        const portrait = buildEntityCardGeneratePrompt("character", "林晚", { appearance: "齐肩黑发" }, "portrait");
        const turnaround = buildEntityCardGeneratePrompt("character", "林晚", { appearance: "齐肩黑发" }, "turnaround");
        expect(portrait).toContain("9:16");
        expect(portrait).toContain("定妆主图");
        expect(turnaround).toContain("16:9");
        expect(turnaround).toContain("三视图");
        expect(turnaround).toContain("林晚");
    });

    test("audio 模式支持角色卡绑定音频参考样本，自动注入 referenceAudios 并跳过人像图回退", async () => {
        const entity: EntityAsset = {
            id: "entity-linwan",
            kind: "entity",
            category: "character",
            title: "林晚",
            coverUrl: "/api/resources/res-portrait/file",
            tags: [],
            data: {
                definition: { role: "女主", appearance: "齐肩黑发" },
                representations: [
                    {
                        id: "rep-1",
                        role: "primary",
                        url: "/api/resources/res-portrait/file",
                        storageKey: "resource:res-portrait",
                        resourceId: "res-portrait",
                    },
                ],
                voice: {
                    voiceName: "林晚原声",
                    timbre: "克制低沉",
                    sampleUrl: "https://example.test/linwan-voice.mp3",
                    sampleMimeType: "audio/mpeg",
                    sampleDurationMs: 5200,
                },
            },
            createdAt: "2026-12-05T00:00:00Z",
            updatedAt: "2026-12-05T00:00:00Z",
        };
        const prevAssets = useAssetStore.getState().assets;
        useAssetStore.setState({ assets: [entity] });
        try {
            const hydrated = await hydrateNodeGenerationContext(
                {
                    prompt: "林晚轻声说：这杯拿铁已经凉了。",
                    referenceImages: [],
                    referenceVideos: [],
                    referenceAudios: [],
                    characterReferences: [
                        {
                            nodeId: "char-node-1",
                            assetId: entity.id,
                            name: "林晚",
                            prompt: "【角色卡：林晚】",
                            coverUrl: "/api/resources/res-portrait/file",
                            storageKey: "resource:res-portrait",
                        },
                    ],
                    resolvedCharacterVersions: [],
                    resolvedCharacterVoices: [],
                    textCount: 0,
                    imageCount: 0,
                    videoCount: 0,
                    audioCount: 0,
                },
                "proj-audio",
                undefined,
                "audio",
                true,
                true,
                { maxImages: 2, maxVideos: 1, maxAudios: 4 },
                [entity],
            );

            expect(hydrated.referenceAudios).toHaveLength(1);
            expect(hydrated.referenceAudios[0].url).toBe("https://example.test/linwan-voice.mp3");
            expect(hydrated.referenceImages).toHaveLength(0);
            expect(hydrated.characterReferenceBindings).toHaveLength(1);
            expect(hydrated.characterReferenceBindings?.[0].audioIds).toEqual(["character-voice-entity-linwan"]);

            const bindingText = renderAudioCharacterVoiceBindings(hydrated.characterReferenceBindings || [], hydrated);
            expect(bindingText).toContain("林晚");
            expect(bindingText).toContain("@音频1");
        } finally {
            useAssetStore.setState({ assets: prevAssets });
        }
    });

    test("audioModelReferenceLimits 与 resolveEffectiveAudioNodeState 支持多角色绑音色配音", () => {
        const fakeConfig = {
            channels: [
                {
                    id: "beeftv",
                    name: "BeefTV",
                    enabled: true,
                    models: ["seed-audio-1.5"],
                    modelProfiles: [
                        {
                            model: "seed-audio-1.5",
                            mediaCapabilitiesVersion: "v1",
                            mediaCapabilities: {
                                audio: {
                                    operations: ["synthesize", "video_dubbing"],
                                    options: [],
                                    referenceKinds: ["audio", "video", "image"],
                                    maxOutputs: 1,
                                    controls: {
                                        audio_urls: { max: 4 },
                                    },
                                },
                            },
                        },
                    ],
                },
            ],
        } as unknown as Parameters<typeof audioModelReferenceLimits>[0];

        const limits = audioModelReferenceLimits(fakeConfig, "beeftv::seed-audio-1.5");
        expect(limits).toEqual({ maxImages: 1, maxVideos: 1, maxAudios: 4 });

        // Video + character card carrying voice sample (0 images, 1 audio) -> video_dubbing is valid!
        const videoDubState = resolveEffectiveAudioNodeState({
            config: fakeConfig,
            modelOption: "beeftv::seed-audio-1.5",
            inputSummary: { videoCount: 1, audioCount: 1, imageCount: 0, characterCount: 1 },
        });
        expect(videoDubState.effectiveOperation).toBe("video_dubbing");
        expect(videoDubState.compatibilityError).toBe("");

        // 2 character cards both carrying voice samples (2 characters, 2 audios) -> dubbing is valid!
        const multiSpeakerState = resolveEffectiveAudioNodeState({
            config: fakeConfig,
            modelOption: "beeftv::seed-audio-1.5",
            inputSummary: { videoCount: 0, audioCount: 2, imageCount: 0, characterCount: 2 },
        });
        expect(multiSpeakerState.compatibilityError).toBe("");

        // 2 character cards with NO bound voice samples (2 characters, 0 audios) -> still warns!
        const missingVoiceState = resolveEffectiveAudioNodeState({
            config: fakeConfig,
            modelOption: "beeftv::seed-audio-1.5",
            inputSummary: { videoCount: 0, audioCount: 0, imageCount: 0, characterCount: 2 },
        });
        expect(missingVoiceState.compatibilityError).toContain("角色配音一次只能引用一个角色卡");
    });
});
