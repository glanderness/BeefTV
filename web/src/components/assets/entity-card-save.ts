import {
    ENTITY_DEFINITION_FIELD_ALIASES,
    MAX_ENTITY_REPRESENTATIONS,
    applyEntityDefinitionDraftField,
    entityCardCover,
    entityCardIsLocked,
    entityCardIsProjectExclusive,
    entityCardVersion,
    hasEntityCardCoreContentChanged,
} from "@/lib/entity-card";
import { normalizeWorkspaceAssetPayload } from "@/lib/workspace-asset-normalize";
import { ApiError } from "@/services/api/request";
import type { EntityAsset, EntityCategory, EntityRepresentation, EntityVoiceBinding } from "@/stores/asset-types";

export type EntityCardSaveErrorState = {
    message: string;
    conflict?: {
        currentVersion?: number;
        latestAsset?: EntityAsset;
    };
};

export type BuildEntityCardSaveCandidateInput = {
    mode: "create" | "edit";
    liveAsset: EntityAsset | null;
    targetId: string;
    category: EntityCategory;
    title: string;
    folderId: string;
    projectName: string;
    tags: string[];
    definition: Record<string, string>;
    baselineDraft: Record<string, string>;
    representations: EntityRepresentation[];
    voice: EntityVoiceBinding;
    locked: boolean;
    projectExclusive: boolean;
    unlockedFromLocked: boolean;
    defaultCanvasId?: string;
    now?: string;
};

export type BuildEntityCardSaveCandidateResult = {
    candidate: EntityAsset;
    rawExistingDef?: Record<string, unknown>;
    coreChanged: boolean;
    needsUnlockBeforeRelock: boolean;
    expectedVersion?: number;
};

export function buildEntityCardSaveCandidate(input: BuildEntityCardSaveCandidateInput): BuildEntityCardSaveCandidateResult {
    const {
        mode,
        liveAsset,
        targetId,
        category,
        title,
        folderId,
        projectName,
        tags,
        definition,
        baselineDraft,
        representations,
        voice,
        locked,
        projectExclusive,
        unlockedFromLocked,
        defaultCanvasId,
        now = new Date().toISOString(),
    } = input;

    const aliases = (definition.aliasesText || "")
        .split(/[、,，]+/)
        .map((item) => item.trim())
        .filter(Boolean);
    const rawExistingDef = mode === "edit" && liveAsset?.data?.definition ? liveAsset.data.definition : undefined;
    const nextDefinition: Record<string, unknown> = {
        ...(rawExistingDef || {}),
    };
    const setDefField = (key: string, value: string) =>
        applyEntityDefinitionDraftField(nextDefinition, {
            mode,
            rawExistingDef,
            baselineDraft,
            key,
            value,
        });
    setDefField("consistencyPrompt", definition.consistencyPrompt || "");
    if (aliases.length || rawExistingDef?.aliases) {
        nextDefinition.aliases = aliases;
    }
    if (category === "character") {
        delete nextDefinition.voiceLanguage;
        delete nextDefinition.voiceAge;
        delete nextDefinition.voiceTimbre;
        // Canonicalize character appearance unconditionally: never skip via baseline equality
        // when lifted from legacy `appearance`, and drop legacy keys/aliases so cleared text stays cleared.
        const trimmedConsistency = (definition.consistencyPrompt || "").trim();
        if (trimmedConsistency) nextDefinition.consistencyPrompt = trimmedConsistency;
        else delete nextDefinition.consistencyPrompt;
        for (const alias of ENTITY_DEFINITION_FIELD_ALIASES.consistencyPrompt || []) {
            delete nextDefinition[alias];
        }
        delete nextDefinition.appearance;
        for (const alias of ENTITY_DEFINITION_FIELD_ALIASES.appearance || []) {
            delete nextDefinition[alias];
        }
        for (const key of ["role", "clothing", "physique", "personality", "props"]) {
            setDefField(key, definition[key] || "");
        }
        if (voice.language?.trim()) nextDefinition.voiceLanguage = voice.language.trim();
        if (voice.voiceAge?.trim()) nextDefinition.voiceAge = voice.voiceAge.trim();
        if (voice.timbre?.trim()) nextDefinition.voiceTimbre = voice.timbre.trim();
    } else if (category === "environment") {
        setDefField("description", definition.description || "");
        setDefField("lighting", definition.lighting || "");
        setDefField("atmosphere", definition.atmosphere || "");
        setDefField("architecture", definition.architecture || "");
    } else {
        setDefField("description", definition.description || "");
        setDefField("material", definition.material || "");
        setDefField("sizeScale", definition.sizeScale || "");
        setDefField("usage", definition.usage || "");
    }

    const cleanedVoice: EntityVoiceBinding | undefined =
        category === "character" && Object.values(voice).some((v) => typeof v === "string" && v.trim().length > 0)
            ? {
                  ...(voice.profileId ? { profileId: voice.profileId } : {}),
                  ...(voice.voiceKey ? { voiceKey: voice.voiceKey } : {}),
                  ...(voice.voiceName ? { voiceName: voice.voiceName } : {}),
                  ...(voice.provider ? { provider: voice.provider } : {}),
                  ...(voice.language?.trim() ? { language: voice.language.trim() } : {}),
                  ...(voice.voiceAge?.trim() ? { voiceAge: voice.voiceAge.trim() } : {}),
                  ...(voice.timbre?.trim() ? { timbre: voice.timbre.trim() } : {}),
                  ...(voice.sampleResourceId ? { sampleResourceId: voice.sampleResourceId } : {}),
                  ...(voice.sampleStorageKey ? { sampleStorageKey: voice.sampleStorageKey } : {}),
                  ...(voice.sampleUrl ? { sampleUrl: voice.sampleUrl } : {}),
                  ...(voice.instructions?.trim() ? { instructions: voice.instructions.trim() } : {}),
              }
            : undefined;

    const normalizedReps = representations.slice(0, MAX_ENTITY_REPRESENTATIONS);
    const cover = entityCardCover({ coverUrl: "", data: { definition: nextDefinition, representations: normalizedReps } });
    const trimmedProjectName = projectName.trim();
    const nextMetadata: Record<string, unknown> = {
        ...(mode === "edit" && liveAsset?.metadata ? liveAsset.metadata : {}),
        savedToLibrary: true,
        ...(trimmedProjectName ? { projectName: trimmedProjectName } : {}),
        ...(defaultCanvasId && !liveAsset?.metadata?.canvasId ? { canvasId: defaultCanvasId } : {}),
    };
    if (!trimmedProjectName) delete nextMetadata.projectName;

    const coreChanged =
        mode === "edit" && liveAsset
            ? hasEntityCardCoreContentChanged(liveAsset, {
                  category,
                  title,
                  definition: nextDefinition,
                  representations: normalizedReps,
                  voice: cleanedVoice,
              })
            : false;

    const versionFields = {
        version: mode === "edit" && liveAsset ? entityCardVersion(liveAsset) : 1,
        ...(locked ? { locked: true, lockedAt: liveAsset?.data?.lockedAt || now } : {}),
        ...(projectExclusive ? { projectExclusive: true } : {}),
        ...(liveAsset?.data?.lastChangeNote ? { lastChangeNote: liveAsset.data.lastChangeNote } : {}),
    };

    const candidate: EntityAsset =
        mode === "edit" && liveAsset
            ? {
                  ...liveAsset,
                  id: targetId,
                  title,
                  category,
                  folderId: folderId || undefined,
                  coverUrl: cover?.url || "",
                  tags,
                  status: liveAsset.status || "confirmed",
                  metadata: nextMetadata,
                  data: {
                      ...versionFields,
                      definition: nextDefinition,
                      representations: normalizedReps,
                      ...(cleanedVoice ? { voice: cleanedVoice } : {}),
                  },
                  updatedAt: now,
              }
            : {
                  id: targetId,
                  kind: "entity",
                  category,
                  status: "confirmed",
                  title,
                  folderId: folderId || undefined,
                  coverUrl: cover?.url || "",
                  tags,
                  source: "主体卡",
                  metadata: nextMetadata,
                  data: {
                      ...versionFields,
                      definition: nextDefinition,
                      representations: normalizedReps,
                      ...(cleanedVoice ? { voice: cleanedVoice } : {}),
                  },
                  createdAt: now,
                  updatedAt: now,
              };

    const needsUnlockBeforeRelock =
        mode === "edit" &&
        Boolean(liveAsset) &&
        entityCardIsLocked(liveAsset) &&
        locked &&
        unlockedFromLocked &&
        (coreChanged || projectExclusive !== entityCardIsProjectExclusive(liveAsset));

    return {
        candidate,
        rawExistingDef,
        coreChanged,
        needsUnlockBeforeRelock,
        expectedVersion: mode === "edit" && liveAsset ? entityCardVersion(liveAsset) : undefined,
    };
}

