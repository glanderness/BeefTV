export type TranscriptionModelOption = {
    value: string;
    label: string;
};

export type TranscriptionSelectionInput = {
    currentModel: string;
    userSelected: boolean;
    models: ReadonlyArray<TranscriptionModelOption>;
    localWhisperConfigured: boolean;
};

export type TranscriptionSelectionResult = {
    model: string;
    status: string;
};

/**
 * Resolve the effective transcription model after fetching the available cloud
 * catalog. When local Whisper is not configured and at least one cloud model is
 * available, default-select the first cloud model unless the user explicitly
 * picked local mode.
 */
export function resolveTranscriptionModelSelection({
    currentModel,
    userSelected,
    models,
    localWhisperConfigured,
}: TranscriptionSelectionInput): TranscriptionSelectionResult {
    const hasCurrentCloud = Boolean(currentModel) && models.some((item) => item.value === currentModel);
    if (hasCurrentCloud) {
        return { model: currentModel, status: "" };
    }
    if (userSelected && currentModel === "") {
        return {
            model: "",
            status: localWhisperConfigured
                ? ""
                : models.length > 0
                    ? "本地 Whisper 暂未配置，可切换到上方可用的云端转写模型，或参考使用文档配置本地 Whisper 服务"
                    : "未配置语音转写服务：请先连接 BeefTV 获取云端转写模型，或参考使用文档配置本地 Whisper 服务",
        };
    }
    if (!localWhisperConfigured && models.length > 0) {
        return { model: models[0].value, status: "" };
    }
    if (localWhisperConfigured) {
        return {
            model: "",
            status: models.length === 0 ? "当前连接没有可用的云端转写模型，已默认使用本地 Whisper 服务" : "",
        };
    }
    return {
        model: "",
        status: "未检测到可用的语音转写服务：请先连接 BeefTV 使用云端转写模型，或参考使用文档配置本地 Whisper 服务",
    };
}

export function buildTranscriptionPickerOptions(
    models: ReadonlyArray<TranscriptionModelOption>,
    localWhisperConfigured: boolean | null,
): Array<{ value: string; label: string; provider: string }> {
    const localLabel = localWhisperConfigured === false ? "本地 whisper.cpp（未配置）" : "本地 whisper.cpp";
    return [
        { value: "", label: localLabel, provider: "local" },
        ...models.map((item) => ({ ...item, provider: "beeftv" })),
    ];
}

export function describeTranscriptionMode({
    model,
    modelsCount,
    localWhisperConfigured,
    surface,
}: {
    model: string;
    modelsCount: number;
    localWhisperConfigured: boolean | null;
    surface: "subtitle-dialog" | "timeline";
}): string {
    if (model) {
        return surface === "timeline"
            ? "使用云端模型转写并按所选模型计费，结果自动对齐当前片段时间。"
            : "音频会上传至云端并按模型计费，转写将替换当前草稿。";
    }
    if (localWhisperConfigured === false) {
        if (modelsCount > 0) {
            return "本地 Whisper 暂未配置，可切换到上方云端转写模型，或参考使用文档配置本地 Whisper 服务。";
        }
        return "暂未配置本地 Whisper 服务：请连接 BeefTV 使用云端转写模型，或参考使用文档配置本地 Whisper 服务。";
    }
    return surface === "timeline"
        ? "默认使用本地 whisper.cpp 识别，音视频不上传，支持 ⌘/Ctrl+Z 撤销。"
        : "使用本地 whisper.cpp 识别，音视频不出本机；转写结果会替换当前字幕草稿。";
}
