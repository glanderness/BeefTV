import { getActiveUserScope } from "@/lib/user-scope";
import type { UserModelPreferences } from "@/lib/user-model-preferences";
import type { WebSafeModelPreferences } from "@/services/api/web-edition";
import { patchWebPreferences } from "@/services/api/web-preferences-sync";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useConfigStore, type AiConfig } from "@/stores/use-config-store";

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
    const cleanValue = typeof value === "string" ? value.trim() : "";
    if (typeof window !== "undefined") {
        try {
            const current = readWebDefaultModelOverrides(scope);
            current[key] = cleanValue;
            window.localStorage.setItem(storageKey(scope), JSON.stringify(current));
        } catch {
            // Ignore storage quota or private-mode errors.
        }
    }
    if (isWebWorkspaceMode() && (cleanValue === "" || cleanValue.startsWith("beeftv::"))) {
        const allowEmpty = key === "assistantModel" || key === "mediaReviewModel";
        if (cleanValue !== "" || allowEmpty) {
            void patchWebPreferences((current) => ({
                ...current,
                models: {
                    ...(current.models || {}),
                    defaultModels: {
                        ...(current.models?.defaultModels || {}),
                        [key]: cleanValue,
                    },
                },
            })).catch(() => undefined);
        }
    }
}

export function saveWebUserModelPreferences(prefs: UserModelPreferences): void {
    if (!isWebWorkspaceMode()) return;
    const pinned = Array.from(new Set((prefs.pinnedModels || []).filter((k) => k.startsWith("beeftv::")))).slice(0, 200);
    const hidden = Array.from(new Set((prefs.hiddenModels || []).filter((k) => k.startsWith("beeftv::")))).slice(0, 200);
    void patchWebPreferences((current) => ({
        ...current,
        models: {
            ...(current.models || {}),
            pinnedModels: pinned,
            hiddenModels: hidden,
        },
    })).catch(() => undefined);
}

export function syncWebModelPreferencesFromCloud(models: WebSafeModelPreferences | undefined, scope?: string): void {
    if (!models) return;
    const dm = models.defaultModels;
    const configStore = useConfigStore.getState();
    const available = new Set(configStore.config.models || []);
    if (dm && typeof window !== "undefined") {
        try {
            const nextLocal: WebDefaultModelOverrides = { ...readWebDefaultModelOverrides(scope) };
            const keys: readonly WebDefaultModelKey[] = [
                "imageModel",
                "videoModel",
                "textModel",
                "audioModel",
                "assistantModel",
                "mediaReviewModel",
            ];
            for (const key of keys) {
                const val = dm[key];
                if (typeof val === "string") {
                    nextLocal[key] = val;
                    if (available.size > 0 && (val === "" ? (key === "assistantModel" || key === "mediaReviewModel") : available.has(val))) {
                        configStore.updateConfig(key, val);
                    }
                }
            }
            window.localStorage.setItem(storageKey(scope), JSON.stringify(nextLocal));
        } catch {
            // Ignore storage quota or private-mode errors.
        }
    }
    if (Array.isArray(models.pinnedModels) || Array.isArray(models.hiddenModels)) {
        const pinned = Array.isArray(models.pinnedModels) ? models.pinnedModels.filter((k) => available.size === 0 || available.has(k)) : undefined;
        const hidden = Array.isArray(models.hiddenModels) ? models.hiddenModels.filter((k) => available.size === 0 || available.has(k)) : undefined;
        const current = useConfigStore.getState().config;
        useConfigStore.getState().replaceConfig({
            ...current,
            userModelPreferences: {
                ...(current.userModelPreferences || {}),
                ...(pinned !== undefined ? { pinnedModels: pinned } : {}),
                ...(hidden !== undefined ? { hiddenModels: hidden } : {}),
            },
        });
    }
}

export function saveWebLocalePreference(locale: string): void {
    if (!isWebWorkspaceMode()) return;
    if (locale !== "auto" && locale !== "zh-CN" && locale !== "en") return;
    void patchWebPreferences((current) => ({
        ...current,
        workspace: {
            ...(current.workspace || {}),
            locale,
        },
    })).catch(() => undefined);
}

export function applyWebDefaultModelOverrides(config: AiConfig, scope?: string, options?: { onlyMissing?: boolean }): AiConfig {
    const saved = readWebDefaultModelOverrides(scope);
    const available = new Set(config.models || []);
    const next: AiConfig = { ...config };
    const onlyMissing = Boolean(options?.onlyMissing);

    const applyRequired = (key: "imageModel" | "videoModel" | "textModel" | "audioModel") => {
        if (onlyMissing && typeof next[key] === "string" && next[key].trim()) return;
        const val = saved[key];
        if (typeof val === "string" && val.trim() && available.has(val)) {
            next[key] = val;
        }
    };
    const applyOptional = (key: "assistantModel" | "mediaReviewModel") => {
        if (onlyMissing && key in next && typeof next[key] === "string") return;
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
