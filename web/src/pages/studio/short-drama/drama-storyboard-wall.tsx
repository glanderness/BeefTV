import { App, Button, Input, InputNumber, Popover, Tag } from "antd";
import {
    AlertTriangle,
    CheckCircle2,
    Clapperboard,
    Edit3,
    Film,
    ImagePlus,
    Layers,
    Plus,
    SlidersHorizontal,
    Sparkles,
    Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { AppModal } from "@/components/ui/product/app-modal";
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
import { recommendModelForShot, type StaleShotsReport } from "./drama-diagnostics";

const { TextArea } = Input;

export type FunnelStageKey = "all" | "keyframe_pending" | "trial_480p" | "ready_upscale" | "finalized";

export function classifyShotFunnelStage(
    shot: ProjectShot,
    artifacts: ShotArtifact[],
): Exclude<FunnelStageKey, "all"> {
    const readyArts = artifacts.filter((item) => item.status === "ready");
    const hasUpscaled = readyArts.some((item) => {
        if (item.type !== "video" && item.type !== "delivery") return false;
        if (item.type === "delivery") return true;
        try {
            const parsed = JSON.parse(item.metadataJson || "{}") as Record<string, unknown>;
            const tag = String(parsed.resolution || parsed.quality || "").toLowerCase();
            return tag.includes("1080") || tag.includes("2x") || tag.includes("upscale");
        } catch {
            return false;
        }
    });
    if (shot.status === "completed" || hasUpscaled) return "finalized";
    if (readyArts.some((item) => item.type === "video")) return "ready_upscale";
    const hasKeyframe = readyArts.some(
        (item) => item.type === "start_frame" || item.type === "storyboard" || item.type === "action_board",
    );
    if (hasKeyframe || shot.status === "running" || shot.status === "review") return "trial_480p";
    return "keyframe_pending";
}

type ShotEditDraft = {
    plotDescription: string;
    dialogue: string;
    shotSize: string;
    cameraMovement: string;
    durationSec: number;
    imagePrompt: string;
    videoPrompt: string;
};

type DramaStoryboardWallProps = {
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    staleReport: StaleShotsReport;
    openingCanvas: boolean;
    onRefresh: () => Promise<void>;
    onOpenScriptDrawer: () => void;
    onOpenCanvas: () => void;
    onAskAgentShot: (kind: "shot_keyframe" | "shot_trial" | "shot_upscale", shot: ProjectShot, plot: string) => void;
    onAskAgentBatch: (kind: "batch_keyframes" | "batch_trials") => void;
};

export function DramaStoryboardWall({
    detail,
    activeUnit,
    staleReport,
    openingCanvas,
    onRefresh,
    onOpenScriptDrawer,
    onOpenCanvas,
    onAskAgentShot,
    onAskAgentBatch,
}: DramaStoryboardWallProps) {
    const { message } = App.useApp();
    const [stageFilter, setStageFilter] = useState<FunnelStageKey>("all");
    const [addOpen, setAddOpen] = useState(false);
    const [newShotTitle, setNewShotTitle] = useState("");
    const [newShotPlot, setNewShotPlot] = useState("");
    const [adding, setAdding] = useState(false);

    const [editingShot, setEditingShot] = useState<ProjectShot | null>(null);
    const [editDraft, setEditDraft] = useState<ShotEditDraft | null>(null);
    const [savingEdit, setSavingEdit] = useState(false);
    const [confirmingDelete, setConfirmingDelete] = useState(false);

    const unitShots = useMemo(
        () =>
            (activeUnit ? detail.shots.filter((shot) => shot.unitId === activeUnit.id) : []).sort(
                (a, b) => a.position - b.position,
            ),
        [detail.shots, activeUnit],
    );

    const revisionMap = useMemo(() => {
        const map = new Map<string, ShotRevision>();
        for (const rev of detail.shotRevisions) map.set(rev.id, rev);
        return map;
    }, [detail.shotRevisions]);

    const artifactMap = useMemo(() => {
        const map = new Map<string, ShotArtifact[]>();
        for (const art of detail.shotArtifacts) {
            const list = map.get(art.shotId) || [];
            list.push(art);
            map.set(art.shotId, list);
        }
        return map;
    }, [detail.shotArtifacts]);

    const staleMap = useMemo(() => {
        const map = new Map(staleReport.staleShots.map((entry) => [entry.shotId, entry]));
        return map;
    }, [staleReport.staleShots]);

    const counts = useMemo(() => {
        const stats: Record<FunnelStageKey, number> = {
            all: unitShots.length,
            keyframe_pending: 0,
            trial_480p: 0,
            ready_upscale: 0,
            finalized: 0,
        };
        for (const shot of unitShots) {
            stats[classifyShotFunnelStage(shot, artifactMap.get(shot.id) || [])] += 1;
        }
        return stats;
    }, [unitShots, artifactMap]);

    const filteredShots = useMemo(() => {
        if (stageFilter === "all") return unitShots;
        return unitShots.filter(
            (shot) => classifyShotFunnelStage(shot, artifactMap.get(shot.id) || []) === stageFilter,
        );
    }, [unitShots, stageFilter, artifactMap]);

    const openShotEditor = (shot: ProjectShot) => {
        const rev = shot.currentRevisionId ? revisionMap.get(shot.currentRevisionId) : undefined;
        setEditingShot(shot);
        setConfirmingDelete(false);
        setEditDraft({
            plotDescription: rev?.plotDescription || shot.description,
            dialogue: rev?.dialogue || "",
            shotSize: rev?.shotSize || "中景",
            cameraMovement: rev?.cameraMovement || "缓慢推进",
            durationSec: Math.max(2, Math.round((rev?.durationMs || shot.durationMs || 5000) / 1000)),
            imagePrompt: rev?.imagePrompt || "",
            videoPrompt: rev?.videoPrompt || "",
        });
    };

    const handleSaveEdit = async () => {
        if (!editingShot || !editDraft) return;
        const rev = editingShot.currentRevisionId ? revisionMap.get(editingShot.currentRevisionId) : undefined;
        setSavingEdit(true);
        try {
            await createShotRevision(detail.project.id, editingShot.id, {
                plotDescription: editDraft.plotDescription.trim() || editingShot.description,
                action: rev?.action || editDraft.plotDescription.trim(),
                dialogue: editDraft.dialogue.trim(),
                shotSize: editDraft.shotSize.trim(),
                cameraAngle: rev?.cameraAngle || "平视",
                cameraMovement: editDraft.cameraMovement.trim(),
                durationMs: Math.max(1000, Math.round(editDraft.durationSec * 1000)),
                imagePrompt: editDraft.imagePrompt.trim(),
                videoPrompt: editDraft.videoPrompt.trim(),
            });
            setEditingShot(null);
            setEditDraft(null);
            await onRefresh();
            message.success(`已保存「${editingShot.title}」新版本`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存分镜失败");
        } finally {
            setSavingEdit(false);
        }
    };

    const handleDeleteShot = async () => {
        if (!editingShot) return;
        setSavingEdit(true);
        try {
            await deleteProjectShot(detail.project.id, editingShot.id);
            setEditingShot(null);
            await onRefresh();
            message.success("已删除镜头");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "删除失败");
        } finally {
            setSavingEdit(false);
        }
    };

    const handleAddShot = async () => {
        if (!activeUnit || !newShotPlot.trim()) {
            message.warning("请填写新增镜头画面描述");
            return;
        }
        setAdding(true);
        try {
            const plot = newShotPlot.trim();
            await createProjectShot(detail.project.id, {
                unitId: activeUnit.id,
                title: newShotTitle.trim() || `第${unitShots.length + 1}镜`,
                description: plot,
                position: unitShots.length,
                durationMs: 5000,
                status: "draft",
                revision: {
                    plotDescription: plot,
                    action: plot,
                    shotSize: "中景",
                    cameraMovement: "缓推",
                    durationMs: 5000,
                    imagePrompt: plot,
                    videoPrompt: plot,
                },
            });
            setNewShotTitle("");
            setNewShotPlot("");
            setAddOpen(false);
            await onRefresh();
            message.success("已新增分镜");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "新增分镜失败");
        } finally {
            setAdding(false);
        }
    };

    const strategyContent = (
        <div className="sds-strategy-popover">
            <strong>默认分阶出片策略（自动省钱控本）</strong>
            <ul>
                <li>主角定妆：{recommendModelForShot("hero_turnaround").primaryModel}</li>
                <li>常规首帧：{recommendModelForShot("routine_keyframe").primaryModel}</li>
                <li>480p 试样：{recommendModelForShot("trial_480p").primaryModel} / {recommendModelForShot("dialogue_lipsync").primaryModel}</li>
                <li>高潮动作：{recommendModelForShot("climax_action").primaryModel}</li>
                <li>2× 超分定稿：{recommendModelForShot("upscale_2x").primaryModel}</li>
            </ul>
        </div>
    );

    return (
        <section className="sds-board-section" aria-label="可视化分镜画板">
            <div className="sds-board-toolbar">
                <div className="sds-filter-pills">
                    {(
                        [
                            { key: "all", label: "全部" },
                            { key: "keyframe_pending", label: "待首帧" },
                            { key: "trial_480p", label: "480p 试样" },
                            { key: "ready_upscale", label: "待 2× 超清" },
                            { key: "finalized", label: "已定稿" },
                        ] as const
                    ).map((item) => (
                        <button
                            key={item.key}
                            type="button"
                            className="sds-filter-btn sds-tabular"
                            data-active={stageFilter === item.key ? "true" : "false"}
                            onClick={() => setStageFilter(item.key)}
                        >
                            <span>{item.label}</span>
                            <span className="sds-filter-count">{counts[item.key]}</span>
                        </button>
                    ))}
                </div>

                <div className="sds-inline-actions">
                    {unitShots.length > 0 ? (
                        <>
                            <Button
                                size="small"
                                icon={<ImagePlus className="size-3.5" />}
                                onClick={() => onAskAgentBatch("batch_keyframes")}
                            >
                                批量出首帧
                            </Button>
                            <Button
                                size="small"
                                icon={<Sparkles className="size-3.5" />}
                                onClick={() => onAskAgentBatch("batch_trials")}
                            >
                                批量 480p 试样
                            </Button>
                        </>
                    ) : null}
                    <Button size="small" icon={<Plus className="size-3.5" />} onClick={() => setAddOpen(true)}>
                        新增镜头
                    </Button>
                    <Popover content={strategyContent} trigger="click" placement="bottomRight">
                        <Button size="small" icon={<SlidersHorizontal className="size-3.5" />}>
                            默认策略
                        </Button>
                    </Popover>
                </div>
            </div>

            {unitShots.length === 0 ? (
                <div className="sds-board-empty">
                    <Clapperboard className="size-7" aria-hidden="true" />
                    <h3>本集暂无分镜卡片</h3>
                    <p>可点开上方「剧本与预检」一键拆镜，或直接在右侧让导演 Agent 帮你自动拆分并铺画布。</p>
                    <div className="sds-inline-actions">
                        <Button type="primary" onClick={onOpenScriptDrawer}>
                            打开剧本拆镜
                        </Button>
                        <Button onClick={() => setAddOpen(true)}>手动新增一镜</Button>
                    </div>
                </div>
            ) : (
                <div className="sds-shot-grid">
                    {filteredShots.map((shot, idx) => {
                        const rev = shot.currentRevisionId ? revisionMap.get(shot.currentRevisionId) : undefined;
                        const arts = artifactMap.get(shot.id) || [];
                        const previewArt = arts.find(
                            (item) => item.resourceId && (item.type === "start_frame" || item.type === "storyboard"),
                        );
                        const stage = classifyShotFunnelStage(shot, arts);
                        const stale = staleMap.get(shot.id);
                        const plotText = rev?.plotDescription || shot.description;
                        const durationSec = ((rev?.durationMs || shot.durationMs || 4000) / 1000).toFixed(1);

                        return (
                            <article key={shot.id} className="sds-visual-card" data-stale={stale ? "true" : "false"}>
                                <div className="sds-visual-stage">
                                    {previewArt?.resourceId ? (
                                        <CachedResourceImage
                                            storageKey={`resource:${previewArt.resourceId}`}
                                            alt={shot.title}
                                            className="sds-visual-img"
                                        />
                                    ) : (
                                        <div className="sds-visual-placeholder">
                                            <Film className="size-5" aria-hidden="true" />
                                            <span>{rev?.shotSize || "中景"} · {rev?.cameraMovement || "固定"}</span>
                                        </div>
                                    )}
                                    <span className="sds-stage-index sds-tabular">#{shot.position + 1 || idx + 1}</span>
                                    <span className="sds-stage-duration sds-tabular">{durationSec}s</span>
                                    {stale ? (
                                        <span className="sds-stage-stale" title={stale.reasons[0]}>
                                            <AlertTriangle className="size-3" />
                                            需刷新
                                        </span>
                                    ) : stage === "finalized" ? (
                                        <span className="sds-stage-done">
                                            <CheckCircle2 className="size-3" />
                                            1080p 定稿
                                        </span>
                                    ) : null}
                                </div>

                                <div className="sds-visual-body">
                                    <div className="sds-visual-title-row">
                                        <strong className="sds-visual-title">{shot.title}</strong>
                                        <Tag className="sds-stage-tag">
                                            {stage === "keyframe_pending"
                                                ? "待首帧"
                                                : stage === "trial_480p"
                                                    ? "首帧就绪"
                                                    : stage === "ready_upscale"
                                                        ? "试样通过"
                                                        : "已定稿"}
                                        </Tag>
                                    </div>
                                    <p className="sds-visual-plot">{plotText}</p>
                                    {rev?.dialogue ? (
                                        <p className="sds-visual-dialogue">「{rev.dialogue}」</p>
                                    ) : null}
                                </div>

                                <div className="sds-visual-actions">
                                    <Button
                                        size="small"
                                        onClick={() => onAskAgentShot("shot_keyframe", shot, plotText)}
                                    >
                                        出首帧
                                    </Button>
                                    {stage === "ready_upscale" ? (
                                        <Button
                                            size="small"
                                            type="primary"
                                            ghost
                                            onClick={() => onAskAgentShot("shot_upscale", shot, plotText)}
                                        >
                                            2× 超清
                                        </Button>
                                    ) : (
                                        <Button
                                            size="small"
                                            onClick={() => onAskAgentShot("shot_trial", shot, plotText)}
                                        >
                                            480p 试样
                                        </Button>
                                    )}
                                    <Button
                                        size="small"
                                        icon={<Edit3 className="size-3.5" />}
                                        aria-label={`编辑 ${shot.title}`}
                                        onClick={() => openShotEditor(shot)}
                                    />
                                    <Button
                                        size="small"
                                        loading={openingCanvas}
                                        icon={<Layers className="size-3.5" />}
                                        title="在无限画布精修"
                                        aria-label="在无限画布精修"
                                        onClick={onOpenCanvas}
                                    />
                                </div>
                            </article>
                        );
                    })}
                </div>
            )}

            <AppModal open={addOpen} onCancel={() => setAddOpen(false)} title="新增分镜" footer={null} width={460}>
                <div className="sds-modal-form">
                    <label className="sds-field">
                        <span>镜头标题（可选）</span>
                        <Input
                            placeholder="如：第5镜 · 门外反转"
                            value={newShotTitle}
                            onChange={(e) => setNewShotTitle(e.target.value)}
                        />
                    </label>
                    <label className="sds-field">
                        <span>画面与动作描述</span>
                        <TextArea
                            rows={4}
                            placeholder="描述画面主体、动作与情绪冲突…"
                            value={newShotPlot}
                            onChange={(e) => setNewShotPlot(e.target.value)}
                        />
                    </label>
                    <div className="sds-modal-footer">
                        <Button onClick={() => setAddOpen(false)}>取消</Button>
                        <Button type="primary" loading={adding} onClick={() => void handleAddShot()}>
                            添加镜头
                        </Button>
                    </div>
                </div>
            </AppModal>

            <AppModal
                open={Boolean(editingShot && editDraft)}
                onCancel={() => {
                    setEditingShot(null);
                    setEditDraft(null);
                }}
                title={editingShot ? `编辑 ${editingShot.title}` : "编辑分镜"}
                footer={null}
                width={520}
            >
                {editingShot && editDraft ? (
                    <div className="sds-modal-form">
                        <div className="sds-drawer-grid2">
                            <label className="sds-field">
                                <span>景别</span>
                                <Input
                                    value={editDraft.shotSize}
                                    onChange={(e) => setEditDraft({ ...editDraft, shotSize: e.target.value })}
                                />
                            </label>
                            <label className="sds-field">
                                <span>运镜与时长（秒）</span>
                                <div className="sds-inline-actions">
                                    <Input
                                        value={editDraft.cameraMovement}
                                        onChange={(e) => setEditDraft({ ...editDraft, cameraMovement: e.target.value })}
                                    />
                                    <InputNumber
                                        min={2}
                                        max={15}
                                        value={editDraft.durationSec}
                                        onChange={(v) => setEditDraft({ ...editDraft, durationSec: Number(v) || 5 })}
                                    />
                                </div>
                            </label>
                        </div>
                        <label className="sds-field">
                            <span>画面剧情与动作</span>
                            <TextArea
                                rows={3}
                                value={editDraft.plotDescription}
                                onChange={(e) => setEditDraft({ ...editDraft, plotDescription: e.target.value })}
                            />
                        </label>
                        <label className="sds-field">
                            <span>台词 / 旁白</span>
                            <Input
                                value={editDraft.dialogue}
                                onChange={(e) => setEditDraft({ ...editDraft, dialogue: e.target.value })}
                            />
                        </label>
                        <div className="sds-modal-footer">
                            <div>
                                {confirmingDelete ? (
                                    <Button danger loading={savingEdit} onClick={() => void handleDeleteShot()}>
                                        确认删除此镜
                                    </Button>
                                ) : (
                                    <Button icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmingDelete(true)}>
                                        删除镜头
                                    </Button>
                                )}
                            </div>
                            <div className="sds-inline-actions">
                                <Button onClick={() => setEditingShot(null)}>取消</Button>
                                <Button type="primary" loading={savingEdit} onClick={() => void handleSaveEdit()}>
                                    保存修订
                                </Button>
                            </div>
                        </div>
                    </div>
                ) : null}
            </AppModal>
        </section>
    );
}
