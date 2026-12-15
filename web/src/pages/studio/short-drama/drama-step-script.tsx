import { App, Button, Input, Select, Tag } from "antd";
import { AlertTriangle, CheckCircle2, Plus, Sparkles, SplitSquareHorizontal, Trash2, Wand2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import {
    createProjectUnit,
    createUnitWorkflow,
    deleteProjectUnit,
    replaceUnitShots,
    updateProject,
    updateProjectUnit,
    updateWorkflowStep,
    type ProjectDetail,
    type ProjectUnit,
} from "@/services/api/projects";
import {
    SHORT_DRAMA_SAMPLE_SCRIPT,
    detectScriptPitfalls,
    diagnoseOpeningHook,
    getWorkflowStepTransitionPlan,
    splitScriptToShots,
} from "./drama-diagnostics";

const { TextArea } = Input;

const DURATION_OPTIONS = [
    { value: 15, label: "15 秒（高潮钩子/带货）" },
    { value: 30, label: "30 秒（标准漫剧短集）" },
    { value: 60, label: "60 秒（完整单集叙事）" },
    { value: 90, label: "90 秒（强反转加长版）" },
];

const ASPECT_RATIO_OPTIONS = [
    { value: "9:16", label: "9:16 竖屏（抖音 / 红果 / 视频号）" },
    { value: "16:9", label: "16:9 横屏" },
    { value: "3:4", label: "3:4 竖版卡片" },
];

const UNIT_STATUS_OPTIONS = [
    { value: "draft", label: "草稿" },
    { value: "ready", label: "分镜就绪" },
    { value: "completed", label: "已交付" },
];

type DramaStepScriptProps = {
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    onSelectUnit: (unitId: string) => void;
    onRefresh: () => Promise<void>;
    onGoNextStep: () => void;
};

export function DramaStepScript({
    detail,
    activeUnit,
    onSelectUnit,
    onRefresh,
    onGoNextStep,
}: DramaStepScriptProps) {
    const { message } = App.useApp();
    const [newUnitTitle, setNewUnitTitle] = useState("");
    const [creatingUnit, setCreatingUnit] = useState(false);
    const [unitTitleDraft, setUnitTitleDraft] = useState("");
    const [scriptDraft, setScriptDraft] = useState("");
    const [unitStatusDraft, setUnitStatusDraft] = useState("draft");
    const [targetDurationSec, setTargetDurationSec] = useState(30);
    const [savingScript, setSavingScript] = useState(false);
    const [syncingShots, setSyncingShots] = useState(false);
    const [updatingRatio, setUpdatingRatio] = useState(false);
    const [confirmDeleteUnitId, setConfirmDeleteUnitId] = useState<string | null>(null);

    useEffect(() => {
        setUnitTitleDraft(activeUnit?.title ?? "");
        setScriptDraft(activeUnit?.sourceText ?? "");
        setUnitStatusDraft(activeUnit?.status ?? "draft");
        setConfirmDeleteUnitId(null);
    }, [activeUnit?.id, activeUnit?.title, activeUnit?.sourceText, activeUnit?.status]);

    const hookDiagnosis = useMemo(() => diagnoseOpeningHook(scriptDraft), [scriptDraft]);
    const pitfalls = useMemo(() => detectScriptPitfalls(scriptDraft), [scriptDraft]);
    const previewShots = useMemo(
        () => splitScriptToShots(scriptDraft, targetDurationSec),
        [scriptDraft, targetDurationSec],
    );

    const existingUnitShots = useMemo(
        () => (activeUnit ? detail.shots.filter((shot) => shot.unitId === activeUnit.id) : []),
        [activeUnit, detail.shots],
    );

    const handleCreateUnit = async () => {
        const title = newUnitTitle.trim() || `第 ${detail.units.length + 1} 集`;
        setCreatingUnit(true);
        try {
            const { unit } = await createProjectUnit(detail.project.id, {
                kind: "episode",
                title,
                sourceText: "",
                position: detail.units.length,
            });
            setNewUnitTitle("");
            await onRefresh();
            onSelectUnit(unit.id);
            message.success(`已新建分集「${unit.title}」`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "新建分集失败");
        } finally {
            setCreatingUnit(false);
        }
    };

    const handleDeleteUnit = async (unitId: string) => {
        try {
            await deleteProjectUnit(detail.project.id, unitId);
            setConfirmDeleteUnitId(null);
            await onRefresh();
            message.success("已删除分集");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "删除分集失败");
        }
    };

    const handleAspectRatioChange = async (aspectRatio: string) => {
        setUpdatingRatio(true);
        try {
            await updateProject(detail.project.id, { aspectRatio });
            await onRefresh();
            message.success(`画幅已切换为 ${aspectRatio}`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "更新画幅失败");
        } finally {
            setUpdatingRatio(false);
        }
    };

    const handleSaveScript = async () => {
        if (!activeUnit) return;
        setSavingScript(true);
        try {
            await updateProjectUnit(detail.project.id, activeUnit.id, {
                title: unitTitleDraft.trim() || activeUnit.title,
                sourceText: scriptDraft,
                status: unitStatusDraft,
            });
            await onRefresh();
            message.success("本集剧本已保存");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存剧本失败");
        } finally {
            setSavingScript(false);
        }
    };

    const handleSyncShotsToUnit = async () => {
        if (!activeUnit) return;
        if (previewShots.length === 0) {
            message.warning("请先输入剧本内容或加载 0 元示例剧本");
            return;
        }
        setSyncingShots(true);
        try {
            const scriptChanged =
                scriptDraft !== activeUnit.sourceText ||
                (unitTitleDraft.trim() && unitTitleDraft.trim() !== activeUnit.title) ||
                unitStatusDraft !== activeUnit.status;
            let currentRevision = detail.project.revision;
            if (scriptChanged) {
                await updateProjectUnit(detail.project.id, activeUnit.id, {
                    title: unitTitleDraft.trim() || activeUnit.title,
                    sourceText: scriptDraft,
                    status: unitStatusDraft,
                });
                // UpdateProjectUnit bumps project revision by 1.
                currentRevision += 1;
            }

            await replaceUnitShots(detail.project.id, activeUnit.id, {
                expectedShotIds: existingUnitShots.map((shot) => shot.id),
                expectedRevision: currentRevision,
                shots: previewShots.map((draft, index) => ({
                    unitId: activeUnit.id,
                    title: draft.title,
                    description: draft.plotDescription,
                    position: index,
                    durationMs: draft.durationMs,
                    status: "draft",
                    revision: {
                        plotDescription: draft.plotDescription,
                        action: draft.action,
                        dialogue: draft.dialogue,
                        shotSize: draft.shotSize,
                        cameraAngle: draft.cameraAngle,
                        cameraMovement: draft.cameraMovement,
                        durationMs: draft.durationMs,
                        imagePrompt: draft.imagePrompt,
                        videoPrompt: draft.videoPrompt,
                    },
                })),
            });

            const existingWorkflow = detail.workflows.find((item) => item.instance.unitId === activeUnit.id);
            const workflow = existingWorkflow ?? (await createUnitWorkflow(detail.project.id, activeUnit.id)).workflow;
            const storyStep = workflow.steps.find((step) => step.stepKey === "story");
            if (storyStep) {
                const transitions = getWorkflowStepTransitionPlan(storyStep.status);
                for (const nextStatus of transitions) {
                    await updateWorkflowStep(detail.project.id, storyStep.id, {
                        status: nextStatus,
                        outputJson:
                            nextStatus === "completed"
                                ? JSON.stringify({ shotCount: previewShots.length })
                                : undefined,
                    });
                }
            }

            await onRefresh();
            message.success(`已同步 ${previewShots.length} 个分镜并初始化本集工作流`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "同步分镜失败，请刷新重试");
        } finally {
            setSyncingShots(false);
        }
    };

    const sortedUnits = useMemo(
        () => detail.units.slice().sort((a, b) => a.position - b.position),
        [detail.units],
    );

    return (
        <div className="sds-step-grid">
            <section className="sds-panel">
                <div className="sds-panel-header">
                    <div>
                        <h2 className="sds-panel-title">分集管理与剧本文本</h2>
                        <p className="sds-panel-desc">粘贴小说段落、分场剧本或一句话梗概，先过 0 元诊断再拆镜。</p>
                    </div>
                    <div className="sds-inline-actions">
                        <Button
                            size="small"
                            icon={<Sparkles className="size-3.5" />}
                            onClick={() => setScriptDraft(SHORT_DRAMA_SAMPLE_SCRIPT)}
                        >
                            填入示例剧本（0 元）
                        </Button>
                    </div>
                </div>

                <div className="sds-unit-strip" role="tablist" aria-label="分集列表">
                    {sortedUnits.map((unit) => {
                        const selected = unit.id === activeUnit?.id;
                        return (
                            <button
                                key={unit.id}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                data-state={selected ? "active" : "idle"}
                                className="sds-unit-chip"
                                onClick={() => onSelectUnit(unit.id)}
                            >
                                <span className="truncate">{unit.title}</span>
                                <span className="sds-unit-chip-meta">{unit.wordCount}字</span>
                            </button>
                        );
                    })}
                    <div className="sds-unit-creator">
                        <Input
                            size="small"
                            value={newUnitTitle}
                            placeholder={`第 ${sortedUnits.length + 1} 集`}
                            onChange={(event) => setNewUnitTitle(event.target.value)}
                            onPressEnter={() => void handleCreateUnit()}
                            className="sds-unit-input"
                        />
                        <Button
                            size="small"
                            icon={<Plus className="size-3.5" />}
                            loading={creatingUnit}
                            onClick={() => void handleCreateUnit()}
                        >
                            新建分集
                        </Button>
                    </div>
                </div>

                <div className="sds-controls-row">
                    <label className="sds-field-inline">
                        <span className="sds-field-label">本集标题</span>
                        <Input
                            value={unitTitleDraft}
                            disabled={!activeUnit}
                            onChange={(event) => setUnitTitleDraft(event.target.value)}
                            placeholder="例如：第 1 集 · 雨夜假面"
                        />
                    </label>
                    <label className="sds-field-inline">
                        <span className="sds-field-label">目标时长</span>
                        <Select
                            value={targetDurationSec}
                            options={DURATION_OPTIONS}
                            onChange={setTargetDurationSec}
                            style={{ width: "100%" }}
                        />
                    </label>
                    <label className="sds-field-inline">
                        <span className="sds-field-label">目标画幅</span>
                        <Select
                            value={detail.project.aspectRatio || "9:16"}
                            options={ASPECT_RATIO_OPTIONS}
                            loading={updatingRatio}
                            onChange={(value) => void handleAspectRatioChange(value)}
                            style={{ width: "100%" }}
                        />
                    </label>
                    <label className="sds-field-inline">
                        <span className="sds-field-label">本集状态</span>
                        <Select
                            value={unitStatusDraft}
                            disabled={!activeUnit}
                            options={UNIT_STATUS_OPTIONS}
                            onChange={setUnitStatusDraft}
                            style={{ width: "100%" }}
                        />
                    </label>
                </div>

                <TextArea
                    value={scriptDraft}
                    disabled={!activeUnit}
                    rows={10}
                    onChange={(event) => setScriptDraft(event.target.value)}
                    placeholder="粘贴剧本段落或按行输入分镜节拍，例如：第1镜【开场钩子·特写】：..."
                    className="sds-script-textarea"
                />

                <div className="sds-panel-footer">
                    <div className="sds-inline-actions">
                        {activeUnit && sortedUnits.length > 1 ? (
                            confirmDeleteUnitId === activeUnit.id ? (
                                <>
                                    <Button size="small" danger onClick={() => void handleDeleteUnit(activeUnit.id)}>
                                        确认删除本集
                                    </Button>
                                    <Button size="small" onClick={() => setConfirmDeleteUnitId(null)}>
                                        取消
                                    </Button>
                                </>
                            ) : (
                                <Button
                                    size="small"
                                    icon={<Trash2 className="size-3.5" />}
                                    onClick={() => setConfirmDeleteUnitId(activeUnit.id)}
                                >
                                    删除本集
                                </Button>
                            )
                        ) : null}
                        <span className="sds-muted-stat">
                            预计拆镜 {previewShots.length} 镜 · 已存分镜 {existingUnitShots.length} 镜
                        </span>
                    </div>
                    <div className="sds-inline-actions">
                        <Button loading={savingScript} disabled={!activeUnit} onClick={() => void handleSaveScript()}>
                            保存剧本
                        </Button>
                        <Button
                            type="primary"
                            icon={<SplitSquareHorizontal className="size-3.5" />}
                            loading={syncingShots}
                            disabled={!activeUnit}
                            onClick={() => void handleSyncShotsToUnit()}
                        >
                            同步分镜到本集
                        </Button>
                        <Button onClick={onGoNextStep}>下一步：资产圣经</Button>
                    </div>
                </div>
            </section>

            <section className="sds-panel sds-diagnostics-panel">
                <div className="sds-panel-header">
                    <div>
                        <h2 className="sds-panel-title">0 元剧本与废卡雷区预检</h2>
                        <p className="sds-panel-desc">不花算力，提前拦截前 3 秒无钩子与 AI 视频常见废片写法。</p>
                    </div>
                    <Tag color={hookDiagnosis.passed ? "green" : "orange"}>
                        开场得分 {hookDiagnosis.score}
                    </Tag>
                </div>

                <div className="sds-diag-block" data-status={hookDiagnosis.passed ? "pass" : "warn"}>
                    <div className="sds-diag-title-row">
                        {hookDiagnosis.passed ? (
                            <CheckCircle2 className="size-4 text-emerald-500 shrink-0" />
                        ) : (
                            <AlertTriangle className="size-4 text-amber-500 shrink-0" />
                        )}
                        <strong>{hookDiagnosis.headline}</strong>
                    </div>
                    {hookDiagnosis.issues.length > 0 ? (
                        <ul className="sds-diag-list">
                            {hookDiagnosis.issues.map((issue) => (
                                <li key={issue}>{issue}</li>
                            ))}
                        </ul>
                    ) : null}
                    {hookDiagnosis.suggestions.length > 0 ? (
                        <div className="sds-suggestion-row">
                            {hookDiagnosis.suggestions.map((suggestion) => (
                                <Button
                                    key={suggestion.id}
                                    size="small"
                                    icon={<Wand2 className="size-3.5" />}
                                    onClick={() => {
                                        setScriptDraft((prev) => suggestion.apply(prev));
                                        message.success(`已应用「${suggestion.label}」`);
                                    }}
                                >
                                    {suggestion.label}
                                </Button>
                            ))}
                        </div>
                    ) : null}
                </div>

                <div className="sds-pitfalls-section">
                    <div className="sds-diag-title-row">
                        <strong>9 大废卡雷区扫描（命中 {pitfalls.length} 处）</strong>
                    </div>
                    {pitfalls.length === 0 ? (
                        <p className="sds-empty-note">
                            当前剧本文本未触发多人抢话、密集小字、镜面反射或多动作过载等高危雷区。
                        </p>
                    ) : (
                        <div className="sds-pitfall-list">
                            {pitfalls.map((item) => (
                                <article key={item.id} className="sds-pitfall-card">
                                    <div className="sds-pitfall-head">
                                        <span className="sds-pitfall-title">
                                            第 {item.lineIndex + 1} 行 · {item.title}
                                        </span>
                                        <Tag color={item.severity === "high" ? "red" : "gold"}>
                                            {item.severity === "high" ? "高风险" : "注意"}
                                        </Tag>
                                    </div>
                                    <p className="sds-pitfall-excerpt">“{item.excerpt}”</p>
                                    <p className="sds-pitfall-advice">{item.advice}</p>
                                    <Button
                                        size="small"
                                        icon={<Wand2 className="size-3.5" />}
                                        onClick={() => {
                                            setScriptDraft((prev) => item.applyFix(prev));
                                            message.success(`已执行：${item.autoFixLabel}`);
                                        }}
                                    >
                                        {item.autoFixLabel}
                                    </Button>
                                </article>
                            ))}
                        </div>
                    )}
                </div>
            </section>
        </div>
    );
}
