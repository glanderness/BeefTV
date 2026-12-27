import assert from "node:assert/strict";
import test from "node:test";
import { assistantModelOptions, resolveAssistantSupportedThinkingLevels } from "./assistant-model";
import { filterVisibleModels, withBulkHiddenModels } from "./user-model-preferences";
import { catalogModelMapping, classifyModelProfile, is3DOnlyEndpointTypes, is3DPrevisProfile, mergeFetchedChannelModelProfiles, sanitizeChannelModelCatalogItem } from "./channel-model-catalog";
import { buildGenerationConfig } from "./canvas/canvas-generation-config";
import { normalizeConfigSnapshot, selectableModelsByCapability } from "@/stores/use-config-store";
import {
    clampAssistantThinkingLevel,
    hasAssistantStreamingOutput,
    normalizeAssistantThinkingLevels,
} from "@/services/api/agent-assistant-types";
import type { AiConfig } from "@/stores/use-config-store";

const baseConfig = (): AiConfig => ({
    channels: [
        {
            id: "beeftv",
            name: "BeefTV",
            baseUrl: "https://beeftv.cn/v1",
            apiKey: "",
            apiFormat: "openai",
            models: ["deepseek-v4-pro", "glm-5.3-flash", "minimax-m4", "legacy-model"],
            modelProfiles: [
                {
                    model: "deepseek-v4-pro",
                    capability: "text",
                    protocol: "chat-completion",
                    reasoningEfforts: ["none", "minimal", "low", "medium", "high"],
                },
                {
                    model: "glm-5.3-flash",
                    capability: "text",
                    protocol: "chat-completion",
                    reasoningEfforts: ["minimal", "low", "medium", "high"],
                },
                {
                    model: "minimax-m4",
                    capability: "text",
                    protocol: "chat-completion",
                },
                {
                    model: "legacy-model",
                    capability: "text",
                    protocol: "chat-completion",
                },
            ],
        },
    ],
    textModel: "beeftv::deepseek-v4-pro",
    assistantModel: "beeftv::deepseek-v4-pro",
} as unknown as AiConfig);

test("sanitizeChannelModelCatalogItem parses both object options and string arrays", () => {
    const objItem = sanitizeChannelModelCatalogItem({
        id: "deepseek-v4-pro",
        reasoning_efforts: [
            { id: "none", value: "none", label: "关闭" },
            { id: "low", value: "low", label: "轻量" },
            { id: "high", value: "high", label: "深度" },
        ],
    });
    assert.deepEqual(objItem?.reasoningEfforts, ["none", "low", "high"]);

    const arrItem = sanitizeChannelModelCatalogItem({
        id: "glm-5.3-flash",
        reasoningEfforts: ["high", "minimal", "low", "medium"],
    });
    assert.deepEqual(arrItem?.reasoningEfforts, ["minimal", "low", "medium", "high"]);
});

test("prefers matching hostModel supportedThinkingLevels from Pi, falls back to server catalog on model switch", () => {
    const config = baseConfig();

    assert.deepEqual(
        resolveAssistantSupportedThinkingLevels(config, "beeftv::minimax-m4", {
            id: "minimax-m4",
            channelId: "beeftv",
            channelName: "BeefTV",
            supportedThinkingLevels: ["off"],
        }),
        ["off"],
    );

    assert.deepEqual(
        resolveAssistantSupportedThinkingLevels(config, "beeftv::glm-5.3-flash", {
            id: "minimax-m4",
            channelId: "beeftv",
            channelName: "BeefTV",
            supportedThinkingLevels: ["off"],
        }),
        ["minimal", "low", "medium", "high"],
    );

    assert.deepEqual(
        resolveAssistantSupportedThinkingLevels(config, "beeftv::legacy-model", null),
        ["off", "minimal", "low", "medium", "high"],
    );
});

test("normalizeAssistantThinkingLevels and clampAssistantThinkingLevel match Pi semantics", () => {
    assert.deepEqual(normalizeAssistantThinkingLevels(["off", "high", "max"]), ["off", "high"]);
    assert.equal(clampAssistantThinkingLevel("off", ["minimal", "low", "medium", "high"]), "minimal");
    assert.equal(clampAssistantThinkingLevel("low", ["off", "high"]), "high");
    assert.equal(clampAssistantThinkingLevel("high", ["off", "low"]), "low");
});

