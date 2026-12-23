import { expect, test } from "bun:test";
import { buildCanvasGenerationRequirements, buildGenerationConfig, imageModelSelectionPatch, newCanvasMediaGeneratorMetadata, preferredMediaGeneratorMetadata, resolvedCanvasGenerationRequirements, videoModelSelectionPatch } from "@/lib/canvas/canvas-generation-config";
import { defaultModelCapabilityConfig, videoEffectiveRatios } from "@/lib/model-capabilities";
import { mergedImageCapabilityConfig, modelCompatibilityError } from "@/lib/model-selection";
import { defaultConfig, normalizeConfigSnapshot, type AiConfig } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const input = { textCount: 1, imageCount: 1, videoCount: 0, audioCount: 0, characterCount: 0 };
const node: CanvasNodeData = { id: "target", type: CanvasNodeType.Video, title: "target", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { model: "channel::cinema-text", seconds: "5", size: "16:9", generateAudio: "false", watermark: "false" } };

function config(): AiConfig {
    const profiles = [
        { model: "cinema-text", displayName: "Cinema", operation: "text_to_video", images: 0 },
        { model: "cinema-image", displayName: "Cinema", operation: "image_to_video", images: 1 },
        { model: "other-image", displayName: "Other product", operation: "image_to_video", images: 9 },
    ].map(({ operation, images, ...model }) => {
        const capabilityConfig = defaultModelCapabilityConfig();
        capabilityConfig.video!.operations = [operation];
        capabilityConfig.video!.references.maxImages = images;
        return { ...model, capability: "video" as const, capabilityConfig, capabilitySource: "user" as const };
    });
    return { ...defaultConfig, channels: [{ id: "channel", name: "Test", baseUrl: "https://example.test", apiKey: "fixture", apiFormat: "openai", models: profiles.map(profile => profile.model), modelProfiles: profiles }], videoModel: "channel::cinema-text", videoSeconds: "10", videoGenerateAudio: "true", videoWatermark: "true" };
}

test("preview and resolved selection use node duration and the same display-model group", () => {
    const global = config();
    const preview = buildCanvasGenerationRequirements(global, node, "video", input);
    expect(preview.videoSeconds).toBe("5");
    expect(preview.options).toMatchObject({ videoSeconds: 5, videoGenerateAudio: false, videoWatermark: false });
    const resolved = buildGenerationConfig(global, node, "video", preview);
    expect(resolved.model).toBe("channel::cinema-image");
    expect(modelCompatibilityError(resolved, resolved.model, buildCanvasGenerationRequirements(resolved, node, "video", input))).toBe("");
    expect(global.videoModel).toBe("channel::cinema-text");
    expect(node.metadata?.model).toBe("channel::cinema-text");
});

test("incompatible references never select a different display-model product", () => {
    const global = config();
    const twoImages = { ...input, imageCount: 2 };
    const requirements = buildCanvasGenerationRequirements(global, node, "video", twoImages);
    const resolved = buildGenerationConfig(global, node, "video", requirements);
    expect(resolved.model).toBe("channel::cinema-text");
    expect(modelCompatibilityError(resolved, resolved.model, requirements)).not.toBe("");
});

test("character preview reserves minimum capacity while resolved input uses actual images", () => {
    const global = config();
    const preview = buildCanvasGenerationRequirements(global, node, "video", { ...input, imageCount: 0, characterCount: 1 });
    const resolved = buildCanvasGenerationRequirements(global, node, "video", { ...input, imageCount: 2, characterCount: 0 });
    expect(preview.input).toMatchObject({ imageCount: 0, characterCount: 1 });
    expect(resolved.input).toMatchObject({ imageCount: 2, characterCount: 0 });
});

test("image preview uses canvas count and transparent background instead of unrelated global count", () => {
    const global = { ...defaultConfig, count: "1", canvasImageCount: "4", transparentBackground: "true" };
    const imageNode = { ...node, type: CanvasNodeType.Image, metadata: { transparentBackground: "false" } };
    expect(buildCanvasGenerationRequirements(global, imageNode, "image", input).options).toMatchObject({ count: 4, transparentBackground: false });
});

