import { describe, expect, test } from "bun:test";
import {
    buildTranscriptionPickerOptions,
    describeTranscriptionMode,
    resolveTranscriptionModelSelection,
} from "@/lib/timeline/transcription-model-selection";
import { apiClient } from "@/services/api/request";
import { getTranscriptionCatalog } from "@/services/api/timeline-tasks";

describe("transcription model selection (#697)", () => {
    const cloudModels = [
        { value: "hy-asr-3.0-preview", label: "混元 ASR 3.0" },
        { value: "whisper-large-v3", label: "Whisper Large V3" },
    ];

    test("auto-selects first available cloud model when local whisper is unconfigured", () => {
        const result = resolveTranscriptionModelSelection({
            currentModel: "",
            userSelected: false,
            models: cloudModels,
            localWhisperConfigured: false,
        });
        expect(result.model).toBe("hy-asr-3.0-preview");
        expect(result.status).toBe("");
    });

    test("keeps local whisper by default when local whisper is configured", () => {
        const result = resolveTranscriptionModelSelection({
            currentModel: "",
            userSelected: false,
            models: cloudModels,
            localWhisperConfigured: true,
        });
        expect(result.model).toBe("");
        expect(result.status).toBe("");
    });

    test("preserves existing valid cloud model selection across refreshes", () => {
        const result = resolveTranscriptionModelSelection({
            currentModel: "whisper-large-v3",
            userSelected: true,
            models: cloudModels,
            localWhisperConfigured: false,
        });
        expect(result.model).toBe("whisper-large-v3");
        expect(result.status).toBe("");
    });

    test("shows plain-language guidance without raw env vars when neither local nor cloud is available", () => {
        const result = resolveTranscriptionModelSelection({
            currentModel: "",
            userSelected: false,
            models: [],
            localWhisperConfigured: false,
        });
        expect(result.model).toBe("");
        expect(result.status).toContain("语音转写服务");
        expect(result.status).not.toContain("CANVAS_WHISPER_BASE_URL");
    });

    test("respects explicit user choice of local whisper while guiding if unconfigured", () => {
        const result = resolveTranscriptionModelSelection({
            currentModel: "",
            userSelected: true,
            models: cloudModels,
            localWhisperConfigured: false,
        });
        expect(result.model).toBe("");
        expect(result.status).toContain("云端转写模型");
        expect(result.status).not.toContain("CANVAS_WHISPER_BASE_URL");
    });

    test("labels unconfigured local whisper clearly in picker options and helper copy", () => {
        const options = buildTranscriptionPickerOptions(cloudModels, false);
        expect(options[0]).toEqual({ value: "", label: "本地 whisper.cpp（未配置）", provider: "local" });
        expect(options[1]).toEqual({ value: "hy-asr-3.0-preview", label: "混元 ASR 3.0", provider: "beeftv" });

        const helper = describeTranscriptionMode({
            model: "",
            modelsCount: 0,
            localWhisperConfigured: false,
            surface: "timeline",
        });
        expect(helper).toContain("本地 Whisper");
        expect(helper).not.toContain("CANVAS_WHISPER_BASE_URL");
    });

    test("getTranscriptionCatalog filters audio.transcriptions models and exposes localWhisperConfigured", async () => {
        const previous = apiClient.defaults.adapter;
        apiClient.defaults.adapter = async (config) => ({
            status: 200,
            statusText: "OK",
            headers: {},
            config,
            data: {
                code: 0,
                data: {
                    localWhisperConfigured: false,
                    models: [
                        { id: "hy-asr-3.0-preview", supportedEndpointTypes: ["audio.transcriptions"] },
                        { id: "minimax-speech-2.8-hd", supportedEndpointTypes: ["audio.speech"] },
                    ],
                },
            },
        });
        try {
            const catalog = await getTranscriptionCatalog();
            expect(catalog.localWhisperConfigured).toBe(false);
            expect(catalog.models.map((item) => item.id)).toEqual(["hy-asr-3.0-preview"]);
        } finally {
            apiClient.defaults.adapter = previous;
        }
    });
});
