import { App, Button, Input, Select, Spin } from "antd";
import { ArrowLeft, Layers, PanelRightClose, PanelRightOpen, Plus, ShieldCheck, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import type { AssistantComposerRequest } from "@/pages/canvas/canvas-assistant-director-actions";
import {
    getProject,
    getProjectUnit,
    listProjects,
    type ProjectDetail,
    type ProjectShot,
    type ProjectSummary,
} from "@/services/api/projects";
import { DramaAgentDock } from "./drama-agent-dock";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";
import { DramaCastStrip } from "./drama-cast-strip";
import { DramaDeliveryDrawer } from "./drama-delivery-drawer";
import {
    buildDramaAgentActionPrompt,
    findStaleShots,
} from "./drama-diagnostics";
import {
    DRAMA_TEMPLATE_PRESETS,
    createSeededDramaProject,
    type DramaTemplatePreset,
} from "./drama-project-actions";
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
            message.error(err instanceof Error ? err.message : "加载剧集列表失败");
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
                setDetail(null);
                message.error(err instanceof Error ? err.message : "加载剧集详情失败");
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
            message.warning("请输入剧集项目名称");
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
            navigate(`/project/series/${encodeURIComponent(project.id)}`, { replace: true });
        } catch (err) {
            message.error(err instanceof Error ? err.message : "新建剧集失败");
        } finally {
            setCreatingProject(false);
        }
    };

    const handleLoadPreset = async (preset: DramaTemplatePreset) => {
        setCreatingProject(true);
        try {
            const { project, canvasId } = await createSeededDramaProject({
                title: preset.title,
                aspectRatio: preset.aspectRatio,
                script: preset.script,
                durationSec: preset.targetDurationSec,
                unitTitle: "第 1 集 · 开篇钩子",
                description: preset.subtitle,
            });
            setCreateModalOpen(false);
            setManualCanvasId(canvasId);
            await refreshProjectList();
            navigate(`/project/series/${encodeURIComponent(project.id)}`, { replace: true });
            message.success(`已载入「${preset.title}」并同步分镜与画布`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "载入示例失败");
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
                    <button
                        type="button"
                        className="sds-breadcrumb-btn"
                        onClick={() => navigate("/project")}
                    >
                        <ArrowLeft className="size-3.5" aria-hidden="true" />
                        <span>项目</span>
                    </button>
                    <span className="sds-breadcrumb-sep" aria-hidden="true">/</span>
                    {selectableProjects.length > 0 ? (
                        <Select
                            size="small"
                            style={{ minWidth: 210 }}
                            value={selectedProjectId || undefined}
                            onChange={(val) => {
                                setSelectedProjectId(val);
                                navigate(`/project/series/${encodeURIComponent(val)}`, { replace: true });
                            }}
                            options={selectableProjects.map((item) => ({
                                value: item.project.id,
                                label: `${item.project.name} · ${item.unitCount}集`,
                            }))}
                        />
                    ) : detail ? (
                        <span className="sds-project-name-fallback">{detail.project.name}</span>
                    ) : null}
                    <Button size="small" icon={<Plus className="size-3.5" />} onClick={() => setCreateModalOpen(true)}>
                        新建剧集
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
                        <div className="sds-notfound-card">
                            <h2>未找到对应剧集工程</h2>
                            <p>可以从项目库进入已有连载剧集，或回到「开始创作」直接和 Agent 聊剧本新建一部短剧。</p>
                            <div className="sds-inline-actions">
                                <Button onClick={() => navigate("/project")}>返回项目库</Button>
                                <Button
                                    type="primary"
                                    icon={<Sparkles className="size-3.5" />}
                                    onClick={() => navigate("/?skill=14811816970252")}
                                >
                                    去开始创作聊剧本
                                </Button>
                            </div>
                        </div>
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
                title="新建连载剧集"
                footer={null}
                width={440}
            >
                <div className="sds-modal-form">
                    <label className="sds-field">
                        <span>剧集名称</span>
                        <Input
                            placeholder={DRAMA_TEMPLATE_PRESETS[0].title}
                            value={newProjectTitle}
                            onChange={(e) => setNewProjectTitle(e.target.value)}
                            onPressEnter={() => void handleCreateBlankProject()}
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
                    <div className="rounded-lg border border-border bg-muted/35 p-2.5">
                        <div className="mb-1.5 text-[11px] text-muted-foreground">或 0 元一键载入分镜示例：</div>
                        <div className="flex flex-wrap gap-1.5">
                            {DRAMA_TEMPLATE_PRESETS.map((preset) => (
                                <Button
                                    key={preset.id}
                                    size="small"
                                    disabled={creatingProject}
                                    onClick={() => void handleLoadPreset(preset)}
                                >
                                    {preset.title}
                                </Button>
                            ))}
                        </div>
                    </div>
                    <div className="sds-modal-footer">
                        <Button onClick={() => setCreateModalOpen(false)}>取消</Button>
                        <Button type="primary" loading={creatingProject} onClick={() => void handleCreateBlankProject()}>
                            创建剧集
                        </Button>
                    </div>
                </div>
            </AppModal>
        </div>
    );
}
