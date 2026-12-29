import { useState } from "react";

import type { EntityCategory, EntityRepresentation, EntityVoiceBinding } from "@/stores/asset-types";

export type CardDraft = {
    title: string;
    tags: string[];
    folderId: string;
    projectName: string;
    definition: Record<string, string>;
    representations: EntityRepresentation[];
    selectedRepId: string | null;
    voice: EntityVoiceBinding;
    locked: boolean;
    projectExclusive: boolean;
};

const DRAFT_STORAGE_PREFIX = "beeftv:entity-card-draft:v1:";

function normalizeInitialDraftKey(raw: string): string {
    if (!raw.startsWith("data:") && raw.length <= 128) return raw;
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i += 1) {
        hash ^= raw.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `hash:${raw.length}:${(hash >>> 0).toString(16)}`;
}

export function entityCardDraftStorageKey(params: {
    mode: "create" | "edit";
    category: EntityCategory;
    assetId?: string;
    initialDraftKey?: string;
    disabled?: boolean;
}): string | null {
    if (params.disabled) return null;
    if (params.mode === "edit") {
        return params.assetId ? `${DRAFT_STORAGE_PREFIX}edit:${params.assetId}` : null;
    }
    if (params.initialDraftKey) {
        return `${DRAFT_STORAGE_PREFIX}create-from:${normalizeInitialDraftKey(params.initialDraftKey)}:${params.category}`;
    }
    return `${DRAFT_STORAGE_PREFIX}create:${params.category}`;
}

function isEmptyCreateDraft(draft: CardDraft): boolean {
    const hasDef = Object.values(draft.definition || {}).some((value) => typeof value === "string" && value.trim().length > 0);
    const hasVoice = Object.values(draft.voice || {}).some((value) => (typeof value === "string" ? value.trim().length > 0 : Boolean(value)));
    return (
        !draft.title.trim()
        && !draft.tags.length
        && !hasDef
        && !draft.representations.length
        && !hasVoice
    );
}

function sanitizeDraftForStorage(draft: CardDraft): CardDraft {
    const representations = (draft.representations || []).filter((rep) => {
        if (!rep || typeof rep !== "object" || Array.isArray(rep)) return false;
        if (typeof rep.id !== "string" || typeof rep.role !== "string") return false;
        const url = typeof rep.url === "string" ? rep.url : "";
        const storageKey = typeof rep.storageKey === "string" ? rep.storageKey : "";
        // Drop ephemeral blob: URLs that lack a durable storageKey so restored drafts never show dead images.
        if (url.startsWith("blob:") && !storageKey) return false;
        return Boolean(url || storageKey);
    });
    const selectedRepId = draft.selectedRepId && representations.some((rep) => rep.id === draft.selectedRepId)
        ? draft.selectedRepId
        : representations[0]?.id ?? null;
    return { ...draft, representations, selectedRepId };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function writeEntityCardDraft(key: string | null, draft: CardDraft, mode: "create" | "edit" = "create"): void {
    if (!key) return;
    try {
        if (typeof localStorage === "undefined") return;
        const sanitized = sanitizeDraftForStorage(draft);
        if (mode === "create" && isEmptyCreateDraft(sanitized)) {
            localStorage.removeItem(key);
            return;
        }
        localStorage.setItem(key, JSON.stringify(sanitized));
    } catch {
        // Ignore quota or storage unavailability errors cleanly.
    }
}

export function readEntityCardDraft(key: string | null): CardDraft | null {
    if (!key) return null;
    try {
        if (typeof localStorage === "undefined") return null;
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<CardDraft> | null;
        if (!isPlainRecord(parsed)) return null;
        const definition: Record<string, string> = {};
        if (isPlainRecord(parsed.definition)) {
            for (const [k, v] of Object.entries(parsed.definition)) {
                if (typeof v === "string") definition[k] = v;
            }
        }
        return sanitizeDraftForStorage({
            title: typeof parsed.title === "string" ? parsed.title : "",
            tags: Array.isArray(parsed.tags) ? parsed.tags.filter((t): t is string => typeof t === "string") : [],
            folderId: typeof parsed.folderId === "string" ? parsed.folderId : "",
            projectName: typeof parsed.projectName === "string" ? parsed.projectName : "",
            definition,
            representations: Array.isArray(parsed.representations) ? parsed.representations : [],
            selectedRepId: typeof parsed.selectedRepId === "string" ? parsed.selectedRepId : null,
            voice: isPlainRecord(parsed.voice) ? parsed.voice as EntityVoiceBinding : {},
            locked: typeof parsed.locked === "boolean" ? parsed.locked : true,
            projectExclusive: typeof parsed.projectExclusive === "boolean" ? parsed.projectExclusive : false,
        });
    } catch {
        return null;
    }
}

export function clearEntityCardDraft(key: string | null): void {
    if (!key) return;
    try {
        if (typeof localStorage === "undefined") return;
        localStorage.removeItem(key);
    } catch {
        // Ignore storage errors cleanly.
    }
}

function emptyDraft(folderId: string, projectName: string): CardDraft {
    return {
        title: "", tags: [], folderId, projectName, definition: {},
        representations: [], selectedRepId: null, voice: {}, locked: true, projectExclusive: false,
    };
}

export function useEntityCardDrafts(initialCategory: EntityCategory, initialFolderId: string, projectName: string) {
    const folder = initialFolderId.startsWith("builtin:") || ["all", "uncategorized"].includes(initialFolderId)
        ? "" : initialFolderId;
    const [state, setState] = useState<{
        category: EntityCategory;
        drafts: Partial<Record<EntityCategory, CardDraft>>;
    }>({ category: initialCategory, drafts: {} });

    // Reset the whole session on open. Switching type only changes which draft is visible.
    function resetDrafts(category: EntityCategory, initial: Partial<CardDraft>) {
        setState({ category, drafts: { [category]: { ...emptyDraft(folder, projectName), ...initial } } });
    }
    function selectCategory(category: EntityCategory, fallbackDraft?: CardDraft | null) {
        setState(prev => ({
            category,
            drafts: prev.drafts[category]
                ? prev.drafts
                : { ...prev.drafts, [category]: fallbackDraft ? { ...emptyDraft(folder, projectName), ...fallbackDraft } : emptyDraft(folder, projectName) },
        }));
    }
    function update(patch: Partial<CardDraft> | ((draft: CardDraft) => Partial<CardDraft>)) {
        setState(({ category, drafts }) => {
            const draft = drafts[category] ?? emptyDraft(folder, projectName);
            const changes = typeof patch === "function" ? patch(draft) : patch;
            return { category, drafts: { ...drafts, [category]: { ...draft, ...changes } } };
        });
    }
    return {
        category: state.category,
        draft: state.drafts[state.category] ?? emptyDraft(folder, projectName),
        resetDrafts, selectCategory, update,
    };
}
