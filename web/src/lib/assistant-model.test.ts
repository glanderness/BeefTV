import assert from "node:assert/strict";
import test from "node:test";
import { assistantModelOptions, resolveAssistantSupportedThinkingLevels } from "./assistant-model";
import { filterVisibleModels, withBulkHiddenModels } from "./user-model-preferences";
import { catalogModelMapping, is3DOnlyEndpointTypes, sanitizeChannelModelCatalogItem } from "./channel-model-catalog";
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
