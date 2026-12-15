import { App, Button, Input, Select, Spin } from "antd";
import { Film, Layers, PanelRightClose, PanelRightOpen, Plus, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import type { AssistantComposerRequest } from "@/pages/canvas/canvas-assistant-director-actions";
import {
    createProject,
    createProjectUnit,
    createUnitWorkflow,
    getProject,
    getProjectUnit,
    listProjects,
    replaceUnitShots,
    updateWorkflowStep,
    type ProjectDetail,
    type ProjectShot,
    type ProjectSummary,
} from "@/services/api/projects";
import { DramaAgentDock } from "./drama-agent-dock";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";
import { DramaCastStrip } from "./drama-cast-strip";
import { DramaDeliveryDrawer } from "./drama-delivery-drawer";
import {
    DRAMA_TEMPLATE_PRESETS,
    DramaEmptyHero,
    type DramaHeroPrepareInput,
    type DramaTemplatePreset,
} from "./drama-empty-hero";
import {
    buildDramaAgentActionPrompt,
    findStaleShots,
    getWorkflowStepTransitionPlan,
    splitScriptToShots,
} from "./drama-diagnostics";
import { DramaScriptDrawer } from "./drama-script-drawer";
import { DramaStoryboardWall } from "./drama-storyboard-wall";
import "./short-drama-studio.css";

export default function ShortDramaStudioPage() {
    const { message } = App.useApp();
    const { projectId: routeProjectId } = useParams<{ projectId?: string }>();
    const navigate = useNavigate();

    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [loadingList, setLoadingList] = useState(true);
    const [selectedProjectId, setSelectedProjectId] = useState<string>(routeProjectId || "");
    const [detail, setDetail] = useState<ProjectDetail | null>(null);
    const [loadingDetail, setLoadingDetail] = useState(false);
    const [activeUnitId, setActiveUnitId] = useState<string>("");

    const [agentOpen, setAgentOpen] = useState(false);
    const [pendingAgentRequest, setPendingAgentRequest] = useState<AssistantComposerRequest | null>(null);
    const [scriptDrawerOpen, setScriptDrawerOpen] = useState(false);
    const [deliveryDrawerOpen, setDeliveryDrawerOpen] = useState(false);
    const [creatingSample, setCreatingSample] = useState(false);
    const [openingCanvas, setOpeningCanvas] = useState(false);

    const [createModalOpen, setCreateModalOpen] = useState(false);
    const [newProjectTitle, setNewProjectTitle] = useState("");
    const [newProjectRatio, setNewProjectRatio] = useState<"9:16" | "16:9">("9:16");
    const [creatingProject, setCreatingProject] = useState(false);
    const [manualCanvasId, setManualCanvasId] = useState<string>("");

    const shellRef = useRef<HTMLDivElement | null>(null);
    const activeUnitIdRef = useRef(activeUnitId);
    activeUnitIdRef.current = activeUnitId;
    const hydratedUnitKeysRef = useRef<Record<string, boolean>>({});
    const agentSeqRef = useRef(1);

    const dramaProjects = useMemo(
        () => projects.filter((item) => item.project.type === "short-drama" || item.project.type === "drama"),
        [projects],
    );
    const selectableProjects = dramaProjects.length > 0 ? dramaProjects : projects;

    const refreshProjectList = useCallback(async () => {
        setLoadingList(true);
        try {
            const res = await listProjects();
            const list = res.projects || [];
            setProjects(list);
            if (!routeProjectId && !selectedProjectId && list.length > 0) {
                const preferred = list.find((item) => item.project.type === "short-drama") || list[0];
                setSelectedProjectId(preferred.project.id);
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "加载短剧项目失败");
        } finally {
            setLoadingList(false);
        }
    }, [message, routeProjectId, selectedProjectId]);

    const hydrateUnitScript = useCallback(async (projectId: string, unitId: string) => {
        const key = `${projectId}:${unitId}`;
        if (hydratedUnitKeysRef.current[key]) return;
        try {
            const { unit } = await getProjectUnit(projectId, unitId);
            hydratedUnitKeysRef.current[key] = true;
            setDetail((prev) =>
                prev && prev.project.id === projectId
                    ? { ...prev, units: prev.units.map((item) => (item.id === unit.id ? unit : item)) }
                    : prev,
            );
        } catch {
            // Keep list summary if unit hydration fails transiently.
        }
    }, []);

    const refreshDetail = useCallback(
        async (targetId?: string) => {
            const id = targetId || selectedProjectId;
            if (!id) {
                setDetail(null);
                return;
            }
            setLoadingDetail(true);
            try {
                const next = await getProject(id);
                const orderedUnits = next.units.slice().sort((a, b) => a.position - b.position);
                const currentUnitId = activeUnitIdRef.current;
                const resolvedUnitId =
                    orderedUnits.find((item) => item.id === currentUnitId)?.id || orderedUnits[0]?.id || "";
                if (resolvedUnitId) {
                    const targetUnit = orderedUnits.find((item) => item.id === resolvedUnitId);
                    if (targetUnit && !targetUnit.sourceText && targetUnit.wordCount > 0) {
                        const { unit } = await getProjectUnit(id, resolvedUnitId);
                        hydratedUnitKeysRef.current[`${id}:${resolvedUnitId}`] = true;
                        next.units = next.units.map((item) => (item.id === unit.id ? unit : item));
                    }
                }
                setDetail(next);
                setAgentOpen(true);
                if (resolvedUnitId) setActiveUnitId(resolvedUnitId);
            } catch (err) {
                message.error(err instanceof Error ? err.message : "加载短剧详情失败");
            } finally {
                setLoadingDetail(false);
            }
        },
        [message, selectedProjectId],
    );

    useEffect(() => {
        void refreshProjectList();
    }, [refreshProjectList]);

    useEffect(() => {
        if (routeProjectId && routeProjectId !== selectedProjectId) {
            setSelectedProjectId(routeProjectId);
        }
    }, [routeProjectId, selectedProjectId]);

    useEffect(() => {
        setManualCanvasId("");
        if (selectedProjectId) void refreshDetail(selectedProjectId);
        else setDetail(null);
    }, [selectedProjectId, refreshDetail]);

    useEffect(() => {
        if (!detail || !activeUnitId) return;
        const unit = detail.units.find((item) => item.id === activeUnitId);
        if (unit && !unit.sourceText && unit.wordCount > 0) {
            void hydrateUnitScript(detail.project.id, unit.id);
        }
    }, [detail, activeUnitId, hydrateUnitScript]);

    const sortedUnits = useMemo(
        () => (detail?.units || []).slice().sort((a, b) => a.position - b.position),
        [detail?.units],
    );
    const activeUnit = useMemo(
        () => detail?.units.find((item) => item.id === activeUnitId) || sortedUnits[0],
        [detail, activeUnitId, sortedUnits],
    );
    const staleReport = useMemo(
        () => (detail ? findStaleShots(detail) : { staleShots: [], affectedShotIds: [], staleArtifactCount: 0 }),
        [detail],
    );

    const linkedCanvasId = useMemo(() => {
        if (manualCanvasId) return manualCanvasId;
        if (!detail || !activeUnit) return "";
        const link = detail.canvasUnitLinks.find((item) => item.unitId === activeUnit.id);
        return link?.canvasId || detail.canvases[0]?.id || "";
    }, [detail, activeUnit, manualCanvasId]);

    const dispatchAgentPrompt = useCallback((promptText: string) => {
        setAgentOpen(true);
        setPendingAgentRequest({
            id: agentSeqRef.current++,
            text: promptText,
            autoSend: true,
        });
    }, []);

    const createSeededDramaProject = useCallback(
        async (opts: {
            title: string;
            aspectRatio: "9:16" | "16:9";
            script: string;
            durationSec: number;
            unitTitle?: string;
            description?: string;
        }) => {
            const { project } = await createProject({
                name: opts.title,
                type: "short-drama",
                aspectRatio: opts.aspectRatio,
                description: opts.description || "0 元引导剧本与多集连载工程",
            });
            const { unit } = await createProjectUnit(project.id, {
                kind: "episode",
                title: opts.unitTitle || "第 1 集",
                sourceText: opts.script,
                position: 0,
            });
            const drafts = opts.script.trim() ? splitScriptToShots(opts.script, opts.durationSec) : [];
            if (drafts.length > 0) {
                const detailSnap = await getProject(project.id);
                await replaceUnitShots(project.id, unit.id, {
                    expectedShotIds: [],
                    expectedRevision: detailSnap.project.revision,
                    shots: drafts.map((draft, index) => ({
                        unitId: unit.id,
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
                const { workflow } = await createUnitWorkflow(project.id, unit.id);
                const storyStep = workflow.steps.find((s) => s.stepKey === "story");
                if (storyStep) {
                    for (const nextStatus of getWorkflowStepTransitionPlan(storyStep.status)) {
                        await updateWorkflowStep(project.id, storyStep.id, {
                            status: nextStatus,
                            outputJson: nextStatus === "completed" ? JSON.stringify({ shotCount: drafts.length }) : undefined,
                        });
                    }
                }
            }
            const readyDetail = await getProject(project.id);
            const readyUnits = readyDetail.units.slice().sort((a, b) => a.position - b.position);
            const canvasUrl = await openOrCreateCanvasForUnit(readyDetail, readyUnits[0] || unit);
            const canvasId = decodeURIComponent(canvasUrl.replace(/^\/canvas\//, "").split(/[?#]/)[0] || "");
            return { project, unit, canvasId };
        },
        [],
    );

    const handleLoadPreset = async (preset: DramaTemplatePreset) => {
        setCreatingSample(true);
        try {
            const { project, unit, canvasId } = await createSeededDramaProject({
                title: preset.title,
                aspectRatio: preset.aspectRatio,
                script: preset.script,
                durationSec: preset.targetDurationSec,
                unitTitle: "第 1 集 · 开篇钩子",
                description: preset.subtitle,
            });
            await refreshProjectList();
            setManualCanvasId(canvasId);
            setSelectedProjectId(project.id);
            setActiveUnitId(unit.id);
            await refreshDetail(project.id);
            message.success(`已载入「${preset.title}」并同步分镜与画布`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "载入示例失败");
        } finally {
            setCreatingSample(false);
        }
    };

    const handlePrepareWithAgent = async (input: DramaHeroPrepareInput) => {
        setCreatingSample(true);
        try {
            const snippet = input.ideaOrScript.slice(0, 14).replace(/\s+/g, " ");
            const title = snippet ? `短剧·${snippet}` : "新建 AI 短剧项目";
            const { project, unit, canvasId } = await createSeededDramaProject({
                title,
                aspectRatio: input.aspectRatio,
                script: input.ideaOrScript,
                durationSec: input.targetDurationSec,
                unitTitle: "第 1 集",
            });
            await refreshProjectList();
            setManualCanvasId(canvasId);
            setSelectedProjectId(project.id);
            setActiveUnitId(unit.id);
            await refreshDetail(project.id);
            dispatchAgentPrompt(
                buildDramaAgentActionPrompt({
                    kind: "prepare_drama",
                    projectId: project.id,
                    projectName: project.name,
                    unitId: unit.id,
                    unitTitle: unit.title,
                    canvasId,
                    aspectRatio: input.aspectRatio,
                    targetDurationSec: input.targetDurationSec,
                    qualityMode: input.qualityMode,
                    ideaOrScript: input.ideaOrScript,
                }),
            );
        } catch (err) {
            message.error(err instanceof Error ? err.message : "启动导演 Agent 失败");
        } finally {
            setCreatingSample(false);
        }
    };

    const handleOpenInCanvas = async () => {
        if (!detail || !activeUnit) return;
        setOpeningCanvas(true);
        try {
            const targetPath = await openOrCreateCanvasForUnit(detail, activeUnit);
            const canvasId = decodeURIComponent(targetPath.replace(/^\/canvas\//, "").split(/[?#]/)[0] || "");
            if (canvasId) setManualCanvasId(canvasId);
            await refreshDetail(detail.project.id);
            navigate(targetPath, { state: { openAssistant: true } });
        } catch (err) {
            message.error(err instanceof Error ? err.message : "打开画布失败");
        } finally {
            setOpeningCanvas(false);
        }
    };

    const handleCreateBlankProject = async () => {
        const cleanTitle = newProjectTitle.trim();
        if (!cleanTitle) {
            message.warning("请输入短剧项目名称");
            return;
        }
        setCreatingProject(true);
        try {
            const { project } = await createSeededDramaProject({
                title: cleanTitle,
                aspectRatio: newProjectRatio,
                script: "",
                durationSec: 30,
            });
            setCreateModalOpen(false);
            setNewProjectTitle("");
            await refreshProjectList();
            setSelectedProjectId(project.id);
            await refreshDetail(project.id);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "新建项目失败");
        } finally {
            setCreatingProject(false);
        }
    };

    const handleAskAgentShot = (kind: "shot_keyframe" | "shot_trial" | "shot_upscale", shot: ProjectShot, plot: string) => {
        if (!detail) return;
        dispatchAgentPrompt(
            buildDramaAgentActionPrompt({
                kind,
                projectId: detail.project.id,
                projectName: detail.project.name,
                unitId: activeUnit?.id,
                unitTitle: activeUnit?.title,
                canvasId: linkedCanvasId,
                shotTitle: shot.title,
                shotPlot: plot,
            }),
        );
    };

    const handleAskAgentBatch = (kind: "batch_keyframes" | "batch_trials") => {
        if (!detail) return;
        dispatchAgentPrompt(
            buildDramaAgentActionPrompt({
                kind,
                projectId: detail.project.id,
                projectName: detail.project.name,
                unitId: activeUnit?.id,
                unitTitle: activeUnit?.title,
                canvasId: linkedCanvasId,
            }),
        );
    };

    return (
        <div ref={shellRef} className="short-drama-studio-page">
            <header className="sds-topbar">
                <div className="sds-topbar-left">
                    <div className="sds-brand-title">
                        <Film className="size-4" aria-hidden="true" />
                        <span>短剧工作室</span>
                    </div>
                    {selectableProjects.length > 0 ? (
                        <Select
                            size="small"
                            style={{ minWidth: 210 }}
                            value={selectedProjectId || undefined}
                            onChange={(val) => {
                                setSelectedProjectId(val);
                                navigate(`/studio/drama/${encodeURIComponent(val)}`, { replace: true });
                            }}
                            options={selectableProjects.map((item) => ({
                                value: item.project.id,
                                label: `${item.project.name} · ${item.unitCount}集`,
                            }))}
                        />
                    ) : null}
                    <Button size="small" icon={<Plus className="size-3.5" />} onClick={() => setCreateModalOpen(true)}>
                        新建项目
                    </Button>
                    {sortedUnits.length > 0 ? (
                        <div className="sds-topbar-units">
                            {sortedUnits.map((unit) => (
                                <button
                                    key={unit.id}
                                    type="button"
                                    className="sds-top-unit-pill"
                                    data-active={unit.id === activeUnit?.id ? "true" : "false"}
                                    onClick={() => setActiveUnitId(unit.id)}
                                >
                                    {unit.title}
                                </button>
                            ))}
                        </div>
                    ) : null}
                </div>

                <div className="sds-topbar-right">
                    {detail ? (
                        <>
                            <div className="sds-view-switch" role="group" aria-label="工作模式切换">
                                <span className="sds-view-tab" data-active="true">
                                    分镜视图
                                </span>
                                <button
                                    type="button"
                                    className="sds-view-tab"
                                    data-active="false"
                                    disabled={openingCanvas}
                                    onClick={() => void handleOpenInCanvas()}
                                >
                                    <Layers className="size-3.5" aria-hidden="true" />
                                    无限画布
                                </button>
                            </div>
                            <Button
                                size="small"
                                icon={<ShieldCheck className="size-3.5" />}
                                onClick={() => setDeliveryDrawerOpen(true)}
                            >
                                精剪与过审
                            </Button>
                        </>
                    ) : null}
                    <Button
                        size="small"
                        type={agentOpen ? "default" : "primary"}
                        icon={agentOpen ? <PanelRightClose className="size-3.5" /> : <PanelRightOpen className="size-3.5" />}
                        onClick={() => setAgentOpen((prev) => !prev)}
                    >
                        导演 Agent
                    </Button>
                </div>
            </header>

            <div className="sds-workspace-shell">
                <main className="sds-main-scroll">
                    {loadingList || (selectedProjectId && loadingDetail && !detail) ? (
                        <div className="sds-loading-center">
                            <Spin />
                        </div>
                    ) : !detail ? (
                        <DramaEmptyHero
                            busy={creatingSample}
                            onLoadPreset={handleLoadPreset}
                            onPrepareWithAgent={handlePrepareWithAgent}
                        />
                    ) : (
                        <div className="sds-studio-canvas">
                            <DramaCastStrip
                                detail={detail}
                                activeUnit={activeUnit}
                                staleReport={staleReport}
                                onRefresh={() => refreshDetail(detail.project.id)}
                                onOpenScriptDrawer={() => setScriptDrawerOpen(true)}
                                onAskAgentTurnaround={(characterName, wardrobeAnchor) =>
                                    dispatchAgentPrompt(
                                        buildDramaAgentActionPrompt({
                                            kind: "character_turnaround",
                                            projectId: detail.project.id,
                                            projectName: detail.project.name,
                                            unitId: activeUnit?.id,
                                            canvasId: linkedCanvasId,
                                            characterName,
                                            wardrobeAnchor,
                                        }),
                                    )
                                }
                            />

                            <DramaStoryboardWall
                                detail={detail}
                                activeUnit={activeUnit}
                                staleReport={staleReport}
                                openingCanvas={openingCanvas}
                                onRefresh={() => refreshDetail(detail.project.id)}
                                onOpenScriptDrawer={() => setScriptDrawerOpen(true)}
                                onOpenCanvas={() => void handleOpenInCanvas()}
                                onAskAgentShot={handleAskAgentShot}
                                onAskAgentBatch={handleAskAgentBatch}
                            />
                        </div>
                    )}
                </main>

                <DramaAgentDock
                    open={agentOpen}
                    shellRef={shellRef}
                    detail={detail}
                    activeUnit={activeUnit}
                    linkedCanvasId={linkedCanvasId}
                    pendingRequest={pendingAgentRequest}
                    onOpenChange={setAgentOpen}
                    onConsumeRequest={(id) =>
                        setPendingAgentRequest((prev) => (prev && prev.id === id ? null : prev))
                    }
                    onRefreshProject={() => refreshDetail(detail?.project.id)}
                    onBindCanvasId={setManualCanvasId}
                />
            </div>

            {detail ? (
                <>
                    <DramaScriptDrawer
                        open={scriptDrawerOpen}
                        onClose={() => setScriptDrawerOpen(false)}
                        detail={detail}
                        activeUnit={activeUnit}
                        onSelectUnit={setActiveUnitId}
                        onRefresh={() => refreshDetail(detail.project.id)}
                    />
                    <DramaDeliveryDrawer
                        open={deliveryDrawerOpen}
                        onClose={() => setDeliveryDrawerOpen(false)}
                        detail={detail}
                        activeUnit={activeUnit}
                        onRefresh={() => refreshDetail(detail.project.id)}
                        onAskAgentPrecheck={() =>
                            dispatchAgentPrompt(
                                buildDramaAgentActionPrompt({
                                    kind: "delivery_precheck",
                                    projectId: detail.project.id,
                                    projectName: detail.project.name,
                                    unitId: activeUnit?.id,
                                    unitTitle: activeUnit?.title,
                                    canvasId: linkedCanvasId,
                                }),
                            )
                        }
                    />
                </>
            ) : null}

            <AppModal
                open={createModalOpen}
                onCancel={() => setCreateModalOpen(false)}
                title="新建短剧项目"
                footer={null}
                width={420}
            >
                <div className="sds-modal-form">
                    <label className="sds-field">
                        <span>剧集名称</span>
                        <Input
                            placeholder={DRAMA_TEMPLATE_PRESETS[0].title}
                            value={newProjectTitle}
                            onChange={(e) => setNewProjectTitle(e.target.value)}
                        />
                    </label>
                    <label className="sds-field">
                        <span>默认画幅</span>
                        <Select
                            value={newProjectRatio}
                            onChange={setNewProjectRatio}
                            options={[
                                { value: "9:16", label: "9:16 竖屏（抖音 / 红果 / 视频号）" },
                                { value: "16:9", label: "16:9 横屏" },
                            ]}
                        />
                    </label>
                    <div className="sds-modal-footer">
                        <Button onClick={() => setCreateModalOpen(false)}>取消</Button>
                        <Button type="primary" loading={creatingProject} onClick={() => void handleCreateBlankProject()}>
                            创建项目
                        </Button>
                    </div>
                </div>
            </AppModal>
        </div>
    );
}
