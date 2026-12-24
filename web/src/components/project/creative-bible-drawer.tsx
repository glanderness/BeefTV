import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Tabs } from "antd";
import { BookOpen, Check, Lock, Palette, Unlock } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { assetFolderQueryKey, assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { useResolvedCanvasResourceReferences } from "@/components/canvas/use-resolved-canvas-resource-references";
import {
    CreativeBibleCharactersTab,
    CreativeBibleLocationsTab,
    CreativeBiblePropsTab,
    ProductionPolicySection,
    type VisualBindingOption,
} from "@/components/project/creative-bible-sections";
import { DetailDrawer } from "@/components/ui/product/app-drawer";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { buildAssetMentionReferences, buildCanvasAgentMentionReferences, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { createClientId } from "@/lib/client-id";
import {
    buildEntityAssetFromBibleCharacter,
    buildEntityAssetFromBibleLocation,
    buildEntityAssetFromBibleProp,
    characterFromEntityCard,
    locationFromEntityCard,
    propFromEntityCard,
} from "@/lib/creative-bible-entity-sync";
import { entityCardIsLocked, entityCardVersion, entityCategoryLabel, normalizeEntityCategory } from "@/lib/entity-card";
import {
    getCanvasCreativeBible,
    getProjectCreativeBible,
    saveCanvasCreativeBible,
    saveProjectCreativeBible,
    type CreativeBible,
    type CreativeBibleCharacter,
    type CreativeBibleLocation,
    type CreativeBibleProductionPolicy,
    type CreativeBibleProp,
} from "@/services/api/creative-bible";
import { saveUnifiedEntityCardAsset } from "@/services/workspace-asset-repository";
import type { EntityAsset, EntityCategory } from "@/stores/use-asset-store";
import { channelModelProfile, decodeChannelModel, selectableModelsByCapability, useConfigStore, type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";

type Props = {
    open: boolean;
    onClose: () => void;
    /** 传 projectId 时直接读写项目共享设定集；传 canvasId 时自动解析到所属项目或当前画布设定集。 */
    projectId?: string;
    canvasId?: string;
    nodes?: CanvasNodeData[];
    onSaved?: (bible: CreativeBible) => void;
};

type DraftState = {
    title: string;
    logline: string;
    visualStyle: string;
    colorPalette: string;
    cameraRules: string;
    taboos: string;
    characters: CreativeBibleCharacter[];
    locations: CreativeBibleLocation[];
    props: CreativeBibleProp[];
    productionPolicy: CreativeBibleProductionPolicy;
    locked: boolean;
    lockedAt: string;
    lockNote: string;
    revision: number;
    scopeKind: "project" | "canvas";
    scopeId: string;
    shared: boolean;
};

function emptyDraft(): DraftState {
    return {
        title: "",
        logline: "",
        visualStyle: "",
        colorPalette: "",
        cameraRules: "",
        taboos: "",
        characters: [],
        locations: [],
        props: [],
        productionPolicy: {},
        locked: false,
        lockedAt: "",
        lockNote: "",
        revision: 0,
        scopeKind: "canvas",
        scopeId: "",
        shared: false,
    };
}

function fromBible(bible: CreativeBible): DraftState {
    return {
        title: bible.title || "",
        logline: bible.logline || "",
        visualStyle: bible.visualStyle || "",
        colorPalette: bible.colorPalette || "",
        cameraRules: bible.cameraRules || "",
        taboos: bible.taboos || "",
        characters: Array.isArray(bible.characters) ? bible.characters : [],
        locations: Array.isArray(bible.locations) ? bible.locations : [],
        props: Array.isArray(bible.props) ? bible.props : [],
        productionPolicy: bible.productionPolicy ? { ...bible.productionPolicy } : {},
        locked: bible.locked === true,
        lockedAt: bible.lockedAt || "",
        lockNote: bible.lockNote || "",
        revision: bible.revision || 0,
        scopeKind: bible.scopeKind,
        scopeId: bible.scopeId || "",
        shared: bible.shared === true,
    };
}

export function creativeBibleDraftSnapshot(
    draft: Pick<DraftState, "title" | "logline" | "visualStyle" | "colorPalette" | "cameraRules" | "taboos" | "lockNote" | "characters" | "locations"> & {
        props?: CreativeBibleProp[];
        productionPolicy?: CreativeBibleProductionPolicy;
    },
): string {
    const policy = draft.productionPolicy || {};
    return JSON.stringify({
        title: draft.title.trim(),
        logline: draft.logline.trim(),
        visualStyle: draft.visualStyle.trim(),
        colorPalette: draft.colorPalette.trim(),
        cameraRules: draft.cameraRules.trim(),
        taboos: draft.taboos.trim(),
        lockNote: draft.lockNote.trim(),
        productionPolicy: {
            primaryVideoModel: (policy.primaryVideoModel || "").trim(),
            draftVideoModel: (policy.draftVideoModel || "").trim(),
            imageModel: (policy.imageModel || "").trim(),
            audioModel: (policy.audioModel || "").trim(),
            auxiliaryNotes: (policy.auxiliaryNotes || "").trim(),
            firstHandAnchorsOnly: policy.firstHandAnchorsOnly === true,
            stagingRules: (policy.stagingRules || "").trim(),
        },
        characters: draft.characters
            .filter((item) => item.name.trim().length > 0)
            .map((item) => ({
                id: item.id.trim(),
                name: item.name.trim(),
                appearance: (item.appearance || "").trim(),
                voice: (item.voice || "").trim(),
                referenceNodeId: (item.referenceNodeId || "").trim(),
                referenceAssetId: (item.referenceAssetId || "").trim(),
            })),
        locations: draft.locations
            .filter((item) => item.name.trim().length > 0)
            .map((item) => ({
                id: item.id.trim(),
                name: item.name.trim(),
                description: (item.description || "").trim(),
                lighting: (item.lighting || "").trim(),
                referenceNodeId: (item.referenceNodeId || "").trim(),
                referenceAssetId: (item.referenceAssetId || "").trim(),
            })),
        props: (draft.props || [])
            .filter((item) => item.name.trim().length > 0)
            .map((item) => ({
                id: item.id.trim(),
                name: item.name.trim(),
                description: (item.description || "").trim(),
                referenceNodeId: (item.referenceNodeId || "").trim(),
                referenceAssetId: (item.referenceAssetId || "").trim(),
            })),
    });
}

export function modelPolicyOptions(config: AiConfig, capability: ModelCapability): Array<{ value: string; label: string }> {
    const seen = new Set<string>();
    const options: Array<{ value: string; label: string }> = [];
    for (const encoded of selectableModelsByCapability(config, capability)) {
        const decoded = decodeChannelModel(encoded);
        const channel = decoded ? config.channels.find((item) => item.id === decoded.channelId) : undefined;
        const modelId = (decoded?.model || encoded).trim();
        const displayName = channelModelProfile(channel, modelId)?.displayName?.trim();
        if (!modelId || seen.has(modelId)) continue;
        seen.add(modelId);
        options.push({
            value: modelId,
            label: displayName && displayName !== modelId ? `${displayName} (${modelId})` : modelId,
        });
    }
    return options;
}

function canvasEntityFallbackAsset(node: CanvasNodeData): { entity: EntityAsset; nodeId: string } | null {
    if (node.metadata?.workflowKind !== "character") return null;
    const title = (node.metadata.characterName || node.title || "").trim();
    if (!title) return null;
    const category: EntityCategory = normalizeEntityCategory(node.metadata.entityCategory);
    const id = node.metadata.characterAssetId?.trim() || `canvas-entity:${node.id}`;
    const rawDef = node.metadata.characterDefinition && typeof node.metadata.characterDefinition === "object"
        ? { ...node.metadata.characterDefinition }
        : {};
    const fallbackText = (node.metadata.characterPrompt || node.metadata.content || "").trim();
    if (fallbackText) {
        if (category === "character" && !rawDef.appearance) rawDef.appearance = fallbackText;
        if (category !== "character" && !rawDef.description) rawDef.description = fallbackText;
    }
    const voiceName = node.metadata.characterVoiceName?.trim() || node.metadata.characterVoiceProfile?.name?.trim();
    const coverUrl = node.metadata.characterCoverUrl || "";
    const storageKey = node.metadata.storageKey;
    const now = new Date().toISOString();
    return {
        nodeId: node.id,
        entity: {
            id,
            kind: "entity",
            category,
            status: "confirmed",
            title,
            coverUrl,
            tags: [],
            createdAt: now,
            updatedAt: now,
            data: {
                definition: rawDef,
                ...(coverUrl || storageKey ? { representations: [{ id: `rep-${node.id}`, role: "primary", ...(coverUrl ? { url: coverUrl } : {}), ...(storageKey ? { storageKey } : {}) }] } : {}),
                ...(voiceName ? { voice: { voiceName } } : {}),
            },
        },
    };
}

export function CreativeBibleDrawer({ open, onClose, projectId, canvasId, nodes, onSaved }: Props) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const aiConfig = useConfigStore((state) => state.config);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [syncingEntryId, setSyncingEntryId] = useState<string | null>(null);
    const [loadError, setLoadError] = useState("");
    const [draft, setDraft] = useState<DraftState>(emptyDraft);
    const [savedSnapshot, setSavedSnapshot] = useState<string>(() => creativeBibleDraftSnapshot(emptyDraft()));
    const [saveFeedback, setSaveFeedback] = useState<{ kind: "saved" | "locked" | "unlocked" | "error"; text: string } | null>(null);
    const draftSnapshot = useMemo(() => creativeBibleDraftSnapshot(draft), [draft]);
    const isDirty = draftSnapshot !== savedSnapshot;
    const personalAssets = usePersonalAssetLibrary(open);
    const videoModelOptions = useMemo(() => (open ? modelPolicyOptions(aiConfig, "video") : []), [aiConfig, open]);
    const imageModelOptions = useMemo(() => (open ? modelPolicyOptions(aiConfig, "image") : []), [aiConfig, open]);
    const audioModelOptions = useMemo(() => (open ? modelPolicyOptions(aiConfig, "audio") : []), [aiConfig, open]);
    const { mergedEntityCards, entityCanvasNodeIdById } = useMemo(() => {
        const byId = new Map<string, EntityAsset>();
        const nodeIdById = new Map<string, string>();
        for (const item of personalAssets) {
            if (item.kind === "entity") byId.set(item.id, item);
        }
        for (const node of nodes || []) {
            const fallback = canvasEntityFallbackAsset(node);
            if (!fallback) continue;
            nodeIdById.set(fallback.entity.id, fallback.nodeId);
            if (!byId.has(fallback.entity.id)) {
                byId.set(fallback.entity.id, fallback.entity);
            }
        }
        return { mergedEntityCards: [...byId.values()], entityCanvasNodeIdById: nodeIdById };
    }, [nodes, personalAssets]);
    const characterEntityCards = useMemo(
        () => mergedEntityCards.filter((item) => normalizeEntityCategory(item.category) === "character"),
        [mergedEntityCards],
    );
    const environmentEntityCards = useMemo(
        () => mergedEntityCards.filter((item) => normalizeEntityCategory(item.category) === "environment"),
        [mergedEntityCards],
    );
    const propEntityCards = useMemo(
        () => mergedEntityCards.filter((item) => normalizeEntityCategory(item.category) === "prop"),
        [mergedEntityCards],
    );
    const activeStyleBoardNode = useMemo(
        () => (nodes || []).find((node) => node.metadata?.workflowKind === "styleboard") || null,
        [nodes],
    );

    const rawVisualNodeRefs = useMemo<CanvasResourceReference[]>(() => {
        if (!open || !nodes?.length) return [];
        return buildCanvasAgentMentionReferences(nodes).filter(
            (ref) => (ref.kind === "image" || ref.kind === "character") && Boolean(ref.previewUrl || ref.storageKey || ref.drawingId),
        );
    }, [nodes, open]);
    const rawVisualAssetRefs = useMemo<CanvasResourceReference[]>(() => {
        if (!open || !personalAssets.length) return [];
        return buildAssetMentionReferences(personalAssets).filter((ref) => ref.kind === "image" || ref.kind === "character");
    }, [open, personalAssets]);
    const resolvedNodeRefs = useResolvedCanvasResourceReferences(rawVisualNodeRefs, { projectId: canvasId });
    const resolvedAssetRefs = useResolvedCanvasResourceReferences(rawVisualAssetRefs);
    const nodeById = useMemo(() => new Map((nodes || []).map((item) => [item.id, item])), [nodes]);

    const visualNodeOptions = useMemo<VisualBindingOption[]>(
        () => resolvedNodeRefs.map((ref) => ({
            value: `node:${ref.nodeId}`,
            label: ref.title || ref.label,
            sourceLabel: "当前画布定妆节点 · 画布内可用 @ 引用或连线",
            previewUrl: ref.previewUrl,
            nodeId: ref.nodeId,
            assetId: nodeById.get(ref.nodeId)?.metadata?.assetId || nodeById.get(ref.nodeId)?.metadata?.characterAssetId,
        })),
        [nodeById, resolvedNodeRefs],
    );
    const visualAssetOptions = useMemo<VisualBindingOption[]>(
        () => resolvedAssetRefs
            .filter((ref) => Boolean(ref.assetId))
            .map((ref) => ({
                value: `asset:${ref.assetId}`,
                label: ref.kind === "character" ? `[${entityCategoryLabel(ref.category)}] ${ref.title || ref.label}` : (ref.title || ref.label),
                sourceLabel: ref.kind === "character" ? "统一主体卡 · 资产库与画布同步共享" : "个人资产库定妆参考 · 全项目共享",
                previewUrl: ref.previewUrl,
                assetId: ref.assetId,
            })),
        [resolvedAssetRefs],
    );

    const load = useCallback(async (signal?: AbortSignal) => {
        if (!projectId && !canvasId) return;
        setLoading(true);
        setLoadError("");
        setSaveFeedback(null);
        try {
            const res = projectId
                ? await getProjectCreativeBible(projectId, signal)
                : await getCanvasCreativeBible(canvasId!, signal);
            const loaded = fromBible(res.bible);
            setDraft(loaded);
            setSavedSnapshot(creativeBibleDraftSnapshot(loaded));
        } catch (error) {
            if (signal?.aborted) return;
            setLoadError(error instanceof Error ? error.message : "无法读取创作设定集");
        } finally {
            if (!signal?.aborted) setLoading(false);
        }
    }, [canvasId, projectId]);

    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        void load(controller.signal);
        return () => controller.abort();
    }, [open, load]);

    useEffect(() => {
        if (isDirty) {
            setSaveFeedback((current) => (current?.kind === "error" ? current : null));
        }
    }, [isDirty]);

    const buildSavePayload = (locked: boolean) => ({
        expectedRevision: draft.revision,
        title: draft.title,
        logline: draft.logline,
        visualStyle: draft.visualStyle,
        colorPalette: draft.colorPalette,
        cameraRules: draft.cameraRules,
        taboos: draft.taboos,
        characters: draft.characters.filter((item) => item.name.trim().length > 0),
        locations: draft.locations.filter((item) => item.name.trim().length > 0),
        props: draft.props.filter((item) => item.name.trim().length > 0),
        productionPolicy: {
            primaryVideoModel: draft.productionPolicy.primaryVideoModel || "",
            draftVideoModel: draft.productionPolicy.draftVideoModel || "",
            imageModel: draft.productionPolicy.imageModel || "",
            audioModel: draft.productionPolicy.audioModel || "",
            auxiliaryNotes: draft.productionPolicy.auxiliaryNotes || "",
            firstHandAnchorsOnly: draft.productionPolicy.firstHandAnchorsOnly === true,
            stagingRules: draft.productionPolicy.stagingRules || "",
        },
        locked,
        lockNote: draft.lockNote,
    });

    const handleSave = async () => {
        if (!projectId && !canvasId) return;
        setSaving(true);
        setSaveFeedback(null);
        try {
            const payload = buildSavePayload(draft.locked);
            const res = projectId
                ? await saveProjectCreativeBible(projectId, payload)
                : await saveCanvasCreativeBible(canvasId!, payload);
            const nextDraft = fromBible(res.bible);
            setDraft(nextDraft);
            setSavedSnapshot(creativeBibleDraftSnapshot(nextDraft));
            setSaveFeedback({ kind: "saved", text: res.bible.revision > 0 ? `已保存 · v${res.bible.revision}` : "已保存" });
            onSaved?.(res.bible);
            message.success("创作设定集已保存，画风与色彩将同步作用于手动及助手的图片与视频生成");
        } catch (error) {
            const detail = error instanceof Error ? error.message : "保存设定集失败";
            setSaveFeedback({ kind: "error", text: detail });
            message.error(detail);
        } finally {
            setSaving(false);
        }
    };

    const handleToggleLock = async () => {
        if (!projectId && !canvasId) return;
        const nextLocked = !draft.locked;
        setSaving(true);
        setSaveFeedback(null);
        try {
            const payload = nextLocked ? buildSavePayload(true) : { expectedRevision: draft.revision, locked: false };
            const res = projectId
                ? await saveProjectCreativeBible(projectId, payload)
                : await saveCanvasCreativeBible(canvasId!, payload);
            const nextDraft = fromBible(res.bible);
            setDraft(nextDraft);
            setSavedSnapshot(creativeBibleDraftSnapshot(nextDraft));
            setSaveFeedback({
                kind: nextLocked ? "locked" : "unlocked",
                text: nextLocked
                    ? (res.bible.revision > 0 ? `已锁定定稿 · v${res.bible.revision}` : "已锁定定稿")
                    : (res.bible.revision > 0 ? `已解锁 · v${res.bible.revision}` : "已解锁"),
            });
            onSaved?.(res.bible);
            message.success(nextLocked ? "设定集已保存并定稿锁定，助手与外部客户端只读遵守" : "已解锁设定集，现在可以继续修改或让助手协助更新");
        } catch (error) {
            const detail = error instanceof Error ? error.message : "切换锁定状态失败";
            setSaveFeedback({ kind: "error", text: detail });
            message.error(detail);
        } finally {
            setSaving(false);
        }
    };

    const invalidateAssetQueries = () => Promise.all([
        queryClient.invalidateQueries({ queryKey: assetLibraryQueryKey() }),
        queryClient.invalidateQueries({ queryKey: assetPickerQueryKey() }),
        queryClient.invalidateQueries({ queryKey: assetFolderQueryKey() }),
    ]);

    const syncCharacterToEntityCard = async (char: CreativeBibleCharacter) => {
        if (!char.name.trim()) { message.warning("请先填写角色名再同步为角色卡"); return; }
        setSyncingEntryId(char.id);
        try {
            const existing = personalAssets.find((item): item is EntityAsset => item.kind === "entity" && normalizeEntityCategory(item.category) === "character" && item.id === char.referenceAssetId);
            if (existing && entityCardIsLocked(existing)) {
                message.warning(`角色卡「${existing.title}」已定稿锁定，请先解锁后再同步`);
                return;
            }
            const savedEntity = await saveUnifiedEntityCardAsset(
                buildEntityAssetFromBibleCharacter(char, existing, { canvasId, projectName: draft.title.trim() || undefined, nodes }),
                {
                    expectedVersion: existing ? entityCardVersion(existing) : undefined,
                    canvasId,
                    clearMissingDefinitionKeys: Boolean(existing),
                    baselineDefinition: existing?.data.definition,
                },
            );
            setDraft((prev) => ({ ...prev, characters: prev.characters.map((item) => (item.id === char.id ? { ...item, referenceAssetId: savedEntity.id } : item)) }));
            await invalidateAssetQueries();
            const msg = existing ? `已同步更新角色卡「${savedEntity.title}」（别忘了保存设定集）` : `已创建并关联角色卡「${savedEntity.title}」（别忘了保存设定集）`;
            setSaveFeedback({ kind: "saved", text: msg });
            message.success(msg);
        } catch (error) {
            const msg = error instanceof Error ? error.message : "同步角色卡失败";
            setSaveFeedback({ kind: "error", text: msg });
            message.error(msg);
        } finally {
            setSyncingEntryId(null);
        }
    };

    const syncLocationToEntityCard = async (loc: CreativeBibleLocation) => {
        if (!loc.name.trim()) { message.warning("请先填写场景名称再同步为场景卡"); return; }
        setSyncingEntryId(loc.id);
        try {
            const existing = personalAssets.find((item): item is EntityAsset => item.kind === "entity" && normalizeEntityCategory(item.category) === "environment" && item.id === loc.referenceAssetId);
            if (existing && entityCardIsLocked(existing)) {
                message.warning(`场景卡「${existing.title}」已定稿锁定，请先解锁后再同步`);
                return;
            }
            const savedEntity = await saveUnifiedEntityCardAsset(
                buildEntityAssetFromBibleLocation(loc, existing, { canvasId, projectName: draft.title.trim() || undefined, nodes }),
                {
                    expectedVersion: existing ? entityCardVersion(existing) : undefined,
                    canvasId,
                    clearMissingDefinitionKeys: Boolean(existing),
                    baselineDefinition: existing?.data.definition,
                },
            );
            setDraft((prev) => ({ ...prev, locations: prev.locations.map((item) => (item.id === loc.id ? { ...item, referenceAssetId: savedEntity.id } : item)) }));
            await invalidateAssetQueries();
            const msg = existing ? `已同步更新场景卡「${savedEntity.title}」（别忘了保存设定集）` : `已创建并关联场景卡「${savedEntity.title}」（别忘了保存设定集）`;
            setSaveFeedback({ kind: "saved", text: msg });
            message.success(msg);
        } catch (error) {
            const msg = error instanceof Error ? error.message : "同步场景卡失败";
            setSaveFeedback({ kind: "error", text: msg });
            message.error(msg);
        } finally {
            setSyncingEntryId(null);
        }
    };

    const syncPropToEntityCard = async (prop: CreativeBibleProp) => {
        if (!prop.name.trim()) { message.warning("请先填写道具名称再同步为道具卡"); return; }
        setSyncingEntryId(prop.id);
        try {
            const existing = personalAssets.find((item): item is EntityAsset => item.kind === "entity" && normalizeEntityCategory(item.category) === "prop" && item.id === prop.referenceAssetId);
            if (existing && entityCardIsLocked(existing)) {
                message.warning(`道具卡「${existing.title}」已定稿锁定，请先解锁后再同步`);
                return;
            }
            const savedEntity = await saveUnifiedEntityCardAsset(
                buildEntityAssetFromBibleProp(prop, existing, { canvasId, projectName: draft.title.trim() || undefined, nodes }),
                {
                    expectedVersion: existing ? entityCardVersion(existing) : undefined,
                    canvasId,
                    clearMissingDefinitionKeys: Boolean(existing),
                    baselineDefinition: existing?.data.definition,
                },
            );
            setDraft((prev) => ({ ...prev, props: prev.props.map((item) => (item.id === prop.id ? { ...item, referenceAssetId: savedEntity.id } : item)) }));
            await invalidateAssetQueries();
            const msg = existing ? `已同步更新道具卡「${savedEntity.title}」（别忘了保存设定集）` : `已创建并关联道具卡「${savedEntity.title}」（别忘了保存设定集）`;
            setSaveFeedback({ kind: "saved", text: msg });
            message.success(msg);
        } catch (error) {
            const msg = error instanceof Error ? error.message : "同步道具卡失败";
            setSaveFeedback({ kind: "error", text: msg });
            message.error(msg);
        } finally {
            setSyncingEntryId(null);
        }
    };

    const isSharedProjectBible = draft.shared || draft.scopeKind === "project" || (Boolean(draft.scopeId) && Boolean(canvasId) && draft.scopeId !== canvasId);
    const scopeLabel = isSharedProjectBible ? "当前项目共享" : "当前项目专属";

    return (
        <DetailDrawer
            open={open}
            onClose={onClose}
            busy={saving}
            rootClassName="agent-client-drawer agent-mcp-drawer"
            title="创作设定集"
            icon={<BookOpen size={18} aria-hidden="true" />}
            footer={
                <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 text-xs" role="status" aria-live="polite">
                        {saveFeedback ? (
                            <span
                                data-bible-save-feedback={saveFeedback.kind}
                                className={saveFeedback.kind === "error" ? "font-medium text-status-error" : "inline-flex items-center gap-1 font-medium text-status-success tabular-nums"}
                            >
                                {saveFeedback.kind !== "error" ? <Check size={13} aria-hidden="true" /> : null}
                                <span>{saveFeedback.text}</span>
                            </span>
                        ) : isDirty && !draft.locked ? (
                            <span className="text-[var(--user-ink-muted)]">有未保存的修改</span>
                        ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                        <Button onClick={onClose} disabled={saving}>取消</Button>
                        <Button type="primary" loading={saving} disabled={loading || saving || draft.locked || !isDirty} onClick={() => void handleSave()}>
                            {draft.locked ? "已锁定（请先解锁）" : "保存设定"}
                        </Button>
                    </div>
                </div>
            }
        >
            <div className="grid gap-4">
                <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[var(--fs-label)] font-medium text-[var(--foreground)]">
                                {scopeLabel}
                            </span>
                            {draft.revision > 0 ? (
                                <span className="inline-flex items-center rounded-full bg-[var(--muted)] px-2 py-0.5 text-[var(--fs-label)] font-medium tabular-nums text-[var(--muted-foreground)]">
                                    v{draft.revision}
                                </span>
                            ) : null}
                            {draft.locked ? (
                                <span data-bible-locked-badge="true" className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[var(--fs-label)] font-medium text-amber-700 dark:text-amber-300">
                                    <Lock size={11} aria-hidden="true" />
                                    已定稿锁定 · 助手只读
                                </span>
                            ) : null}
                        </div>
                        <Button size="small" loading={saving} disabled={loading} icon={draft.locked ? <Unlock size={13} /> : <Lock size={13} />} onClick={() => void handleToggleLock()}>
                            {draft.locked ? "解锁修改" : "锁定定稿"}
                        </Button>
                    </div>
                    <p className="m-0 text-xs leading-5 text-[var(--user-ink-muted)]">
                        {draft.locked
                            ? `设定集已定稿锁定${draft.lockedAt ? `（${draft.lockedAt.slice(0, 10)}）` : ""}：内置助手与外部 MCP 只读遵守，画风与色彩基线继续自动生效；点「解锁修改」可恢复编辑。`
                            : "画风与色彩规范会自动带入手动与助手的图片/视频生成；角色、场景、道具可与资产库主体卡双向同步。"}
                    </p>
                </div>

                {activeStyleBoardNode ? (
                    <div className="sticky -top-5 z-10 -mx-1 bg-[var(--background)] px-1 pb-1 pt-2">
                        <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2 text-xs leading-5 text-[var(--user-ink-muted)] shadow-xs">
                            <Palette size={14} className="mt-0.5 shrink-0 text-[var(--foreground)]" aria-hidden="true" />
                            <span>
                                当前画布已放置「{activeStyleBoardNode.title}」画风卡，图片与视频生成会优先采用该画风卡；移除画风卡后将自动沿用下方「画风与质感 / 色彩规范」。
                            </span>
                        </div>
                    </div>
                ) : null}

                {loadError ? (
                    <div role="alert" className="agent-mcp-error-box">
                        {loadError} <Button size="small" type="link" onClick={() => void load()}>重试</Button>
                    </div>
                ) : null}

                <fieldset disabled={draft.locked} className="m-0 min-w-0 border-0 p-0">
                    <Tabs
                        size="small"
                        items={[
                            {
                                key: "world",
                                label: "画风与规范",
                                children: (
                                    <div className="agent-mcp-form">
                                        <label className="agent-mcp-field">
                                            <span>作品 / 设定集名称</span>
                                            <Input placeholder="例如：霓虹雨夜 · 赛博短剧第一季" value={draft.title} onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))} />
                                        </label>
                                        <label className="agent-mcp-field">
                                            <span>
                                                {activeStyleBoardNode
                                                    ? "画风与质感（当前由画布画风卡生效，移除后启用）"
                                                    : "画风与质感（自动带入手动与助手的生图 / 生视频）"}
                                            </span>
                                            <Input.TextArea rows={3} placeholder="例如：实拍电影质感、35mm 胶片颗粒、潮湿反光地面、高对比冷暖光" value={draft.visualStyle} onChange={(e) => setDraft((prev) => ({ ...prev, visualStyle: e.target.value }))} />
                                        </label>
                                        <label className="agent-mcp-field">
                                            <span>
                                                {activeStyleBoardNode
                                                    ? "色彩规范（当前由画布画风卡生效，移除后启用）"
                                                    : "色彩规范（自动带入手动与助手的生图 / 生视频）"}
                                            </span>
                                            <Input placeholder="例如：青蓝阴影 + 琥珀暖光，低饱和皮肤质感" value={draft.colorPalette} onChange={(e) => setDraft((prev) => ({ ...prev, colorPalette: e.target.value }))} />
                                        </label>
                                        <label className="agent-mcp-field">
                                            <span>故事基调与世界观（供助手参考）</span>
                                            <Input.TextArea rows={2} placeholder="写明时代背景、叙事基调与核心冲突" value={draft.logline} onChange={(e) => setDraft((prev) => ({ ...prev, logline: e.target.value }))} />
                                        </label>
                                        <label className="agent-mcp-field">
                                            <span>镜头语言与节奏（供助手参考）</span>
                                            <Input.TextArea rows={2} placeholder="例如：多用特写与慢推镜，避免剧烈晃动和快速跳切" value={draft.cameraRules} onChange={(e) => setDraft((prev) => ({ ...prev, cameraRules: e.target.value }))} />
                                        </label>
                                        <label className="agent-mcp-field">
                                            <span>创作禁忌（助手创作时遵守）</span>
                                            <Input.TextArea rows={2} placeholder="例如：禁止字幕水印、禁止二次元大眼、主角不可更换发型" value={draft.taboos} onChange={(e) => setDraft((prev) => ({ ...prev, taboos: e.target.value }))} />
                                        </label>
                                        <ProductionPolicySection
                                            policy={draft.productionPolicy}
                                            locked={draft.locked}
                                            videoModelOptions={videoModelOptions}
                                            imageModelOptions={imageModelOptions}
                                            audioModelOptions={audioModelOptions}
                                            onChange={(patch) => setDraft((prev) => ({ ...prev, productionPolicy: { ...prev.productionPolicy, ...patch } }))}
                                            onClear={() => setDraft((prev) => ({ ...prev, productionPolicy: {} }))}
                                        />
                                    </div>
                                ),
                            },
                            {
                                key: "characters",
                                label: `角色（${draft.characters.length}）`,
                                children: (
                                    <CreativeBibleCharactersTab
                                        characters={draft.characters}
                                        entityCards={characterEntityCards}
                                        syncingEntryId={syncingEntryId}
                                        visualNodeOptions={visualNodeOptions}
                                        visualAssetOptions={visualAssetOptions}
                                        onImport={(assetId) => {
                                            const entity = characterEntityCards.find((item) => item.id === assetId);
                                            if (!entity) return;
                                            const linkedNodeId = entityCanvasNodeIdById.get(entity.id);
                                            const realAssetId = entity.id.startsWith("canvas-entity:") ? "" : entity.id;
                                            const imported = {
                                                ...characterFromEntityCard(entity),
                                                referenceAssetId: realAssetId,
                                                ...(linkedNodeId ? { referenceNodeId: linkedNodeId } : {}),
                                            };
                                            setDraft((prev) => ({
                                                ...prev,
                                                characters: prev.characters.some((item) => (realAssetId && item.referenceAssetId === realAssetId) || (linkedNodeId && item.referenceNodeId === linkedNodeId))
                                                    ? prev.characters.map((item) => ((realAssetId && item.referenceAssetId === realAssetId) || (linkedNodeId && item.referenceNodeId === linkedNodeId) ? { ...item, ...imported, id: item.id } : item))
                                                    : [...prev.characters, imported],
                                            }));
                                            message.success(`已导入角色卡「${entity.title}」`);
                                        }}
                                        onAdd={() => setDraft((prev) => ({ ...prev, characters: [...prev.characters, { id: `char-${createClientId().slice(0, 8)}`, name: "", appearance: "", voice: "" }] }))}
                                        onUpdate={(id, patch) => setDraft((prev) => ({ ...prev, characters: prev.characters.map((item) => (item.id === id ? { ...item, ...patch } : item)) }))}
                                        onRemove={(id) => setDraft((prev) => ({ ...prev, characters: prev.characters.filter((item) => item.id !== id) }))}
                                        onSync={(char) => void syncCharacterToEntityCard(char)}
                                    />
                                ),
                            },
                            {
                                key: "locations",
                                label: `场景（${draft.locations.length}）`,
                                children: (
                                    <CreativeBibleLocationsTab
                                        locations={draft.locations}
                                        entityCards={environmentEntityCards}
                                        syncingEntryId={syncingEntryId}
                                        visualNodeOptions={visualNodeOptions}
                                        visualAssetOptions={visualAssetOptions}
                                        onImport={(assetId) => {
                                            const entity = environmentEntityCards.find((item) => item.id === assetId);
                                            if (!entity) return;
                                            const linkedNodeId = entityCanvasNodeIdById.get(entity.id);
                                            const realAssetId = entity.id.startsWith("canvas-entity:") ? "" : entity.id;
                                            const imported = {
                                                ...locationFromEntityCard(entity),
                                                referenceAssetId: realAssetId,
                                                ...(linkedNodeId ? { referenceNodeId: linkedNodeId } : {}),
                                            };
                                            setDraft((prev) => ({
                                                ...prev,
                                                locations: prev.locations.some((item) => (realAssetId && item.referenceAssetId === realAssetId) || (linkedNodeId && item.referenceNodeId === linkedNodeId))
                                                    ? prev.locations.map((item) => ((realAssetId && item.referenceAssetId === realAssetId) || (linkedNodeId && item.referenceNodeId === linkedNodeId) ? { ...item, ...imported, id: item.id } : item))
                                                    : [...prev.locations, imported],
                                            }));
                                            message.success(`已导入场景卡「${entity.title}」`);
                                        }}
                                        onAdd={() => setDraft((prev) => ({ ...prev, locations: [...prev.locations, { id: `loc-${createClientId().slice(0, 8)}`, name: "", description: "", lighting: "" }] }))}
                                        onUpdate={(id, patch) => setDraft((prev) => ({ ...prev, locations: prev.locations.map((item) => (item.id === id ? { ...item, ...patch } : item)) }))}
                                        onRemove={(id) => setDraft((prev) => ({ ...prev, locations: prev.locations.filter((item) => item.id !== id) }))}
                                        onSync={(loc) => void syncLocationToEntityCard(loc)}
                                    />
                                ),
                            },
                            {
                                key: "props",
                                label: `道具（${draft.props.length}）`,
                                children: (
                                    <CreativeBiblePropsTab
                                        propsList={draft.props}
                                        entityCards={propEntityCards}
                                        syncingEntryId={syncingEntryId}
                                        visualNodeOptions={visualNodeOptions}
                                        visualAssetOptions={visualAssetOptions}
                                        onImport={(assetId) => {
                                            const entity = propEntityCards.find((item) => item.id === assetId);
                                            if (!entity) return;
                                            const linkedNodeId = entityCanvasNodeIdById.get(entity.id);
                                            const realAssetId = entity.id.startsWith("canvas-entity:") ? "" : entity.id;
                                            const imported = {
                                                ...propFromEntityCard(entity),
                                                referenceAssetId: realAssetId,
                                                ...(linkedNodeId ? { referenceNodeId: linkedNodeId } : {}),
                                            };
                                            setDraft((prev) => ({
                                                ...prev,
                                                props: prev.props.some((item) => (realAssetId && item.referenceAssetId === realAssetId) || (linkedNodeId && item.referenceNodeId === linkedNodeId))
                                                    ? prev.props.map((item) => ((realAssetId && item.referenceAssetId === realAssetId) || (linkedNodeId && item.referenceNodeId === linkedNodeId) ? { ...item, ...imported, id: item.id } : item))
                                                    : [...prev.props, imported],
                                            }));
                                            message.success(`已导入道具卡「${entity.title}」`);
                                        }}
                                        onAdd={() => setDraft((prev) => ({ ...prev, props: [...prev.props, { id: `prop-${createClientId().slice(0, 8)}`, name: "", description: "" }] }))}
                                        onUpdate={(id, patch) => setDraft((prev) => ({ ...prev, props: prev.props.map((item) => (item.id === id ? { ...item, ...patch } : item)) }))}
                                        onRemove={(id) => setDraft((prev) => ({ ...prev, props: prev.props.filter((item) => item.id !== id) }))}
                                        onSync={(prop) => void syncPropToEntityCard(prop)}
                                    />
                                ),
                            },
                        ]}
                    />
                </fieldset>
            </div>
        </DetailDrawer>
    );
}