test("hasAssistantStreamingOutput counts active reasoning text so slow-streaming proxy hint does not false-trigger", () => {
    assert.equal(hasAssistantStreamingOutput("", []), false);
    assert.equal(hasAssistantStreamingOutput("", [{ id: "r1", text: "", status: "streaming" }]), false);
    assert.equal(hasAssistantStreamingOutput("", [{ id: "r1", text: "正在分析镜头节奏…", status: "streaming" }]), true);
    assert.equal(hasAssistantStreamingOutput("好的", []), true);
});

test("assistantModelOptions exposes unprofiled text models from custom OpenAI/Gemini/Claude channels while excluding media models", () => {
    const config = {
        ...baseConfig(),
        channels: [
            ...baseConfig().channels,
            {
                id: "custom-relay",
                name: "我的中转站",
                baseUrl: "https://relay.example.com/v1",
                apiKey: "sk-test",
                apiFormat: "openai",
                models: ["gpt-5.2", "deepseek-chat", "sora-2", "flux-pro", "explicit-image"],
                modelProfiles: [
                    { model: "explicit-image", capability: "image", protocol: "image-generation" },
                ],
            },
        ],
    } as unknown as AiConfig;

    const options = assistantModelOptions(config);
    assert.ok(options.includes("custom-relay::gpt-5.2"));
    assert.ok(options.includes("custom-relay::deepseek-chat"));
    assert.ok(!options.includes("custom-relay::sora-2"));
    assert.ok(!options.includes("custom-relay::flux-pro"));
    assert.ok(!options.includes("custom-relay::explicit-image"));
});

test("withBulkHiddenModels toggles multiple models atomically and filters visible assistant models", () => {
    const prefs = withBulkHiddenModels(
        { pinnedModels: ["beeftv::glm-5.3-flash", "beeftv::deepseek-v4-pro"] },
        ["beeftv::glm-5.3-flash", "beeftv::minimax-m4"],
        true,
    );
    assert.deepEqual(prefs.hiddenModels, ["beeftv::glm-5.3-flash", "beeftv::minimax-m4"]);
    assert.deepEqual(prefs.pinnedModels, ["beeftv::deepseek-v4-pro"]);

    const visible = filterVisibleModels(
        { userModelPreferences: prefs },
        ["beeftv::deepseek-v4-pro", "beeftv::glm-5.3-flash", "beeftv::minimax-m4"],
        "beeftv::minimax-m4",
    );
    assert.deepEqual(visible, ["beeftv::deepseek-v4-pro", "beeftv::minimax-m4"]);

    const restored = withBulkHiddenModels(prefs, ["beeftv::glm-5.3-flash"], false);
    assert.deepEqual(restored.hiddenModels, ["beeftv::minimax-m4"]);
});

test("3D-only models (hy-3d-3.6) are skipped from text generation and excluded from assistantModelOptions", () => {
    assert.equal(is3DOnlyEndpointTypes(["3d"]), true);
    assert.equal(is3DOnlyEndpointTypes(["openai", "3d"]), false);
    assert.deepEqual(catalogModelMapping({ id: "hy-3d-3.6", supportedEndpointTypes: ["3d"] }), { skipGeneration: true });

    const config = {
        ...baseConfig(),
        channels: [
            {
                ...baseConfig().channels[0],
                models: [...baseConfig().channels[0].models, "hy-3d-3.6", "hy-3d-3.6-flash"],
                modelProfiles: [
                    ...(baseConfig().channels[0].modelProfiles || []),
                    {
                        model: "hy-3d-3.6",
                        displayName: "混元 3D 3.6",
                        capability: "text",
                        protocol: "chat-completion",
                        supportedEndpointTypes: ["3d"],
                    },
                    {
                        model: "hy-3d-3.6-flash",
                        displayName: "混元 3D 3.6 Flash",
                        capability: "text",
                        protocol: "chat-completion",
                        supportedEndpointTypes: ["3d"],
                    },
                ],
            },
        ],
    } as unknown as AiConfig;

    const options = assistantModelOptions(config);
    assert.ok(!options.includes("beeftv::hy-3d-3.6"));
    assert.ok(!options.includes("beeftv::hy-3d-3.6-flash"));

    // Official channel whitelist: future unknown endpoint types never leak into assistant text models.
    const futureConfig = {
        ...baseConfig(),
        channels: [
            {
                ...baseConfig().channels[0],
                scope: "system",
                models: [...baseConfig().channels[0].models, "future-world-sim"],
                modelProfiles: [
                    ...(baseConfig().channels[0].modelProfiles || []),
                    {
                        model: "future-world-sim",
                        capability: "text",
                        protocol: "chat-completion",
                        supportedEndpointTypes: ["world-sim"],
                    },
                ],
            },
        ],
    } as unknown as AiConfig;
    assert.ok(!assistantModelOptions(futureConfig).includes("beeftv::future-world-sim"));
});

