import { App, Button, Input, Select, Tag } from "antd";
import { AlertTriangle, ImagePlus, Layers, Plus, Sparkles, UserRound } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { EmptyState } from "@/components/ui/product/empty-state";
import {
    clearCharacterVoice,
    createAssetVersion,
    createProjectCharacter,
    linkProjectAsset,
    listVoiceProfiles,
    replaceCharacterRepresentations,
    setCharacterVoice,
    updateProjectCharacter,
    type ProjectAsset,
    type ProjectDetail,
    type VoiceProfile,
} from "@/services/api/projects";
import { uploadResourceFile } from "@/services/api/resources";
import { CharacterBibleCard } from "./drama-bible-character-card";
import { findStaleShots, recommendModelForShot } from "./drama-diagnostics";

type DramaStepBibleProps = {
    detail: ProjectDetail;
    onRefresh: () => Promise<void>;
    onJumpToStep3: () => void;
};

export function DramaStepBible({ detail, onRefresh, onJumpToStep3 }: DramaStepBibleProps) {
    const { message } = App.useApp();
    const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>([]);
    const [voicesLoading, setVoicesLoading] = useState(false);

    const [newCharName, setNewCharName] = useState("");
    const [newCharCostume, setNewCharCostume] = useState("");
    const [newCharAppearance, setNewCharAppearance] = useState("");
    const [creatingChar, setCreatingChar] = useState(false);

    const [activeCategoryTab, setActiveCategoryTab] = useState<"character" | "scene_prop">("character");
    const [selectedRoleByAsset, setSelectedRoleByAsset] = useState<Record<string, string>>({});
    const [costumeDraftByAsset, setCostumeDraftByAsset] = useState<Record<string, string>>({});
    const [voiceInstructionsByAsset, setVoiceInstructionsByAsset] = useState<Record<string, string>>({});
    const [busyAssetId, setBusyAssetId] = useState<string | null>(null);

    const charUploadInputRef = useRef<HTMLInputElement>(null);
    const charUploadTargetRef = useRef<{ asset: ProjectAsset; role: string } | null>(null);
    const sceneUploadInputRef = useRef<HTMLInputElement>(null);
    const [sceneUploadCategory, setSceneUploadCategory] = useState<"environment" | "prop">("environment");

    useEffect(() => {
        const controller = new AbortController();
        setVoicesLoading(true);
        listVoiceProfiles(controller.signal)
            .then((res) => setVoiceProfiles(res.profiles || []))
            .catch(() => undefined)
            .finally(() => setVoicesLoading(false));
        return () => controller.abort();
    }, []);

    const staleReport = useMemo(() => findStaleShots(detail), [detail]);
    const characterAssets = useMemo(
        () => detail.assets.filter((asset) => asset.category === "character" || Boolean(asset.character)),
        [detail.assets],
    );
    const scenePropAssets = useMemo(
        () => detail.assets.filter((asset) => asset.category !== "character" && !asset.character),
        [detail.assets],
    );

    const heroModelRec = recommendModelForShot("hero_turnaround");
    const routineModelRec = recommendModelForShot("routine_keyframe");
    const alphaModelRec = recommendModelForShot("transparent_layer");

    const handleCreateCharacter = async () => {
        const name = newCharName.trim();
        if (!name) {
            message.warning("请输入角色名称");
            return;
        }
        setCreatingChar(true);
        try {
            await createProjectCharacter(detail.project.id, {
                name,
                definition: {
                    costumeKeywords: newCharCostume.trim(),
                    appearance: newCharAppearance.trim(),
                    lockedModelHint: heroModelRec.primaryModel,
                },
            });
            setNewCharName("");
            setNewCharCostume("");
            setNewCharAppearance("");
            await onRefresh();
            message.success(`已创建角色卡「${name}」`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "创建角色失败");
        } finally {
            setCreatingChar(false);
        }
    };

    const handleSaveCharacterDefinition = async (asset: ProjectAsset) => {
        const currentDef = asset.character?.definition || {};
        const costume = (costumeDraftByAsset[asset.id] ?? String(currentDef.costumeKeywords || "")).trim();
        setBusyAssetId(asset.id);
        try {
            await updateProjectCharacter(detail.project.id, asset.id, {
                name: asset.title,
                definition: { ...currentDef, costumeKeywords: costume },
            });
            await onRefresh();
            message.success(`已更新「${asset.title}」固定服装锚点（版本已递增）`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "更新角色设定失败");
        } finally {
            setBusyAssetId(null);
        }
    };

    const handleBumpAssetVersion = async (asset: ProjectAsset) => {
        const currentDef = asset.character?.definition || {};
        const costume = (costumeDraftByAsset[asset.id] ?? String(currentDef.costumeKeywords || "")).trim();
        setBusyAssetId(asset.id);
        try {
            await createAssetVersion(detail.project.id, asset.id, {
                prompt: costume,
                definitionJson: JSON.stringify({ ...currentDef, costumeKeywords: costume }),
                note: "短剧工作室定稿升版",
            });
            await onRefresh();
            message.success(`「${asset.title}」已生成新版本记录`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "资产升版失败");
        } finally {
            setBusyAssetId(null);
        }
    };

    const handleBindVoice = async (asset: ProjectAsset, voiceProfileId: string) => {
        if (!voiceProfileId) return;
        setBusyAssetId(asset.id);
        try {
            const instructions = (
                voiceInstructionsByAsset[asset.id] ??
                asset.character?.voice?.instructions ??
                ""
            ).trim();
            await setCharacterVoice(detail.project.id, asset.id, { voiceProfileId, instructions });
            await onRefresh();
            message.success(`已为「${asset.title}」锁定专属音色`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "绑定音色失败");
        } finally {
            setBusyAssetId(null);
        }
    };

    const handleClearVoice = async (asset: ProjectAsset) => {
        setBusyAssetId(asset.id);
        try {
            await clearCharacterVoice(detail.project.id, asset.id);
            await onRefresh();
            message.success(`已解绑「${asset.title}」音色`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "解绑音色失败");
        } finally {
            setBusyAssetId(null);
        }
    };

    const triggerCharacterImageUpload = (asset: ProjectAsset) => {
        const role = selectedRoleByAsset[asset.id] || "primary";
        charUploadTargetRef.current = { asset, role };
        charUploadInputRef.current?.click();
    };

    const handleCharacterFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        const target = charUploadTargetRef.current;
        if (!file || !target) return;

        setBusyAssetId(target.asset.id);
        try {
            const resource = await uploadResourceFile(file, "image");
            const existingReps = target.asset.character?.representations || [];
            const merged: Array<{ role: string; resourceId: string; metadata?: Record<string, unknown> }> = existingReps
                .filter((rep) => rep.role !== target.role)
                .map((rep) => ({ role: rep.role, resourceId: rep.resourceId, metadata: { source: "studio" } }));
            merged.push({
                role: target.role,
                resourceId: resource.id,
                metadata: { source: "studio_upload", fileName: file.name },
            });
            await replaceCharacterRepresentations(detail.project.id, target.asset.id, merged);
            await onRefresh();
            message.success(`已更新「${target.asset.title}」${target.role} 视角母图`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "上传角色母图失败");
        } finally {
            setBusyAssetId(null);
            charUploadTargetRef.current = null;
        }
    };

    const handleScenePropFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;

        setBusyAssetId("scene-upload");
        try {
            const resource = await uploadResourceFile(file, "image");
            await linkProjectAsset(detail.project.id, {
                assetId: resource.id,
                category: sceneUploadCategory,
                title: file.name.replace(/\.[^.]+$/, "") || "场景母图",
                source: "uploaded",
            });
            await onRefresh();
            message.success(`已导入${sceneUploadCategory === "environment" ? "场景" : "道具"}母图`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "导入资产母图失败");
        } finally {
            setBusyAssetId(null);
        }
    };

    return (
        <div className="sds-bible-stack">
            <input ref={charUploadInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => void handleCharacterFileSelected(e)} />
            <input ref={sceneUploadInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => void handleScenePropFileSelected(e)} />

            {staleReport.staleShots.length > 0 ? (
                <div className="sds-stale-banner" role="alert">
                    <div className="sds-stale-banner-copy">
                        <AlertTriangle className="size-4 shrink-0 text-amber-500" />
                        <div>
                            <strong>版本漂移告警（Stale Shot Guard）：有 {staleReport.staleShots.length} 个分镜仍绑定旧版角色卡或过期产物</strong>
                            <p>
                                受影响镜头：
                                {staleReport.staleShots.slice(0, 4).map((item) => item.shotTitle).join("、")}
                                {staleReport.staleShots.length > 4 ? ` 等 ${staleReport.staleShots.length} 个` : ""}
                            </p>
                        </div>
                    </div>
                    <Button type="primary" size="small" onClick={onJumpToStep3}>
                        前往 Step 3 重拍首帧
                    </Button>
                </div>
            ) : (
                <div className="sds-model-guide-bar">
                    <div className="sds-model-chip"><Sparkles className="size-3.5 shrink-0" /><span>定妆三视图：{heroModelRec.primaryModel}</span></div>
                    <div className="sds-model-chip"><Layers className="size-3.5 shrink-0" /><span>常规场景母图：{routineModelRec.primaryModel}</span></div>
                    <div className="sds-model-chip"><span>仅透明贴片拆层：{alphaModelRec.primaryModel}</span></div>
                </div>
            )}

            <div className="sds-bible-toolbar">
                <div className="sds-segmented-tabs" role="tablist" aria-label="资产圣经分类">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeCategoryTab === "character"}
                        data-state={activeCategoryTab === "character" ? "active" : "idle"}
                        className="sds-tab-btn"
                        onClick={() => setActiveCategoryTab("character")}
                    >
                        <UserRound className="size-3.5" />
                        <span>角色与音色圣经（{characterAssets.length}）</span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeCategoryTab === "scene_prop"}
                        data-state={activeCategoryTab === "scene_prop" ? "active" : "idle"}
                        className="sds-tab-btn"
                        onClick={() => setActiveCategoryTab("scene_prop")}
                    >
                        <Layers className="size-3.5" />
                        <span>场景与道具母图（{scenePropAssets.length}）</span>
                    </button>
                </div>
            </div>

            {activeCategoryTab === "character" ? (
                <>
                    <section className="sds-panel">
                        <div className="sds-panel-header">
                            <div>
                                <h2 className="sds-panel-title">新建角色卡并锁定服装锚点</h2>
                                <p className="sds-panel-desc">
                                    每个主要角色建议锁定「一手三视图母图（{heroModelRec.primaryModel}）+ 专属 TTS 音色 + 固定服装关键词」。
                                </p>
                            </div>
                        </div>
                        <div className="sds-character-create-row">
                            <Input value={newCharName} placeholder="角色名（如：沈清）" onChange={(e) => setNewCharName(e.target.value)} />
                            <Input value={newCharCostume} placeholder="固定服装关键词（如：黑色羊绒大衣，珍珠耳钉）" onChange={(e) => setNewCharCostume(e.target.value)} />
                            <Input value={newCharAppearance} placeholder="人设/面容描述（如：26岁，清冷御姐）" onChange={(e) => setNewCharAppearance(e.target.value)} />
                            <Button type="primary" icon={<Plus className="size-3.5" />} loading={creatingChar} onClick={() => void handleCreateCharacter()}>
                                新建角色卡
                            </Button>
                        </div>
                    </section>

                    {characterAssets.length === 0 ? (
                        <EmptyState icon={UserRound} title="还没有角色卡" description="先创建主角与反派角色卡，锁定三视图与专属 TTS 音色后再跑分镜。" />
                    ) : (
                        <div className="sds-character-grid">
                            {characterAssets.map((asset) => (
                                <CharacterBibleCard
                                    key={asset.id}
                                    asset={asset}
                                    heroModel={heroModelRec.primaryModel}
                                    voiceProfiles={voiceProfiles}
                                    voicesLoading={voicesLoading}
                                    selectedRole={selectedRoleByAsset[asset.id] || "primary"}
                                    costumeValue={costumeDraftByAsset[asset.id] ?? String(asset.character?.definition?.costumeKeywords || "")}
                                    voiceInstructions={voiceInstructionsByAsset[asset.id] ?? asset.character?.voice?.instructions ?? ""}
                                    busy={busyAssetId === asset.id}
                                    onSelectRole={(role) => setSelectedRoleByAsset((prev) => ({ ...prev, [asset.id]: role }))}
                                    onCostumeChange={(value) => setCostumeDraftByAsset((prev) => ({ ...prev, [asset.id]: value }))}
                                    onVoiceInstructionsChange={(value) => setVoiceInstructionsByAsset((prev) => ({ ...prev, [asset.id]: value }))}
                                    onTriggerUpload={() => triggerCharacterImageUpload(asset)}
                                    onSaveDefinition={() => void handleSaveCharacterDefinition(asset)}
                                    onBumpVersion={() => void handleBumpAssetVersion(asset)}
                                    onBindVoice={(voiceProfileId) => void handleBindVoice(asset, voiceProfileId)}
                                    onClearVoice={() => void handleClearVoice(asset)}
                                />
                            ))}
                        </div>
                    )}
                </>
            ) : (
                <section className="sds-panel">
                    <div className="sds-panel-header">
                        <div>
                            <h2 className="sds-panel-title">场景与道具母图圣经</h2>
                            <p className="sds-panel-desc">日常场景母图首选 {routineModelRec.primaryModel}；仅透明底贴片拆层走 {alphaModelRec.primaryModel}。</p>
                        </div>
                        <div className="sds-inline-actions">
                            <Select
                                size="small"
                                value={sceneUploadCategory}
                                options={[{ value: "environment", label: "导入为场景" }, { value: "prop", label: "导入为道具" }]}
                                onChange={setSceneUploadCategory}
                                style={{ width: 130 }}
                            />
                            <Button type="primary" size="small" icon={<ImagePlus className="size-3.5" />} loading={busyAssetId === "scene-upload"} onClick={() => sceneUploadInputRef.current?.click()}>
                                上传母图
                            </Button>
                        </div>
                    </div>

                    {scenePropAssets.length === 0 ? (
                        <EmptyState icon={Layers} title="暂无场景或道具母图" description="可上传固定布景图或道具参考图，确保全集跨镜头背景统一。" />
                    ) : (
                        <div className="sds-scene-grid">
                            {scenePropAssets.map((asset) => (
                                <article key={asset.id} className="sds-scene-card">
                                    <div className="sds-scene-thumb-wrap">
                                        {asset.storageKey ? (
                                            <CachedResourceImage storageKey={asset.storageKey} previewSize={256} alt={asset.title} className="sds-scene-thumb" />
                                        ) : (
                                            <div className="sds-character-thumb-placeholder"><Layers className="size-5" /></div>
                                        )}
                                    </div>
                                    <div className="sds-scene-meta">
                                        <strong className="truncate">{asset.title}</strong>
                                        <div className="sds-inline-actions">
                                            <Tag>{asset.category === "prop" ? "道具" : "场景"}</Tag>
                                            <span className="sds-muted-stat">v{asset.versionCount || 1}</span>
                                        </div>
                                    </div>
                                </article>
                            ))}
                        </div>
                    )}
                </section>
            )}
        </div>
    );
}