test("resolved requirements retain admitted defaults rather than restoring raw node or canvas values", () => {
    const resolved = { ...defaultConfig, count: "2", canvasImageCount: "4", size: "3:2" };
    const imageNode = { ...node, type: CanvasNodeType.Image, metadata: { count: 9, size: "1:1" } };
    expect(resolvedCanvasGenerationRequirements(resolved, imageNode, "image", input).options).toMatchObject({ count: 2, size: "3:2" });
});

test("new image nodes change a remembered square to 16:9 at the same pixel tier", () => {
    const previous = useCreationPreferencesStore.getState().preferences;
    const imageModel = "image-wide";
    const capabilityConfig = defaultModelCapabilityConfig("openai-image", imageModel);
    capabilityConfig.image!.size = {
        parameter: "size", allowCustom: false, default: "1024x1024",
        values: ["1024x1024", "1824x1024", "2048x2048", "2560x1440"],
    };
    const global = normalizeConfigSnapshot({ config: {
        ...defaultConfig, imageModel: `channel::${imageModel}`,
        channels: [{
            id: "channel", name: "Fixture", baseUrl: "https://example.test", apiKey: "fixture",
            models: [imageModel], modelProfiles: [{ model: imageModel, protocol: "openai-image", capability: "image", capabilityConfig }],
        }],
    } }).config;
    try {
        useCreationPreferencesStore.setState({ preferences: { image: { ratio: "2048x2048", count: "2" } } });
        expect(newCanvasMediaGeneratorMetadata(global, "image")).toMatchObject({ size: "2560x1440", count: 2 });
        expect(newCanvasMediaGeneratorMetadata(global, "image", { size: "2048x2048" }).size).toBe("2048x2048");
    } finally {
        useCreationPreferencesStore.setState({ preferences: previous });
    }
});

test("new image nodes and model switching use the same managed ratio presets as the settings panel", () => {
    const model = "beeftv::custom-pixels";
    const capabilityConfig = defaultModelCapabilityConfig("openai-image", "custom-pixels");
    capabilityConfig.image!.size = {
        parameter: "size", allowCustom: true, default: "2048x2048", values: ["2048x2048"],
        presets: [{ tier: "2k", ratio: "1:1", width: 2048, height: 2048, size: "2048x2048" }],
    };
    const config = { ...defaultConfig, model, imageModel: model, size: "2048x2048", channels: [{
        id: "beeftv", name: "BeefTV", baseUrl: "", apiKey: "", credentialRef: "managed-fixture",
        models: ["custom-pixels"], modelProfiles: [{
            model: "custom-pixels", capability: "image" as const, protocol: "openai-image" as const,
            capabilityConfig, imageCapabilitiesVersion: "1",
        }],
    }] };
    const presets = mergedImageCapabilityConfig(config, model).size.presets;
    expect(presets?.find(({ ratio }) => ratio === "16:9")?.size).toBe("2048x1152");
    expect(newCanvasMediaGeneratorMetadata(config, "image").size).toBe("2048x1152");
    expect(imageModelSelectionPatch({ ...config, size: "1152x2048" }, model).size).toBe("1152x2048");
});

test("switching image models preserves the ratio using the new model's supported pixels", () => {
    const profiles = Object.entries({
        before: ["2560x1440", "1440x2560"],
        after: ["1024x1024", "1824x1024", "1024x1824"],
        landscape: ["1024x1024", "1824x1024"],
        square: ["1024x1024"],
    }).map(([model, values]) => {
        const capabilityConfig = defaultModelCapabilityConfig("openai-image", model);
        capabilityConfig.image!.size = { parameter: "size", values, default: values[0], allowCustom: false };
        return { model, capability: "image" as const, protocol: "openai-image" as const, capabilityConfig };
    });
    const global = normalizeConfigSnapshot({ config: {
        ...defaultConfig, model: "channel::before", imageModel: "channel::before",
        channels: [{
            id: "channel", name: "Fixture", baseUrl: "https://example.test", apiKey: "fixture",
            models: profiles.map(({ model }) => model), modelProfiles: profiles,
        }],
    } }).config;
    expect(imageModelSelectionPatch({ ...global, size: "2560x1440" }, "channel::after").size).toBe("1824x1024");
    expect(imageModelSelectionPatch({ ...global, size: "1440x2560" }, "channel::after").size).toBe("1024x1824");
    expect(imageModelSelectionPatch({ ...global, size: "1440x2560" }, "channel::landscape").size).toBe("1824x1024");
    expect(imageModelSelectionPatch({ ...global, size: "1440x2560" }, "channel::square").size).toBe("1024x1024");
});

