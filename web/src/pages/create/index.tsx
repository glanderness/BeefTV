import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { WorkspaceRunningCapsule } from "@/components/layout/workspace-running-capsule";
import { showWorkspaceArchiveToast } from "@/components/layout/workspace-archive-toast";
import { buildCanvasAgentMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { navigateToSettings } from "@/lib/settings-navigation";
import { getActiveUserScope, onStorageNamespaceChange } from "@/lib/user-scope";
import type { AssistantComposerRequest } from "@/pages/canvas/canvas-assistant-director-actions";
import { CanvasAssistantSidebar, type AssistantPageStarter } from "@/pages/canvas/canvas-assistant-sidebar";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import { useCanvasAssistantContinuation } from "@/pages/canvas/use-canvas-assistant-continuation";
import { useCanvasAssistantProposal } from "@/pages/canvas/use-canvas-assistant-proposal";
import type { Skill } from "@/services/api/skills";
import { CREATE_LAUNCHPAD_DRAFT_KEY, readAssistantInputDraft, type PreparedAssistantInputDraft } from "@/services/assistant-attachments";
import {
    createLocalCanvasProject,
    hydrateLocalCanvasProjectsFromBackend,
    openLocalCanvasProjectFromBackend,
    refreshLocalCanvasProjectIfChanged,
} from "@/services/local-workspace-repository";
import { renameWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import { deriveCanvasTitle as derivePromptCanvasTitle } from "@/lib/canvas/derive-canvas-title";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useWorkspaceMultiProjectStore } from "@/stores/use-workspace-multi-project-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import { useShowcaseCatalog } from "@/services/api/showcase";
import { CreateAgentTitle } from "./create-agent-title-reel";
import { CREATE_SHOWCASE_CASES, type CreateShowcaseCase } from "./create-showcase-cases";
import { buildShowcaseReferenceNode } from "./showcase-canvas-seed";
import "./create-agent-home.css";

const EMPTY_NODES: CanvasNodeData[] = [];
const EMPTY_CONNECTIONS: CanvasConnection[] = [];

export const COMMERCIAL_WORKFLOW_STARTERS: readonly AssistantPageStarter[] = [
    {
        id: "viral-video-clone",
        skillId: "viral-video-clone",
        title: "爆款视频复刻",
        shortTitle: "爆款复刻",
        description: "一期聚焦 15–45 秒短片：HappyWan / Seedance 2.5 元素换角与风格迁移，先试样再出片",
        prompt: "请使用爆款视频复刻工作流（第一阶段短视频元素替换）：优先识别 15–45 秒原片能否走 HappyWan / Seedance 2.5 Flash 的 replace_element 保留运镜换主角或换商品（先分离跨语种原声、建替换主体锚点图），先跑 480p 试样验收，再升清交付。",
    },
    {
        id: "short-drama-series",
        skillId: "14811816970252",
        title: "短剧连载创作",
        shortTitle: "短剧连载",
        description: "Agent 统筹全套短剧管线：剧本分镜、定妆三视图、首帧连线、配音音效、过审角标与成片交付",
        prompt: "请作为短剧导演使用 BeefTV 全套制作管线与我共创连载项目：1) 调 project.drama.upsert 落库短剧与含前 3 秒强冲突钩子的第 1 集，并用 project.bible.update 锁定视觉圣经；2) 调 project.character.lock 锁定角色服装锚点与专属音色，先出定妆三视图并用 canvas.image.split_grid 拆格锁定主参考；3) 调 project.unit.shots_upsert 与 canvas.script.prepare 在画布铺出「剧本板 → 首帧图 → 视频 → 配音/BGM」完整连线工作流，再用 canvas.edge.create 绑定主角参考；4) 默认先 480p 低成本试样并用 media.review + media.transcribe 0 元体检，过关后用 canvas.media.upscale 升清，补齐专属配音/BGM、canvas.video.add_label（「AI生成」角标）与多轨时间线合成交付。我的短剧想法如下：",
    },
    {
        id: "product-multilingual-ugc",
        skillId: "product-multilingual-ugc",
        title: "产品图多语种 UGC 带货",
        shortTitle: "多语种带货",
        description: "1–3 张商品图出 3 个 5s 钩子 AB 测与多语原生口播",
        prompt: "请使用产品图多语种 UGC 带货工作流：基于我提供的商品图，设计 3 个不同角度的 5 秒黄金钩子 AB 测方案，并生成适配目标市场的多语种原生口播带货成片。",
    },
    {
        id: "talking-head-auto-edit",
        skillId: "talking-head-auto-edit",
        title: "口播视频自动精剪包装",
        shortTitle: "口播精剪",
        description: "免费去气口加字幕，智能标出枯燥段一键补 B-Roll",
        prompt: "请使用口播视频自动精剪包装工作流：帮我去除口播素材里的静音气口与卡顿、自动生成高亮字幕，并标记出画面单调的枯燥段给出可一键补充的 B-Roll 方案。",
    },
    {
        id: "beeftv-drama-precheck",
        skillId: "beeftv-drama-precheck",
        title: "微短剧过审与精品预检",
        shortTitle: "短剧预检",
        description: "查红线、同质化与画面穿帮，免费补加「AI生成」角标",
        prompt: "请使用微短剧过审与精品预检工作流：先免费体检我上传的视频黑场静音并本地转写台词，排查违规红线、低质同质化套路、字幕错别字、画面穿帮与缺失 AI 标识，按需免费补加本地「AI生成」合规角标并导出分级整改报告。",
    },
];

const COMMERCIAL_WORKFLOW_PROMPTS = COMMERCIAL_WORKFLOW_STARTERS.map((item) => item.prompt);

function deriveCanvasTitle(text: string, starterTitle?: string, mentionLabels?: ReadonlyArray<string>): string {
    return derivePromptCanvasTitle(text, starterTitle, COMMERCIAL_WORKFLOW_PROMPTS, mentionLabels);
}

export default function CreatePage() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const brandName = useAppearanceStore((state) => state.appearance.brandName);
    const localProjects = useCanvasStore((state) => state.projects);
    const sessionsByCanvas = useWorkspaceMultiProjectStore((state) => state.sessionsByCanvas);
    const pendingApprovals = useWorkspaceMultiProjectStore((state) => state.pendingApprovals);
    const [addedSkills, setAddedSkills] = useState<Skill[]>([]);
    const mountedRef = useRef(true);
    const projectPanelRef = useRef<HTMLDivElement>(null);
    const projectFadeRef = useRef<Animation | null>(null);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            projectFadeRef.current?.cancel();
            projectFadeRef.current = null;
        };
    }, []);

    const requestedCanvasId = (searchParams.get("canvasId") || "").trim();
    const requestedCanvasRef = useRef(requestedCanvasId);
    requestedCanvasRef.current = requestedCanvasId;
    const [displayedProject, setDisplayedProject] = useState<{ id: string; inputDraft?: PreparedAssistantInputDraft }>({ id: requestedCanvasId });
    const draftScope = useSyncExternalStore(onStorageNamespaceChange, getActiveUserScope, getActiveUserScope);
    const initialSkillId = (searchParams.get("skill") || "").trim();
    const initialPrompt = searchParams.get("prompt") || "";
    const embedded = isEmbeddedRuntime();
    const canvasId = embedded ? requestedCanvasId : displayedProject.id;
    const switchingProject = requestedCanvasId !== canvasId;

    const activeProject = useMemo(
        () => (canvasId ? localProjects.find((project) => project.id === canvasId) ?? null : null),
        [canvasId, localProjects],
    );
    const requestedProject = switchingProject
        ? localProjects.find((project) => project.id === requestedCanvasId)
        : activeProject;
    const nodes = activeProject?.nodes ?? EMPTY_NODES;
    const connections = activeProject?.connections ?? EMPTY_CONNECTIONS;
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const connectionsRef = useRef(connections);
    connectionsRef.current = connections;

    const references = useMemo(() => buildCanvasAgentMentionReferences(nodes), [nodes]);

    const runningSessions = useMemo(
        () => Object.values(sessionsByCanvas).filter((item) => item.busy),
        [sessionsByCanvas],
    );

    useEffect(() => {
        if (!embedded) {
            void hydrateLocalCanvasProjectsFromBackend().catch(() => undefined);
        }
    }, [embedded]);

    useEffect(() => {
        if (!requestedCanvasId || embedded) return;
        if (!requestedProject || requestedProject.summaryOnly) {
            void openLocalCanvasProjectFromBackend(requestedCanvasId).catch(() => undefined);
        }
    }, [requestedCanvasId, requestedProject, embedded]);

    const assistant = useCanvasAssistant({
        canvasId,
        alwaysOpen: true,
        onCanvasChanged: async (changedCanvasId) => {
            if (changedCanvasId) {
                await refreshLocalCanvasProjectIfChanged(changedCanvasId).catch(() => undefined);
            }
        },
    });

    const { prepareHistory } = assistant;
    const historyStarting = !assistant.status || assistant.status.reason === "host_starting";
    useLayoutEffect(() => {
        function fadePanelTo(opacity: number, duration: number, offsetY = 0) {
            const panel = projectPanelRef.current;
            const previous = projectFadeRef.current;
            const from = previous && panel ? Number(getComputedStyle(panel).opacity) : 1;
            previous?.cancel();
            projectFadeRef.current = null;
            const noMotion = document.documentElement.classList.contains("no-motion") || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            if (!panel || typeof panel.animate !== "function" || (from === opacity && offsetY === 0) || noMotion) return;
            const animation = panel.animate(
                [{ opacity: from, transform: `translate3d(0, ${offsetY}px, 0)` }, { opacity, transform: "translate3d(0, 0, 0)" }],
                { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
            );
            projectFadeRef.current = animation;
            return animation;
        }

        // After switching or changing targets mid-fade, recover smoothly with spring motion.
        const fadeIn = fadePanelTo(1, 220, 6);
        if (fadeIn) void fadeIn.finished.then(() => {
            if (projectFadeRef.current !== fadeIn) return;
            fadeIn.cancel();
            projectFadeRef.current = null;
        }, () => undefined);

        if (!switchingProject) return;
        let current = true;
        const isCurrent = () => current && requestedCanvasRef.current === requestedCanvasId && getActiveUserScope() === draftScope;
        const identity = requestedCanvasId || CREATE_LAUNCHPAD_DRAFT_KEY;
        void Promise.all([
            requestedCanvasId && !historyStarting ? prepareHistory(requestedCanvasId) : undefined,
            readAssistantInputDraft(identity).catch(() => undefined),
        ]).then(async ([, draft]) => {
            if (!isCurrent()) return;
            const fadeOut = fadePanelTo(0.68, 95);
            await fadeOut?.finished.catch(() => undefined);
            if (!isCurrent()) return;
            setDisplayedProject({ id: requestedCanvasId, inputDraft: { identity, scope: draftScope, draft } });
        });
        return () => { current = false; };
    }, [draftScope, historyStarting, prepareHistory, requestedCanvasId, switchingProject]);

    useEffect(() => {
        if (requestedCanvasId) {
            useWorkspaceMultiProjectStore.getState().markCanvasVisited(requestedCanvasId);
        }
        if (!embedded) {
            void useWorkspaceMultiProjectStore.getState().refreshSummary({ activeCanvasId: requestedCanvasId });
        }
    }, [assistant.streaming, requestedCanvasId, embedded]);

    const continuation = useCanvasAssistantContinuation(assistant, Boolean(canvasId) && !embedded);

    const { runAssistantProposal, assistantProposalFeedback, runningProposalIds } = useCanvasAssistantProposal({
        projectId: canvasId,
        addedSkills,
        nodesRef,
        connectionsRef,
        handledProposals: assistant.handledProposals,
        markProposalHandled: assistant.markProposalHandled,
        continuationSessionId: assistant.sessionId,
        continuePlan: Boolean(assistant.plan?.items.some((item) => item.status !== "done")),
        onContinuationArmed: continuation.refresh,
        onMandateUpdated: (mandate) => {
            if (mandate !== undefined) assistant.applyActiveMandate(mandate);
            else void assistant.refreshMandate();
        },
    });

    const handleEnsureCanvas = useCallback(
        async (input: {
            text: string;
            starterTitle?: string;
            mentionLabels?: string[];
            handoffToCanvas?: boolean;
            showcaseCase?: CreateShowcaseCase;
        }) => {
            const startCanvasId = requestedCanvasRef.current;
            const title = deriveCanvasTitle(input.text, input.starterTitle, input.mentionLabels);
            const seededNodes = input.showcaseCase ? [buildShowcaseReferenceNode(input.showcaseCase)] : [];
            const { id } = seededNodes.length
                ? await createLocalCanvasProject(title, undefined, { nodes: seededNodes, connections: [] })
                : await createLocalCanvasProject(title);
            if (!mountedRef.current || requestedCanvasRef.current !== startCanvasId) return { id: "", seededNodeIds: [] };
            if (!input.handoffToCanvas) {
                setDisplayedProject({ id, inputDraft: { identity: id, scope: getActiveUserScope(), draft: null } });
                setSearchParams({ canvasId: id }, { replace: true });
            }
            return { id, seededNodeIds: seededNodes.map((node) => node.id) };
        },
        [setSearchParams],
    );

    const handleHandoffToCanvas = useCallback(
        (
            targetCanvasId: string,
            submission: Omit<AssistantComposerRequest, "id">,
            focusNodeIds?: string[],
            sourceRect?: { left: number; top: number; width: number; height: number; borderRadius?: number } | null,
        ) => {
            if (!targetCanvasId) return;
            void navigate(`/canvas/${encodeURIComponent(targetCanvasId)}`, {
                state: {
                    openAssistant: true,
                    fromLaunchpad: true,
                    autoFollow: true,
                    launchpadSubmission: submission,
                    ...(focusNodeIds?.length ? { focusNodeIds } : {}),
                    ...(sourceRect ? { handoffSourceRect: sourceRect } : {}),
                },
            });
        },
        [navigate],
    );

    const handleLocateNodes = useCallback((nodeIds?: string[]) => {
        if (!canvasId) return;
        void navigate(`/canvas/${encodeURIComponent(canvasId)}`, {
            state: {
                openAssistant: true,
                fromLaunchpad: true,
                ...(nodeIds?.length ? { focusNodeIds: nodeIds } : {}),
            },
        });
    }, [canvasId, navigate]);

    const { data: showcaseCases = CREATE_SHOWCASE_CASES } = useShowcaseCatalog();

    const canvasTitle = resolveCanvasProjectDisplayTitle(activeProject, localProjects, "创作");
    const handleRenameProject = async (title: string) => {
        if (!activeProject || switchingProject || embedded) return;
        try {
            await renameWorkspaceCanvasProject(activeProject.id, title);
        } catch (error) {
            showWorkspaceArchiveToast({
                kind: "error",
                title: error instanceof Error ? error.message : "重命名失败",
            });
        }
    };
    const liveSummaryText = runningSessions.length > 0 && pendingApprovals.length > 0
        ? `${runningSessions.length} 个项目进行中 · ${pendingApprovals.length} 项待确认`
        : pendingApprovals.length > 0
            ? `${pendingApprovals.length} 项待确认`
            : `${runningSessions.length} 个项目进行中`;

    const heroEyebrow = runningSessions.length > 0 || pendingApprovals.length > 0 ? (
        <WorkspaceRunningCapsule
            currentCanvasId={canvasId || undefined}
            placement="bottom"
            trigger={
                <button type="button" className="studio-live-pill">
                    <span
                        className="workspace-project-status-dot"
                        data-phase={pendingApprovals.length > 0 ? "approval" : "running"}
                    />
                    <span>{liveSummaryText}</span>
                </button>
            }
        />
    ) : undefined;

    const pageHeaderActions = canvasId ? (
        <Link
            to={`/canvas/${encodeURIComponent(canvasId)}`}
            state={{ openAssistant: true, fromLaunchpad: true }}
            className="canvas-assistant-page-primary-btn"
        >
            <ArrowUpRight size={14} aria-hidden="true" />
            <span className="canvas-assistant-open-canvas-label">在画布中打开</span>
        </Link>
    ) : null;

    const webMode = isWebWorkspaceMode();
    const pageStarters = useMemo(() => {
        if (!webMode) return COMMERCIAL_WORKFLOW_STARTERS;
        return COMMERCIAL_WORKFLOW_STARTERS.map((item) => {
            if (item.id === "talking-head-auto-edit") {
                return {
                    ...item,
                    description: "云端去气口与智能字幕，标出枯燥段一键补 B-Roll",
                    prompt: "请使用口播视频自动精剪包装工作流：基于云端媒体引擎去除口播素材里的静音气口与卡顿、自动转写高亮字幕，并标记出画面单调的枯燥段给出可一键补充的 B-Roll 方案。",
                };
            }
            if (item.id === "beeftv-drama-precheck") {
                return {
                    ...item,
                    description: "查红线、同质化与画面穿帮，云端转写台词并出整改报告",
                    prompt: "请使用微短剧过审与精品预检工作流：先云端转写并体检我上传的视频黑场静音与台词，排查违规红线、低质同质化套路、字幕错别字与画面穿帮，并输出分级整改报告。",
                };
            }
            return item;
        });
    }, [webMode]);

    return (
        <CanvasAssistantSidebar
            layout="page"
            assistant={assistant}
            switchingProject={switchingProject}
            pagePanelRef={projectPanelRef}
            preparedInputDraft={embedded ? undefined : displayedProject.inputDraft}
            canvasTitle={canvasTitle}
            heroEyebrow={heroEyebrow}
            heroTitle={canvasId ? canvasTitle : <CreateAgentTitle brandName={brandName} />}
            pageStarters={pageStarters}
            pageShowcaseCases={showcaseCases}
            initialPrompt={switchingProject ? undefined : initialPrompt}
            initialSkillId={switchingProject ? undefined : initialSkillId}
            pageHeaderActions={pageHeaderActions}
            onRenameProject={activeProject && !embedded ? handleRenameProject : undefined}
            onEnsureCanvas={handleEnsureCanvas}
            onHandoffToCanvas={handleHandoffToCanvas}
            onSkillsLoaded={setAddedSkills}
            dockable={false}
            readOnly={embedded}
            selectedNodeIds={[]}
            references={references}
            nodes={nodes}
            continuation={canvasId ? continuation : undefined}
            proposalFeedback={assistantProposalFeedback}
            runningProposalIds={runningProposalIds}
            onLocateNodes={handleLocateNodes}
            onRunProposal={runAssistantProposal}
            onOpenModelSettings={() => navigateToSettings({ section: "models" })}
        />
    );
}
