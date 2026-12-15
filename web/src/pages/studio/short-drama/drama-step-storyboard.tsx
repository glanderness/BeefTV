import { App, Button, Input, Select } from "antd";
import { Clapperboard, Film, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { EmptyState } from "@/components/ui/product/empty-state";
import {
    createProjectShot,
    createShotRevision,
    deleteProjectShot,
    type ProjectDetail,
    type ProjectShot,
    type ProjectUnit,
    type ShotArtifact,
    type ShotRevision,
} from "@/services/api/projects";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";
import { findStaleShots, recommendModelForShot } from "./drama-diagnostics";
import {
    StoryboardShotCard,
    classifyShotFunnelStage,
    type FunnelStageKey,
    type ShotDraftEdit,
} from "./drama-shot-card";

type DramaStepStoryboardProps = {
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    onSelectUnit: (unitId: string) => void;
    onRefresh: () => Promise<void>;
    onGoNextStep: () => void;
};

export function DramaStepStoryboard({
    detail,
    activeUnit,
    onSelectUnit,
    onRefresh,
    onGoNextStep,
}: DramaStepStoryboardProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();

    const [funnelTab, setFunnelTab] = useState<FunnelStageKey>("all");
    const [editingShotId, setEditingShotId] = useState<string | null>(null);
    const [editDraft, setEditDraft] = useState<ShotDraftEdit | null>(null);
    const [savingShotId, setSavingShotId] = useState<string | null>(null);
    const [confirmDeleteShotId, setConfirmDeleteShotId] = useState<string | null>(null);
    const [creatingShot, setCreatingShot] = useState(false);
    const [newShotTitle, setNewShotTitle] = useState("");
    const [newShotDesc, setNewShotDesc] = useState("");
    const [openingCanvas, setOpeningCanvas] = useState(false);

    const revisionById = useMemo(
        () => new Map(detail.shotRevisions.map((rev) => [rev.id, rev])),
        [detail.shotRevisions],
    );
    const artifactsByShotId = useMemo(() => {
        const map = new Map<string, ShotArtifact[]>();
        for (const art of detail.shotArtifacts) {
            const list = map.get(art.shotId) ?? [];
            list.push(art);
            map.set(art.shotId, list);
        }
        return map;
    }, [detail.shotArtifacts]);

    const staleReport = useMemo(() => findStaleShots(detail), [detail]);
    const staleByShotId = useMemo(
        () => new Map(staleReport.staleShots.map((item) => [item.shotId, item])),
        [staleReport.staleShots],
    );

    const unitShots = useMemo(() => {
        const list = activeUnit
            ? detail.shots.filter((shot) => shot.unitId === activeUnit.id)
            : detail.shots;
        return list.slice().sort((a, b) => a.position - b.position);
    }, [activeUnit, detail.shots]);

    const stageCounts = useMemo(() => {
        const counts: Record<FunnelStageKey, number> = {
            all: unitShots.length,
            keyframe_pending: 0,
            trial_480p: 0,
            ready_upscale: 0,
            finalized: 0,
        };
        for (const shot of unitShots) {
            const stage = classifyShotFunnelStage(shot, artifactsByShotId.get(shot.id) ?? []);
            counts[stage] += 1;
        }
        return counts;
    }, [artifactsByShotId, unitShots]);

    const visibleShots = useMemo(() => {
        if (funnelTab === "all") return unitShots;
        return unitShots.filter(
            (shot) => classifyShotFunnelStage(shot, artifactsByShotId.get(shot.id) ?? []) === funnelTab,
        );
    }, [artifactsByShotId, funnelTab, unitShots]);

    const startEditShot = (shot: ProjectShot, rev: ShotRevision | undefined) => {
        setEditingShotId(shot.id);
        setEditDraft({
            plotDescription: rev?.plotDescription || shot.description,
            action: rev?.action || "",
            dialogue: rev?.dialogue || "",
            shotSize: rev?.shotSize || "中景",
            cameraMovement: rev?.cameraMovement || "固定机位",
            durationSec: Math.max(1, Math.round((rev?.durationMs || shot.durationMs || 4000) / 1000)),
            imagePrompt: rev?.imagePrompt || "",
            videoPrompt: rev?.videoPrompt || "",
        });
    };

    const handleSaveShotRevision = async (shotId: string) => {
        if (!editDraft) return;
        if (!editDraft.plotDescription.trim()) {
            message.warning("画面描述不能为空");
            return;
        }
        setSavingShotId(shotId);
        try {
            await createShotRevision(detail.project.id, shotId, {
                plotDescription: editDraft.plotDescription.trim(),
                action: editDraft.action.trim(),
                dialogue: editDraft.dialogue.trim(),
                shotSize: editDraft.shotSize.trim(),
                cameraMovement: editDraft.cameraMovement.trim(),
                durationMs: Math.max(1000, Math.round(editDraft.durationSec * 1000)),
                imagePrompt: editDraft.imagePrompt.trim(),
                videoPrompt: editDraft.videoPrompt.trim(),
            });
            setEditingShotId(null);
            setEditDraft(null);
            await onRefresh();
            message.success("已保存分镜修订版本");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存分镜修订失败");
        } finally {
            setSavingShotId(null);
        }
    };

    const handleAddShot = async () => {
        if (!activeUnit) return;
        const title = newShotTitle.trim() || `第 ${unitShots.length + 1} 镜`;
        const desc = newShotDesc.trim();
        if (!desc) {
            message.warning("请输入镜头画面描述");
            return;
        }
        setCreatingShot(true);
        try {
            await createProjectShot(detail.project.id, {
                unitId: activeUnit.id,
                title,
                description: desc,
                position: unitShots.length,
                durationMs: 4000,
                status: "draft",
                revision: {
                    plotDescription: desc,
                    action: desc,
                    shotSize: "中景",
                    cameraMovement: "微推静止",
                    durationMs: 4000,
                    imagePrompt: `电影质感首帧，${desc}`,
                    videoPrompt: `微推镜头，${desc}`,
                },
            });
            setNewShotTitle("");
            setNewShotDesc("");
            await onRefresh();
            message.success(`已新增镜头「${title}」`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "新增镜头失败");
        } finally {
            setCreatingShot(false);
        }
    };

    const handleDeleteShot = async (shotId: string) => {
        try {
            await deleteProjectShot(detail.project.id, shotId);
            setConfirmDeleteShotId(null);
            await onRefresh();
            message.success("已删除镜头");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "删除镜头失败");
        }
    };

    const handleOpenCanvas = async () => {
        setOpeningCanvas(true);
        try {
            const path = await openOrCreateCanvasForUnit(detail, activeUnit);
            void navigate(path);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "打开无限画布失败");
        } finally {
            setOpeningCanvas(false);
        }
    };

    const upscaleRec = recommendModelForShot("upscale_2x");
    const funnelTabs: Array<{ key: FunnelStageKey; label: string }> = [
        { key: "all", label: `全部镜头 (${stageCounts.all})` },
        { key: "keyframe_pending", label: `首帧待确认 (${stageCounts.keyframe_pending})` },
        { key: "trial_480p", label: `480p 试样中 (${stageCounts.trial_480p})` },
        { key: "ready_upscale", label: `待 2× 超分 (${stageCounts.ready_upscale})` },
        { key: "finalized", label: `已定稿 (${stageCounts.finalized})` },
    ];

    return (
        <div className="sds-storyboard-stack">
            <section className="sds-panel">
                <div className="sds-panel-header">
                    <div>
                        <h2 className="sds-panel-title">分镜批产看板与 480p → 2× 超分漏斗</h2>
                        <p className="sds-panel-desc">
                            先确认首帧（gpt-image-2.5 / 2.6），再用 480p 低清试样（seedance-2.5 / minimax-h3-beeftv），过关后勾选 {upscaleRec.primaryModel} 2× 升清 1080p。
                        </p>
                    </div>
                    <div className="sds-inline-actions">
                        <Select
                            size="small"
                            value={activeUnit?.id}
                            options={detail.units.map((u) => ({ value: u.id, label: u.title }))}
                            onChange={onSelectUnit}
                            style={{ minWidth: 160 }}
                            placeholder="选择分集"
                        />
                        <Button type="primary" icon={<Clapperboard className="size-3.5" />} loading={openingCanvas} onClick={() => void handleOpenCanvas()}>
                            在无限画布中精修
                        </Button>
                        <Button onClick={onGoNextStep}>下一步：时间线与过审</Button>
                    </div>
                </div>

                <div className="sds-funnel-tabs" role="tablist" aria-label="成本漏斗阶段筛选">
                    {funnelTabs.map((tab) => (
                        <button
                            key={tab.key}
                            type="button"
                            role="tab"
                            aria-selected={funnelTab === tab.key}
                            data-state={funnelTab === tab.key ? "active" : "idle"}
                            className="sds-tab-btn"
                            onClick={() => setFunnelTab(tab.key)}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>

                <div className="sds-add-shot-bar">
                    <Input
                        size="small"
                        value={newShotTitle}
                        placeholder="镜头标题（可选，如：镜5·推门对峙）"
                        onChange={(event) => setNewShotTitle(event.target.value)}
                        style={{ maxWidth: 220 }}
                    />
                    <Input
                        size="small"
                        value={newShotDesc}
                        placeholder="输入新增镜头画面描述..."
                        onChange={(event) => setNewShotDesc(event.target.value)}
                        onPressEnter={() => void handleAddShot()}
                    />
                    <Button size="small" icon={<Plus className="size-3.5" />} loading={creatingShot} disabled={!activeUnit} onClick={() => void handleAddShot()}>
                        新增镜头
                    </Button>
                </div>
            </section>

            {visibleShots.length === 0 ? (
                <EmptyState
                    icon={Film}
                    title={unitShots.length === 0 ? "本集还没有分镜" : "当前漏斗阶段暂无镜头"}
                    description={
                        unitShots.length === 0
                            ? "回到 Step 1 点击「同步分镜到本集」，或直接在上方新增单个镜头。"
                            : "切换上方漏斗标签，或进入无限画布生成首帧与 480p 试样。"
                    }
                />
            ) : (
                <div className="sds-shot-list">
                    {visibleShots.map((shot, idx) => {
                        const rev = shot.currentRevisionId ? revisionById.get(shot.currentRevisionId) : undefined;
                        return (
                            <StoryboardShotCard
                                key={shot.id}
                                shot={shot}
                                index={idx}
                                revision={rev}
                                artifacts={artifactsByShotId.get(shot.id) ?? []}
                                staleInfo={staleByShotId.get(shot.id)}
                                upscaleModel={upscaleRec.primaryModel}
                                isEditing={editingShotId === shot.id && editDraft !== null}
                                editDraft={editDraft}
                                saving={savingShotId === shot.id}
                                confirmingDelete={confirmDeleteShotId === shot.id}
                                onToggleEdit={() => (editingShotId === shot.id ? setEditingShotId(null) : startEditShot(shot, rev))}
                                onEditChange={setEditDraft}
                                onSaveEdit={() => void handleSaveShotRevision(shot.id)}
                                onCancelEdit={() => setEditingShotId(null)}
                                onRequestDelete={() => setConfirmDeleteShotId(shot.id)}
                                onConfirmDelete={() => void handleDeleteShot(shot.id)}
                                onCancelDelete={() => setConfirmDeleteShotId(null)}
                            />
                        );
                    })}
                </div>
            )}
        </div>
    );
}