for (const savedModel of [false, true]) {
    for (const mode of ["image", "video"] as const) {
        test(`new ${mode} nodes preserve parameters supported by another same-name model, saved model: ${savedModel}`, () => {
            const previous = useCreationPreferencesStore.getState().preferences;
            try {
                const profiles = ["low", "high"].map((tier) => {
                    const capabilityConfig = defaultModelCapabilityConfig(mode === "image" ? "openai-image" : "openai-videos");
                    const size = tier === "low" ? "1024x1024" : "4096x4096";
                    capabilityConfig.image!.size = { parameter: "size", values: [size], default: size, allowCustom: false };
                    capabilityConfig.video!.duration = { selection: "enum", values: [tier === "low" ? 5 : 10], default: tier === "low" ? 5 : 10 };
                    return { model: `${mode}-${tier}`, displayName: "Same product", capability: mode, protocol: mode === "image" ? "openai-image" as const : "openai-videos" as const, capabilityConfig, capabilitySource: "user" as const };
                });
                const global = normalizeConfigSnapshot({ config: {
                    ...defaultConfig,
                    imageModel: "channel::image-low",
                    videoModel: "channel::video-low",
                    channels: [{ id: "channel", name: "Fixture", baseUrl: "https://example.test", apiKey: "fixture", apiFormat: "openai", models: profiles.map(profile => profile.model), modelProfiles: profiles }],
                } }).config;
                useCreationPreferencesStore.setState({ preferences: {
                    [mode]: { ...(savedModel ? { model: `channel::${mode}-low` } : {}), ...(mode === "image" ? { ratio: "4096x4096" } : { seconds: "10" }) },
                } });
                const restored = preferredMediaGeneratorMetadata(global, mode);
                expect(restored.model).toBe(`channel::${mode}-high`);
                expect(mode === "image" ? restored.size : restored.seconds).toBe(mode === "image" ? "4096x4096" : "10");
                const generated = buildGenerationConfig(global, { ...node, type: mode === "image" ? CanvasNodeType.Image : CanvasNodeType.Video, metadata: restored }, mode);
                expect(generated.model).toBe(`channel::${mode}-high`);
                expect(mode === "image" ? generated.size : generated.videoSeconds).toBe(mode === "image" ? "4096x4096" : "10");

                useCreationPreferencesStore.setState({ preferences: { [mode]: { ...(savedModel ? { model: `channel::${mode}-low` } : {}), ...(mode === "image" ? { ratio: "8192x8192" } : { seconds: "20" }) } } });
                const unsupported = preferredMediaGeneratorMetadata(global, mode);
                expect(mode === "image" ? unsupported.size : unsupported.seconds).toBe(mode === "image" ? "1024x1024" : "5");
            } finally {
                useCreationPreferencesStore.setState({ preferences: previous });
            }
        });
    }
}

test("newCanvasMediaGeneratorMetadata inherits preferred project aspect ratio", () => {
    const defaultMeta = newCanvasMediaGeneratorMetadata(defaultConfig, "video");
    expect(defaultMeta.size).toBe("16:9");

    const verticalMeta = newCanvasMediaGeneratorMetadata(defaultConfig, "video", {}, "9:16");
    expect(verticalMeta.size).toBe("9:16");
});

