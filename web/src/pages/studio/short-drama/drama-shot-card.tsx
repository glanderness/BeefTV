import { Button, Input, InputNumber, Tag, Tooltip } from "antd";
import { AlertTriangle, CheckCircle2, Edit3, Layers, Sparkles, Trash2 } from "lucide-react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import type { ProjectShot, ShotArtifact, ShotRevision } from "@/services/api/projects";
import { recommendModelForShot, type StaleShotEntry } from "./drama-diagnostics";

const { TextArea } = Input;

export type FunnelStageKey = "all" | "keyframe_pending" | "trial_480p" | "ready_upscale" | "finalized";

export type ShotDraftEdit = {
    plotDescription: string;
    action: string;
    dialogue: string;
    shotSize: string;
    cameraMovement: string;
    durationSec: number;
    imagePrompt: string;
    videoPrompt: string;
};

export function classifyShotFunnelStage(shot: ProjectShot, artifacts: ShotArtifact[]): Exclude<FunnelStageKey, "all"> {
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

type StoryboardShotCardProps = {
    shot: ProjectShot;
    index: number;
    revision: ShotRevision | undefined;
    artifacts: ShotArtifact[];
    staleInfo: StaleShotEntry | undefined;
    upscaleModel: string;
    isEditing: boolean;
    editDraft: ShotDraftEdit | null;
    saving: boolean;
    confirmingDelete: boolean;
    onToggleEdit: () => void;
    onEditChange: (next: ShotDraftEdit) => void;
    onSaveEdit: () => void;
    onCancelEdit: () => void;
    onRequestDelete: () => void;
    onConfirmDelete: () => void;
    onCancelDelete: () => void;
};

export function StoryboardShotCard({
    shot,
    index,
    revision,
    artifacts,
    staleInfo,
    upscaleModel,
    isEditing,
    editDraft,
    saving,
    confirmingDelete,
    onToggleEdit,
    onEditChange,
    onSaveEdit,
    onCancelEdit,
    onRequestDelete,
    onConfirmDelete,
    onCancelDelete,
}: StoryboardShotCardProps) {
    const previewArt = artifacts.find(
        (item) => item.resourceId && (item.type === "start_frame" || item.type === "storyboard"),
    );
    const stage = classifyShotFunnelStage(shot, artifacts);
    const modelRec = recommendModelForShot({
        title: shot.title,
        action: revision?.action,
        dialogue: revision?.dialogue,
        plotDescription: revision?.plotDescription || shot.description,
    });

    return (
        <article className="sds-shot-card" data-stale={staleInfo ? "true" : "false"}>
            <div className="sds-shot-head">
                <div className="sds-shot-title-row">
                    <span className="sds-shot-index">#{shot.position + 1 || index + 1}</span>
                    <strong className="sds-shot-title">{shot.title}</strong>
                    <span className="sds-shot-duration">
                        {((revision?.durationMs || shot.durationMs || 4000) / 1000).toFixed(1)}s
                    </span>
                    {revision?.shotSize ? <Tag>{revision.shotSize}</Tag> : null}
                    {revision?.cameraMovement ? <Tag>{revision.cameraMovement}</Tag> : null}
                    <Tooltip title={modelRec.costRationale}>
                        <Tag color="blue">
                            <Sparkles className="size-3 inline mr-1" />
                            推荐 {modelRec.primaryModel}
                        </Tag>
                    </Tooltip>
                    {stage === "ready_upscale" ? (
                        <Tag color="purple">待 {upscaleModel} 2×超分</Tag>
                    ) : stage === "finalized" ? (
                        <Tag color="green">
                            <CheckCircle2 className="size-3 inline mr-1" />
                            已定稿
                        </Tag>
                    ) : null}
                    {staleInfo ? (
                        <Tag color="warning">
                            <AlertTriangle className="size-3 inline mr-1" />
                            {staleInfo.reasons[0]}
                        </Tag>
                    ) : null}
                </div>

                <div className="sds-inline-actions">
                    <Button size="small" icon={<Edit3 className="size-3.5" />} onClick={onToggleEdit}>
                        {isEditing ? "收起编辑" : "修订脚本"}
                    </Button>
                    {confirmingDelete ? (
                        <>
                            <Button size="small" danger onClick={onConfirmDelete}>
                                确认删除
                            </Button>
                            <Button size="small" onClick={onCancelDelete}>
                                取消
                            </Button>
                        </>
                    ) : (
                        <Button
                            size="small"
                            icon={<Trash2 className="size-3.5" />}
                            aria-label={`删除镜头 ${shot.title}`}
                            onClick={onRequestDelete}
                        />
                    )}
                </div>
            </div>

            <div className="sds-shot-body">
                <div className="sds-shot-preview">
                    {previewArt?.resourceId ? (
                        <CachedResourceImage
                            storageKey={`resource:${previewArt.resourceId}`}
                            previewSize={256}
                            alt={shot.title}
                            className="sds-shot-thumb"
                        />
                    ) : (
                        <div className="sds-shot-thumb-placeholder">
                            <Layers className="size-5" />
                            <span>待画布出首帧</span>
                        </div>
                    )}
                </div>

                <div className="sds-shot-content">
                    {isEditing && editDraft ? (
                        <div className="sds-shot-editor">
                            <div className="sds-controls-row">
                                <label className="sds-field-inline">
                                    <span className="sds-field-label">景别</span>
                                    <Input
                                        size="small"
                                        value={editDraft.shotSize}
                                        onChange={(e) => onEditChange({ ...editDraft, shotSize: e.target.value })}
                                    />
                                </label>
                                <label className="sds-field-inline">
                                    <span className="sds-field-label">运镜</span>
                                    <Input
                                        size="small"
                                        value={editDraft.cameraMovement}
                                        onChange={(e) => onEditChange({ ...editDraft, cameraMovement: e.target.value })}
                                    />
                                </label>
                                <label className="sds-field-inline">
                                    <span className="sds-field-label">时长（秒）</span>
                                    <InputNumber
                                        size="small"
                                        min={1}
                                        max={45}
                                        value={editDraft.durationSec}
                                        onChange={(val) => onEditChange({ ...editDraft, durationSec: Number(val || 4) })}
                                    />
                                </label>
                            </div>
                            <TextArea
                                rows={2}
                                value={editDraft.plotDescription}
                                placeholder="画面描述"
                                onChange={(e) => onEditChange({ ...editDraft, plotDescription: e.target.value })}
                            />
                            <Input
                                size="small"
                                value={editDraft.dialogue}
                                placeholder="台词 / 旁白"
                                onChange={(e) => onEditChange({ ...editDraft, dialogue: e.target.value })}
                            />
                            <Input
                                size="small"
                                value={editDraft.imagePrompt}
                                placeholder="首帧提示词"
                                onChange={(e) => onEditChange({ ...editDraft, imagePrompt: e.target.value })}
                            />
                            <Input
                                size="small"
                                value={editDraft.videoPrompt}
                                placeholder="视频动态提示词"
                                onChange={(e) => onEditChange({ ...editDraft, videoPrompt: e.target.value })}
                            />
                            <div className="sds-inline-actions">
                                <Button type="primary" size="small" loading={saving} onClick={onSaveEdit}>
                                    保存新修订（v{(revision?.version ?? 1) + 1}）
                                </Button>
                                <Button size="small" onClick={onCancelEdit}>
                                    取消
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <>
                            <p className="sds-shot-desc">{revision?.plotDescription || shot.description}</p>
                            {revision?.dialogue ? (
                                <p className="sds-shot-dialogue">台词：“{revision.dialogue}”</p>
                            ) : null}
                            <div className="sds-shot-prompts">
                                <span>
                                    <strong>首帧提示词：</strong>
                                    {revision?.imagePrompt || "未填写"}
                                </span>
                                <span>
                                    <strong>动态提示词：</strong>
                                    {revision?.videoPrompt || "未填写"}
                                </span>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </article>
    );
}
