import { getActiveUserScope } from "@/lib/user-scope";
import type { AiConfig } from "@/stores/use-config-store";

export type WebDefaultModelKey =
    | "imageModel"
    | "videoModel"
    | "textModel"
    | "audioModel"
    | "assistantModel"
    | "mediaReviewModel";

export type WebDefaultModelOverrides = Partial<Record<WebDefaultModelKey, string>>;

const STORAGE_PREFIX = "beeftv:web-default-models:";

function storageKey(scope: string = getActiveUserScope()): string {
    return `${STORAGE_PREFIX}${scope || "default"}`;
}

export function readWebDefaultModelOverrides(scope?: string): WebDefaultModelOverrides {
    if (typeof window === "undefined") return {};
    try {
        const raw = window.localStorage.getItem(storageKey(scope));
        if (!raw) return {};
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object") return {};
        const out: WebDefaultModelOverrides = {};
        const keys: readonly WebDefaultModelKey[] = [
            "imageModel",
            "videoModel",
            "textModel",
            "audioModel",
            "assistantModel",
            "mediaReviewModel",
        ];
        for (const k of keys) {
            if (typeof parsed[k] === "string") {
                out[k] = parsed[k];
            }
        }
        return out;
    } catch {
        return {};
    }
}

export function saveWebDefaultModelOverride(key: WebDefaultModelKey, value: string, scope?: string): void {
    if (typeof window === "undefined") return;
    try {
        const current = readWebDefaultModelOverrides(scope);
        current[key] = typeof value === "string" ? value : "";
        window.localStorage.setItem(storageKey(scope), JSON.stringify(current));
    } catch {
        // Ignore storage quota or private-mode errors.
    }
}

export function applyWebDefaultModelOverrides(config: AiConfig, scope?: string): AiConfig {
    const saved = readWebDefaultModelOverrides(scope);
    const available = new Set(config.models || []);
    const next: AiConfig = { ...config };

    const applyRequired = (key: "imageModel" | "videoModel" | "textModel" | "audioModel") => {
        const val = saved[key];
        if (typeof val === "string" && val.trim() && available.has(val)) {
            next[key] = val;
        }
    };
    const applyOptional = (key: "assistantModel" | "mediaReviewModel") => {
        if (typeof saved[key] !== "string") return;
        const val = saved[key]!.trim();
        if (val === "" || available.has(val)) {
            next[key] = val;
        }
    };

    applyRequired("imageModel");
    applyRequired("videoModel");
    applyRequired("textModel");
    applyRequired("audioModel");
    applyOptional("assistantModel");
    applyOptional("mediaReviewModel");

    return next;
}