test("new video nodes follow project ratio, remembered ratio, then model default instead of forcing 16:9 or image size", () => {
    const previous = useCreationPreferencesStore.getState().preferences;
    try {
        const model = "vertical-video";
        const capabilityConfig = defaultModelCapabilityConfig("openai-videos", model);
        capabilityConfig.video!.ratios = ["9:16", "16:9"];
        capabilityConfig.video!.defaultRatio = "9:16";
        capabilityConfig.video!.duration = { selection: "enum", values: [5, 10], default: 5 };
        const global = normalizeConfigSnapshot({
            config: {
                ...defaultConfig,
                size: "1:1",
                videoModel: `channel::${model}`,
                channels: [
                    {
                        id: "channel",
                        name: "Fixture",
                        baseUrl: "https://example.test",
                        apiKey: "fixture",
                        apiFormat: "openai",
                        models: [model],
                        modelProfiles: [{ model, capability: "video", protocol: "openai-videos", capabilityConfig, capabilitySource: "user" }],
                    },
                ],
            },
        }).config;
        const emptyVideoNode: CanvasNodeData = {
            id: "v",
            type: CanvasNodeType.Video,
            title: "v",
            position: { x: 0, y: 0 },
            width: 100,
            height: 100,
            metadata: {},
        };

        useCreationPreferencesStore.setState({ preferences: {} });
        expect(newCanvasMediaGeneratorMetadata(global, "video").size).toBe("9:16");
        expect(buildGenerationConfig(global, emptyVideoNode, "video").size).toBe("9:16");
        expect(buildGenerationConfig(global, { ...emptyVideoNode, metadata: { model: `channel::${model}` } }, "video").size).toBe("9:16");

        useCreationPreferencesStore.setState({ preferences: { videoByModel: { [`channel::${model}`]: { ratio: "16:9" } } } });
        expect(newCanvasMediaGeneratorMetadata(global, "video").size).toBe("16:9");
        expect(newCanvasMediaGeneratorMetadata(global, "video", {}, "9:16").size).toBe("9:16");
        expect(newCanvasMediaGeneratorMetadata(global, "video", {}, "4:3").size).toBe("16:9");

        useCreationPreferencesStore.setState({ preferences: {} });
        expect(videoModelSelectionPatch(global, `channel::${model}`, "1:1").size).toBe("9:16");
        expect(videoModelSelectionPatch(global, `channel::${model}`, "16:9").size).toBe("16:9");
        useCreationPreferencesStore.setState({ preferences: { videoByModel: { [`channel::${model}`]: { ratio: "16:9" } } } });
        expect(videoModelSelectionPatch(global, `channel::${model}`, "1:1").size).toBe("16:9");
    } finally {
        useCreationPreferencesStore.setState({ preferences: previous });
    }
});

test("switching from H3 to a declared model without controls clears stale H3 params and self-heals polluted preferences", () => {
    const previous = useCreationPreferencesStore.getState().preferences;
    try {
        const seedanceMiniCap = {
            video: {
                operations: ["text_to_video", "image_to_video", "reference_to_video"],
                defaultOperation: "text_to_video",
                ratios: ["16:9", "9:16"],
                defaultRatio: "16:9",
                resolutions: ["480p", "720p"],
                defaultResolution: "480p",
                duration: { selection: "enum", values: [4, 5, 10], default: 4 },
                generateAudio: { supported: true, default: false },
                watermark: { supported: true, default: false },
                draft: { supported: false, default: false },
                returnLastFrame: { supported: true, default: false },
                references: { maxImages: 9, maxVideos: 3, maxAudios: 3 },
                // controls / middleFrame / referenceOrder omitted (closed-world unsupported)
            },
        };
        const global = normalizeConfigSnapshot({
            config: {
                ...defaultConfig,
                videoModel: "beeftv::seedance-2.0-mini",
                channels: [
                    {
                        id: "beeftv",
                        name: "BeefTV",
                        baseUrl: "https://beeftv.cn/v1",
                        apiKey: "fixture",
                        apiFormat: "openai",
                        models: ["seedance-2.0-mini"],
                        modelProfiles: [
                            {
                                model: "seedance-2.0-mini",
                                capability: "video",
                                protocol: "openai-videos",
                                videoCapabilitiesVersion: "9b76c811c736596491deb375e18f288a63535b65685a67e96639d50773db2afd",
                                capabilityConfig: seedanceMiniCap,
                                capabilitySource: "server",
                            },
                        ],
                    },
                ],
            },
        }).config;

        // Simulate polluted local preference from an earlier buggy run.
        useCreationPreferencesStore.setState({
            preferences: {
                video: { model: "beeftv::seedance-2.0-mini" },
                videoByModel: {
                    "beeftv::seedance-2.0-mini": {
                        ratio: "16:9",
                        seconds: "10",
                        draft: "true",
                        h3Options: { prompt_expansion_mode: "quality", seed: 42 },
                    },
                },
            },
        });

        const patch = videoModelSelectionPatch(global, "beeftv::seedance-2.0-mini", "16:9", {
            videoStartFrameNodeId: "img-1",
            videoEndFrameNodeId: "img-2",
        });
        expect(patch.videoH3Options).toBeUndefined();
        expect(patch.draft).toBeUndefined();
        expect(patch.videoDraftTaskId).toBeUndefined();
        expect(patch.videoMiddleFrameNodeId).toBeUndefined();
        expect(patch.videoMiddleFrameTime).toBeUndefined();
        expect(patch.videoReferenceOrder).toBeUndefined();
        expect(patch.seconds).toBe("10");

        const freshNodeMeta = newCanvasMediaGeneratorMetadata(global, "video");
        expect(freshNodeMeta.videoH3Options).toBeUndefined();
        expect(freshNodeMeta.draft).toBeUndefined();
    } finally {
        useCreationPreferencesStore.setState({ preferences: previous });
    }
});