export function hasEntityCardFilingChanges(
    liveAsset: EntityAsset | null | undefined,
    folderId: string,
    projectName: string,
    tags: string[],
): boolean {
    if (!liveAsset) return false;
    const prevFolder = liveAsset.folderId || "";
    const prevProject = typeof liveAsset.metadata?.projectName === "string" ? liveAsset.metadata.projectName : "";
    const prevTags = liveAsset.tags ?? [];
    return (
        folderId !== prevFolder ||
        projectName.trim() !== prevProject.trim() ||
        tags.length !== prevTags.length ||
        tags.some((tag, idx) => tag !== prevTags[idx])
    );
}

export function parseEntityCardSaveError(error: unknown, cardLabel = "主体卡"): EntityCardSaveErrorState {
    const message = error instanceof Error ? error.message : `保存${cardLabel}失败`;
    if (error instanceof ApiError && error.reason === "entity_version_conflict") {
        const rawLatest = error.details?.asset;
        let latestAsset: EntityAsset | undefined;
        if (rawLatest && typeof rawLatest === "object") {
            try {
                const parsed = normalizeWorkspaceAssetPayload(rawLatest as EntityAsset);
                if (parsed.kind === "entity") latestAsset = parsed;
            } catch {
                latestAsset = undefined;
            }
        }
        const currentVersion =
            typeof error.details?.currentVersion === "number"
                ? error.details.currentVersion
                : latestAsset
                  ? entityCardVersion(latestAsset)
                  : undefined;
        if (currentVersion === 0) {
            return { message: `这张${cardLabel}已被删除，无法继续保存` };
        }
        return {
            message: `这张${cardLabel}刚在其他地方更新了。刷新会丢弃你当前未保存的修改；覆盖会保留你的修改。`,
            conflict: { currentVersion, latestAsset },
        };
    }
    return { message };
}
