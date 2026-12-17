import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Select, Switch, Tooltip } from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { assetFolderQueryKey, assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { EntityCardRepresentationsSection, EntityCategoryGlyph } from "@/components/assets/entity-card-representations-section";
import { EntityCardVersionLockBar, EntityCardVersionNotice } from "@/components/assets/entity-card-version-lock-bar";
import { EntityCardVoiceSection } from "@/components/assets/entity-card-voice-section";
import { AppModal } from "@/components/ui/product/app-modal";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { createClientId } from "@/lib/client-id";
import {
    ENTITY_CATEGORIES,
    ENTITY_CATEGORY_META,
    ENTITY_DEFINITION_FIELD_ALIASES,
    ENTITY_REPRESENTATION_ROLES,
    MAX_ENTITY_REPRESENTATIONS,
    buildEntityDefinitionDraft,
    buildEntityVisualAnchorDraft,
    compileEntityVoiceStyle,
    countCanvasShotsReferencingEntity,
    entityCardCover,
    entityCardIsLocked,
    entityCardIsProjectExclusive,
    entityCardRepresentations,
    entityCardVersion,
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

const VISUAL_ANCHOR_COPY: Record<EntityCategory, { label: string; hint: string; placeholder: string }> = {
    character: {
        label: "外貌细节与画风",
        hint: "只写跨集固定的长相特征与画风，换装和随身道具交给参考图或镜头提示词",
        placeholder: "例如：26岁东亚女性，齐耳黑短发，左眼角一颗细小泪痣，冷色调写实电影质感",
    },
    environment: {
        label: "场景空间与光影画风",
        hint: "锁定空间结构、固定陈设、光影基调与整体画风",
        placeholder: "例如：街角 24 小时便利店，窄长过道与冷白荧光灯，雨滴打在玻璃橱窗，青橙电影质感",
    },
    prop: {
        label: "道具外观、材质与画风",
        hint: "锁定造型结构、材质磨损、尺寸比例与画风质感",
        placeholder: "例如：掌心大小做旧黄铜怀表，表盖有细微划痕，掀盖露出破裂罗马数字表盘",
    },
};

function deleteDefinitionKeys(target: Record<string, unknown>, keys: readonly string[]) {
    for (const key of keys) {
        delete target[key];
        for (const alias of ENTITY_DEFINITION_FIELD_ALIASES[key] || []) {
            delete target[alias];
        }
    }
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
    const orgSectionRef = useRef<HTMLElement>(null);
    const draftEntityIdRef = useRef<string>("");
    const initializedSessionKeyRef = useRef<string>("");
    const initialVisualAnchorRef = useRef<string>("");
    const initialSpeakingStyleRef = useRef<string>("");
    const initialAliasesTextRef = useRef<string>("");
    const unlockedFromLockedRef = useRef<boolean>(false);
    const assetRef = useRef(asset);
    const initialDraftRef = useRef(initialDraft);
    initialDraftRef.current = initialDraft;
    assetRef.current = asset;

    const [category, setCategory] = useState<EntityCategory>(initialCategory);
    const [title, setTitle] = useState("");
    const [tagsInput, setTagsInput] = useState("");
    const [folderId, setFolderId] = useState("");
    const [projectName, setProjectName] = useState("");
    const [visualAnchor, setVisualAnchor] = useState("");
    const [aliasesText, setAliasesText] = useState("");
    const [speakingStyle, setSpeakingStyle] = useState("");
    const [orgOpen, setOrgOpen] = useState(false);
    const [representations, setRepresentations] = useState<EntityRepresentation[]>([]);
    const [selectedRepId, setSelectedRepId] = useState<string | null>(null);
    const [voice, setVoice] = useState<EntityVoiceBinding>({});
    const [locked, setLocked] = useState(false);
    const [projectExclusive, setProjectExclusive] = useState(false);
    const [uploadingImages, setUploadingImages] = useState(false);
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

    const assetIdKey = mode === "edit" ? asset?.id || "" : "new";
    useEffect(() => {
        if (!open) {
            initializedSessionKeyRef.current = "";
            return;
        }
        const draftKey = initialDraft?.representation?.storageKey || initialDraft?.representation?.url || initialDraft?.title || "";
        const sessionKey = `${mode}:${assetIdKey}:${initialCategory}:${initialFolderId}:${defaultProjectName}:${draftKey}`;
        if (initializedSessionKeyRef.current === sessionKey) return;
        initializedSessionKeyRef.current = sessionKey;

        const targetAsset = assetRef.current;
        setOrgOpen(false);
        if (mode === "edit" && targetAsset) {
            draftEntityIdRef.current = targetAsset.id;
            const nextCategory = normalizeEntityCategory(targetAsset.category);
            const nextReps = entityCardRepresentations(targetAsset);
            setCategory(nextCategory);
            setTitle(targetAsset.title || "");
            setTagsInput((targetAsset.tags || []).join("、"));
            setFolderId(targetAsset.folderId || "");
            setProjectName(typeof targetAsset.metadata?.projectName === "string" ? targetAsset.metadata.projectName : "");
            const initialDef = buildEntityDefinitionDraft(targetAsset.data?.definition);
            const initialVisual = buildEntityVisualAnchorDraft(nextCategory, targetAsset.data?.definition);
            const initialStyle = compileEntityVoiceStyle(targetAsset.data?.voice, targetAsset.data?.definition);
            initialVisualAnchorRef.current = initialVisual;
            initialSpeakingStyleRef.current = initialStyle;
            initialAliasesTextRef.current = initialDef.aliasesText || "";
            unlockedFromLockedRef.current = false;
            setVisualAnchor(initialVisual);
            setAliasesText(initialDef.aliasesText || "");
            setSpeakingStyle(initialStyle);
            setRepresentations(nextReps);
            setSelectedRepId(nextReps[0]?.id || null);
            setVoice({ ...(targetAsset.data?.voice || {}) });
            setLocked(entityCardIsLocked(targetAsset));
            setProjectExclusive(entityCardIsProjectExclusive(targetAsset));
            return;
        }
        const draft = initialDraftRef.current;
        draftEntityIdRef.current = createClientId();
        setCategory(initialCategory);
        setTitle(draft?.title || "");
        setTagsInput("");
        setFolderId(initialFolderId && !initialFolderId.startsWith("builtin:") && initialFolderId !== "all" && initialFolderId !== "uncategorized" ? initialFolderId : "");
        setProjectName(defaultProjectName);
        const initialVisual = buildEntityVisualAnchorDraft(initialCategory, draft?.definition);
        initialVisualAnchorRef.current = initialVisual;
        initialSpeakingStyleRef.current = "";
        initialAliasesTextRef.current = "";
        unlockedFromLockedRef.current = false;
        setVisualAnchor(initialVisual);
        setAliasesText("");
        setSpeakingStyle("");
        setRepresentations([]);
        setSelectedRepId(null);
        setVoice({});
        setLocked(false);
        setProjectExclusive(false);
        if (draft?.representation) {
            void ensurePersistableImageRep(draft.representation);
        }
    }, [open, mode, assetIdKey, initialCategory, initialFolderId, defaultProjectName, initialDraft?.representation?.storageKey, initialDraft?.representation?.url, initialDraft?.title]);

    const activeRep = useMemo(
        () => representations.find((item) => item.id === selectedRepId) || representations[0] || null,
        [representations, selectedRepId],
    );
    const remainingSlots = Math.max(0, MAX_ENTITY_REPRESENTATIONS - representations.length);
    const currentVersion = mode === "edit" ? entityCardVersion(asset) : 1;
    const contentLocked = mode === "edit" && locked;
    const referencedShotCount = useMemo(
        () => (mode === "edit" && asset ? countCanvasShotsReferencingEntity(asset.id, canvasNodes) : 0),
        [asset, canvasNodes, mode],
    );

    const handleCategoryChange = (nextCategory: EntityCategory) => {
        setCategory(nextCategory);
        const validRoles = new Set(ENTITY_REPRESENTATION_ROLES[nextCategory].map((item) => item.value));
        const fallbackRole = ENTITY_REPRESENTATION_ROLES[nextCategory][1]?.value || "primary";
        setRepresentations((current) =>
            current.map((item) => (validRoles.has(item.role) ? item : { ...item, role: item.role === "primary" ? "primary" : fallbackRole })),
        );
    };

    const appendRepresentation = (rep: Omit<EntityRepresentation, "id" | "role"> & { role?: string }) => {
        setRepresentations((current) => {
            if (current.length >= MAX_ENTITY_REPRESENTATIONS) return current;
            const role = rep.role || (current.length === 0 ? "primary" : category === "character" ? "front" : "angle");
            const created: EntityRepresentation = { ...rep, id: `rep-${createClientId().slice(0, 8)}`, role };
            setSelectedRepId(created.id);
            return [...current, created];
        });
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
            setUploadingImages(true);
            try {
                const file = dataUrlToFile(rawUrl, (input.label || "entity-ref").replace(/[^\w\u4e00-\u9fa5-]+/g, "_"));
                const uploaded = await uploadResourceFile(file, "image");
                appendRepresentation({
                    url: resourceFileUrl(uploaded.id),
                    storageKey: resourceStorageKey(uploaded.id),
                    resourceId: uploaded.id,
                    width: uploaded.width || input.width,
                    height: uploaded.height || input.height,
                    role: input.role,
                    label: input.label,
                });
            } catch (error) {
                message.error(error instanceof Error ? error.message : "上传参考图失败");
            } finally {
                setUploadingImages(false);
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

    const handleUploadFiles = async (files: File[]) => {
        if (!files.length) return;
        const allowed = files.slice(0, remainingSlots);
        if (!allowed.length) {
            message.warning(`最多只能添加 ${MAX_ENTITY_REPRESENTATIONS} 张参考图`);
            return;
        }
        setUploadingImages(true);
        try {
            let added = 0;
            for (const file of allowed) {
                const resource = await uploadResourceFile(file, "image");
                appendRepresentation({
                    url: resourceFileUrl(resource.id),
                    storageKey: resourceStorageKey(resource.id),
                    resourceId: resource.id,
                    width: resource.width,
                    height: resource.height,
                });
                added += 1;
            }
            if (added) message.success(`已添加 ${added} 张参考图`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "上传参考图失败");
        } finally {
            setUploadingImages(false);
        }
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
        setRepresentations((current) => {
            const target = current.find((item) => item.id === repId);
            if (!target) return current;
            const others = current.filter((item) => item.id !== repId).map((item) =>
                item.role === "primary" ? { ...item, role: category === "character" ? "front" : "angle" } : item,
            );
            return [{ ...target, role: "primary" }, ...others];
        });
        setSelectedRepId(repId);
    };

    const handleRemoveRep = (repId: string) => {
        setRepresentations((current) => {
            const next = current.filter((item) => item.id !== repId);
            if (selectedRepId === repId) setSelectedRepId(next[0]?.id || null);
            return next;
        });
    };

    const updateActiveRep = (patch: Partial<EntityRepresentation>) => {
        if (!activeRep) return;
        setRepresentations((current) => current.map((item) => (item.id === activeRep.id ? { ...item, ...patch } : item)));
    };

    const handleSave = async () => {
        const trimmedTitle = title.trim();
        if (!trimmedTitle) {
            message.warning(`请先填写${ENTITY_CATEGORY_META[category].label}名称`);
            return;
        }
        setSaving(true);
        try {
            const tags = tagsInput
                .split(/[、,，\s]+/)
                .map((item) => item.trim())
                .filter(Boolean);
            const aliases = aliasesText
                .split(/[、,，]+/)
                .map((item) => item.trim())
                .filter(Boolean);
            const rawExistingDef = mode === "edit" && asset?.data?.definition ? asset.data.definition : undefined;
            const nextDefinition: Record<string, unknown> = {
                ...(rawExistingDef || {}),
            };
            const trimmedVisual = visualAnchor.trim();
            const visualChanged = mode === "create" || trimmedVisual !== initialVisualAnchorRef.current.trim();
            if (visualChanged) {
                if (category === "character") {
                    deleteDefinitionKeys(nextDefinition, ["appearance", "consistencyPrompt"]);
                    if (trimmedVisual) nextDefinition.appearance = trimmedVisual;
                } else if (category === "environment") {
                    deleteDefinitionKeys(nextDefinition, ["description", "lighting", "atmosphere", "architecture", "consistencyPrompt"]);
                    if (trimmedVisual) nextDefinition.description = trimmedVisual;
                } else {
                    deleteDefinitionKeys(nextDefinition, ["description", "material", "sizeScale", "usage", "consistencyPrompt"]);
                    if (trimmedVisual) nextDefinition.description = trimmedVisual;
                }
            }

            if (category === "character") {
                const trimmedAliases = aliasesText.trim();
                const aliasesChanged = mode === "create" || trimmedAliases !== initialAliasesTextRef.current.trim();
                if (aliasesChanged) {
                    if (aliases.length) nextDefinition.aliases = aliases;
                    else delete nextDefinition.aliases;
                }
            }

            const trimmedStyle = speakingStyle.trim();
            const styleChanged = mode === "create" || trimmedStyle !== initialSpeakingStyleRef.current.trim();
            if (category === "character" && styleChanged) {
                delete nextDefinition.voiceLanguage;
                delete nextDefinition.voiceAge;
                delete nextDefinition.voiceTimbre;
            }
            const nextVoiceCandidate: EntityVoiceBinding | undefined = category === "character"
                ? {
                      ...(voice.profileId ? { profileId: voice.profileId } : {}),
                      ...(voice.voiceKey ? { voiceKey: voice.voiceKey } : {}),
                      ...(voice.voiceName ? { voiceName: voice.voiceName } : {}),
                      ...(voice.provider ? { provider: voice.provider } : {}),
                      ...(voice.sampleResourceId ? { sampleResourceId: voice.sampleResourceId } : {}),
                      ...(voice.sampleStorageKey ? { sampleStorageKey: voice.sampleStorageKey } : {}),
                      ...(voice.sampleUrl ? { sampleUrl: voice.sampleUrl } : {}),
                      ...(voice.sampleResourceId || voice.sampleStorageKey || voice.sampleUrl
                          ? {
                                ...(voice.sampleMimeType ? { sampleMimeType: voice.sampleMimeType } : {}),
                                ...(typeof voice.sampleDurationMs === "number" ? { sampleDurationMs: voice.sampleDurationMs } : {}),
                            }
                          : {}),
                      ...(!styleChanged && voice.language?.trim() ? { language: voice.language.trim() } : {}),
                      ...(!styleChanged && voice.voiceAge?.trim() ? { voiceAge: voice.voiceAge.trim() } : {}),
                      ...(!styleChanged && voice.timbre?.trim() ? { timbre: voice.timbre.trim() } : {}),
                      ...(styleChanged
                          ? trimmedStyle
                              ? { instructions: trimmedStyle }
                              : {}
                          : voice.instructions?.trim()
                            ? { instructions: voice.instructions.trim() }
                            : {}),
                  }
                : undefined;
            const cleanedVoice: EntityVoiceBinding | undefined =
                nextVoiceCandidate && Object.values(nextVoiceCandidate).some((v) => typeof v === "string" && v.trim().length > 0)
                    ? nextVoiceCandidate
                    : undefined;

            const normalizedReps = representations.slice(0, MAX_ENTITY_REPRESENTATIONS);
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
                    message.error(`修改已保存为 v${entityCardVersion(unlockedSaved)}，但自动重新锁定失败（${detail}），请手动点击「锁定定稿」`);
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
                    ? coreChanged
                        ? `${label}已升版至 v${nextVersion}${referencedShotCount > 0 ? `（画布中 ${referencedShotCount} 个旧镜头将显示升版提醒）` : ""}`
                        : `${label}已更新`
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
    const anchorCopy = VISUAL_ANCHOR_COPY[category];
    const orgSummaryParts = useMemo(() => {
        const parts: string[] = [];
        const folderLabel = folderId ? folderOptions.find((item) => item.value === folderId)?.label?.replace(/^└\s*/, "") : "";
        if (folderLabel) parts.push(folderLabel);
        if (projectName.trim()) parts.push(projectName.trim());
        const tagCount = tagsInput.split(/[、,，\s]+/).map((item) => item.trim()).filter(Boolean).length;
        if (tagCount > 0) parts.push(`${tagCount} 个标签`);
        if (projectExclusive) parts.push("本项目专属");
        return parts;
    }, [folderId, folderOptions, projectExclusive, projectName, tagsInput]);

    return (
        <AppModal
            open={open}
            title={null}
            footer={null}
            destroyOnHidden
            closable={!saving}
            mask={{ closable: !saving }}
            keyboard={!saving}
            width="min(1120px, calc(100vw - 32px))"
            onCancel={() => { if (!saving) onClose(); }}
            flush
            stageDocked
        >
            <input
                ref={imageUploadInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(event) => {
                    const files = Array.from(event.currentTarget.files || []);
                    event.currentTarget.value = "";
                    void handleUploadFiles(files);
                }}
            />
            <div
                data-agent-quote-source={`${meta.label}「${title.trim() || "未命名主体卡"}」`}
                data-agent-quote-kind="entity"
                data-agent-quote-entity-id={asset?.id || ""}
                className="flex h-[min(760px,calc(100dvh-48px))] min-h-0 flex-col overflow-hidden bg-background text-foreground"
            >
                <div className="grid min-h-0 flex-1 grid-rows-[minmax(260px,42%)_minmax(0,1fr)] md:grid-cols-[minmax(0,1.15fr)_minmax(380px,1fr)] md:grid-rows-1">
                    <EntityCardRepresentationsSection
                        category={category}
                        readOnly={contentLocked}
                        title={title}
                        representations={representations}
                        activeRep={activeRep}
                        uploadingImages={uploadingImages}
                        remainingSlots={remainingSlots}
                        imageUploadInputRef={imageUploadInputRef}
                        libraryImageAssets={libraryImageAssets}
                        canvasImageNodes={canvasImageNodes}
                        onSelectRep={setSelectedRepId}
                        onUpdateActiveRep={updateActiveRep}
                        onSetPrimary={handleSetPrimary}
                        onRemoveRep={handleRemoveRep}
                        onPickLibraryImage={handlePickLibraryImage}
                        onPickCanvasImage={handlePickCanvasImage}
                    />

                    <aside className="thin-scrollbar min-h-0 overflow-y-auto px-5 py-4 pr-12">
                        <div className="space-y-3.5">
                            <header className="space-y-2.5 border-b border-border pb-3.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    {mode === "create" ? (
                                        <div className="inline-flex rounded-lg border border-border bg-foreground/[.03] p-0.5" role="radiogroup" aria-label="主体卡类型">
                                            {ENTITY_CATEGORIES.map((item) => (
                                                <button
                                                    key={item}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={category === item}
                                                    onClick={() => handleCategoryChange(item)}
                                                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${category === item ? "bg-background text-foreground shadow-sm" : "text-[var(--user-ink-muted)] hover:text-foreground"}`}
                                                >
                                                    <EntityCategoryGlyph category={item} className="size-3.5" />
                                                    <span>{ENTITY_CATEGORY_META[item].label}</span>
                                                </button>
                                            ))}
                                        </div>
                                    ) : (
                                        <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-foreground/[.04] px-2.5 py-1 text-xs font-semibold">
                                            <EntityCategoryGlyph category={category} className="size-3.5" />
                                            <span>{meta.label}</span>
                                        </span>
                                    )}
                                    <EntityCardVersionLockBar
                                        mode={mode}
                                        version={currentVersion}
                                        locked={locked}
                                        projectExclusive={projectExclusive}
                                        disabled={saving}
                                        onToggleLocked={(nextLocked) => {
                                            if (!nextLocked && mode === "edit" && asset && entityCardIsLocked(asset)) {
                                                unlockedFromLockedRef.current = true;
                                            }
                                            setLocked(nextLocked);
                                        }}
                                    />
                                </div>
                                <EntityCardVersionNotice
                                    mode={mode}
                                    version={currentVersion}
                                    locked={locked}
                                    referencedShotCount={referencedShotCount}
                                />
                                <label className="grid gap-1">
                                    <span className="text-xs font-medium text-[var(--user-ink-muted)]">名称（必填）</span>
                                    <Input
                                        autoFocus
                                        disabled={contentLocked}
                                        placeholder={meta.placeholderTitle}
                                        value={title}
                                        maxLength={80}
                                        onChange={(event) => setTitle(event.target.value)}
                                    />
                                </label>
                            </header>

                            <fieldset disabled={contentLocked} className="m-0 min-w-0 space-y-3.5 border-0 p-0">
                                {category === "character" ? (
                                    <EntityCardVoiceSection
                                        open={open}
                                        value={voice}
                                        speakingStyle={speakingStyle}
                                        libraryAudioAssets={libraryAudioAssets}
                                        canvasAudioNodes={canvasAudioNodes}
                                        readOnly={contentLocked}
                                        onChange={setVoice}
                                        onSpeakingStyleChange={setSpeakingStyle}
                                    />
                                ) : null}

                                <label className="grid gap-1">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <span className="text-xs font-medium text-foreground">{anchorCopy.label}</span>
                                        <span className="text-[11px] text-[var(--user-ink-muted)]">生成图片与视频时自动带入</span>
                                    </div>
                                    <Input.TextArea
                                        rows={3}
                                        placeholder={anchorCopy.placeholder}
                                        value={visualAnchor}
                                        onChange={(event) => setVisualAnchor(event.target.value)}
                                    />
                                    <span className="text-[11px] leading-4 text-[var(--user-ink-muted)]">{anchorCopy.hint}</span>
                                </label>
                            </fieldset>

                            <section ref={orgSectionRef} className="rounded-lg border border-border/80 bg-foreground/[.015]">
                                <button
                                    type="button"
                                    aria-expanded={orgOpen}
                                    onClick={() => {
                                        setOrgOpen((current) => {
                                            const next = !current;
                                            if (next) {
                                                window.requestAnimationFrame(() => {
                                                    orgSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                                                });
                                            }
                                            return next;
                                        });
                                    }}
                                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-[var(--user-ink-muted)] transition hover:text-foreground"
                                >
                                    <span className="inline-flex min-w-0 items-center gap-1.5">
                                        {orgOpen ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                                        <span className="shrink-0 text-foreground/85">整理与高级</span>
                                        {!orgOpen && orgSummaryParts.length > 0 ? (
                                            <span className="truncate font-normal text-[var(--user-ink-muted)]">
                                                · {orgSummaryParts.join(" · ")}
                                            </span>
                                        ) : null}
                                    </span>
                                    <span className="shrink-0 text-[11px] font-normal">
                                        {orgOpen ? "收起" : "文件夹 / 标签 / 专属"}
                                    </span>
                                </button>
                                {orgOpen ? (
                                    <div className="space-y-2.5 border-t border-border/70 px-3 py-3">
                                        <div className="grid gap-2.5 sm:grid-cols-2">
                                            <label className="grid gap-1">
                                                <span className="text-xs text-[var(--user-ink-muted)]">归属文件夹</span>
                                                <Select
                                                    size="small"
                                                    value={folderId}
                                                    options={folderOptions}
                                                    aria-label="归属文件夹"
                                                    onChange={(val) => setFolderId(val || "")}
                                                />
                                            </label>
                                            <label className="grid gap-1">
                                                <span className="text-xs text-[var(--user-ink-muted)]">所属项目 / 剧集名</span>
                                                <Input
                                                    size="small"
                                                    placeholder="例如：霓虹雨夜第一季"
                                                    value={projectName}
                                                    onChange={(event) => setProjectName(event.target.value)}
                                                />
                                            </label>
                                        </div>
                                        <div className={`grid gap-2.5 ${category === "character" ? "sm:grid-cols-2" : ""}`}>
                                            <label className="grid gap-1">
                                                <span className="text-xs text-[var(--user-ink-muted)]">标签（顿号或逗号分隔）</span>
                                                <Input
                                                    size="small"
                                                    placeholder="例如：主角、现代、雨夜"
                                                    value={tagsInput}
                                                    onChange={(event) => setTagsInput(event.target.value)}
                                                />
                                            </label>
                                            {category === "character" ? (
                                                <label className="grid gap-1">
                                                    <span className="text-xs text-[var(--user-ink-muted)]">别名（便于 @ 搜索）</span>
                                                    <Input
                                                        size="small"
                                                        disabled={contentLocked}
                                                        placeholder="例如：晚晚、林警官"
                                                        value={aliasesText}
                                                        onChange={(event) => setAliasesText(event.target.value)}
                                                    />
                                                </label>
                                            ) : null}
                                        </div>
                                        <div className="flex items-center justify-between gap-2 pt-0.5">
                                            <Tooltip title="标记为本项目专属主体，在画布、素材库与交付自查中标出专属归属">
                                                <span className="text-xs text-[var(--user-ink-muted)]">本项目专属（提示跨剧复用风险）</span>
                                            </Tooltip>
                                            <Switch
                                                size="small"
                                                checked={projectExclusive}
                                                disabled={saving || contentLocked}
                                                aria-label="本项目专属"
                                                onChange={setProjectExclusive}
                                            />
                                        </div>
                                    </div>
                                ) : null}
                            </section>
                        </div>
                    </aside>
                </div>

                <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-background px-5 py-3">
                    <span className="text-xs text-[var(--user-ink-muted)]">
                        保存后可在资产库、任意画布以及提示词 @ 菜单中直接引用
                    </span>
                    <div className="flex items-center gap-2">
                        <Button disabled={saving} onClick={onClose}>取消</Button>
                        <Button type="primary" loading={saving} onClick={() => void handleSave()}>
                            {mode === "edit" ? "保存修改" : `创建${meta.label}`}
                        </Button>
                    </div>
                </footer>
            </div>
        </AppModal>
    );
}