test("WAND Previs 3D models keep openai-videos previs capability while excluded from video/assistant pickers", () => {
    const channel = {
        ...baseConfig().channels[0],
        id: "beeftv",
        credentialRef: "beeftv",
        models: ["wand-vega-previs-1.0-flash"],
        modelProfiles: [
            {
                model: "wand-vega-previs-1.0-flash",
                displayName: "WAND Previs 1.0 Flash",
                capability: "video" as const,
                protocol: "openai-videos" as const,
                supportedEndpointTypes: ["openai-video"],
            },
        ],
    };
    const merged = mergeFetchedChannelModelProfiles(channel, [
        {
            id: "wand-vega-previs-1.0-flash",
            displayName: "WAND Previs 1.0 Flash",
            modelType: "3d",
            supportedEndpointTypes: ["openai-video"],
            videoCapabilitiesVersion: "v2",
            videoCapabilities: {
                references: { promptMaxChars: 100000, minImages: 0, maxImages: 30, maxImageBytes: 20 * 1024 * 1024, maxVideos: 0, maxVideoBytes: 0, maxVideoDurationSeconds: 0, maxAudios: 0, maxAudioBytes: 0, maxAudioDurationSeconds: 0 },
                duration: { selection: "range", min: 4, max: 15, step: 1, default: 8 },
                ratios: ["16:9", "9:16"],
                defaultRatio: "16:9",
                resolutions: ["720p"],
                defaultResolution: "720p",
                generateAudio: { supported: false, default: false },
                watermark: { supported: false, default: false },
                operations: ["text_to_video", "image_to_video"],
                defaultOperation: "text_to_video",
                previs: { blenderUrl: true, outputsBlender: true, previousTaskId: true, promptMaxChars: 100000 },
            },
            videoPricing: {
                currency: "CNY",
                mode: "previs_tokens_and_render",
                reserve_cny: 5,
                display_lines: ["云端白模渲染：¥1 / 分钟"],
            },
        },
    ] as any);
    assert.equal(merged.length, 1);
    const previs = merged[0];
    assert.equal(previs.capability as string, "");
    assert.equal(previs.protocol, "openai-videos");
    assert.equal(is3DPrevisProfile(previs), true);
    assert.equal(previs.capabilityConfig?.video?.previs?.outputsBlender, true);
    assert.equal(previs.videoPricing?.mode, "previs_tokens_and_render");
    assert.equal(previs.videoPricing?.reserve_cny, 5);

    const cfg = {
        ...baseConfig(),
        channels: [{ ...channel, modelProfiles: merged }],
    } as unknown as AiConfig;
    assert.ok(!assistantModelOptions(cfg).includes("beeftv::wand-vega-previs-1.0-flash"));
    assert.ok(!selectableModelsByCapability(cfg, "video").includes("beeftv::wand-vega-previs-1.0-flash"));
    const draftConfig = buildGenerationConfig(
        cfg,
        { id: "n1", type: "video" as any, title: "AI 动态预演", position: { x: 0, y: 0 }, width: 320, height: 240, metadata: { model: "wand-vega-previs-1.0-flash", directorClayDraft: true } },
        "video",
    );
    assert.equal(draftConfig.model, "beeftv::wand-vega-previs-1.0-flash");

    // 回归：经过 normalizeConfigSnapshot / reconcileChannelModelProfiles 后仍保留空 capability 与 3D 白模预演归属
    const normalized = normalizeConfigSnapshot({ config: cfg });
    const normalizedProfile = normalized.config.channels
        .find((item) => item.id === "beeftv")
        ?.modelProfiles?.find((item) => item.model === "wand-vega-previs-1.0-flash");
    assert.equal(normalizedProfile?.capability as string, "");
    assert.equal(is3DPrevisProfile(normalizedProfile), true);
    assert.ok(!selectableModelsByCapability(normalized.config, "video").includes("beeftv::wand-vega-previs-1.0-flash"));
    assert.ok(!assistantModelOptions(normalized.config).includes("beeftv::wand-vega-previs-1.0-flash"));
});