test("switching from seedream layers mode to a non-seedream image model clears seedreamMode", () => {
    const patch = imageModelSelectionPatch(
        {
            ...defaultConfig,
            model: "beeftv::seedream-4.5",
            imageModel: "beeftv::seedream-4.5",
            seedreamMode: "layers",
            size: "16:9",
        },
        "beeftv::flux-2-pro",
    );
    expect(patch.seedreamMode).toBeUndefined();
});

test("switching to a video model without reference_to_video clears unsupported videoEditOperation and remembers H3 controls per model", () => {
    const previous = useCreationPreferencesStore.getState().preferences;
    try {
        const klingCap = {
            video: {
                operations: ["text_to_video", "image_to_video", "draft_to_final"],
                defaultOperation: "text_to_video",
                ratios: ["16:9", "9:16"],
                defaultRatio: "16:9",
                resolutions: ["1080p", "480p"],
                defaultResolution: "1080p",
                duration: { selection: "enum", values: [3, 5, 10], default: 5 },
                generateAudio: { supported: false, default: true },
                watermark: { supported: false, default: false },
                draft: { supported: true, default: false },
                returnLastFrame: { supported: false, default: false },
                references: { maxImages: 2, maxVideos: 0, maxAudios: 0 },
            },
        };
        const h3Cap = {
            video: {
                operations: ["text_to_video", "image_to_video", "reference_to_video"],
                defaultOperation: "text_to_video",
                ratios: ["16:9", "9:16"],
                defaultRatio: "16:9",
                resolutions: ["768p", "480p"],
                defaultResolution: "768p",
                duration: { selection: "enum", values: [5, 10], default: 5 },
                generateAudio: { supported: true, default: false },
                watermark: { supported: false, default: false },
                draft: { supported: false, default: false },
                returnLastFrame: { supported: true, default: false },
                controls: { seed: true, promptExpansionModes: ["disabled", "balanced", "quality"] },
                references: { maxImages: 9, maxVideos: 3, maxAudios: 3 },
            },
        };
        const global = normalizeConfigSnapshot({
            config: {
                ...defaultConfig,
                videoModel: "beeftv::minimax-h3-beeftv",
                channels: [
                    {
                        id: "beeftv",
                        name: "BeefTV",
                        baseUrl: "https://beeftv.cn/v1",
                        apiKey: "fixture",
                        apiFormat: "openai",
                        models: ["minimax-h3-beeftv", "kling-4.5-preview"],
                        modelProfiles: [
                            { model: "minimax-h3-beeftv", capability: "video", protocol: "openai-videos", videoCapabilitiesVersion: "h3-v1", capabilityConfig: h3Cap, capabilitySource: "server" },
                            { model: "kling-4.5-preview", capability: "video", protocol: "openai-videos", videoCapabilitiesVersion: "kling-v1", capabilityConfig: klingCap, capabilitySource: "server" },
                        ],
                    },
                ],
            },
        }).config;

        useCreationPreferencesStore.setState({ preferences: {} });
        useCreationPreferencesStore.getState().rememberVideoH3OptionsPreference("beeftv::minimax-h3-beeftv", { prompt_expansion_mode: "disabled" });

        const toKling = videoModelSelectionPatch(global, "beeftv::kling-4.5-preview", "16:9", {
            videoEditOperation: "reference_to_video",
        });
        expect(toKling.videoEditOperation).toBeUndefined();
        expect(toKling.videoH3Options).toBeUndefined();

        const backToH3 = videoModelSelectionPatch(global, "beeftv::minimax-h3-beeftv", "16:9");
        expect(backToH3.videoH3Options?.prompt_expansion_mode).toBe("disabled");
    } finally {
        useCreationPreferencesStore.setState({ preferences: previous });
    }
});

