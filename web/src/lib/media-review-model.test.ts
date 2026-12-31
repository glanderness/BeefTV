import assert from "node:assert/strict";
import test from "node:test";
import { assistantModelOptions } from "./assistant-model";
import {
    applyFetchedChannelModelCatalog,
    mergeFetchedChannelModelProfiles,
    sanitizeChannelModelCatalogItem,
} from "./channel-model-catalog";
import {
    mediaReviewModelOptions,
    normalizeMediaReviewModel,
    resolveConfiguredVideoReviewModel,
    resolveReversePromptModel,
} from "./media-review-model";
import { normalizeConfigSnapshot, type AiConfig, type ModelChannel } from "@/stores/use-config-store";

test("supports_media_review=false hides model from media review while preserving assistant vision/video", () => {
    const kimiItem = sanitizeChannelModelCatalogItem({
        id: "kimi-k3.2-flash",
        modelType: "text",
        supportedEndpointTypes: ["openai"],
        input_modalities: ["text", "image", "video"],
        supports_media_review: false,
        reasoning_efforts: ["none", "minimal", "low", "medium", "high"],
    });
    const omniItem = sanitizeChannelModelCatalogItem({
        id: "qwen3.8-omni-flash",
        modelType: "text",
        supportedEndpointTypes: ["openai"],
        input_modalities: ["text", "image", "audio", "video"],
    });
    assert.ok(kimiItem);
    assert.ok(omniItem);
    assert.equal(kimiItem.supportsMediaReview, false);
    assert.deepEqual(kimiItem.inputModalities, ["text", "image", "video"]);
    assert.equal(omniItem.supportsMediaReview, undefined);

    const channel: ModelChannel = {
        id: "beeftv",
        name: "BeefTV",
        baseUrl: "https://beeftv.cn/v1",
        apiKey: "",
        apiFormat: "openai",
        credentialRef: "beeftv",
        enabled: true,
        models: ["kimi-k3.2-flash", "qwen3.8-omni-flash"],
        modelProfiles: [],
    };
    const mergedProfiles = mergeFetchedChannelModelProfiles(channel, [kimiItem, omniItem]);
    const kimiProfile = mergedProfiles.find((item) => item.model === "kimi-k3.2-flash");
    assert.equal(kimiProfile?.supportsMediaReview, false);
    assert.deepEqual(kimiProfile?.inputModalities, ["text", "image", "video"]);

    const normalized = normalizeConfigSnapshot({
        config: {
            channels: [{ ...channel, modelProfiles: mergedProfiles }],
            textModel: "beeftv::kimi-k3.2-flash",
            assistantModel: "beeftv::kimi-k3.2-flash",
            mediaReviewModel: "beeftv::kimi-k3.2-flash",
        } as unknown as AiConfig,
    }).config;

    assert.deepEqual(mediaReviewModelOptions(normalized), ["beeftv::qwen3.8-omni-flash"]);
    assert.equal(normalizeMediaReviewModel(normalized, "beeftv::kimi-k3.2-flash"), "");
    assert.equal(resolveConfiguredVideoReviewModel(normalized), "");
    assert.equal(resolveReversePromptModel(normalized, "video"), "beeftv::qwen3.8-omni-flash");
    assert.ok(assistantModelOptions(normalized).includes("beeftv::kimi-k3.2-flash"));

    // Managed refresh clears stale supportsMediaReview=false if server later re-enables it.
    const reenabledItem = sanitizeChannelModelCatalogItem({
        id: "kimi-k3.2-flash",
        modelType: "text",
        supportedEndpointTypes: ["openai"],
        input_modalities: ["text", "image", "video"],
    });
    assert.ok(reenabledItem);
    const refreshedProfiles = mergeFetchedChannelModelProfiles(
        { ...channel, modelProfiles: mergedProfiles },
        [reenabledItem, omniItem],
    );
    const refreshedKimi = refreshedProfiles.find((item) => item.model === "kimi-k3.2-flash");
    assert.equal(refreshedKimi?.supportsMediaReview, undefined);

    // BYOK channel refresh applies supports_media_review=false on existing text profile and clears when omitted.
    const byokChannel: ModelChannel = {
        id: "custom-beeftv",
        name: "Custom BeefTV",
        baseUrl: "https://beeftv.cn/v1",
        apiKey: "sk-test",
        apiFormat: "openai",
        enabled: true,
        models: ["kimi-k3.2-flash", "qwen3.8-omni-flash"],
        modelProfiles: [
            {
                model: "kimi-k3.2-flash",
                capability: "text",
                protocol: "chat-completion",
                inputModalities: ["text", "image", "video"],
            },
            {
                model: "qwen3.8-omni-flash",
                capability: "text",
                protocol: "chat-completion",
                inputModalities: ["text", "image", "audio", "video"],
            },
        ],
    };
    const byokAfterDisable = applyFetchedChannelModelCatalog(byokChannel, {
        models: ["kimi-k3.2-flash", "qwen3.8-omni-flash"],
        catalog: [kimiItem, omniItem],
    });
    assert.equal(byokAfterDisable.modelProfiles?.find((p) => p.model === "kimi-k3.2-flash")?.supportsMediaReview, false);

    const byokAfterReenable = applyFetchedChannelModelCatalog(byokAfterDisable, {
        models: ["kimi-k3.2-flash", "qwen3.8-omni-flash"],
        catalog: [reenabledItem, omniItem],
    });
    assert.equal(byokAfterReenable.modelProfiles?.find((p) => p.model === "kimi-k3.2-flash")?.supportsMediaReview, undefined);
});
