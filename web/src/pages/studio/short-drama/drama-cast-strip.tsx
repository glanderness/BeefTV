import { App, Button, Input, Select, Tag } from "antd";
import { AlertTriangle, FileText, ImagePlus, Plus, Sparkles, UserRound, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { AppModal } from "@/components/ui/product/app-modal";
import {
    clearCharacterVoice,
    createAssetVersion,
    createProjectCharacter,
    listVoiceProfiles,
    replaceCharacterRepresentations,
    setCharacterVoice,
    updateProjectCharacter,
    type ProjectAsset,
    type ProjectDetail,
    type ProjectUnit,
    type VoiceProfile,
} from "@/services/api/projects";
import { uploadResourceFile } from "@/services/api/resources";
import { diagnoseOpeningHook, detectScriptPitfalls, type StaleShotsReport } from "./drama-diagnostics";
import "./short-drama-studio.css";

export const REPRESENTATION_ROLES = [
    { value: "primary", label: "主定妆" },
    { value: "front", label: "正面视角" },
    { value: "side", label: "侧面视角" },
    { value: "back", label: "背面视角" },
    { value: "turnaround_sheet", label: "三视图母版" },
] as const;

type DramaCastStripProps = {
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    staleReport: StaleShotsReport;
    onRefresh: () => Promise<void>;
    onOpenScriptDrawer: () => void;
    onAskAgentTurnaround: (characterName: string, wardrobeAnchor: string) => void;
};

export function DramaCastStrip({
    detail,
    activeUnit,
    staleReport,
    onRefresh,
    onOpenScriptDrawer,
    onAskAgentTurnaround,
}: DramaCastStripProps) {
    const { message } = App.useApp();
    const characters = useMemo(
        () => detail.assets.filter((item) => item.category === "character" || Boolean(item.character)),
        [detail.assets],
    );

    const [createOpen, setCreateOpen] = useState(false);
    const [newName, setNewName] = useState("");
    const [newOutfit, setNewOutfit] = useState("");
    const [newNotes, setNewNotes] = useState("");
    const [creating, setCreating] = useState(false);

    const [editingAsset, setEditingAsset] = useState<ProjectAsset | null>(null);
    const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>([]);
    const [voicesLoading, setVoicesLoading] = useState(false);
    const [selectedRole, setSelectedRole] = useState("primary");
    const [costumeDraft, setCostumeDraft] = useState("");
    const [voiceNotesDraft, setVoiceNotesDraft] = useState("");
    const [busyAction, setBusyAction] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const liveEditingAsset = useMemo(
        () => (editingAsset ? detail.assets.find((item) => item.id === editingAsset.id) ?? editingAsset : null),
        [detail.assets, editingAsset],
    );

    useEffect(() => {
        if (!liveEditingAsset) return;
        const def = liveEditingAsset.character?.definition || {};
        setCostumeDraft(typeof def.wardrobeAnchor === "string" ? def.wardrobeAnchor : "");
        setVoiceNotesDraft(liveEditingAsset.character?.voice?.instructions || "");
    }, [liveEditingAsset]);

    useEffect(() => {
        if (!editingAsset || voiceProfiles.length > 0) return;
        setVoicesLoading(true);
        void listVoiceProfiles()
            .then((res) => setVoiceProfiles(res.profiles || []))
            .catch(() => undefined)
            .finally(() => setVoicesLoading(false));
    }, [editingAsset, voiceProfiles.length]);

    const hookDiag = useMemo(() => diagnoseOpeningHook(activeUnit?.sourceText || ""), [activeUnit?.sourceText]);
    const pitfallCount = useMemo(
        () => detectScriptPitfalls(activeUnit?.sourceText || "").length,
        [activeUnit?.sourceText],
    );

    const handleCreateCharacter = async () => {
        const cleanName = newName.trim();
        if (!cleanName) {
            message.warning("请填写角色名称");
            return;
        }
        setCreating(true);
        try {
            await createProjectCharacter(detail.project.id, {
                name: cleanName,
                definition: {
                    wardrobeAnchor: newOutfit.trim(),
                    appearanceNotes: newNotes.trim(),
                },
            });
            setNewName("");
            setNewOutfit("");
            setNewNotes("");
            setCreateOpen(false);
            await onRefresh();
            message.success(`已创建角色卡「${cleanName}」`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "创建角色失败");
        } finally {
            setCreating(false);
        }
    };

    const handleUploadTurnaround = async (file: File) => {
        if (!liveEditingAsset) return;
        setBusyAction(true);
        try {
            const uploaded = await uploadResourceFile(file, "image");
            const existing = liveEditingAsset.character?.representations || [];
            const filtered = existing
                .filter((item) => item.role !== selectedRole)
                .map((item) => ({ role: item.role, resourceId: item.resourceId }));
            filtered.push({ role: selectedRole, resourceId: uploaded.id });
            await replaceCharacterRepresentations(detail.project.id, liveEditingAsset.id, filtered);
            await onRefresh();
            message.success(`已锁定「${liveEditingAsset.title}」定妆图`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "上传失败");
        } finally {
            setBusyAction(false);
        }
    };

    const handleSaveAnchor = async () => {
        if (!liveEditingAsset) return;
        setBusyAction(true);
        try {
            const existingDef = liveEditingAsset.character?.definition || {};
            await updateProjectCharacter(detail.project.id, liveEditingAsset.id, {
                name: liveEditingAsset.title,
                definition: { ...existingDef, wardrobeAnchor: costumeDraft.trim() },
            });
            await onRefresh();
            message.success("已更新服装锚点");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "更新失败");
        } finally {
            setBusyAction(false);
        }
    };

    const handleBindVoice = async (voiceProfileId?: string) => {
        if (!liveEditingAsset) return;
        setBusyAction(true);
        try {
            if (!voiceProfileId) {
                await clearCharacterVoice(detail.project.id, liveEditingAsset.id);
                await onRefresh();
                message.success("已清除角色音色绑定");
            } else {
                await setCharacterVoice(detail.project.id, liveEditingAsset.id, {
                    voiceProfileId,
                    instructions: voiceNotesDraft.trim(),
                });
                await onRefresh();
                message.success("已更新专属配音音色");
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "更新音色失败");
        } finally {
            setBusyAction(false);
        }
    };

    const handleSaveVoiceNotes = async () => {
        if (!liveEditingAsset) return;
        const boundVoiceId = liveEditingAsset.character?.voice?.profile.id;
        if (!boundVoiceId) {
            message.warning("请先选择配音音色，再保存语气说明");
            return;
        }
        await handleBindVoice(boundVoiceId);
    };

    const handleBumpVersion = async () => {
        if (!liveEditingAsset) return;
        setBusyAction(true);
        try {
            const existingDef = liveEditingAsset.character?.definition || {};
            await createAssetVersion(detail.project.id, liveEditingAsset.id, {
                definitionJson: JSON.stringify({ ...existingDef, wardrobeAnchor: costumeDraft.trim() }),
                note: "角色定妆升版",
            });
            await onRefresh();
            message.success(`已为「${liveEditingAsset.title}」生成新版本`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "升版失败");
        } finally {
            setBusyAction(false);
        }
    };

    return (
        <section className="sds-cast-strip sds-drawer-scope" aria-label="角色卡与剧本状态">
            <div className="sds-cast-head">
                <div className="sds-inline-actions">
                    <span className="sds-section-label">角色与音色 ({characters.length})</span>
                    <Button size="small" icon={<Plus className="size-3.5" />} onClick={() => setCreateOpen(true)}>
                        添加角色
                    </Button>
                    {staleReport.staleShots.length > 0 ? (
                        <Tag color="warning" className="sds-compact-tag">
                            <AlertTriangle className="size-3 inline mr-1" />
                            {staleReport.staleShots.length} 镜需刷新首帧
                        </Tag>
                    ) : null}
                </div>

                <button type="button" className="sds-script-trigger" onClick={onOpenScriptDrawer}>
                    <FileText className="size-3.5" aria-hidden="true" />
                    <span className="sds-tabular">
                        剧本与预检 ({activeUnit?.wordCount ?? activeUnit?.sourceText?.length ?? 0}字 · 开场 {hookDiag.score}分)
                    </span>
                    {!hookDiag.passed || pitfallCount > 0 ? (
                        <span className="sds-warn-dot" title="前 3 秒或文案存在优化建议" />
                    ) : null}
                </button>
            </div>

            <div className="sds-cast-row">
                {characters.map((asset) => {
                    const card = asset.character;
                    const primaryRep = card?.representations?.find((item) => item.role === "primary") || card?.representations?.[0];
                    const ready = card?.visualStatus === "ready" || card?.visualStatus === "partial";
                    const hasVoice = Boolean(card?.voice?.profile);
                    return (
                        <button
                            key={asset.id}
                            type="button"
                            className="sds-cast-chip"
                            onClick={() => setEditingAsset(asset)}
                        >
                            <div className="sds-cast-avatar">
                                {primaryRep?.resourceId ? (
                                    <CachedResourceImage
                                        storageKey={`resource:${primaryRep.resourceId}`}
                                        alt={asset.title}
                                        className="sds-cast-img"
                                    />
                                ) : (
                                    <span>{asset.title.slice(0, 1) || "角"}</span>
                                )}
                            </div>
                            <div className="sds-cast-meta">
                                <div className="sds-cast-name-row">
                                    <strong>{asset.title}</strong>
                                    <span className="sds-cast-ver">v{card?.version ?? asset.versionCount ?? 1}</span>
                                </div>
                                <div className="sds-cast-sub-row">
                                    <span className={ready ? "sds-status-ready" : "sds-status-muted"}>
                                        {ready ? "已定妆" : "待定妆"}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    {hasVoice ? (
                                        <span className="sds-status-ready">
                                            <Volume2 className="size-3 inline mr-0.5" />
                                            {card?.voice?.profile.name}
                                        </span>
                                    ) : (
                                        <span className="sds-status-muted">
                                            <VolumeX className="size-3 inline mr-0.5" />
                                            未绑音色
                                        </span>
                                    )}
                                </div>
                            </div>
                        </button>
                    );
                })}

                {characters.length === 0 ? (
                    <button type="button" className="sds-cast-empty-pill" onClick={() => setCreateOpen(true)}>
                        <UserRound className="size-3.5" aria-hidden="true" />
                        <span>点击添加主角定妆卡，或在右侧让 Agent 自动提取全剧角色</span>
                    </button>
                ) : null}
            </div>

            <AppModal
                open={createOpen}
                onCancel={() => setCreateOpen(false)}
                title="新建角色卡"
                footer={null}
                width={440}
            >
                <div className="sds-modal-form">
                    <label className="sds-field">
                        <span>角色名称</span>
                        <Input
                            placeholder="如：沈清"
                            value={newName}
                            onChange={(event) => setNewName(event.target.value)}
                        />
                    </label>
                    <label className="sds-field">
                        <span>固定服装关键词（防换镜走形）</span>
                        <Input
                            placeholder="如：白色真丝晚礼服，翡翠耳坠"
                            value={newOutfit}
                            onChange={(event) => setNewOutfit(event.target.value)}
                        />
                    </label>
                    <label className="sds-field">
                        <span>外貌与气质描述</span>
                        <Input
                            placeholder="如：25岁，清冷眼神凌厉，黑色长卷发"
                            value={newNotes}
                            onChange={(event) => setNewNotes(event.target.value)}
                        />
                    </label>
                    <div className="sds-modal-footer">
                        <Button onClick={() => setCreateOpen(false)}>取消</Button>
                        <Button type="primary" loading={creating} onClick={() => void handleCreateCharacter()}>
                            保存角色卡
                        </Button>
                    </div>
                </div>
            </AppModal>

            <AppModal
                open={Boolean(liveEditingAsset)}
                onCancel={() => setEditingAsset(null)}
                title={liveEditingAsset ? `${liveEditingAsset.title} · 角色定妆与音色` : "角色设置"}
                footer={null}
                width={520}
            >
                {liveEditingAsset ? (
                    <div className="sds-modal-form">
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/*"
                            style={{ display: "none" }}
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                event.target.value = "";
                                if (file) void handleUploadTurnaround(file);
                            }}
                        />

                        <div className="sds-char-editor-top">
                            <div className="sds-char-preview-box">
                                {(liveEditingAsset.character?.representations?.[0]?.resourceId) ? (
                                    <CachedResourceImage
                                        storageKey={`resource:${liveEditingAsset.character.representations[0].resourceId}`}
                                        alt={liveEditingAsset.title}
                                        className="sds-char-preview-img"
                                    />
                                ) : (
                                    <UserRound className="size-7" aria-hidden="true" />
                                )}
                            </div>
                            <div className="sds-char-editor-controls">
                                <div className="sds-inline-actions">
                                    <Select
                                        size="small"
                                        value={selectedRole}
                                        onChange={setSelectedRole}
                                        options={[...REPRESENTATION_ROLES]}
                                        style={{ minWidth: 140 }}
                                    />
                                    <Button
                                        size="small"
                                        icon={<ImagePlus className="size-3.5" />}
                                        loading={busyAction}
                                        onClick={() => fileInputRef.current?.click()}
                                    >
                                        上传定妆图
                                    </Button>
                                </div>
                                <Button
                                    size="small"
                                    type="primary"
                                    ghost
                                    icon={<Sparkles className="size-3.5" />}
                                    onClick={() => {
                                        onAskAgentTurnaround(liveEditingAsset.title, costumeDraft);
                                        setEditingAsset(null);
                                    }}
                                >
                                    让 Agent 生成定妆三视图
                                </Button>
                            </div>
                        </div>

                        <label className="sds-field">
                            <span>固定服装锚点（变更后建议升版提醒旧分镜）</span>
                            <div className="sds-inline-actions">
                                <Input
                                    value={costumeDraft}
                                    onChange={(event) => setCostumeDraft(event.target.value)}
                                    placeholder="如：黑色风衣、银色项链"
                                />
                                <Button loading={busyAction} onClick={() => void handleSaveAnchor()}>
                                    保存锚点
                                </Button>
                            </div>
                        </label>

                        <label className="sds-field">
                            <span>专属配音音色与语气</span>
                            <div className="sds-inline-actions">
                                <Select
                                    allowClear
                                    disabled={busyAction}
                                    loading={voicesLoading}
                                    placeholder="选择音色"
                                    style={{ flex: 1 }}
                                    value={liveEditingAsset.character?.voice?.profile.id}
                                    options={voiceProfiles.map((p) => ({
                                        value: p.id,
                                        label: `${p.name} · ${p.timbre}`,
                                    }))}
                                    onChange={(val) => {
                                        void handleBindVoice(val || undefined);
                                    }}
                                />
                            </div>
                            <div className="sds-inline-actions">
                                <Input
                                    value={voiceNotesDraft}
                                    onChange={(event) => setVoiceNotesDraft(event.target.value)}
                                    placeholder="语气说明：冷冽克制、关键句放慢"
                                />
                                <Button
                                    loading={busyAction}
                                    disabled={!liveEditingAsset.character?.voice?.profile.id}
                                    onClick={() => void handleSaveVoiceNotes()}
                                >
                                    保存语气
                                </Button>
                            </div>
                        </label>

                        <div className="sds-modal-footer">
                            <Button loading={busyAction} onClick={() => void handleBumpVersion()}>
                                定稿升版 (v{(liveEditingAsset.character?.version ?? 1) + 1})
                            </Button>
                            <Button type="primary" onClick={() => setEditingAsset(null)}>
                                完成
                            </Button>
                        </div>
                    </div>
                ) : null}
            </AppModal>
        </section>
    );
}
