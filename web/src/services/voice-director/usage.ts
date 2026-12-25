export type VoiceUsageSummary = {
    turns: number;
    textInputTokens: number;
    audioInputTokens: number;
    videoInputTokens: number;
    textOutputTokens: number;
    audioOutputTokens: number;
    totalTokens: number;
};

export function emptyVoiceUsage(): VoiceUsageSummary {
    return {
        turns: 0,
        textInputTokens: 0,
        audioInputTokens: 0,
        videoInputTokens: 0,
        textOutputTokens: 0,
        audioOutputTokens: 0,
        totalTokens: 0,
    };
}

function asNonNegativeInt(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value);
}

/**
 * Accumulates real token statistics reported by Realtime `response.done.usage`.
 * Never estimates internal discounted pricing on the client.
 */
export function accumulateVoiceUsage(prev: VoiceUsageSummary, raw: unknown): VoiceUsageSummary {
    if (!raw || typeof raw !== "object") return prev;
    const usage = raw as Record<string, any>;
    const inDetails = usage.input_tokens_details && typeof usage.input_tokens_details === "object"
        ? usage.input_tokens_details
        : {};
    const outDetails = usage.output_tokens_details && typeof usage.output_tokens_details === "object"
        ? usage.output_tokens_details
        : {};

    const textIn = asNonNegativeInt(inDetails.text_tokens);
    const audioIn = asNonNegativeInt(inDetails.audio_tokens);
    const videoIn = asNonNegativeInt(inDetails.video_tokens) + asNonNegativeInt(inDetails.image_tokens);
    const textOut = asNonNegativeInt(outDetails.text_tokens);
    const audioOut = asNonNegativeInt(outDetails.audio_tokens);
    const reportedTotal = asNonNegativeInt(usage.total_tokens);
    const fallbackTotal = asNonNegativeInt(usage.input_tokens) + asNonNegativeInt(usage.output_tokens);
    const deltaTotal = reportedTotal || fallbackTotal || (textIn + audioIn + videoIn + textOut + audioOut);

    if (deltaTotal === 0 && textIn === 0 && audioIn === 0 && videoIn === 0 && textOut === 0 && audioOut === 0) {
        return prev;
    }

    return {
        turns: prev.turns + 1,
        textInputTokens: prev.textInputTokens + textIn,
        audioInputTokens: prev.audioInputTokens + audioIn,
        videoInputTokens: prev.videoInputTokens + videoIn,
        textOutputTokens: prev.textOutputTokens + textOut,
        audioOutputTokens: prev.audioOutputTokens + audioOut,
        totalTokens: prev.totalTokens + deltaTotal,
    };
}

export function formatDurationClock(elapsedMs: number): string {
    const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
