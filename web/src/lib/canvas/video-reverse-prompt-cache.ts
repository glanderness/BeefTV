import type { CompileFactsResult, FactOutputMode, FactRewriteMode } from "@/services/api/operations";

const MAX_REVERSE_COMPILE_CACHE_ENTRIES = 16;

export function isTemplateOnlyReverseCompile(
    input: {
        outputMode: FactOutputMode;
        targetModel: string;
        preserveComposition?: boolean;
        replacementSubject?: string;
        replacementSetting?: string;
        rewriteMode?: FactRewriteMode;
    },
    inferFamily: (targetModel: string) => string,
): boolean {
    if (input.rewriteMode === "template") return true;
    const effectiveMode: FactOutputMode =
        input.preserveComposition && input.outputMode === "video_prompt" ? "frame_and_video" : input.outputMode;
    if (effectiveMode !== "video_prompt" && effectiveMode !== "frame_and_video") return true;
    const family = inferFamily(input.targetModel);
    const hasReplacement = Boolean(input.replacementSubject?.trim() || input.replacementSetting?.trim());
    if (
        hasReplacement &&
        !input.preserveComposition &&
        (family === "seedance-2.5" || family === "happywan" || (family === "minimax-h3" && effectiveMode === "video_prompt"))
    ) {
        return true;
    }
    return family === "happywan" && !input.preserveComposition;
}

export function buildReverseCompileCacheKey(
    input: {
        outputMode: FactOutputMode;
        targetModel: string;
        includeNegative: boolean;
        includeAudio: boolean;
        separateLocks: boolean;
        preserveComposition?: boolean;
        replacementSubject?: string;
        replacementSetting?: string;
        rewriteMode?: FactRewriteMode;
    },
    inferFamily: (targetModel: string) => string,
): string {
    const effectiveMode: FactOutputMode =
        input.preserveComposition && input.outputMode === "video_prompt" ? "frame_and_video" : input.outputMode;
    return JSON.stringify([
        effectiveMode,
        inferFamily(input.targetModel) || input.targetModel.trim().toLowerCase(),
        Boolean(input.includeNegative),
        Boolean(input.includeAudio),
        Boolean(input.separateLocks),
        Boolean(input.preserveComposition),
        (input.replacementSubject || "").trim(),
        (input.replacementSetting || "").trim(),
        input.rewriteMode || "auto",
    ]);
}

export function mergeReverseCompileCache(
    existing: Record<string, CompileFactsResult> | undefined,
    key: string,
    compiled: CompileFactsResult,
): Record<string, CompileFactsResult> {
    const entries = Object.entries(existing || {}).filter(([k]) => k !== key);
    entries.push([key, compiled]);
    while (entries.length > MAX_REVERSE_COMPILE_CACHE_ENTRIES) {
        entries.shift();
    }
    return Object.fromEntries(entries);
}
