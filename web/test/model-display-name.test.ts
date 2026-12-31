import { describe, expect, test } from "bun:test";
import { knownOfficialModelDisplayName, replaceKnownModelIdsInTitle } from "@/lib/model-display-name";
import { deriveCanvasTitle } from "@/lib/canvas/derive-canvas-title";
import { createModelChannel, defaultConfig, modelDisplayName, resolveModelDisplayNameById, type AiConfig } from "@/stores/use-config-store";

describe("model-display-name", () => {
    test("maps official chat, image, video, audio, and tool model IDs to friendly names", () => {
        expect(knownOfficialModelDisplayName("deepseek-v4.1-flash")).toBe("DeepSeek V4.1 Flash");
        expect(knownOfficialModelDisplayName("DEEPSEEK-V4-PRO")).toBe("DeepSeek V4 Pro");
        expect(knownOfficialModelDisplayName("dola-seedream-5-0-flash-260915")).toBe("Seedream 5.0 Flash");
        expect(knownOfficialModelDisplayName("minimax-h3-beeftv")).toBe("MiniMax H3 BeefTV");
        expect(knownOfficialModelDisplayName("qwen3.8-omni-flash")).toBe("Qwen 3.8 Omni Flash");
        expect(knownOfficialModelDisplayName("seed-audio-1.5")).toBe("Seed Audio 1.5");
        expect(knownOfficialModelDisplayName("beeftv-web-search")).toBe("联网搜索");
        expect(knownOfficialModelDisplayName("custom-unknown-model")).toBe("");
    });

    test("replaceKnownModelIdsInTitle replaces standalone raw model IDs cleanly", () => {
        expect(replaceKnownModelIdsInTitle("用 dola-seedream-5-0-flash-260915 生成主视觉"))
            .toBe("用 Seedream 5.0 Flash 生成主视觉");
        expect(replaceKnownModelIdsInTitle("用 deepseek-v4.1-flash 写分镜"))
            .toBe("用 DeepSeek V4.1 Flash 写分镜");
        expect(replaceKnownModelIdsInTitle("custom-dola-seedream-5-0-flash-260915-test"))
            .toBe("custom-dola-seedream-5-0-flash-260915-test");
    });

    test("deriveCanvasTitle converts raw model IDs into friendly display names", () => {
        expect(deriveCanvasTitle("用 dola-seedream-5-0-flash-260915 生成主视觉"))
            .toBe("用 Seedream 5.0 Flash 生成主视觉");
    });

    test("modelDisplayName and resolveModelDisplayNameById prefer profile displayName, then official map, and preserve system scope", () => {
        const officialChannel = createModelChannel({
            id: "beeftv",
            name: "BeefTV",
            baseUrl: "https://biz.beeftv.cn/v1",
            apiKey: "",
            apiFormat: "openai",
            models: ["deepseek-v4.1-flash", "dola-seedream-5-0-flash-260915"],
            modelProfiles: [
                { model: "dola-seedream-5-0-flash-260915", displayName: "Seedream 5.0 Flash (Remote)" },
            ],
        });
        const systemChannel = createModelChannel({
            id: "system",
            name: "System",
            baseUrl: "/api/system",
            apiKey: "",
            apiFormat: "openai",
            scope: "system",
            models: ["deepseek-v4.1-flash"],
            modelProfiles: [{ model: "deepseek-v4.1-flash" }],
        });
        const config: AiConfig = { ...defaultConfig, channels: [officialChannel, systemChannel] };

        expect(modelDisplayName(config, "beeftv::deepseek-v4.1-flash")).toBe("DeepSeek V4.1 Flash");
        expect(modelDisplayName(config, "beeftv::dola-seedream-5-0-flash-260915")).toBe("Seedream 5.0 Flash (Remote)");
        expect(modelDisplayName(config, "system::deepseek-v4.1-flash")).toBe("系统模型");

        expect(resolveModelDisplayNameById(config, "dola-seedream-5-0-flash-260915")).toBe("Seedream 5.0 Flash (Remote)");
        expect(resolveModelDisplayNameById(config, "deepseek-v4.1-flash")).toBe("DeepSeek V4.1 Flash");
        expect(resolveModelDisplayNameById(config, "custom-model")).toBe("custom-model");
    });
});
