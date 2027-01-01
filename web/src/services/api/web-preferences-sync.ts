import { getActiveUserScope } from "@/lib/user-scope";
import { ApiError } from "./request";
import {
    getWebPreferences,
    putWebPreferences,
    type WebPreferencesView,
    type WebSafePreferencesPayload,
} from "./web-edition";

type CacheEntry = {
    scope: string;
    view: WebPreferencesView;
};

let cache: CacheEntry | null = null;
let writeTail: Promise<unknown> = Promise.resolve();
let writeGen = 0;

export function resetWebPreferencesSyncCacheForTests(): void {
    cache = null;
    writeTail = Promise.resolve();
    writeGen = 0;
}

export function getWebPreferencesWriteGen(): number {
    return writeGen;
}

export function getCachedWebPreferencesView(): WebPreferencesView | null {
    const scope = getActiveUserScope();
    if (!cache || cache.scope !== scope) return null;
    return cache.view;
}

export function rememberWebPreferencesView(view: WebPreferencesView): WebPreferencesView {
    const scope = getActiveUserScope();
    if (cache && cache.scope === scope && view.revision < cache.view.revision) {
        return cache.view;
    }
    cache = { scope, view };
    return view;
}

export async function loadWebPreferences(signal?: AbortSignal, options?: { force?: boolean }): Promise<WebPreferencesView> {
    const scope = getActiveUserScope();
    if (!options?.force && cache && cache.scope === scope) {
        return cache.view;
    }
    const startGen = writeGen;
    const view = await getWebPreferences(signal);
    if (scope === getActiveUserScope() && writeGen === startGen) {
        if (!cache || cache.scope !== scope || view.revision >= cache.view.revision) {
            cache = { scope, view };
        }
    }
    return view;
}

function clonePayload(raw?: WebSafePreferencesPayload): WebSafePreferencesPayload {
    return {
        schemaVersion: raw?.schemaVersion || 1,
        workspace: { ...(raw?.workspace || {}) },
        assistant: {
            instructions: raw?.assistant?.instructions || "",
            prompts: Array.isArray(raw?.assistant?.prompts)
                ? raw.assistant.prompts.map((p) => ({
                    name: String(p?.name || ""),
                    description: String(p?.description || ""),
                    content: String(p?.content || ""),
                }))
                : [],
        },
        ...(raw?.models
            ? {
                models: {
                    ...(raw.models.defaultModels ? { defaultModels: { ...raw.models.defaultModels } } : {}),
                    ...(Array.isArray(raw.models.pinnedModels) ? { pinnedModels: [...raw.models.pinnedModels] } : {}),
                    ...(Array.isArray(raw.models.hiddenModels) ? { hiddenModels: [...raw.models.hiddenModels] } : {}),
                },
            }
            : {}),
    };
}

/**
 * Serializes all Web Edition /api/web/preferences mutations through a single
 * cache with CAS baseRevision, strict account-scope gating, monotonic write
 * generation, and one 409 retry so concurrent edits never clobber one another
 * or leak across account switches.
 */
export function patchWebPreferences(
    updater: (current: WebSafePreferencesPayload) => WebSafePreferencesPayload,
): Promise<WebPreferencesView> {
    const scope = getActiveUserScope();
    const enqueuedGen = ++writeGen;
    const assertSameScope = () => {
        if (scope !== getActiveUserScope()) {
            throw new ApiError("Account switched while saving preferences", { status: 409 });
        }
    };
    const run = async (): Promise<WebPreferencesView> => {
        assertSameScope();
        const applyOnce = async (base: WebPreferencesView): Promise<WebPreferencesView> => {
            assertSameScope();
            const nextPayload = updater(clonePayload(base.preferences));
            const updated = await putWebPreferences({
                baseRevision: base.revision || 0,
                force: false,
                preferences: nextPayload,
            });
            writeGen = Math.max(writeGen, enqueuedGen) + 1;
            if (scope === getActiveUserScope()) {
                if (!cache || cache.scope !== scope || updated.revision >= cache.view.revision) {
                    cache = { scope, view: updated };
                }
            }
            return updated;
        };

        let base = await loadWebPreferences(undefined, { force: false });
        try {
            return await applyOnce(base);
        } catch (error) {
            if (error instanceof ApiError && error.status === 409 && scope === getActiveUserScope()) {
                base = await loadWebPreferences(undefined, { force: true });
                return await applyOnce(base);
            }
            throw error;
        }
    };
    const next = writeTail.then(run, run);
    writeTail = next.then(() => undefined, () => undefined);
    return next;
}
