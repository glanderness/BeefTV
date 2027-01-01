import { workspaceFadeTiming, workspaceMotionReduced } from "@/hooks/use-workspace-switch-fade";
import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";

import { CanvasAgentQuickQuote } from "@/components/canvas/canvas-agent-quick-quote";
import { WorkspaceRunningCapsule } from "@/components/layout/workspace-running-capsule";
import { showWorkspaceArchiveToast } from "@/components/layout/workspace-archive-toast";
import { collapseCanvasSidebarForNewCanvas } from "@/components/layout/workspace-sidebar-state";
import { useI18n } from "@/i18n";
import { buildCanvasAgentMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { navigateToSettings } from "@/lib/settings-navigation";
import { getActiveUserScope, onStorageNamespaceChange } from "@/lib/user-scope";
import type { AssistantComposerQuote } from "@/lib/canvas/canvas-agent-quote";
import type { AssistantComposerRequest } from "@/pages/canvas/canvas-assistant-director-actions";
import { measureLaunchpadComposerRect } from "@/pages/canvas/launchpad-canvas-morph";
import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import {
    COMMERCIAL_WORKFLOW_STARTERS,
    COMMERCIAL_WORKFLOW_STARTERS_EN,
    consumePendingWebGuestDraft,
    getCommercialWorkflowStarters,
} from "./create-workflow-starters";

export { COMMERCIAL_WORKFLOW_STARTERS };
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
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
    const [pendingGuestDraft] = useState(() => (requestedCanvasId ? "" : consumePendingWebGuestDraft()));
    const initialPrompt = searchParams.get("prompt") || pendingGuestDraft;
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
    const [pendingComposerRequest, setPendingComposerRequest] = useState<AssistantComposerRequest | null>(null);
    const composerRequestSeqRef = useRef(0);
    const handleQuoteToAssistant = useCallback((quote: AssistantComposerQuote) => {
        if (embedded || switchingProject) return;
        setPendingComposerRequest({ id: ++composerRequestSeqRef.current, text: "", quotes: [quote] });
    }, [embedded, switchingProject]);
    const handleFocusAssistant = useCallback(() => {
        if (embedded || switchingProject) return;
        setPendingComposerRequest({ id: ++composerRequestSeqRef.current, text: "", focusOnly: true });
    }, [embedded, switchingProject]);
    const handleConsumeComposerRequest = useCallback((id: number) => {
        setPendingComposerRequest((current) => (current?.id === id ? null : current));
    }, []);
    useEffect(() => {
        setPendingComposerRequest(null);
    }, [canvasId]);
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
    const pageStarters = useMemo(
        () => getCommercialWorkflowStarters(isEn, webMode),
        [isEn, webMode],
    );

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
                onLocateNodes={handleLocateNodes}
                onOpenModelSettings={() => navigateToSettings({ section: "models" })}
                pendingComposerRequest={pendingComposerRequest}
                onConsumeComposerRequest={handleConsumeComposerRequest}
            />
            <CanvasAgentQuickQuote
                enabled={!embedded && !switchingProject}
                workspaceRootRef={projectPanelRef}
                resolveFallbackContext={() => null}
                onToggleAssistant={handleFocusAssistant}
                onQuoteToAssistant={handleQuoteToAssistant}
                onInsertSelectedNodes={() => {}}
                onFocusAssistant={handleFocusAssistant}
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
