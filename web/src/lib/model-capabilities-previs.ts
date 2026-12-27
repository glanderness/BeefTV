export type VideoPrevisCapability = {
    blenderUrl?: boolean;
    outputsBlender?: boolean;
    previousTaskId?: boolean;
    promptMaxChars?: number;
};

export function sanitizeCatalogPrevis(value: unknown): VideoPrevisCapability | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const previsObj = value as Record<string, unknown>;
    const previs: VideoPrevisCapability = {};
    for (const key of ["blenderUrl", "outputsBlender", "previousTaskId"] as const) {
        if (!(key in previsObj) || previsObj[key] === undefined) continue;
        if (typeof previsObj[key] !== "boolean") return null;
        previs[key] = previsObj[key];
    }
    if ("promptMaxChars" in previsObj && previsObj.promptMaxChars !== undefined) {
        if (typeof previsObj.promptMaxChars !== "number" || !Number.isInteger(previsObj.promptMaxChars) || previsObj.promptMaxChars < 0 || previsObj.promptMaxChars > 1000000) return null;
        previs.promptMaxChars = previsObj.promptMaxChars;
    }
    return previs;
}
