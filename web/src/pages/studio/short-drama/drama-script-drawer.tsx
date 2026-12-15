import { App, Button, Input, Select, Tag } from "antd";
import { AlertTriangle, CheckCircle2, Plus, Sparkles, SplitSquareHorizontal, Trash2, Wand2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import {
    createProjectUnit,
    createUnitWorkflow,
    deleteProjectUnit,
    replaceUnitShots,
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
import "./short-drama-studio.css";

const { TextArea } = Input;

const DURATION_OPTIONS = [
    { value: 15, label: "15 秒（极速爆款）" },
    { value: 30, label: "30 秒（标准漫剧）" },
    { value: 60, label: "60 秒（完整叙事）" },
    { value: 90, label: "90 秒（深冲突连载）" },
];

type DramaScriptDrawerProps = {
    open: boolean;
    onClose: () => void;
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    onSelectUnit: (unitId: string) => void;
    onRefresh: () => Promise<void>;
    onAskAgentPrepareBoard?: () => void;
};

export function DramaScriptDrawer({
    open,
    onClose,
    detail,
    activeUnit,
    onSelectUnit,
    onRefresh,
    onAskAgentPrepareBoard,
}: DramaScriptDrawerProps) {
    const { message } = App.useApp();
    const [unitTitleDraft, setUnitTitleDraft] = useState("");
    const [scriptDraft, setScriptDraft] = useState("");
    const [targetDurationSec, setTargetDurationSec] = useState(30);
    const [saving, setSaving] = useState(false);
    const [syncingShots, setSyncingShots] = useState(false);
    const [confirmingDelete, setConfirmingDelete] = useState(false);

    useEffect(() => {
        if (!activeUnit) return;
        setUnitTitleDraft(activeUnit.title);
        setScriptDraft(activeUnit.sourceText || "");
        setConfirmingDelete(false);
    }, [activeUnit?.id, activeUnit?.title, activeUnit?.sourceText]);

    const sortedUnits = useMemo(
        () => detail.units.slice().sort((a, b) => a.position - b.position),
        [detail.units],
    );
    const hookDiag = useMemo(() => diagnoseOpeningHook(scriptDraft), [scriptDraft]);
    const pitfalls = useMemo(() => detectScriptPitfalls(scriptDraft), [scriptDraft]);
    const previewShots = useMemo(
        () => splitScriptToShots(scriptDraft, targetDurationSec),
        [scriptDraft, targetDurationSec],
    );
    const existingShotsCount = useMemo(
        () => (activeUnit ? detail.shots.filter((shot) => shot.unitId === activeUnit.id).length : 0),
        [activeUnit, detail.shots],
    );

    const handleSaveScript = async () => {
        if (!activeUnit) return;
        setSaving(true);
        try {
            await updateProjectUnit(detail.project.id, activeUnit.id, {
                title: unitTitleDraft.trim() || activeUnit.title,
                sourceText: scriptDraft,
                status: activeUnit.status,
            });
            await onRefresh();
            message.success("已保存剧本文本");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存失败");
        } finally {
            setSaving(false);
        }
    };

    const handleSyncShotsToUnit = async () => {
        if (!activeUnit) return;
        if (previewShots.length === 0) {
            message.warning("请先输入剧本文本");
            return;
        }
        setSyncingShots(true);
        try {
            const scriptChanged =
                scriptDraft !== activeUnit.sourceText ||
                (unitTitleDraft.trim() && unitTitleDraft.trim() !== activeUnit.title);
            let currentRevision = detail.project.revision;
            if (scriptChanged) {
                await updateProjectUnit(detail.project.id, activeUnit.id, {
                    title: unitTitleDraft.trim() || activeUnit.title,
                    sourceText: scriptDraft,
                    status: activeUnit.status,
                });
                currentRevision += 1;
            }
            const unitShots = detail.shots.filter((shot) => shot.unitId === activeUnit.id);
            await replaceUnitShots(detail.project.id, activeUnit.id, {
                expectedShotIds: unitShots.map((shot) => shot.id),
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
            message.success(`已同步 ${previewShots.length} 个分镜到本集`);
            onClose();
        } catch (err) {
            message.error(err instanceof Error ? err.message : "同步分镜失败");
        } finally {
            setSyncingShots(false);
        }
    };

    const handleAddUnit = async () => {
        try {
            const created = await createProjectUnit(detail.project.id, {
                kind: "episode",
                title: `第 ${sortedUnits.length + 1} 集`,
                position: sortedUnits.length,
            });
            await onRefresh();
            onSelectUnit(created.unit.id);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "新建分集失败");
        }
    };

    const handleDeleteUnit = async () => {
        if (!activeUnit || sortedUnits.length <= 1) return;
        try {
            await deleteProjectUnit(detail.project.id, activeUnit.id);
            setConfirmingDelete(false);
            await onRefresh();
            message.success("已删除分集");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "删除分集失败");
        }
    };

    return (
        <AppDrawer
            open={open}
            onClose={onClose}
            title="剧本编辑与 0 元钩子预检"
            size={620}
        >
            <div className="sds-drawer-stack sds-drawer-scope">
                <div className="sds-unit-row">
                    {sortedUnits.map((unit) => (
                        <button
                            key={unit.id}
                            type="button"
                            className="sds-unit-chip"
                            data-active={unit.id === activeUnit?.id ? "true" : "false"}
                            onClick={() => onSelectUnit(unit.id)}
                        >
                            <span>{unit.title}</span>
                        </button>
                    ))}
                    <Button size="small" icon={<Plus className="size-3.5" />} onClick={() => void handleAddUnit()}>
                        新建分集
                    </Button>
                </div>

                <div className="sds-drawer-grid2">
                    <label className="sds-field">
                        <span>分集名称</span>
                        <Input value={unitTitleDraft} onChange={(e) => setUnitTitleDraft(e.target.value)} />
                    </label>
                    <label className="sds-field">
                        <span>单集目标时长</span>
                        <Select value={targetDurationSec} onChange={setTargetDurationSec} options={DURATION_OPTIONS} />
                    </label>
                </div>

                <div className="sds-inline-actions">
                    <Button size="small" icon={<Wand2 className="size-3.5" />} onClick={() => setScriptDraft(SHORT_DRAMA_SAMPLE_SCRIPT)}>
                        填入 0 元示例剧本
                    </Button>
                    {sortedUnits.length > 1 && activeUnit ? (
                        confirmingDelete ? (
                            <Button size="small" danger onClick={() => void handleDeleteUnit()}>
                                确认删除「{activeUnit.title}」
                            </Button>
                        ) : (
                            <Button size="small" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmingDelete(true)}>
                                删除本集
                            </Button>
                        )
                    ) : null}
                </div>

                <TextArea
                    value={scriptDraft}
                    onChange={(event) => setScriptDraft(event.target.value)}
                    autoSize={{ minRows: 7, maxRows: 12 }}
                    placeholder="粘贴小说段落或分场台词剧本…"
                />

                <div className="sds-diag-box">
                    <div className="sds-diag-row">
                        <Tag color={hookDiag.passed ? "green" : "warning"}>
                            {hookDiag.passed ? <CheckCircle2 className="size-3 inline mr-1" /> : <AlertTriangle className="size-3 inline mr-1" />}
                            前 3 秒钩子得分 {hookDiag.score}
                        </Tag>
                        <Tag color={pitfalls.length === 0 ? "green" : "warning"}>
                            9 大废卡扫描：命中 {pitfalls.length} 处
                        </Tag>
                        <span className="sds-muted-text sds-tabular">
                            预计拆 {previewShots.length} 镜 · 当前 {existingShotsCount} 镜
                        </span>
                    </div>

                    {hookDiag.suggestions.length > 0 ? (
                        <div className="sds-diag-fixes">
                            {hookDiag.suggestions.map((sug) => (
                                <Button key={sug.id} size="small" onClick={() => setScriptDraft((prev) => sug.apply(prev))}>
                                    {sug.label}
                                </Button>
                            ))}
                        </div>
                    ) : null}

                    {pitfalls.length > 0 ? (
                        <div className="sds-pitfall-stack">
                            {pitfalls.map((item) => (
                                <div key={item.id} className="sds-pitfall-row">
                                    <div>
                                        <strong>{item.title}</strong>
                                        <p>{item.advice}</p>
                                    </div>
                                    <Button size="small" onClick={() => setScriptDraft((prev) => item.applyFix(prev))}>
                                        一键修正
                                    </Button>
                                </div>
                            ))}
                        </div>
                    ) : null}
                </div>

                <div className="sds-drawer-footer">
                    {onAskAgentPrepareBoard ? (
                        <Button
                            icon={<Sparkles className="size-4" />}
                            onClick={() => {
                                onClose();
                                onAskAgentPrepareBoard();
                            }}
                        >
                            让 Agent 铺画布分镜连线
                        </Button>
                    ) : null}
                    <Button loading={saving} onClick={() => void handleSaveScript()}>
                        保存剧本
                    </Button>
                    <Button
                        type="primary"
                        icon={<SplitSquareHorizontal className="size-4" />}
                        loading={syncingShots}
                        onClick={() => void handleSyncShotsToUnit()}
                    >
                        同步分镜到本集
                    </Button>
                </div>
            </div>
        </AppDrawer>
    );
}