test("defaultImageParamsForModel ignores unsupported transparentBackground and outputFormat defaults", () => {
    const imageCap = {
        image: {
            size: { parameter: "size", values: ["1K"], default: "1K", allowCustom: false },
            quality: { supported: false, values: [], default: "ecommerce_medium" },
            transparentBackground: { supported: false, default: true },
            outputFormat: { supported: false, values: ["png"], default: "png" },
            references: { maxImages: 1 },
        },
    };
    const global = normalizeConfigSnapshot({
        config: {
            ...defaultConfig,
            imageModel: "beeftv::kling-long-image-4.0",
            channels: [
                {
                    id: "beeftv",
                    name: "BeefTV",
                    baseUrl: "https://beeftv.cn/v1",
                    apiKey: "fixture",
                    apiFormat: "openai",
                    models: ["kling-long-image-4.0"],
                    modelProfiles: [{ model: "kling-long-image-4.0", capability: "image", protocol: "openai-images", capabilityConfig: imageCap, capabilitySource: "server" }],
                },
            ],
        },
    }).config;
    const patch = imageModelSelectionPatch(global, "beeftv::kling-long-image-4.0");
    expect(patch.transparentBackground).toBe("false");
    expect(patch.outputFormat).toBe("");
    expect(patch.quality).toBe("ecommerce_medium");
});

