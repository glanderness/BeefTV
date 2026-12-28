import { workspaceFadeTiming, workspaceMotionReduced } from "@/hooks/use-workspace-switch-fade";
import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";

import { WorkspaceRunningCapsule } from "@/components/layout/workspace-running-capsule";
import { showWorkspaceArchiveToast } from "@/components/layout/workspace-archive-toast";
import { collapseCanvasSidebarForNewCanvas } from "@/components/layout/workspace-sidebar-state";
import { useI18n } from "@/i18n";
import { buildCanvasAgentMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { navigateToSettings } from "@/lib/settings-navigation";
import { getActiveUserScope, onStorageNamespaceChange } from "@/lib/user-scope";
import type { AssistantComposerRequest } from "@/pages/canvas/canvas-assistant-director-actions";
import { measureLaunchpadComposerRect } from "@/pages/canvas/launchpad-canvas-morph";
import { CanvasAssistantSidebar, type AssistantPageStarter } from "@/pages/canvas/canvas-assistant-sidebar";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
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
import { buildShowcaseCanvasTitle, CREATE_SHOWCASE_CASES, type CreateShowcaseCase, type ShowcaseReplacementHint } from "./create-showcase-cases";
import { prepareShowcaseSeedNodes } from "./showcase-resource-import";
import { resolveTemplateBundleOpenRequest, useImportShowcaseTemplateBundle, type TemplateBundleOpenRequest } from "./showcase-template-import";
import { TemplateBundleOpenModal } from "./template-bundle-open-modal";
import "./create-agent-home.css";

const EMPTY_NODES: CanvasNodeData[] = [];
const EMPTY_CONNECTIONS: CanvasConnection[] = [];

export const COMMERCIAL_WORKFLOW_STARTERS: readonly AssistantPageStarter[] = [
    {
        id: "viral-video-clone",
        skillId: "viral-video-clone",
        title: "爆款视频复刻",
        shortTitle: "爆款复刻",
        description: "保留参考短片的运镜与节奏，换主角、换商品或做整片画风迁移",
        prompt: "我想复刻一条参考视频的运镜与剪辑节奏，保留原片画面动态并替换为我的主角、商品或指定画风；先帮我做低成本试样验收，确认满意后再升清交付。",
    },
    {
        id: "short-drama-series",
        skillId: "14811816970252",
        title: "短剧连载创作",
        shortTitle: "短剧连载",
        description: "统一定妆角色与分镜剧情，串联首帧图、有声视频、配音与合规字幕成片",
        prompt: "请陪我一起共创一条带前 3 秒强冲突钩子的短剧项目：先帮我梳理本集剧情和主角/场景设定，画好主角定妆三视图锁定形象和声音，再在画布上按分镜接出首帧图、480p 试样视频与配音配乐，验收通过后升清并加好字幕交付。我的短剧想法如下：",
    },
    {
        id: "product-multilingual-ugc",
        skillId: "product-multilingual-ugc",
        title: "产品图多语种 UGC 带货",
        shortTitle: "多语种带货",
        description: "基于商品图做 3 个 5 秒开头钩子测试与多语原生口播种草片",
        prompt: "我想用商品图做高转化带货短片：先帮我设计 3 个不同吸睛开头的 5 秒钩子版本做对比，并适配目标市场的地道口播配音与字幕。",
    },
    {
        id: "talking-head-auto-edit",
        skillId: "talking-head-auto-edit",
        title: "口播视频自动精剪包装",
        shortTitle: "口播精剪",
        description: "免费去气口加高亮字幕，枯燥机位智能补齐氛围空镜",
        prompt: "请帮我把口播视频精剪包装成成片：先免费切除停顿气口与口误废话、生成对齐的高亮字幕，再挑出单调的讲话片段自动补齐氛围 B-Roll 空镜。",
    },
    {
        id: "beeftv-drama-precheck",
        skillId: "beeftv-drama-precheck",
        title: "微短剧过审与精品预检",
        shortTitle: "短剧预检",
        description: "查黑场静音、穿帮与合规红线，免费补加「AI生成」角标",
        prompt: "请帮我预检待发布的短片：自动排查黑场静音、违规红线、台词字幕错漏与画面穿帮，按需要免费补上「AI生成」角标，并整理出清楚的修改建议。",
    },
];

const COMMERCIAL_WORKFLOW_STARTERS_EN: readonly AssistantPageStarter[] = [
    {
        id: "viral-video-clone",
        skillId: "viral-video-clone",
        title: "Viral Video Remix",
        shortTitle: "Viral Remix",
        description: "Keep the pacing and camera motion of a reference clip while swapping subjects, products, or visual style",
        prompt: "I want to remix a reference video's camera motion and editing rhythm while replacing the subject, product, or visual style. Start with low-cost draft previews for approval before upscaling to final delivery.",
    },
    {
        id: "short-drama-series",
        skillId: "14811816970252",
        title: "Short Drama & Film Series",
        shortTitle: "Short Drama",
        description: "Lock character turnarounds, build storyboards, and chain first frames, native-audio video, and subtitles",
        prompt: "Help me direct a serialized short film with a strong 3-second hook: first outline the scene and lock character/location lookdev sheets, then lay out storyboard frames, 480p motion previews, audio, and subtitles before final 1080p render. Here is my idea: ",
    },
    {
        id: "product-multilingual-ugc",
        skillId: "product-multilingual-ugc",
        title: "Multilingual Product UGC",
        shortTitle: "Product UGC",
        description: "Turn product photos into 3 A/B 5-second TikTok hooks with native-language voiceover and captions",
        prompt: "Turn my product photos into high-converting short ads: build 3 distinct 5-second hook variations for A/B testing with authentic native-language voiceover and captions.",
    },
    {
        id: "talking-head-auto-edit",
        skillId: "talking-head-auto-edit",
        title: "Talking-Head Auto Edit",
        shortTitle: "Auto Edit",
        description: "Trim silences, add highlighted captions, and fill slow stretches with matching B-roll",
        prompt: "Edit my talking-head footage automatically: cut dead air and stumbles, generate synced captions, and insert atmospheric B-roll over static stretches.",
    },
    {
        id: "beeftv-drama-precheck",
        skillId: "beeftv-drama-precheck",
        title: "Pre-Release QA & Polish",
        shortTitle: "Release QA",
        description: "Detect black frames, audio gaps, visual glitches, and subtitle errors before publishing",
        prompt: "Run a pre-release QA check on my video cut: detect black frames, audio drop-outs, visual continuity issues, and caption errors, and return an actionable fix list.",
    },
];

const COMMERCIAL_WORKFLOW_PROMPTS = [
    ...COMMERCIAL_WORKFLOW_STARTERS.map((item) => item.prompt),
    ...COMMERCIAL_WORKFLOW_STARTERS_EN.map((item) => item.prompt),
];

function deriveCanvasTitle(text: string, starterTitle?: string, mentionLabels?: ReadonlyArray<string>): string {
    return derivePromptCanvasTitle(text, starterTitle, COMMERCIAL_WORKFLOW_PROMPTS, mentionLabels);
}

export default function CreatePage() {
    const [searchParams] = useSearchParams();
    if (isEmbeddedRuntime()) {
        const requestedCanvasId = (searchParams.get("canvasId") || "").trim();
        return <Navigate to={requestedCanvasId ? `/canvas/${encodeURIComponent(requestedCanvasId)}` : "/project"} replace />;
    }
    return <CreatePageContent />;
}

function CreatePageContent() {
    const { isEn, l } = useI18n();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const brandName = useAppearanceStore((state) => state.appearance.brandName);
    const localProjects = useCanvasStore((state) => state.projects);
    const sessionsByCanvas = useWorkspaceMultiProjectStore((state) => state.sessionsByCanvas);
    const pendingApprovals = useWorkspaceMultiProjectStore((state) => state.pendingApprovals);
    const showHomeShowcase = useWorkspaceSettingsStore((state) => state.preferences.showHomeShowcase !== false);
    const [addedSkills, setAddedSkills] = useState<Skill[]>([]);
    const mountedRef = useRef(true);
    const projectPanelRef = useRef<HTMLDivElement>(null);
    const projectFadeRef = useRef<Animation | null>(null);

    useEffect(() => {
        mountedRef.current = true;
        const win = typeof window !== "undefined" ? window : undefined;
        let idleId: number | undefined;
        let timerId: number | undefined;
        const preloadCanvasProject = () => {
            void import("@/pages/canvas/project").catch(() => undefined);
        };
        if (win && typeof win.requestIdleCallback === "function") {
            idleId = win.requestIdleCallback(preloadCanvasProject, { timeout: 1200 });
        } else if (win) {
            timerId = win.setTimeout(preloadCanvasProject, 350);
        }
        return () => {
            mountedRef.current = false;
            if (idleId !== undefined) win?.cancelIdleCallback?.(idleId);
            if (timerId !== undefined) win?.clearTimeout(timerId);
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
        function fadePanelTo(opacity: number, duration: number) {
            const panel = projectPanelRef.current;
            const previous = projectFadeRef.current;
            const from = previous && panel ? Number(getComputedStyle(panel).opacity) : 1;
            previous?.cancel();
            projectFadeRef.current = null;
            const noMotion = workspaceMotionReduced();
            if (!panel || typeof panel.animate !== "function" || from === opacity || noMotion) return;
            const animation = panel.animate(
                [{ opacity: from }, { opacity }],
                { duration, easing: workspaceFadeTiming.easing, fill: "both" },
            );
            projectFadeRef.current = animation;
            return animation;
        }

        // After switching or changing targets mid-fade, resume from the current opacity.
        const fadeIn = projectFadeRef.current ? fadePanelTo(1, workspaceFadeTiming.duration) : null;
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
            showcaseHint?: ShowcaseReplacementHint | null;
        }) => {
            const startCanvasId = requestedCanvasRef.current;
            const title = input.showcaseCase
                ? buildShowcaseCanvasTitle(input.showcaseCase, input.showcaseHint)
                : deriveCanvasTitle(input.text, input.starterTitle, input.mentionLabels);
            const seededNodes = input.showcaseCase ? await prepareShowcaseSeedNodes(input.showcaseCase) : [];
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
            collapseCanvasSidebarForNewCanvas();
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
        const sourceRect = measureLaunchpadComposerRect();
        void navigate(`/canvas/${encodeURIComponent(canvasId)}`, {
            state: {
                openAssistant: true,
                fromLaunchpad: true,
                ...(nodeIds?.length ? { focusNodeIds: nodeIds } : {}),
                ...(sourceRect ? { handoffSourceRect: sourceRect } : {}),
            },
        });
    }, [canvasId, navigate]);

    const { data: showcaseCases = CREATE_SHOWCASE_CASES } = useShowcaseCatalog();
    const handleImportTemplateBundle = useImportShowcaseTemplateBundle();
    const [pendingTemplateBundle, setPendingTemplateBundle] = useState<TemplateBundleOpenRequest | null>(null);
    const [importingDeepLinkTemplate, setImportingDeepLinkTemplate] = useState(false);
    const deepLinkImportAbortRef = useRef<AbortController | null>(null);
    const requestedTemplateSlug = (searchParams.get("openTemplate") || "").trim();

    useEffect(() => () => {
        deepLinkImportAbortRef.current?.abort();
        deepLinkImportAbortRef.current = null;
    }, []);

    useEffect(() => {
        if (!requestedTemplateSlug || embedded) return;
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete("openTemplate");
        setSearchParams(nextParams, { replace: true });
        const resolved = resolveTemplateBundleOpenRequest(requestedTemplateSlug, showcaseCases);
        if (resolved) {
            deepLinkImportAbortRef.current?.abort();
            deepLinkImportAbortRef.current = null;
            setImportingDeepLinkTemplate(false);
            setPendingTemplateBundle(resolved);
        }
    }, [embedded, requestedTemplateSlug, searchParams, setSearchParams, showcaseCases]);

    const handleCancelDeepLinkTemplate = useCallback(() => {
        deepLinkImportAbortRef.current?.abort();
        deepLinkImportAbortRef.current = null;
        setImportingDeepLinkTemplate(false);
        setPendingTemplateBundle(null);
    }, []);

    const handleConfirmDeepLinkTemplate = useCallback(async (template: TemplateBundleOpenRequest) => {
        if (deepLinkImportAbortRef.current) return;
        const controller = new AbortController();
        deepLinkImportAbortRef.current = controller;
        setImportingDeepLinkTemplate(true);
        try {
            const ok = await handleImportTemplateBundle(template, controller.signal);
            if (ok && !controller.signal.aborted) {
                setPendingTemplateBundle(null);
            }
        } finally {
            if (deepLinkImportAbortRef.current === controller) {
                deepLinkImportAbortRef.current = null;
                setImportingDeepLinkTemplate(false);
            }
        }
    }, [handleImportTemplateBundle]);

    const canvasTitle = resolveCanvasProjectDisplayTitle(activeProject, localProjects, l("创作", "Create"));
    const handleRenameProject = async (title: string) => {
        if (!activeProject || switchingProject || embedded) return;
        try {
            await renameWorkspaceCanvasProject(activeProject.id, title);
        } catch (error) {
            showWorkspaceArchiveToast({
                kind: "error",
                title: error instanceof Error ? error.message : l("重命名失败", "Rename failed"),
            });
        }
    };
    const liveSummaryText = runningSessions.length > 0 && pendingApprovals.length > 0
        ? l(`${runningSessions.length} 个项目进行中 · ${pendingApprovals.length} 项待确认`, `${runningSessions.length} active · ${pendingApprovals.length} pending approval`)
        : pendingApprovals.length > 0
            ? l(`${pendingApprovals.length} 项待确认`, `${pendingApprovals.length} pending approval`)
            : l(`${runningSessions.length} 个项目进行中`, `${runningSessions.length} active`);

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
            onClick={(event) => {
                event.preventDefault();
                const sourceRect = measureLaunchpadComposerRect();
                void navigate(`/canvas/${encodeURIComponent(canvasId)}`, {
                    state: {
                        openAssistant: true,
                        fromLaunchpad: true,
                        ...(sourceRect ? { handoffSourceRect: sourceRect } : {}),
                    },
                });
            }}
            className="canvas-assistant-page-primary-btn"
        >
            <ArrowUpRight size={14} aria-hidden="true" />
            <span className="canvas-assistant-open-canvas-label">{l("在画布中打开", "Open in Canvas")}</span>
        </Link>
    ) : null;

    const webMode = isWebWorkspaceMode();
    const pageStarters = useMemo(() => {
        if (isEn) return COMMERCIAL_WORKFLOW_STARTERS_EN;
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
    }, [isEn, webMode]);

    return (
        <>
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
                showShowcaseWall={showHomeShowcase}
                initialPrompt={switchingProject ? undefined : initialPrompt}
                initialSkillId={switchingProject ? undefined : initialSkillId}
                pageHeaderActions={pageHeaderActions}
                onRenameProject={activeProject && !embedded ? handleRenameProject : undefined}
                onEnsureCanvas={handleEnsureCanvas}
                onHandoffToCanvas={handleHandoffToCanvas}
                onImportTemplateBundle={embedded ? undefined : handleImportTemplateBundle}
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
            {!embedded ? (
                <TemplateBundleOpenModal
                    template={pendingTemplateBundle}
                    importing={importingDeepLinkTemplate}
                    onCancel={handleCancelDeepLinkTemplate}
                    onConfirm={handleConfirmDeepLinkTemplate}
                />
            ) : null}
        </>
    );
}
