import { App, Button, Input, Select, Skeleton, Tag } from "antd";
import { Clapperboard, Plus, RefreshCw, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import { PageHeader, WorkspacePage } from "@/components/layout/workspace-page";
import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import {
    createProject,
    createProjectUnit,
    getProject,
    getProjectUnit,
    listProjects,
    updateProjectUnit,
    type ProjectDetail,
    type ProjectSummary,
} from "@/services/api/projects";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";
import {
    SHORT_DRAMA_SAMPLE_SCRIPT,
    SHORT_DRAMA_SAMPLE_TITLE,
    computeEpisodeProgress,
    findStaleShots,
} from "./drama-diagnostics";
import { DramaStepBible } from "./drama-step-bible";
import { DramaStepDelivery } from "./drama-step-delivery";
import { DramaStepScript } from "./drama-step-script";
import { DramaStepStoryboard } from "./drama-step-storyboard";
import { DramaSummaryRail } from "./drama-summary-rail";
import "./short-drama-studio.css";
import "./short-drama-steps.css";

type StudioStepKey = 1 | 2 | 3 | 4;

const STUDIO_STEPS: Array<{ step: StudioStepKey; label: string; subtitle: string }> = [
    { step: 1, label: "Step 1 · 剧本与钩子", subtitle: "拆集 / 前3秒诊断" },
    { step: 2, label: "Step 2 · 资产圣经", subtitle: "角色三视图 / 音色" },
    { step: 3, label: "Step 3 · 分镜漏斗", subtitle: "480p 试样 / 2×超分" },
    { step: 4, label: "Step 4 · 精剪交付", subtitle: "-14 LUFS / 过审" },
];

export default function ShortDramaStudioPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const { projectId: routeProjectId } = useParams<{ projectId?: string }>();

    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [loadingList, setLoadingList] = useState(true);
    const [detail, setDetail] = useState<ProjectDetail | null>(null);
    const [loadingDetail, setLoadingDetail] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [activeStep, setActiveStep] = useState<StudioStepKey>(1);
    const [activeUnitId, setActiveUnitId] = useState<string>("");

    const [createModalOpen, setCreateModalOpen] = useState(false);
    const [newName, setNewName] = useState("");
    const [newAspectRatio, setNewAspectRatio] = useState("9:16");
    const [newDescription, setNewDescription] = useState("");
    const [creatingProject, setCreatingProject] = useState(false);
    const [loadingSample, setLoadingSample] = useState(false);
    const [openingCanvas, setOpeningCanvas] = useState(false);

    const activeProjectId = routeProjectId || projects[0]?.project.id || "";
    const detailRequestSeqRef = useRef(0);
    const activeUnitIdRef = useRef(activeUnitId);
    activeUnitIdRef.current = activeUnitId;
    const hydratedUnitKeysRef = useRef(new Set<string>());

    const refreshProjectList = useCallback(async (signal?: AbortSignal) => {
        const res = await listProjects(signal);
        const items = Array.isArray(res.projects) ? res.projects : [];
        setProjects(items);
        return items;
    }, []);

    const refreshDetail = useCallback(async (targetId = activeProjectId) => {
        if (!targetId) {
            setDetail(null);
            return;
        }
        const seq = ++detailRequestSeqRef.current;
        setLoadingDetail(true);
        setLoadError("");
        try {
            const loaded = await getProject(targetId);
            if (seq !== detailRequestSeqRef.current) return;
            const sorted = loaded.units.slice().sort((a, b) => a.position - b.position);
            const selectedUnit =
                sorted.find((u) => u.id === activeUnitIdRef.current) || sorted[0];
            if (selectedUnit && selectedUnit.wordCount > 0 && !selectedUnit.sourceText) {
                const hydratedRes = await getProjectUnit(targetId, selectedUnit.id).catch(() => null);
                if (seq !== detailRequestSeqRef.current) return;
                if (hydratedRes?.unit) {
                    hydratedUnitKeysRef.current.add(`${hydratedRes.unit.id}:${hydratedRes.unit.updatedAt}`);
                    loaded.units = loaded.units.map((u) =>
                        u.id === hydratedRes.unit.id ? { ...u, sourceText: hydratedRes.unit.sourceText } : u,
                    );
                }
            }
            setDetail(loaded);
            setActiveUnitId((prev) => {
                if (prev && loaded.units.some((u) => u.id === prev)) return prev;
                const first = loaded.units.slice().sort((a, b) => a.position - b.position)[0];
                return first?.id || "";
            });
        } catch (err) {
            if (seq !== detailRequestSeqRef.current) return;
            setLoadError(err instanceof Error ? err.message : "读取短剧项目失败");
        } finally {
            if (seq === detailRequestSeqRef.current) {
                setLoadingDetail(false);
            }
        }
    }, [activeProjectId]);

    useEffect(() => {
        if (!detail || !activeUnitId) return;
        const unit = detail.units.find((u) => u.id === activeUnitId);
        const key = unit ? `${unit.id}:${unit.updatedAt}` : "";
        if (!unit || unit.wordCount <= 0 || unit.sourceText || hydratedUnitKeysRef.current.has(key)) return;
        hydratedUnitKeysRef.current.add(key);
        const controller = new AbortController();
        const projectId = detail.project.id;
        void getProjectUnit(projectId, unit.id, controller.signal)
            .then(({ unit: hydrated }) => {
                setDetail((prev) => {
                    if (!prev || prev.project.id !== projectId) return prev;
                    return {
                        ...prev,
                        units: prev.units.map((u) =>
                            u.id === hydrated.id ? { ...u, sourceText: hydrated.sourceText } : u,
                        ),
                    };
                });
            })
            .catch(() => {
                hydratedUnitKeysRef.current.delete(key);
            });
        return () => controller.abort();
    }, [activeUnitId, detail]);

    useEffect(() => {
        const controller = new AbortController();
        setLoadingList(true);
        refreshProjectList(controller.signal)
            .catch((err) => {
                if (err instanceof DOMException && err.name === "AbortError") return;
                setLoadError(err instanceof Error ? err.message : "读取项目列表失败");
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoadingList(false);
            });
        return () => controller.abort();
    }, [refreshProjectList]);

    useEffect(() => {
        if (!activeProjectId) {
            setDetail(null);
            return;
        }
        void refreshDetail(activeProjectId);
    }, [activeProjectId, refreshDetail]);

    const activeUnit = useMemo(() => {
        if (!detail) return undefined;
        const sorted = detail.units.slice().sort((a, b) => a.position - b.position);
        return sorted.find((u) => u.id === activeUnitId) ?? sorted[0];
    }, [activeUnitId, detail]);

    const progress = useMemo(
        () => (detail ? computeEpisodeProgress(detail) : null),
        [detail],
    );
    const staleReport = useMemo(
        () => (detail ? findStaleShots(detail) : null),
        [detail],
    );

    const handleCreateProject = async () => {
        const name = newName.trim();
        if (!name) {
            message.warning("请输入短剧项目名称");
            return;
        }
        setCreatingProject(true);
        try {
            const { project } = await createProject({
                name,
                type: "short-drama",
                aspectRatio: newAspectRatio,
                sourceType: "blank",
                description: newDescription.trim(),
            });
            await createProjectUnit(project.id, {
                kind: "episode",
                title: "第 1 集",
                sourceText: "",
                position: 0,
            });
            await refreshProjectList();
            setCreateModalOpen(false);
            setNewName("");
            setNewDescription("");
            setActiveStep(1);
            void navigate(`/studio/drama/${encodeURIComponent(project.id)}`);
            message.success(`已创建短剧项目「${project.name}」`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "创建短剧项目失败");
        } finally {
            setCreatingProject(false);
        }
    };

    const handleLoadSampleScript = async () => {
        setLoadingSample(true);
        try {
            if (!detail) {
                const existingSample = projects.find((item) => item.project.name === SHORT_DRAMA_SAMPLE_TITLE);
                if (existingSample) {
                    void navigate(`/studio/drama/${encodeURIComponent(existingSample.project.id)}`);
                    setActiveStep(1);
                    message.success("已切换到 0 元示例短剧项目（不消耗算力）");
                    return;
                }
                const { project } = await createProject({
                    name: SHORT_DRAMA_SAMPLE_TITLE,
                    type: "short-drama",
                    aspectRatio: "9:16",
                    sourceType: "blank",
                    description: "内置 0 元演示剧本：豪门反转短剧第 1 集，含前 3 秒钩子与分镜节拍。",
                });
                const { unit } = await createProjectUnit(project.id, {
                    kind: "episode",
                    title: "第 1 集 · 假面晚宴",
                    sourceText: SHORT_DRAMA_SAMPLE_SCRIPT,
                    position: 0,
                });
                await refreshProjectList();
                setActiveUnitId(unit.id);
                setActiveStep(1);
                void navigate(`/studio/drama/${encodeURIComponent(project.id)}`);
                message.success("已加载 0 元示例剧本（不消耗任何算力）");
                return;
            }

            const targetUnit = activeUnit;
            if (targetUnit) {
                await updateProjectUnit(detail.project.id, targetUnit.id, {
                    title: targetUnit.title,
                    sourceText: SHORT_DRAMA_SAMPLE_SCRIPT,
                    status: targetUnit.status,
                });
                await refreshDetail(detail.project.id);
            } else {
                const { unit } = await createProjectUnit(detail.project.id, {
                    kind: "episode",
                    title: "第 1 集 · 假面晚宴",
                    sourceText: SHORT_DRAMA_SAMPLE_SCRIPT,
                    position: 0,
                });
                await refreshDetail(detail.project.id);
                setActiveUnitId(unit.id);
            }
            setActiveStep(1);
            message.success("已加载 0 元示例剧本到当前分集");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "加载示例剧本失败");
        } finally {
            setLoadingSample(false);
        }
    };

    const handleQuickOpenCanvas = async () => {
        if (!detail) return;
        setOpeningCanvas(true);
        try {
            const path = await openOrCreateCanvasForUnit(detail, activeUnit);
            void navigate(path);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "打开画布失败");
        } finally {
            setOpeningCanvas(false);
        }
    };

    return (
        <WorkspacePage className="short-drama-studio-page">
            <PageHeader
                title="短剧工作室"
                description="4 步引导完成多集连载、角色音色锁脸、480p 试样漏斗与 -14 LUFS 过审交付。"
                meta={
                    detail ? (
                        <Tag color="blue">{detail.project.aspectRatio || "9:16"}</Tag>
                    ) : null
                }
                actions={
                    <>
                        <Select
                            value={activeProjectId || undefined}
                            placeholder={loadingList ? "加载项目中..." : "选择短剧项目"}
                            loading={loadingList}
                            options={projects.map((item) => ({
                                value: item.project.id,
                                label: `${item.project.name}（${item.unitCount}集）`,
                            }))}
                            onChange={(id) => void navigate(`/studio/drama/${encodeURIComponent(id)}`)}
                            style={{ minWidth: 210 }}
                        />
                        <Button
                            icon={<Sparkles className="size-3.5" />}
                            loading={loadingSample}
                            onClick={() => void handleLoadSampleScript()}
                        >
                            加载 0 元示例剧本
                        </Button>
                        <Button
                            type="primary"
                            icon={<Plus className="size-3.5" />}
                            onClick={() => setCreateModalOpen(true)}
                        >
                            新建短剧项目
                        </Button>
                    </>
                }
            />

            <nav className="sds-stepper" aria-label="短剧工作室四步引导">
                {STUDIO_STEPS.map((item) => {
                    const active = activeStep === item.step;
                    return (
                        <button
                            key={item.step}
                            type="button"
                            className="sds-step-btn"
                            aria-current={active ? "step" : undefined}
                            data-state={active ? "active" : "idle"}
                            onClick={() => setActiveStep(item.step)}
                        >
                            <span className="sds-step-num">{item.step}</span>
                            <span className="sds-step-copy">
                                <strong>{item.label}</strong>
                                <span>{item.subtitle}</span>
                            </span>
                        </button>
                    );
                })}
            </nav>

            {loadError ? (
                <div className="sds-error-banner" role="alert">
                    <span>{loadError}</span>
                    <Button size="small" icon={<RefreshCw className="size-3.5" />} onClick={() => void refreshDetail()}>
                        重试
                    </Button>
                </div>
            ) : null}

            {loadingList && !detail ? (
                <div className="sds-panel">
                    <Skeleton active paragraph={{ rows: 6 }} />
                </div>
            ) : !detail ? (
                loadingDetail ? (
                    <div className="sds-panel">
                        <Skeleton active paragraph={{ rows: 6 }} />
                    </div>
                ) : (
                    <div className="sds-panel">
                        <EmptyState
                            icon={Clapperboard}
                            title="开始你的第一部 AI 短剧"
                            description="可点击右上角「新建短剧项目」，或先用「加载 0 元示例剧本」零成本体验拆镜、诊断与时间线流程。"
                            action={
                                <div className="sds-inline-actions">
                                    <Button icon={<Sparkles className="size-3.5" />} loading={loadingSample} onClick={() => void handleLoadSampleScript()}>
                                        加载 0 元示例剧本
                                    </Button>
                                    <Button type="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreateModalOpen(true)}>
                                        新建短剧项目
                                    </Button>
                                </div>
                            }
                        />
                    </div>
                )
            ) : (
                <div className="sds-main-layout">
                    <div className="sds-stage-column">
                        {activeStep === 1 ? (
                            <DramaStepScript
                                detail={detail}
                                activeUnit={activeUnit}
                                onSelectUnit={setActiveUnitId}
                                onRefresh={() => refreshDetail(detail.project.id)}
                                onGoNextStep={() => setActiveStep(2)}
                            />
                        ) : activeStep === 2 ? (
                            <DramaStepBible
                                detail={detail}
                                onRefresh={() => refreshDetail(detail.project.id)}
                                onJumpToStep3={() => setActiveStep(3)}
                            />
                        ) : activeStep === 3 ? (
                            <DramaStepStoryboard
                                detail={detail}
                                activeUnit={activeUnit}
                                onSelectUnit={setActiveUnitId}
                                onRefresh={() => refreshDetail(detail.project.id)}
                                onGoNextStep={() => setActiveStep(4)}
                            />
                        ) : (
                            <DramaStepDelivery
                                detail={detail}
                                activeUnit={activeUnit}
                                onRefresh={() => refreshDetail(detail.project.id)}
                            />
                        )}
                    </div>

                    <DramaSummaryRail
                        detail={detail}
                        activeUnit={activeUnit}
                        progress={progress}
                        staleReport={staleReport}
                        openingCanvas={openingCanvas}
                        onSelectUnit={setActiveUnitId}
                        onOpenCanvas={() => void handleQuickOpenCanvas()}
                    />
                </div>
            )}

            <AppModal
                open={createModalOpen}
                title="新建短剧项目"
                className="short-drama-studio-page"
                onCancel={() => setCreateModalOpen(false)}
                onOk={() => void handleCreateProject()}
                okText="创建并开始第 1 步"
                cancelText="取消"
                confirmLoading={creatingProject}
            >
                <div className="sds-modal-form">
                    <label className="sds-field-stack">
                        <span className="sds-field-label">短剧项目名称</span>
                        <Input
                            autoFocus
                            value={newName}
                            placeholder="例如：雨夜豪门反杀（第一季）"
                            onChange={(event) => setNewName(event.target.value)}
                            onPressEnter={() => void handleCreateProject()}
                        />
                    </label>
                    <label className="sds-field-stack">
                        <span className="sds-field-label">默认画幅</span>
                        <Select
                            value={newAspectRatio}
                            options={[
                                { value: "9:16", label: "9:16 竖屏微短剧（默认）" },
                                { value: "16:9", label: "16:9 横屏漫剧" },
                                { value: "3:4", label: "3:4 竖版卡片" },
                            ]}
                            onChange={setNewAspectRatio}
                        />
                    </label>
                    <label className="sds-field-stack">
                        <span className="sds-field-label">一句话梗概（可选）</span>
                        <Input.TextArea
                            rows={3}
                            value={newDescription}
                            placeholder="例如：女主当众反杀夺回集团，每集 30 秒高密度反转。"
                            onChange={(event) => setNewDescription(event.target.value)}
                        />
                    </label>
                </div>
            </AppModal>
        </WorkspacePage>
    );
}