test("standalone text_to_video does not inherit or submit adaptive ratio when model has frameRatioAdaptive and explicit defaultRatio", () => {
    const previous = useCreationPreferencesStore.getState().preferences;
    const baseVideo = defaultModelCapabilityConfig("openai-videos", "adaptive-model").video!;
    const adaptiveCap = {
        video: {
            ...baseVideo,
            ratios: ["16:9", "9:16", "1:1", "adaptive"],
            defaultRatio: "16:9",
            resolutions: ["768p", "480p"],
            defaultResolution: "768p",
            operations: ["text_to_video", "image_to_video", "reference_to_video"],
            frameRatioAdaptive: true,
        },
    };
    const nonFrameAdaptiveCap = {
        video: {
            ...adaptiveCap.video,
            frameRatioAdaptive: false,
        },
    };
    const global = normalizeConfigSnapshot({
        config: {
            ...defaultConfig,
            videoModel: "beeftv::adaptive-model",
            size: "adaptive",
            channels: [
                {
                    id: "beeftv",
                    name: "BeefTV",
                    baseUrl: "https://beeftv.cn/v1",
                    apiKey: "fixture",
                    apiFormat: "openai",
                    models: ["adaptive-model", "free-adaptive-model"],
                    modelProfiles: [
                        { model: "adaptive-model", capability: "video", protocol: "openai-videos", videoCapabilitiesVersion: "v1", capabilityConfig: adaptiveCap, capabilitySource: "server" },
                        { model: "free-adaptive-model", capability: "video", protocol: "openai-videos", videoCapabilitiesVersion: "v1", capabilityConfig: nonFrameAdaptiveCap, capabilitySource: "server" },
                    ],
                },
            ],
        },
    }).config;

    try {
        useCreationPreferencesStore.setState({ preferences: { video: { ratio: "adaptive" } } });
        const freshStandalone = newCanvasMediaGeneratorMetadata(global, "video");
        expect(freshStandalone.size).toBe("16:9");

        const t2vNode: CanvasNodeData = { ...node, metadata: { model: "beeftv::adaptive-model", size: "adaptive", vquality: "768p", seconds: "5" } };
        const t2vReq = buildCanvasGenerationRequirements(global, t2vNode, "video", { textCount: 1, imageCount: 0, videoCount: 0, audioCount: 0, characterCount: 0 });
        expect(buildGenerationConfig(global, t2vNode, "video", t2vReq).size).toBe("16:9");

        const i2vNode: CanvasNodeData = { ...node, metadata: { model: "beeftv::adaptive-model", size: "adaptive", vquality: "768p", seconds: "5", videoEditOperation: "image_to_video" } };
        const i2vReq = buildCanvasGenerationRequirements(global, i2vNode, "video", { textCount: 1, imageCount: 1, videoCount: 0, audioCount: 0, characterCount: 0 });
        expect(buildGenerationConfig(global, i2vNode, "video", i2vReq).size).toBe("adaptive");

        const refNode: CanvasNodeData = { ...node, metadata: { model: "beeftv::adaptive-model", size: "adaptive", vquality: "768p", seconds: "5", videoEditOperation: "reference_to_video" } };
        const refReq = buildCanvasGenerationRequirements(global, refNode, "video", { textCount: 1, imageCount: 1, videoCount: 0, audioCount: 0, characterCount: 0 });
        expect(buildGenerationConfig(global, refNode, "video", refReq).size).toBe("adaptive");

        const freeT2vNode: CanvasNodeData = { ...node, metadata: { model: "beeftv::free-adaptive-model", size: "adaptive", vquality: "768p", seconds: "5" } };
        const freeT2vReq = buildCanvasGenerationRequirements(global, freeT2vNode, "video", { textCount: 1, imageCount: 0, videoCount: 0, audioCount: 0, characterCount: 0 });
        expect(buildGenerationConfig(global, freeT2vNode, "video", freeT2vReq).size).toBe("adaptive");

        // Fresh standalone node for a free-adaptive model must preserve remembered "adaptive".
        const freshFreeStandalone = newCanvasMediaGeneratorMetadata(
            { ...global, videoModel: "beeftv::free-adaptive-model" },
            "video",
        );
        expect(freshFreeStandalone.size).toBe("adaptive");

        // Legacy capability profile (taskTypeConstraints: true, frameRatioAdaptive omitted) must lock & filter adaptive on T2V.
        const legacyLockedCap = {
            video: {
                ...adaptiveCap.video,
                ratios: ["adaptive", "9:16", "16:9"],
                defaultRatio: "adaptive",
                resolutions: ["768p", "480p"],
                defaultResolution: "768p",
                operations: ["text_to_video", "image_to_video"],
                frameRatioAdaptive: undefined,
                taskTypeConstraints: true,
            },
        };
        const legacyGlobal = normalizeConfigSnapshot({
            config: {
                ...defaultConfig,
                videoModel: "beeftv::legacy-locked",
                size: "adaptive",
                channels: [
                    {
                        id: "beeftv",
                        name: "BeefTV",
                        baseUrl: "https://beeftv.cn/v1",
                        apiKey: "fixture",
                        apiFormat: "openai",
                        models: ["legacy-locked"],
                        modelProfiles: [
                            { model: "legacy-locked", capability: "video", protocol: "openai-videos", videoCapabilitiesVersion: "v1", capabilityConfig: legacyLockedCap, capabilitySource: "server" },
                        ],
                    },
                ],
            },
        }).config;
        const freshLegacyStandalone = newCanvasMediaGeneratorMetadata(legacyGlobal, "video");
        expect(freshLegacyStandalone.size).toBe("9:16");
        expect(videoEffectiveRatios(legacyLockedCap.video as never, "768p", { operation: "text_to_video" })).toEqual(["9:16", "16:9"]);
        expect(videoEffectiveRatios(legacyLockedCap.video as never, "768p", { operation: "image_to_video" })).toEqual(["adaptive", "9:16", "16:9"]);
    } finally {
        useCreationPreferencesStore.setState({ preferences: previous });
    }
});
