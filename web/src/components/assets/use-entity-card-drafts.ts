import { useState } from "react";

import type { EntityCategory, EntityRepresentation, EntityVoiceBinding } from "@/stores/asset-types";

type CardDraft = {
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

function emptyDraft(folderId: string, projectName: string): CardDraft {
    return {
        title: "", tags: [], folderId, projectName, definition: {},
        representations: [], selectedRepId: null, voice: {}, locked: false, projectExclusive: false,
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
    function selectCategory(category: EntityCategory) {
        setState(prev => ({
            category,
            drafts: prev.drafts[category] ? prev.drafts : { ...prev.drafts, [category]: emptyDraft(folder, projectName) },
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
