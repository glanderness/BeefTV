import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Segmented, Select, type InputRef } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";

import { assetFolderQueryKey, assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { EntityCardFields, useEntityTabs } from "@/components/assets/entity-card-fields";
import { EntityCardRepresentationsSection, EntityCategoryGlyph } from "@/components/assets/entity-card-representations-section";
import { EntityCardVersionLockBar } from "@/components/assets/entity-card-version-lock-bar";
import { EntityCardVoiceSection } from "@/components/assets/entity-card-voice-section";
import { useEntityCardDrafts } from "@/components/assets/use-entity-card-drafts";
import { AppModal } from "@/components/ui/product/app-modal";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { createClientId } from "@/lib/client-id";
import {
    ENTITY_CATEGORIES,
    ENTITY_CATEGORY_META,
    MAX_ENTITY_REPRESENTATIONS,
    applyEntityDefinitionDraftField,
    buildEntityDefinitionDraft,
    countCanvasShotsReferencingEntity,
    entityCardCover,
    entityCardIsLocked,
    entityCardIsProjectExclusive,
    entityCardRepresentations,
    entityCardVersion,
    preferredEntityRepresentation,
    withEntityPrimary,
    hasEntityCardCoreContentChanged,
    normalizeEntityCategory,
    type EntityCardInitialDraft,
} from "@/lib/entity-card";
import { resourceFileUrl, resourceIdFromStorageKey, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { formatIndentedFolderOptions, listWorkspaceAssetFolders } from "@/services/workspace-asset-folders";
import { saveUnifiedEntityCardAsset } from "@/services/workspace-asset-repository";
import { useAssetStore } from "@/stores/use-asset-store";
import type { AudioAsset, EntityAsset, EntityCategory, EntityRepresentation, EntityVoiceBinding, ImageAsset } from "@/stores/asset-types";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

import "./entity-card-modal.css";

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
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const storeAssets = useAssetStore((state) => state.assets);
    const personalLibraryAssets = usePersonalAssetLibrary(open);

    const imageUploadInputRef = useRef<HTMLInputElement>(null);
    const draftEntityIdRef = useRef<string>("");
    const sessionRef = useRef<{ key: string; active: boolean } | null>(null);
    const initialDraftDefRef = useRef<DefinitionDraft>({});
    const unlockedFromLockedRef = useRef<boolean>(false);
    const assetRef = useRef(asset);
    const initialDraftRef = useRef(initialDraft);
    initialDraftRef.current = initialDraft;
    assetRef.current = asset;

    const { category, draft, resetDrafts, selectCategory, update } = useEntityCardDrafts(initialCategory, initialFolderId, defaultProjectName);
    const { title, tags, folderId, projectName, definition, selectedRepId, voice, locked, projectExclusive } = draft;
    // Merely viewing a legacy card must not change its stored roles or version.
    const representations = useMemo(() => withEntityPrimary(draft.representations, category), [draft.representations, category]);
    const setRepresentations = (change: (items: EntityRepresentation[]) => EntityRepresentation[]) =>
        update(current => {
            const items = withEntityPrimary(current.representations, category);
            return { representations: withEntityPrimary(change(items), category) };
        });
    const setSelectedRepId = (id: string | null) => update({ selectedRepId: id });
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
        const targetAsset = assetRef.current;
        if (mode === "edit" && targetAsset) {
            draftEntityIdRef.current = targetAsset.id;
            const nextCategory = normalizeEntityCategory(targetAsset.category);
            const nextReps = entityCardRepresentations(targetAsset);
            const initialDef = buildEntityDefinitionDraft(targetAsset.data?.definition);
            initialDraftDefRef.current = initialDef;
            unlockedFromLockedRef.current = false;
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
            return;
        }
        const draft = initialDraftRef.current;
        draftEntityIdRef.current = createClientId();
        const initialCreateDef = { ...buildEntityDefinitionDraft(null), ...(draft?.definition || {}) };
        initialDraftDefRef.current = initialCreateDef;
        unlockedFromLockedRef.current = false;
        resetDrafts(initialCategory, { title: draft?.title || "", definition: initialCreateDef });
        if (draft?.representation) {
            void ensurePersistableImageRep(draft.representation);
        }
    }, [open, mode, assetIdKey, initialCategory, initialFolderId, defaultProjectName, initialDraft?.representation?.storageKey, initialDraft?.representation?.url, initialDraft?.title]);

    const activeRep = useMemo(
        () => representations.find((item) => item.id === selectedRepId) || preferredEntityRepresentation(representations) || null,
        [representations, selectedRepId],
    );
    const remainingSlots = Math.max(0, MAX_ENTITY_REPRESENTATIONS - representations.length);
    const contentLocked = mode === "edit" && locked;
    const referencedShotCount = useMemo(
        () => (mode === "edit" && asset ? countCanvasShotsReferencingEntity(asset.id, canvasNodes) : 0),
        [asset, canvasNodes, mode],
    );

    const handleCategoryChange = (nextCategory: EntityCategory) => {
        setActiveTab("basic");
        selectCategory(nextCategory);
        setMissingName(false);
    };

    const appendRepresentation = (rep: Omit<EntityRepresentation, "id" | "role"> & { role?: string }) => {
        // Generate the ID once, outside React's replayable state updater.
        const id = `rep-${createClientId().slice(0, 8)}`;
        setRepresentations((current) => {
            if (current.length >= MAX_ENTITY_REPRESENTATIONS) return current;
            const role = rep.role || (current.length === 0 ? "primary" : category === "character" ? "front" : "angle");
            return [...current, { ...rep, id, role }];
        });
        setSelectedRepId(id);
    };

    const uploadImages = async (files: File[], source?: Partial<EntityRepresentation>) => {
        if (!files.length) return;
        const session = sessionRef.current;
        const stillOpen = () => session?.active && session === sessionRef.current;
        const allowed = files.slice(0, source ? 1 : remainingSlots);
        setUploadingImages(true);
        try {
            for (const file of allowed) {
                const resource = await uploadResourceFile(file, "image");
                if (!stillOpen()) return;
                appendRepresentation({
                    url: resourceFileUrl(resource.id),
                    storageKey: resourceStorageKey(resource.id),
                    resourceId: resource.id,
                    width: resource.width || source?.width,
                    height: resource.height || source?.height,
                    role: source?.role,
                    label: source?.label,
                });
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

    const ensurePersistableImageRep = async (input: {
        storageKey?: string;
        url?: string;
        width?: number;
        height?: number;
        role?: string;
        label?: string;
    }) => {
        const resourceId = resourceIdFromStorageKey(input.storageKey);
        if (resourceId) {
            appendRepresentation({
                url: resourceFileUrl(resourceId),
                storageKey: input.storageKey || resourceStorageKey(resourceId),
                resourceId,
                width: input.width,
                height: input.height,
                role: input.role,
                label: input.label,
            });
            return;
        }
        const rawUrl = (input.url || "").trim();
        if (!rawUrl) return;
        if (rawUrl.startsWith("data:")) {
            try {
                const file = dataUrlToFile(rawUrl, (input.label || "entity-ref").replace(/[^\w\u4e00-\u9fa5-]+/g, "_"));
                await uploadImages([file], input);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "上传参考图失败");
            }
            return;
        }
        appendRepresentation({
            url: rawUrl,
            width: input.width,
            height: input.height,
            role: input.role,
            label: input.label,
        });
    };

    const handleUploadFiles = (files: File[]) => {
        if (uploadingImages || contentLocked || saving) return;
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

    const handleSave = async () => {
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
        try {
            const aliases = (definition.aliasesText || "")
                .split(/[、,，]+/)
                .map((item) => item.trim())
                .filter(Boolean);
            const rawExistingDef = mode === "edit" && asset?.data?.definition ? asset.data.definition : undefined;
            const nextDefinition: Record<string, unknown> = {
                ...(rawExistingDef || {}),
            };
            const setDefField = (key: string, value: string) =>
                applyEntityDefinitionDraftField(nextDefinition, {
                    mode,
                    rawExistingDef,
                    baselineDraft: initialDraftDefRef.current,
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
                for (const key of ["role", "appearance", "physique", "clothing", "personality", "props"]) {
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

            const cleanedVoice: EntityVoiceBinding | undefined = category === "character"
                && Object.values(voice).some((v) => typeof v === "string" && v.trim().length > 0)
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

            const normalizedReps = draft.representations.slice(0, MAX_ENTITY_REPRESENTATIONS);
            const cover = entityCardCover({ coverUrl: "", data: { definition: nextDefinition, representations: normalizedReps } });
            const trimmedProjectName = projectName.trim();
            const nextMetadata: Record<string, unknown> = {
                ...(mode === "edit" && asset?.metadata ? asset.metadata : {}),
                savedToLibrary: true,
                ...(trimmedProjectName ? { projectName: trimmedProjectName } : {}),
                ...(defaultCanvasId && !asset?.metadata?.canvasId ? { canvasId: defaultCanvasId } : {}),
            };
            if (!trimmedProjectName) delete nextMetadata.projectName;

            const now = new Date().toISOString();
            const targetId = mode === "edit" && asset ? asset.id : (draftEntityIdRef.current || createClientId());
            draftEntityIdRef.current = targetId;
            const coreChanged = mode === "edit" && asset
                ? hasEntityCardCoreContentChanged(asset, { category, title: trimmedTitle, definition: nextDefinition, representations: normalizedReps, voice: cleanedVoice })
                : false;
            const nextVersion = mode === "edit" && asset ? (coreChanged ? entityCardVersion(asset) + 1 : entityCardVersion(asset)) : 1;
            const versionFields = {
                version: nextVersion,
                ...(locked ? { locked: true, lockedAt: asset?.data?.lockedAt || now } : {}),
                ...(projectExclusive ? { projectExclusive: true } : {}),
                ...(asset?.data?.lastChangeNote ? { lastChangeNote: asset.data.lastChangeNote } : {}),
            };
            const candidate: EntityAsset = mode === "edit" && asset
                ? {
                      ...asset,
                      id: targetId,
                      title: trimmedTitle,
                      category,
                      folderId: folderId || undefined,
                      coverUrl: cover?.url || "",
                      tags,
                      status: asset.status || "confirmed",
                      metadata: nextMetadata,
                      data: { ...versionFields, definition: nextDefinition, representations: normalizedReps, ...(cleanedVoice ? { voice: cleanedVoice } : {}) },
                      updatedAt: now,
                  }
                : {
                      id: targetId,
                      kind: "entity",
                      category,
                      status: "confirmed",
                      title: trimmedTitle,
                      folderId: folderId || undefined,
                      coverUrl: cover?.url || "",
                      tags,
                      source: "主体卡",
                      metadata: nextMetadata,
                      data: { ...versionFields, definition: nextDefinition, representations: normalizedReps, ...(cleanedVoice ? { voice: cleanedVoice } : {}) },
                      createdAt: now,
                      updatedAt: now,
                  };

            const needsUnlockBeforeRelock =
                mode === "edit"
                && Boolean(asset)
                && entityCardIsLocked(asset)
                && locked
                && unlockedFromLockedRef.current
                && (coreChanged || projectExclusive !== entityCardIsProjectExclusive(asset));

            let savedAsset: EntityAsset;
            if (needsUnlockBeforeRelock) {
                const unlockedDraft: EntityAsset = {
                    ...candidate,
                    data: {
                        ...candidate.data,
                        locked: false,
                        lockedAt: undefined,
                    },
                };
                const unlockedSaved = await saveUnifiedEntityCardAsset(unlockedDraft);
                try {
                    savedAsset = await saveUnifiedEntityCardAsset({
                        ...unlockedSaved,
                        data: {
                            ...unlockedSaved.data,
                            locked: true,
                            lockedAt: now,
                        },
                        updatedAt: new Date().toISOString(),
                    });
                } catch (relockError) {
                    await Promise.all([
                        queryClient.invalidateQueries({ queryKey: assetLibraryQueryKey() }),
                        queryClient.invalidateQueries({ queryKey: assetPickerQueryKey() }),
                        queryClient.invalidateQueries({ queryKey: assetFolderQueryKey() }),
                    ]);
                    onSaved?.(unlockedSaved);
                    const detail = relockError instanceof Error ? relockError.message : "重新锁定失败";
                    message.error(`修改已保存，但自动重新锁定失败（${detail}），请手动点击「锁定定稿」`);
                    onClose();
                    return;
                }
            } else {
                savedAsset = await saveUnifiedEntityCardAsset(candidate);
            }
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: assetLibraryQueryKey() }),
                queryClient.invalidateQueries({ queryKey: assetPickerQueryKey() }),
                queryClient.invalidateQueries({ queryKey: assetFolderQueryKey() }),
            ]);
            const label = ENTITY_CATEGORY_META[category].label;
            message.success(
                mode === "edit"
                    ? `${label}已更新${coreChanged && referencedShotCount > 0 ? `，请检查引用此卡的 ${referencedShotCount} 个镜头` : ""}`
                    : `${label}已创建`,
            );
            onSaved?.(savedAsset);
            onClose();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存主体卡失败");
        } finally {
            setSaving(false);
        }
    };

    const meta = ENTITY_CATEGORY_META[category];
    const uploading = uploadingImages || uploadingVoice;
    const create = mode === "create";
    const lockedFields = contentLocked || saving;
    const character = category === "character";
    const showLockInFooter = locked && activeTab !== "assets";
    const versionBar = (
        <EntityCardVersionLockBar
            mode={mode}
            character={character}
            locked={locked}
            projectExclusive={projectExclusive}
            compact={showLockInFooter}
            disabled={saving || uploading}
            onToggleLocked={(nextLocked) => {
                if (!nextLocked && !create && asset && entityCardIsLocked(asset)) {
                    unlockedFromLockedRef.current = true;
                }
                update({ locked: nextLocked });
            }}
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
                <div role="alert">文件夹加载失败 <Button type="link" onClick={() => void foldersQuery.refetch()}>重试</Button></div>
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
                <Segmented<EntityCategory>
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
            footer={
                <>
                    {showLockInFooter && versionBar}
                    {!locked && referencedShotCount > 0 && (
                        <span className="entity-version">{referencedShotCount} 个镜头已引用，修改后请检查关联镜头</span>
                    )}
                    <Button type="text" disabled={saving} onClick={onClose}>取消</Button>
                    <Button type="primary" disabled={uploading} loading={saving} onClick={() => void handleSave()}>
                        {uploading ? "上传中…" : create ? `创建${meta.label}` : "保存修改"}
                    </Button>
                </>
            }
            closable={!saving}
            mask={{ closable: !saving }}
            keyboard={!saving}
            width="min(804px, calc(100vw - 32px))"
            onCancel={() => { if (!saving) onClose(); }}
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
                data-agent-quote-kind="entity" data-agent-quote-entity-id={asset?.id || ""}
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
                    readOnly={contentLocked || saving}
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
                                    visible={activeTab === "basic"}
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
