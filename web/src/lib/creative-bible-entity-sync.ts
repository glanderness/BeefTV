import { createClientId } from "@/lib/client-id";
import {
    compileEntityVoiceStyle,
    entityCardCover,
    entityCardRepresentations,
    entityCardVersion,
    hasEntityCardCoreContentChanged,
    mergeEntityVisualAnchorParts,
} from "@/lib/entity-card";
import type { CreativeBibleCharacter, CreativeBibleLocation, CreativeBibleProp } from "@/services/api/creative-bible";
import { resourceFileUrl, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import type { EntityAsset, EntityCategory, EntityRepresentation } from "@/stores/asset-types";
import type { CanvasNodeData } from "@/types/canvas";

function str(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

export function characterFromEntityCard(entity: EntityAsset): CreativeBibleCharacter {
    const def = entity.data.definition || {};
    const voice = entity.data.voice;
    const appearance = mergeEntityVisualAnchorParts([str(def.appearance), str(def.consistencyPrompt)]).join("；");
    const voiceSummary = voice?.instructions?.trim() || compileEntityVoiceStyle(voice, def) || voice?.voiceName?.trim() || "";
    return {
        id: `char-${createClientId().slice(0, 8)}`,
        name: entity.title,
        appearance,
        voice: voiceSummary,
        referenceAssetId: entity.id,
    };
}

export function locationFromEntityCard(entity: EntityAsset): CreativeBibleLocation {
    const def = entity.data.definition || {};
    const description = mergeEntityVisualAnchorParts([
        str(def.description),
        str(def.architecture),
        str(def.consistencyPrompt),
    ]).join("；");
    const lighting = mergeEntityVisualAnchorParts([str(def.lighting), str(def.atmosphere)]).join("；");
    return {
        id: `loc-${createClientId().slice(0, 8)}`,
        name: entity.title,
        description,
        lighting,
        referenceAssetId: entity.id,
    };
}

export function propFromEntityCard(entity: EntityAsset): CreativeBibleProp {
    const def = entity.data.definition || {};
    const description = mergeEntityVisualAnchorParts([
        str(def.description),
        str(def.material),
        str(def.sizeScale),
        str(def.usage),
        str(def.consistencyPrompt),
    ]).join("；");
    return {
        id: `prop-${createClientId().slice(0, 8)}`,
        name: entity.title,
        description,
        referenceAssetId: entity.id,
    };
}

function representationsFromNodeFallback(
    existing: EntityAsset | undefined,
    referenceNodeId: string | undefined,
    nodes: CanvasNodeData[] = [],
): EntityRepresentation[] {
    const existingReps = existing ? entityCardRepresentations(existing) : [];
    if (existingReps.length) return existingReps;
    if (!referenceNodeId) return [];
    const node = nodes.find((item) => item.id === referenceNodeId);
    if (!node) return [];
    const storageKey = node.metadata?.storageKey;
    const resourceId = resourceIdFromStorageKey(storageKey);
    const url = resourceId ? resourceFileUrl(resourceId) : node.metadata?.characterCoverUrl || node.metadata?.content || "";
    if (!url && !resourceId) return [];
    return [{
        id: `rep-${createClientId().slice(0, 8)}`,
        role: "primary",
        ...(url ? { url } : {}),
        ...(storageKey || resourceId ? { storageKey: storageKey || resourceStorageKey(resourceId!) } : {}),
        ...(resourceId ? { resourceId } : {}),
    }];
}

function assembleSyncedEntityAsset(params: {
    category: EntityCategory;
    defaultTag: string;
    title: string;
    definition: Record<string, unknown>;
    representations: EntityRepresentation[];
    voice?: EntityAsset["data"]["voice"];
    existing?: EntityAsset;
    context: { canvasId?: string; projectName?: string };
}): EntityAsset {
    const { category, defaultTag, title, definition, representations, voice, existing, context } = params;
    const now = new Date().toISOString();
    const cover = entityCardCover({ coverUrl: existing?.coverUrl || "", data: { definition, representations } });
    const prevVersion = existing ? entityCardVersion(existing) : 1;
    const nextVersion = existing && hasEntityCardCoreContentChanged(existing, {
        category,
        title,
        definition,
        representations,
        voice,
    })
        ? prevVersion + 1
        : prevVersion;
    return {
        id: existing?.id || `entity-${createClientId()}`,
        kind: "entity",
        category,
        status: existing?.status || "confirmed",
        title,
        coverUrl: cover?.url || existing?.coverUrl || "",
        tags: existing?.tags || [defaultTag],
        folderId: existing?.folderId,
        source: existing?.source || "创作设定集",
        metadata: {
            ...(existing?.metadata || {}),
            savedToLibrary: true,
            ...(context.canvasId && !existing?.metadata?.canvasId ? { canvasId: context.canvasId } : {}),
            ...(context.projectName && !existing?.metadata?.projectName ? { projectName: context.projectName } : {}),
        },
        data: {
            version: nextVersion,
            locked: existing ? Boolean(existing.data.locked) : true,
            ...(existing?.data.lockedAt ? { lockedAt: existing.data.lockedAt } : {}),
            ...(existing?.data.projectExclusive ? { projectExclusive: true } : {}),
            ...(existing?.data.lastChangeNote ? { lastChangeNote: existing.data.lastChangeNote } : {}),
            definition,
            representations,
            ...(voice ? { voice } : {}),
        },
        createdAt: existing?.createdAt || now,
        updatedAt: now,
    };
}

export function buildEntityAssetFromBibleCharacter(
    char: CreativeBibleCharacter,
    existing?: EntityAsset,
    context: { canvasId?: string; projectName?: string; nodes?: CanvasNodeData[] } = {},
): EntityAsset {
    const representations = representationsFromNodeFallback(existing, char.referenceNodeId, context.nodes);
    const definition: Record<string, unknown> = { ...(existing?.data.definition || {}) };
    if (char.appearance?.trim()) {
        definition.consistencyPrompt = char.appearance.trim();
        delete definition.appearance;
    }
    const trimmedVoiceNote = char.voice?.trim() || "";
    const voice = existing?.data.voice
        ? {
              ...existing.data.voice,
              ...(trimmedVoiceNote ? { instructions: trimmedVoiceNote } : {}),
          }
        : trimmedVoiceNote
          ? { instructions: trimmedVoiceNote }
          : undefined;
    return assembleSyncedEntityAsset({
        category: "character",
        defaultTag: "角色卡",
        title: char.name.trim(),
        definition,
        representations,
        voice,
        existing,
        context,
    });
}

export function buildEntityAssetFromBibleLocation(
    loc: CreativeBibleLocation,
    existing?: EntityAsset,
    context: { canvasId?: string; projectName?: string; nodes?: CanvasNodeData[] } = {},
): EntityAsset {
    const representations = representationsFromNodeFallback(existing, loc.referenceNodeId, context.nodes);
    const definition: Record<string, unknown> = { ...(existing?.data.definition || {}) };
    if (loc.description?.trim()) {
        definition.description = loc.description.trim();
        delete definition.architecture;
        delete definition.consistencyPrompt;
    }
    if (loc.lighting?.trim()) {
        definition.lighting = loc.lighting.trim();
        delete definition.atmosphere;
    }
    return assembleSyncedEntityAsset({
        category: "environment",
        defaultTag: "场景卡",
        title: loc.name.trim(),
        definition,
        representations,
        existing,
        context,
    });
}

export function buildEntityAssetFromBibleProp(
    prop: CreativeBibleProp,
    existing?: EntityAsset,
    context: { canvasId?: string; projectName?: string; nodes?: CanvasNodeData[] } = {},
): EntityAsset {
    const representations = representationsFromNodeFallback(existing, prop.referenceNodeId, context.nodes);
    const definition: Record<string, unknown> = { ...(existing?.data.definition || {}) };
    if (prop.description?.trim()) {
        definition.description = prop.description.trim();
        delete definition.material;
        delete definition.sizeScale;
        delete definition.usage;
        delete definition.consistencyPrompt;
    }
    return assembleSyncedEntityAsset({
        category: "prop",
        defaultTag: "道具卡",
        title: prop.name.trim(),
        definition,
        representations,
        existing,
        context,
    });
}