test("classifyModelProfile classifies all special and ordinary model categories consistently", () => {
    const previs = classifyModelProfile({
        capability: "",
        capabilityConfig: { video: { previs: { blenderUrl: true, outputsBlender: true } } },
    });
    assert.equal(previs.category, "3d-previs");
    assert.equal(previs.settingsGroup, "3d");
    assert.equal(previs.specialBadgeLabel, "3D 白模预演");
    assert.equal(previs.preserveEmptyCapability, true);
    assert.equal(previs.excludedFromGeneralPickers, true);
    assert.equal(previs.skipProtocolValidation, true);

    const model3d = classifyModelProfile({ capability: "", supportedEndpointTypes: ["3d"] });
    assert.equal(model3d.category, "3d-model");
    assert.equal(model3d.settingsGroup, "3d");
    assert.equal(model3d.specialBadgeLabel, "3D 模型");
    assert.equal(model3d.excludedFromGeneralPickers, true);

    const tool = classifyModelProfile({
        capability: "",
        mediaCapabilities: { video: { operations: ["depth_capture"], options: [], referenceKinds: ["video"], maxOutputs: 1 } },
    });
    assert.equal(tool.category, "tool");
    assert.equal(tool.settingsGroup, "tool");
    assert.equal(tool.preserveEmptyCapability, true);
    assert.equal(tool.excludedFromGeneralPickers, true);

    const transcription = classifyModelProfile({ capability: "", supportedEndpointTypes: ["audio.transcriptions"] });
    assert.equal(transcription.category, "transcription");
    assert.equal(transcription.settingsGroup, "audio");
    assert.equal(transcription.preserveEmptyCapability, true);
    assert.equal(transcription.excludedFromGeneralPickers, true);

    const video = classifyModelProfile({ capability: "video" });
    assert.equal(video.category, "video");
    assert.equal(video.excludedFromGeneralPickers, false);
    assert.equal(video.preserveEmptyCapability, false);

    // 回归：normalizeConfigSnapshot 对 4 类特殊模型全部保留空 capability，不被协议反写覆盖。
    const mixedCfg = {
        ...baseConfig(),
        channels: [
            {
                ...baseConfig().channels[0],
                id: "beeftv",
                credentialRef: "beeftv",
                models: ["wand-vega-previs-1.0-flash", "hy-3d-3.6", "whisper-1", "depth-tool"],
                modelProfiles: [
                    {
                        model: "wand-vega-previs-1.0-flash",
                        capability: "" as any,
                        protocol: "openai-videos" as const,
                        capabilityConfig: { version: 1, video: { previs: { blenderUrl: true, outputsBlender: true } } as any },
                    },
                    { model: "hy-3d-3.6", capability: "" as any, protocol: "openai-videos" as const, supportedEndpointTypes: ["3d"] },
                    { model: "whisper-1", capability: "" as any, protocol: "openai-audio" as const, supportedEndpointTypes: ["audio.transcriptions"] },
                    { model: "depth-tool", capability: "" as any, protocol: "openai-videos" as const, mediaCapabilities: { video: { operations: ["depth_capture"], options: [], referenceKinds: ["video"], maxOutputs: 1 } } },
                ],
            },
        ],
    } as unknown as AiConfig;
    const normalizedMixed = normalizeConfigSnapshot({ config: mixedCfg });
    const profiles = normalizedMixed.config.channels.find((c) => c.id === "beeftv")?.modelProfiles || [];
    for (const id of ["wand-vega-previs-1.0-flash", "hy-3d-3.6", "depth-tool"]) {
        const p = profiles.find((item) => item.model === id);
        assert.equal(p?.capability as string, "", `${id} should keep empty capability`);
    }
    const customTranscriptionCfg = {
        ...baseConfig(),
        channels: [
            {
                ...baseConfig().channels[0],
                id: "custom-asr",
                baseUrl: "https://api.example.com/v1",
                credentialRef: undefined,
                models: ["whisper-1"],
                modelProfiles: [{ model: "whisper-1", capability: "" as any, protocol: "openai-audio" as const, supportedEndpointTypes: ["audio.transcriptions"] }],
            },
        ],
    } as unknown as AiConfig;
    const customProfile = normalizeConfigSnapshot({ config: customTranscriptionCfg }).config.channels.find((c) => c.id === "custom-asr")?.modelProfiles?.[0];
    assert.equal(customProfile?.capability as string, "");
});

