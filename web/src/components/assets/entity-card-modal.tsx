import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Select } from "@/components/ui/base/select";
import { Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { assetFolderQueryKey, assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { EntityCardFields, useEntityTabs } from "@/components/assets/entity-card-fields";
import { EntityCardRepresentationsSection, EntityCategoryGlyph } from "@/components/assets/entity-card-representations-section";
import {
    buildEntityCardSaveCandidate,
    parseEntityCardSaveError,
    type EntityCardSaveErrorState,
} from "@/components/assets/entity-card-save";
import { EntityCardVersionLockBar } from "@/components/assets/entity-card-version-lock-bar";
import { EntityCardVoiceSection } from "@/components/assets/entity-card-voice-section";
import {
    clearEntityCardDraft,
    entityCardDraftStorageKey,
    readEntityCardDraft,
    useEntityCardDrafts,
    writeEntityCardDraft,
} from "@/components/assets/use-entity-card-drafts";
import { AppModal } from "@/components/ui/product/app-modal";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { createClientId } from "@/lib/client-id";
import {
    ENTITY_CATEGORIES,
    ENTITY_CATEGORY_META,
    MAX_ENTITY_REPRESENTATIONS,
    buildEntityDefinitionDraft,
    countCanvasShotsReferencingEntity,
    entityCardIsLocked,
    entityCardIsProjectExclusive,
    entityCardRepresentations,
    entityCardVersion,
    preferredEntityRepresentation,
    withEntityPrimary,
    normalizeEntityCategory,
    type EntityCardInitialDraft,
} from "@/lib/entity-card";
import { normalizeWorkspaceAssetPayload } from "@/lib/workspace-asset-normalize";
import { resourceFileUrl, resourceIdFromStorageKey, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { getWorkspaceAsset } from "@/services/api/workspace-data";
import { formatIndentedFolderOptions, listWorkspaceAssetFolders } from "@/services/workspace-asset-folders";
import { saveUnifiedEntityCardAsset } from "@/services/workspace-asset-repository";
import { usesBrowserLocalResourceStore } from "@/services/workspace-resource-storage";
import { runAssetStoreProjection, useAssetStore } from "@/stores/use-asset-store";
import type { AudioAsset, EntityAsset, EntityCategory, EntityRepresentation, EntityVoiceBinding, ImageAsset } from "@/stores/asset-types";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

import "./entity-card-modal.css";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";
import { Input, type InputRef } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

type Props = {
    open: boolean;
    mode: "create" | "edit";
    asset?: EntityAsset | null;
    initialCategory?: EntityCategory;
    initialFolderId?: string;
    initialDraft?: EntityCardInitialDraft | null;
    defaultCanvasId?: string;
    defaultProjectName?: string;
    canvasNodes?: CanvasNodeData[];
    onClose: () => void;
    onSaved?: (asset: EntityAsset) => void;
};

type DefinitionDraft = Record<string, string>;

function stringField(record: Record<string, unknown> | undefined, key: string): string {
    const value = record?.[key];
    return typeof value === "string" ? value : "";
}

function projectEntityIntoStore(nextAsset: EntityAsset) {
    runAssetStoreProjection(() => {
        useAssetStore.setState((state) => ({
            assets: state.assets.some((item) => item.id === nextAsset.id)
                ? state.assets.map((item) => (item.id === nextAsset.id ? nextAsset : item))
                : [nextAsset, ...state.assets],
        }));
    });
}

function dataUrlToFile(dataUrl: string, fallbackName: string): File {
    const [header, body = ""] = dataUrl.split(",", 2);
    const mimeMatch = header.match(/data:([^;]+)/i);
    const mime = mimeMatch?.[1] || "image/png";
    const ext = mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
    const bytes = header.includes(";base64")
        ? Uint8Array.from(atob(body), (char) => char.charCodeAt(0))
        : new TextEncoder().encode(decodeURIComponent(body));
    return new File([bytes], `${fallbackName}.${ext}`, { type: mime });
}

export function EntityCardModal({
    open,
    mode,
    asset,
    initialCategory = "character",
    initialFolderId = "",
    initialDraft = null,
    defaultCanvasId,
    defaultProjectName = "",
    canvasNodes = [],
    onClose,
    onSaved,
}: Props) {
    const { message } = useFeedback();
    const queryClient = useQueryClient();
    const storeAssets = useAssetStore((state) => state.assets);
    const personalLibraryAssets = usePersonalAssetLibrary(open);

    const imageUploadInputRef = useRef<HTMLInputElement>(null);
    const draftEntityIdRef = useRef<string>("");
    const sessionRef = useRef<{ key: string; active: boolean } | null>(null);
    const initialDraftDefRef = useRef<DefinitionDraft>({});
    const unlockedFromLockedRef = useRef<boolean>(false);
    const dirtyRef = useRef<boolean>(false);
    const dirtyDraftKeysRef = useRef<Set<string>>(new Set());
    const loadedAssetRef = useRef<EntityAsset | null | undefined>(asset);
    const assetRef = useRef(asset);
    const initialDraftRef = useRef(initialDraft);
    initialDraftRef.current = initialDraft;
    assetRef.current = asset;

    const { category, draft, resetDrafts, selectCategory, update: rawUpdate } = useEntityCardDrafts(initialCategory, initialFolderId, defaultProjectName);
    const [saveError, setSaveError] = useState<EntityCardSaveErrorState | null>(null);
    const [duplicatedAsCreate, setDuplicatedAsCreate] = useState(false);
    const effectiveMode: "create" | "edit" = duplicatedAsCreate ? "create" : mode;
    const initialDraftKey = initialDraft?.representation?.storageKey || initialDraft?.representation?.url || initialDraft?.title || "";
    const currentDraftStorageKey = entityCardDraftStorageKey({
        mode: effectiveMode,
        category,
        assetId: effectiveMode === "edit" ? (loadedAssetRef.current?.id || asset?.id || undefined) : undefined,
        initialDraftKey: effectiveMode === "create" ? initialDraftKey : undefined,
        disabled: duplicatedAsCreate,
    });
    const update: typeof rawUpdate = (patch) => {
        dirtyRef.current = true;
        if (currentDraftStorageKey) dirtyDraftKeysRef.current.add(currentDraftStorageKey);
        setSaveError(null);
        rawUpdate(patch);
    };
    const { title, tags, folderId, projectName, definition, selectedRepId, voice, locked, projectExclusive } = draft;
    // Merely viewing a legacy card must not change its stored roles or version.
    const representations = useMemo(() => withEntityPrimary(draft.representations, category), [draft.representations, category]);
    const setRepresentations = (change: (items: EntityRepresentation[]) => EntityRepresentation[], markDirty = true) =>
        (markDirty ? update : rawUpdate)(current => {
            const items = withEntityPrimary(current.representations, category);
            return { representations: withEntityPrimary(change(items), category) };
        });
    const setSelectedRepId = (id: string | null) => rawUpdate({ selectedRepId: id });
    const setVoice = (value: EntityVoiceBinding) => update({ voice: value });
    const [uploadingImages, setUploadingImages] = useState(false);
    const nameRef = useRef<InputRef>(null);
    const { formRef, activeTab, setActiveTab, switchTab } = useEntityTabs();
    const [missingName, setMissingName] = useState(false);
    const [uploadingVoice, setUploadingVoice] = useState(false);
    const [saving, setSaving] = useState(false);

    const foldersQuery = useQuery({
        queryKey: assetFolderQueryKey(),
        queryFn: () => listWorkspaceAssetFolders(),
        enabled: open,
    });

    const folderOptions = useMemo(
        () => [{ label: "不指定文件夹", value: "" }, ...formatIndentedFolderOptions(foldersQuery.data || [])],
        [foldersQuery.data],
    );

    const combinedLibraryAssets = useMemo(() => {
        const byId = new Map<string, (typeof storeAssets)[number]>();
        for (const item of personalLibraryAssets) byId.set(item.id, item);
        for (const item of storeAssets) {
            if (!byId.has(item.id)) byId.set(item.id, item);
        }
        return [...byId.values()];
    }, [personalLibraryAssets, storeAssets]);

    const libraryImageAssets = useMemo(
        () => combinedLibraryAssets.filter((item): item is ImageAsset => item.kind === "image" && item.status !== "archived"),
        [combinedLibraryAssets],
    );
    const libraryAudioAssets = useMemo(
        () => combinedLibraryAssets.filter((item): item is AudioAsset => item.kind === "audio" && item.status !== "archived"),
        [combinedLibraryAssets],
    );
    const canvasImageNodes = useMemo(
        () => canvasNodes.filter((node) => node.type === CanvasNodeType.Image && Boolean(node.metadata?.storageKey || node.metadata?.content)),
        [canvasNodes],
    );
    const canvasAudioNodes = useMemo(
        () => canvasNodes.filter((node) => node.type === CanvasNodeType.Audio && Boolean(node.metadata?.storageKey || node.metadata?.content)),
        [canvasNodes],
    );

    useEffect(() => {
        if (sessionRef.current) sessionRef.current.active = true;
        return () => {
            if (sessionRef.current) sessionRef.current.active = false;
        };
    }, []);
    const hydrateFromAsset = (targetAsset: EntityAsset) => {
        loadedAssetRef.current = targetAsset;
        draftEntityIdRef.current = targetAsset.id;
        const nextCategory = normalizeEntityCategory(targetAsset.category);
        const nextReps = entityCardRepresentations(targetAsset);
        const initialDef = buildEntityDefinitionDraft(targetAsset.data?.definition);
        initialDraftDefRef.current = initialDef;
        unlockedFromLockedRef.current = false;
        dirtyRef.current = false;
        setSaveError(null);
        const defVoiceLang = stringField(targetAsset.data?.definition, "voiceLanguage");
        const defVoiceAge = stringField(targetAsset.data?.definition, "voiceAge");
        const defVoiceTimbre = stringField(targetAsset.data?.definition, "voiceTimbre");
        resetDrafts(nextCategory, {
            title: targetAsset.title || "",
            tags: targetAsset.tags ?? [],
            folderId: targetAsset.folderId || "",
            projectName: typeof targetAsset.metadata?.projectName === "string" ? targetAsset.metadata.projectName : "",
            definition: initialDef,
            representations: nextReps,
            selectedRepId: preferredEntityRepresentation(nextReps)?.id || null,
            voice: {
                ...(defVoiceLang ? { language: defVoiceLang } : {}),
                ...(defVoiceAge ? { voiceAge: defVoiceAge } : {}),
                ...(defVoiceTimbre ? { timbre: defVoiceTimbre } : {}),
                ...(targetAsset.data?.voice || {}),
            },
            locked: entityCardIsLocked(targetAsset),
            projectExclusive: entityCardIsProjectExclusive(targetAsset),
        });
    };

    const assetIdKey = mode === "edit" ? asset?.id || "" : "new";
    useEffect(() => {
        if (!open) {
            sessionRef.current = null;
            return;
        }
        const draftKey = initialDraft?.representation?.storageKey || initialDraft?.representation?.url || initialDraft?.title || "";
        const sessionKey = `${mode}:${assetIdKey}:${initialCategory}:${initialFolderId}:${defaultProjectName}:${draftKey}`;
        if (sessionRef.current?.key === sessionKey) return;
        sessionRef.current = { key: sessionKey, active: true };

        setMissingName(false);
        setActiveTab("basic");
        setUploadingImages(false);
        setUploadingVoice(false);
        setSaveError(null);
        setDuplicatedAsCreate(false);
        dirtyRef.current = false;
        dirtyDraftKeysRef.current.clear();
        const targetAsset = assetRef.current;
        const openStorageKey = entityCardDraftStorageKey({
            mode,
            category: mode === "edit" && targetAsset ? normalizeEntityCategory(targetAsset.category) : initialCategory,
            assetId: mode === "edit" ? (targetAsset?.id || assetIdKey || undefined) : undefined,
            initialDraftKey: mode === "create" ? draftKey : undefined,
        });
        const savedDraft = readEntityCardDraft(openStorageKey);
        if (mode === "edit") {
            if (!targetAsset) {
                loadedAssetRef.current = null;
                return;
            }
            if (savedDraft) {
                loadedAssetRef.current = targetAsset;
                draftEntityIdRef.current = targetAsset.id;
                const nextCategory = normalizeEntityCategory(targetAsset.category);
                initialDraftDefRef.current = buildEntityDefinitionDraft(targetAsset.data?.definition);
                unlockedFromLockedRef.current = false;
                dirtyRef.current = true;
                resetDrafts(nextCategory, savedDraft);
                return;
            }
            hydrateFromAsset(targetAsset);
            return;
        }
        loadedAssetRef.current = null;
        const initDraft = initialDraftRef.current;
        draftEntityIdRef.current = createClientId();
        const initialCreateDef = { ...buildEntityDefinitionDraft(null), ...(initDraft?.definition || {}) };
        initialDraftDefRef.current = initialCreateDef;
        unlockedFromLockedRef.current = false;
        if (savedDraft) {
            dirtyRef.current = true;
            resetDrafts(initialCategory, savedDraft);
            return;
        }
        resetDrafts(initialCategory, { title: initDraft?.title || "", definition: initialCreateDef });
        if (initDraft?.representation) {
            void ensurePersistableImageRep(initDraft.representation, false);
        }
    }, [open, mode, assetIdKey, initialCategory, initialFolderId, defaultProjectName, initialDraft?.representation?.storageKey, initialDraft?.representation?.url, initialDraft?.title]);

    useEffect(() => {
        if (!open || !currentDraftStorageKey || !dirtyDraftKeysRef.current.has(currentDraftStorageKey)) return;
        writeEntityCardDraft(currentDraftStorageKey, draft, effectiveMode);
    }, [open, draft, currentDraftStorageKey, effectiveMode]);

    // Always refresh authoritative entity record from backend when opening edit modal
    // so assistant/other-window edits never leave the editor stuck on stale cache.
    useEffect(() => {
        if (!open || mode !== "edit" || !assetIdKey || usesBrowserLocalResourceStore()) return;
        const controller = new AbortController();
        void getWorkspaceAsset(assetIdKey, controller.signal)
            .then((res) => {
                if (controller.signal.aborted) return;
                const parsed = normalizeWorkspaceAssetPayload(res.asset);
                if (parsed.kind !== "entity") return;
                projectEntityIntoStore(parsed);
                const current = loadedAssetRef.current;
                const isNewer = !current
                    || entityCardVersion(parsed) !== entityCardVersion(current)
                    || parsed.updatedAt !== current.updatedAt
                    || entityCardIsLocked(parsed) !== entityCardIsLocked(current);
                if (!dirtyRef.current && isNewer) {
                    hydrateFromAsset(parsed);
                }
            })
            .catch(() => {
                // Keep showing the currently loaded card; save will surface real errors.
            });
        return () => controller.abort();
    }, [open, mode, assetIdKey]);

    const activeRep = useMemo(
        () => representations.find((item) => item.id === selectedRepId) || preferredEntityRepresentation(representations) || null,
        [representations, selectedRepId],
    );
    const remainingSlots = Math.max(0, MAX_ENTITY_REPRESENTATIONS - representations.length);
    const isLockedReadOnly = false;
    const referencedShotCount = useMemo(
        () => (effectiveMode === "edit" && asset ? countCanvasShotsReferencingEntity(asset.id, canvasNodes) : 0),
        [asset, canvasNodes, effectiveMode],
    );

    const handleCategoryChange = (nextCategory: EntityCategory) => {
        setActiveTab("basic");
        const nextStorageKey = entityCardDraftStorageKey({
            mode: effectiveMode,
            category: nextCategory,
            initialDraftKey: effectiveMode === "create" ? initialDraftKey : undefined,
            disabled: duplicatedAsCreate,
        });
        const savedDraft = effectiveMode === "create" && nextStorageKey ? readEntityCardDraft(nextStorageKey) : null;
        if (savedDraft) dirtyRef.current = true;
        selectCategory(nextCategory, savedDraft);
        setMissingName(false);
        setSaveError(null);
    };

    const appendRepresentation = (rep: Omit<EntityRepresentation, "id" | "role"> & { role?: string }, markDirty = true) => {
        // Generate the ID once, outside React's replayable state updater.
        const id = `rep-${createClientId().slice(0, 8)}`;
        setRepresentations((current) => {
            if (current.length >= MAX_ENTITY_REPRESENTATIONS) return current;
            const role = rep.role || (current.length === 0 ? "primary" : category === "character" ? "front" : "angle");
            return [...current, { ...rep, id, role }];
        }, markDirty);
        setSelectedRepId(id);
    };

    const uploadImages = async (files: File[], source?: Partial<EntityRepresentation>, markDirty = true) => {
        if (!files.length) return;
        const session = sessionRef.current;
        const stillOpen = () => session?.active && session === sessionRef.current;
        const allowed = files.slice(0, source ? 1 : remainingSlots);
        setUploadingImages(true);
        try {
            for (const file of allowed) {
                const resource = await uploadResourceFile(file, "image");
                if (!stillOpen()) return;
                appendRepresentation(
                    {
                        url: resourceFileUrl(resource.id),
                        storageKey: resourceStorageKey(resource.id),
                        resourceId: resource.id,
                        width: resource.width || source?.width,
                        height: resource.height || source?.height,
                        role: source?.role,
                        label: source?.label,
                    },
                    markDirty,
                );
            }
            if (files.length > allowed.length) {
                message.warning(`最多添加 ${MAX_ENTITY_REPRESENTATIONS} 张，本次已添加前 ${allowed.length} 张`);
            } else if (!source) {
                message.success(`已添加 ${allowed.length} 张参考图`);
            }
        } catch (error) {
            if (stillOpen()) message.error(error instanceof Error ? error.message : "上传参考图失败");
        } finally {
            if (stillOpen()) setUploadingImages(false);
        }
    };

    const ensurePersistableImageRep = async (
        input: {
            storageKey?: string;
            url?: string;
            width?: number;
            height?: number;
            role?: string;
            label?: string;
        },
        markDirty = true,
    ) => {
        const resourceId = resourceIdFromStorageKey(input.storageKey);
        if (resourceId) {
            appendRepresentation(
                {
                    url: resourceFileUrl(resourceId),
                    storageKey: input.storageKey || resourceStorageKey(resourceId),
                    resourceId,
                    width: input.width,
                    height: input.height,
                    role: input.role,
                    label: input.label,
                },
                markDirty,
            );
            return;
        }
        const rawUrl = (input.url || "").trim();
        if (!rawUrl) return;
        if (rawUrl.startsWith("data:")) {
            try {
                const file = dataUrlToFile(rawUrl, (input.label || "entity-ref").replace(/[^\w\u4e00-\u9fa5-]+/g, "_"));
                await uploadImages([file], input, markDirty);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "上传参考图失败");
            }
            return;
        }
        appendRepresentation(
            {
                url: rawUrl,
                width: input.width,
                height: input.height,
                role: input.role,
                label: input.label,
            },
            markDirty,
        );
    };

    const handleUploadFiles = (files: File[]) => {
        if (uploadingImages || isLockedReadOnly || saving) return;
        const images = files.filter((file) => !file.type || file.type.startsWith("image/"));
        if (images.length !== files.length) message.warning("只能添加图片，已跳过其他文件");
        void uploadImages(images);
    };

    const handlePickLibraryImage = async (img: ImageAsset) => {
        if (remainingSlots <= 0) {
            message.warning(`最多只能添加 ${MAX_ENTITY_REPRESENTATIONS} 张参考图`);
            return;
        }
        await ensurePersistableImageRep({
            storageKey: img.data.storageKey,
            url: img.data.dataUrl,
            width: img.data.width,
            height: img.data.height,
            label: img.title,
        });
    };

    const handlePickCanvasImage = async (node: CanvasNodeData) => {
        if (remainingSlots <= 0) {
            message.warning(`最多只能添加 ${MAX_ENTITY_REPRESENTATIONS} 张参考图`);
            return;
        }
        await ensurePersistableImageRep({
            storageKey: node.metadata?.storageKey,
            url: node.metadata?.content || "",
            width: node.metadata?.naturalWidth,
            height: node.metadata?.naturalHeight,
            label: node.title,
        });
    };

    const handleSetPrimary = (repId: string) => {
        update(current => ({ representations: withEntityPrimary(current.representations, category, repId), selectedRepId: repId }));
    };

    const handleMoveRep = (id: string, targetId: string) => {
        setRepresentations(current => {
            const from = current.findIndex(item => item.id === id);
            const to = current.findIndex(item => item.id === targetId);
            if (from < 0 || to < 0 || from === to) return current;
            const next = [...current];
            next.splice(to, 0, ...next.splice(from, 1));
            return next;
        });
        setSelectedRepId(id);
    };

    const handleRemoveRep = (repId: string) => {
        setRepresentations(current => current.filter(item => item.id !== repId));
        if (selectedRepId === repId) setSelectedRepId(null);
    };

    const updateActiveLabel = (label: string) => {
        if (!activeRep) return;
        setRepresentations(current => current.map(item => item.id === activeRep.id ? { ...item, label } : item));
    };

    const updateDef = (key: string, value: string) => {
        update({ definition: { ...definition, [key]: value } });
    };

    const handleSave = async (opts?: { forceOverwrite?: boolean }) => {
        if (saving || uploadingImages || uploadingVoice) return;
        const trimmedTitle = title.trim();
        if (!trimmedTitle) {
            setMissingName(true);
            setActiveTab("basic");
            // Wait for the name field to be visible when validation switches tabs.
            requestAnimationFrame(() => nameRef.current?.focus());
            return;
        }
        setSaving(true);
        setSaveError(null);
        try {
            const liveAsset = effectiveMode === "edit" ? (loadedAssetRef.current ?? asset ?? null) : null;
            const targetId = effectiveMode === "edit" && liveAsset ? liveAsset.id : (draftEntityIdRef.current || createClientId());
            draftEntityIdRef.current = targetId;
            const { candidate, rawExistingDef, coreChanged, expectedVersion } = buildEntityCardSaveCandidate({
                mode: effectiveMode,
                liveAsset,
                targetId,
                category,
                title: trimmedTitle,
                folderId,
                projectName,
                tags,
                definition,
                baselineDraft: initialDraftDefRef.current,
                representations: draft.representations,
                voice,
                locked,
                projectExclusive,
                unlockedFromLocked: unlockedFromLockedRef.current,
                defaultCanvasId,
            });

            const savedAsset = await saveUnifiedEntityCardAsset(candidate, {
                expectedVersion,
                forceOverwrite: opts?.forceOverwrite === true,
                canvasId: defaultCanvasId,
                clearMissingDefinitionKeys: effectiveMode === "edit",
                baselineDefinition: rawExistingDef,
            });
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: assetLibraryQueryKey() }),
                queryClient.invalidateQueries({ queryKey: assetPickerQueryKey() }),
                queryClient.invalidateQueries({ queryKey: assetFolderQueryKey() }),
            ]);
            const label = ENTITY_CATEGORY_META[category].label;
            message.success(
                effectiveMode === "edit"
                    ? `${label}已更新${coreChanged && referencedShotCount > 0 ? `，请检查引用此卡的 ${referencedShotCount} 个镜头` : ""}`
                    : `${label}已创建`,
            );
            dirtyRef.current = false;
            if (currentDraftStorageKey) dirtyDraftKeysRef.current.delete(currentDraftStorageKey);
            clearEntityCardDraft(currentDraftStorageKey);
            onSaved?.(savedAsset);
            onClose();
        } catch (error) {
            const parsedError = parseEntityCardSaveError(error, ENTITY_CATEGORY_META[category].label);
            setSaveError(parsedError);
            message.error(parsedError.message);
        } finally {
            setSaving(false);
        }
    };

    const handleReloadLatest = async () => {
        const conflictLatest = saveError?.conflict?.latestAsset;
        if (conflictLatest) {
            if (currentDraftStorageKey) dirtyDraftKeysRef.current.delete(currentDraftStorageKey);
            clearEntityCardDraft(currentDraftStorageKey);
            projectEntityIntoStore(conflictLatest);
            hydrateFromAsset(conflictLatest);
            return;
        }
        const id = loadedAssetRef.current?.id || asset?.id;
        if (!id) return;
        try {
            const res = await getWorkspaceAsset(id);
            const parsed = normalizeWorkspaceAssetPayload(res.asset);
            if (parsed.kind === "entity") {
                if (currentDraftStorageKey) dirtyDraftKeysRef.current.delete(currentDraftStorageKey);
                clearEntityCardDraft(currentDraftStorageKey);
                projectEntityIntoStore(parsed);
                hydrateFromAsset(parsed);
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : "刷新最新版失败";
            setSaveError({ message: msg });
            message.error(msg);
        }
    };

    const meta = ENTITY_CATEGORY_META[category];
    const uploading = uploadingImages || uploadingVoice;
    const handleDismiss = () => {
        if (saving) return;
        onClose();
    };
    const handleCancelAndDiscard = () => {
        if (saving) return;
        dirtyRef.current = false;
        if (currentDraftStorageKey) dirtyDraftKeysRef.current.delete(currentDraftStorageKey);
        clearEntityCardDraft(currentDraftStorageKey);
        onClose();
    };
    const create = effectiveMode === "create";
    const lockedFields = saving;
    const character = category === "character";
    const handleDuplicateAsNewLook = () => {
        draftEntityIdRef.current = createClientId();
        loadedAssetRef.current = null;
        initialDraftDefRef.current = { ...definition };
        unlockedFromLockedRef.current = false;
        setDuplicatedAsCreate(true);
        setSaveError(null);
        setActiveTab("basic");
        const baseTitle = title.trim() || meta.shortLabel;
        const nextTitle = baseTitle.includes("新造型") ? baseTitle : `${baseTitle} · 新造型`;
        update({ title: nextTitle.slice(0, 80), locked: true });
        message.info(`已复制为新${meta.label}草稿，修改后点击「创建${meta.label}」保存`);
    };
    const showLockInFooter = false;
    const versionBar = (
        <EntityCardVersionLockBar
            mode={effectiveMode}
            character={character}
            locked={locked}
            projectExclusive={projectExclusive}
            disabled={saving || uploading}
            onToggleLocked={(nextLocked) => update({ locked: nextLocked })}
            onToggleProjectExclusive={value => update({ projectExclusive: value })}
        />
    );
    const filing = (
        <>
            <div className="entity-row">
                <label className="entity-field">
                    归属文件夹
                    <Select
                        value={folderId}
                        options={folderOptions}
                        loading={foldersQuery.isLoading}
                        disabled={saving || foldersQuery.isError}
                        aria-label="归属文件夹"
                        onChange={(val) => update({ folderId: val || "" })}
                    />
                </label>
                <label className="entity-field">
                    所属项目
                    <Input disabled={saving} placeholder="例如，霓虹雨夜第一季" value={projectName} onChange={(e) => update({ projectName: e.target.value })} />
                </label>
            </div>
            {foldersQuery.isError && (
                <div role="alert">文件夹加载失败 <Button variant="link" onClick={() => void foldersQuery.refetch()}>重试</Button></div>
            )}
            <label className="entity-field">
                标签
                <Select<string[]>
                    mode="tags"
                    aria-label="标签"
                    placeholder="输入标签，按回车添加"
                    open={false}
                    suffixIcon={null}
                    disabled={saving}
                    value={tags}
                    onChange={value => update({ tags: value })}
                />
            </label>
            {!showLockInFooter && versionBar}
        </>
    );

    return (
        <AppModal
            stageDocked
            open={open}
            variant="form"
            className="entity-editor"
            title={create ? (
                <SegmentedControl<EntityCategory>
                    aria-label="主体卡类型"
                    value={category}
                    disabled={saving || uploading}
                    onChange={handleCategoryChange}
                    options={ENTITY_CATEGORIES.map((item) => ({
                        value: item,
                        label: ENTITY_CATEGORY_META[item].label,
                        icon: <EntityCategoryGlyph category={item} />,
                    }))}
                />
            ) : `编辑${meta.label}`}
            error={saveError ? (
                <>
                    <span className="min-w-0 flex-1">{saveError.message}</span>
                    {saveError.conflict && (
                        <div className="flex shrink-0 items-center gap-1.5">
                            <Button size="sm" disabled={saving} onClick={() => void handleReloadLatest()}>
                                放弃修改并刷新
                            </Button>
                            <Button size="sm" danger disabled={saving} onClick={() => void handleSave({ forceOverwrite: true })}>
                                用当前修改覆盖
                            </Button>
                        </div>
                    )}
                </>
            ) : undefined}
            footer={
                <>
                    {!create && (
                        <Button variant="text" icon={<Copy size={14} />} disabled={saving || uploading} onClick={handleDuplicateAsNewLook}>
                            复制为新造型
                        </Button>
                    )}
                    {!create && referencedShotCount > 0 && (
                        <span className="entity-version">{referencedShotCount} 个镜头已引用，修改后请检查关联镜头</span>
                    )}
                    <Button variant="text" disabled={saving} onClick={handleCancelAndDiscard}>取消</Button>
                    <Button variant="primary" disabled={uploading} loading={saving} onClick={() => void handleSave()}>
                        {uploading ? "上传中…" : create ? `创建${meta.label}` : "保存修改"}
                    </Button>
                </>
            }
            closable={!saving}
            mask={{ closable: !saving }}
            keyboard={!saving}
            width="min(804px, calc(100vw - 32px))"
            onCancel={handleDismiss}
        >
            <input
                ref={imageUploadInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(event) => {
                    const files = Array.from(event.currentTarget.files || []);
                    event.currentTarget.value = "";
                    handleUploadFiles(files);
                }}
            />
            <div data-agent-quote-source={`${meta.label}「${title.trim() || "未命名主体卡"}」`}
                data-agent-quote-kind="entity" data-agent-quote-entity-id={duplicatedAsCreate ? draftEntityIdRef.current : (asset?.id || "")}
                className="entity-layout" data-locked={locked} key={assetIdKey + category} onPaste={event => {
                if (lockedFields || uploadingImages) return;
                const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
                if (!files.length) return;
                event.preventDefault();
                event.stopPropagation();
                handleUploadFiles(files);
            }}>
                <EntityCardRepresentationsSection
                    category={category}
                    readOnly={isLockedReadOnly || saving}
                    onDropFiles={handleUploadFiles}
                    title={title}
                    representations={representations}
                    activeRep={activeRep}
                    uploadingImages={uploadingImages}
                    remainingSlots={remainingSlots}
                    imageUploadInputRef={imageUploadInputRef}
                    libraryImageAssets={libraryImageAssets}
                    canvasImageNodes={canvasImageNodes}
                    onSelectRep={setSelectedRepId}
                    onChangeLabel={updateActiveLabel}
                    onSetPrimary={handleSetPrimary}
                    onMoveRep={handleMoveRep}
                    onRemoveRep={handleRemoveRep}
                    onPickLibraryImage={handlePickLibraryImage}
                    onPickCanvasImage={handlePickCanvasImage}
                />

                <div className="entity-form thin-scrollbar" ref={formRef}>
                    <EntityCardFields
                        category={category}
                        definition={definition}
                        onChange={updateDef}
                        readOnly={lockedFields}
                        activeTab={activeTab}
                        onTabChange={switchTab}
                        initial={mode === "edit" || initialCategory === category ? initialDraftDefRef.current : {}}
                        filing={filing}
                        character={character ? {
                            voice,
                            voiceBusy: uploadingVoice,
                            onVoiceChange: setVoice,
                            audio: (
                                <EntityCardVoiceSection
                                    open={open}
                                    visible={activeTab === "settings"}
                                    uploadingSample={uploadingVoice}
                                    value={voice}
                                    libraryAudioAssets={libraryAudioAssets}
                                    canvasAudioNodes={canvasAudioNodes}
                                    readOnly={lockedFields}
                                    onUploadingChange={setUploadingVoice}
                                    onChange={setVoice}
                                />
                            ),
                        } : undefined}
                        nameField={
                            <label className="entity-field">
                                <span className="flex items-center">
                                    {meta.shortLabel}名称
                                    {missingName ? <span className="ml-auto" role="alert">请填写{meta.shortLabel}名称</span> : <span className="entity-required">必填</span>}
                                </span>
                                <Input
                                    ref={nameRef}
                                    autoFocus
                                    required
                                    disabled={lockedFields}
                                    placeholder={meta.placeholderTitle}
                                    value={title}
                                    maxLength={80}
                                    status={missingName ? "error" : undefined}
                                    aria-invalid={missingName}
                                    onChange={(event) => {
                                        update({ title: event.target.value });
                                        if (event.target.value.trim()) setMissingName(false);
                                    }}
                                />
                            </label>
                        }
                    />
                </div>
            </div>
        </AppModal>
    );
}