test("sanitizeChannelModelCatalogItem preserves modelType 3d/tool and Previs duration payload end-to-end", () => {
    const rawPrevis = {
        id: "wand-vega-previs-1.0-flash",
        displayName: "WAND Previs 1.0 Flash",
        modelType: "3d",
        supportedEndpointTypes: ["openai-video"],
        videoCapabilitiesVersion: "v2",
        videoCapabilities: {
            references: { promptMaxChars: 100000, minImages: 0, maxImages: 30, maxImageBytes: 31457280, maxVideos: 0, maxAudios: 0 },
            duration: { selection: "range", min: 4, max: 15, step: 1, default: 8 },
            ratios: ["16:9", "9:16"],
            defaultRatio: "16:9",
            resolutions: ["720p"],
            defaultResolution: "720p",
            generateAudio: { supported: false, default: false },
            watermark: { supported: false, default: false },
            operations: ["text_to_video", "image_to_video", "reference_to_video", "edit"],
            defaultOperation: "text_to_video",
            frameRatioAdaptive: false,
            previs: { blenderUrl: true, outputsBlender: true, previousTaskId: true, promptMaxChars: 100000 },
        },
        videoPricing: {
            currency: "CNY",
            mode: "previs_tokens_and_render",
            reserve_cny: 5,
            display_lines: ["云端白模渲染：¥0.21 / 分钟"],
        },
    };
    const sanitized = sanitizeChannelModelCatalogItem(rawPrevis);
    assert.ok(sanitized);
    assert.equal(sanitized.modelType, "3d");

    const sanitizedTool = sanitizeChannelModelCatalogItem({ id: "tool-x", modelType: "tool" });
    assert.equal(sanitizedTool?.modelType, "tool");

    const channel = { ...baseConfig().channels[0], models: ["wand-vega-previs-1.0-flash"], modelProfiles: [] };
    const merged = mergeFetchedChannelModelProfiles(channel, [sanitized]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].capability as string, "");
    assert.equal(merged[0].protocol, "openai-videos");
    assert.equal(is3DPrevisProfile(merged[0]), true);
    assert.equal(merged[0].capabilityConfig?.video?.duration?.default, 8);
    assert.equal(merged[0].videoPricing?.reserve_cny, 5);

    const cfg = { ...baseConfig(), channels: [{ ...channel, modelProfiles: merged }] } as unknown as AiConfig;
    const normalized = normalizeConfigSnapshot({ config: cfg });
    const normProfile = normalized.config.channels.find((c) => c.id === "beeftv")?.modelProfiles?.find((p) => p.model === "wand-vega-previs-1.0-flash");
    assert.equal(normProfile?.capability as string, "");
    assert.equal(is3DPrevisProfile(normProfile), true);

    // Managed refresh omitting videoPricing must clear stale videoPricing.
    const refreshedItem = sanitizeChannelModelCatalogItem({ ...rawPrevis, videoPricing: undefined });
    assert.ok(refreshedItem);
    const refreshed = mergeFetchedChannelModelProfiles({ ...channel, modelProfiles: merged }, [refreshedItem]);
    assert.equal(refreshed[0].videoPricing, null);
});
