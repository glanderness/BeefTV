import { l } from "@/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";

import type { CanvasNodeGraphContextValue } from "@/components/canvas/canvas-node-graph-context";
import { CanvasProjectSidebar } from "@/components/canvas/canvas-project-sidebar";
import { CanvasUploadModal } from "@/components/canvas/canvas-upload-modal";
import { CloudSyncModal, useCloudSyncAvailable } from "@/components/cloud-sync/CloudSyncModal";
import { useCanvasCloudSyncIndicator } from "@/components/cloud-sync/use-cloud-sync-indicator";
import { CanvasOverlayLayerProvider } from "@/components/canvas/canvas-overlay-layer";
import { CanvasStagePortalProvider } from "@/components/canvas/canvas-stage-portal";
import { CanvasJumpReturnPill } from "./canvas-jump-return-pill";
import { CanvasStageRegionCapture } from "@/components/canvas/canvas-stage-region-capture";
import { CanvasAgentQuickQuote } from "@/components/canvas/canvas-agent-quick-quote";
import { useCanvasStageCollab } from "./use-canvas-stage-collab";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { DEFAULT_DRAWING_ENGINE } from "@/lib/canvas/canvas-drawing-engine";
import { getContextResourceNodes, buildCanvasAgentMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { navigateToSettings } from "@/lib/settings-navigation";
import { resourceFileUrl, resourceStorageKey } from "@/services/api/resources";
import { persistCanvasTimeline, refreshLocalCanvasProjectIfChanged } from "@/services/local-workspace-repository";
import { isLocalWorkspaceMode, isWebWorkspaceMode } from "@/services/workspace-mode";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import { flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasThemeScope } from "@/stores/canvas/use-canvas-theme-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { useWorkspaceMultiProjectStore } from "@/stores/use-workspace-multi-project-store";
import { type CanvasNodeData, type CanvasWorkspaceMode } from "@/types/canvas";
import { highlightAssistantNodes } from "./canvas-assistant-highlight";
import { CanvasAgentFollowHud } from "./canvas-agent-follow-hud";
import { useCanvasAgentFollow } from "./use-canvas-agent-follow";
import { CanvasAssistantSidebar } from "./canvas-assistant-sidebar";
import { CanvasGlobalRightToggle } from "./canvas-assistant-header";
import { useImportShowcaseTemplateBundle } from "@/pages/create/showcase-template-import";
import type { AssistantComposerRequest } from "./canvas-assistant-director-actions";
import { parseCanvasNavigationState, shouldAutoFitCanvasOnOpen } from "./canvas-navigation-focus";
import { useExternalMcpActivityToast } from "@/hooks/use-external-mcp-activity-toast";
import { CanvasProjectEditorDialogs } from "./canvas-project-editor-dialogs";
import { InteractiveTourOverlay } from "@/components/canvas/interactive-tour/interactive-tour-overlay";
import { CanvasProjectStage } from "./canvas-project-stage";
import { CanvasTopBar, formatCanvasTopBarTitle } from "./canvas-project-top-bar";
import { CanvasRefreshShell } from "./canvas-refresh-shell";
import { CanvasSyncStatus } from "./canvas-sync-status";
import { CANVAS_VERSION_SIDEBAR_WIDTH, CanvasVersionHistory, useCanvasVersionHistory } from "./canvas-version-history";
import { CanvasVersionPreview } from "./canvas-version-preview";
import { useCanvasActiveTasks } from "./use-canvas-active-tasks";
import { resolveCanvasRightPanel, useCanvasAssistant, useCanvasAssistantDockable } from "./use-canvas-assistant";
import { useCanvasConnectedNodeVisibility } from "./use-canvas-connected-node-visibility";
import { useCanvasDocumentState } from "./use-canvas-document-state";
import { useCanvasGenerationOrchestration } from "./use-canvas-generation-orchestration";
import { CANVAS_UPLOAD_ACCEPT } from "@/lib/canvas/canvas-file-upload";
import { useCanvasHistory } from "./use-canvas-history";
import { useCanvasPreferences } from "./use-canvas-preferences";
import { useCanvasProjectActions } from "./use-canvas-project-actions";
import { useCanvasProjectDialogs } from "./use-canvas-project-dialogs";
import { useCanvasProjectLifecycle } from "./use-canvas-project-lifecycle";
import { useCanvasProjectGroupSwitcher } from "./use-canvas-project-group-switcher";
import { useCanvasProjectMediaAndSelection } from "./use-canvas-project-media-and-selection";
import { useCanvasProjectMenu } from "./use-canvas-project-menu";
import { useCanvasSelectionContext } from "./use-canvas-selection-context";
import { useCanvasUpload } from "./use-canvas-upload";
import { useCanvasUiCommandBridge } from "./use-canvas-ui-command-bridge";
import { useCanvasViewportController } from "./use-canvas-viewport-controller";
import { useCanvasDockedViewport, useCanvasViewportState } from "./use-canvas-viewport-state";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

const CONSUMED_HANDOFF_KEYS = new Set<string>();

export default function CanvasPage() {
    useCanvasThemeScope();
    return <InfiniteCanvasPage />;
}

function InfiniteCanvasPage() {
    const { message } = useFeedback();
    const location = useLocation();
    const params = useParams<{ id: string }>();
    const [searchParams, setSearchParams] = useSearchParams();
    const projectId = params.id || "";
    const navState = useMemo(() => parseCanvasNavigationState(location.state), [location.state]);
    const readOnly = searchParams.get("readonly") === "1" || searchParams.get("mode") === "readonly";
    const [projectLoaded, setProjectLoaded] = useState(false);
    const [cloudSyncOpen, setCloudSyncOpen] = useState(false);
    const cloudSyncAvailable = useCloudSyncAvailable();
    const document = useCanvasDocumentState(projectId);
    const { nodes, nodesRef, setNodes, adoptNodes, passiveMediaUpdatesRef, connections, connectionsRef, setConnections, chatSessions, chatSessionsRef, setChatSessions, activeChatId, activeChatIdRef, setActiveChatId } = document;
    const viewportState = useCanvasViewportState(projectId, projectLoaded, () => nodesRef.current);
    const { containerRef, containerRectRef, viewport, viewportRef, setViewport, setVirtualizationViewport, size } = viewportState;

    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const assets = usePersonalAssetLibrary();
    const assetsHydrated = useAssetStore((state) => state.hydrated);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const defaultDrawingEngine = DEFAULT_DRAWING_ENGINE;
    const shortDramaEnabled = useUserStore((state) => state.features.shortDramaEnabled);
    const storageMode = useUserStore((state) => state.storageMode);
    const user = useUserStore((state) => state.user);
    const localOnly = isLocalWorkspaceMode() || storageMode === "local" || user?.username === "local" || import.meta.env.VITE_CANVAS_LOCAL_MODE !== "false";
    const storedCanvasProjects = useCanvasStore((state) => state.projects);
    const currentStoredProject = useMemo(
        () => storedCanvasProjects.find((project) => project.id === projectId) || null,
        [projectId, storedCanvasProjects],
    );
    const resolvedProjectTitle = useMemo(
        () => resolveCanvasProjectDisplayTitle(currentStoredProject, storedCanvasProjects, ""),
        [currentStoredProject, storedCanvasProjects],
    );
    // 画布工作区首屏默认标题展示为“未命名工作区”，项目库仍保留“未命名项目”。
    const displayWorkspaceTitle = formatCanvasTopBarTitle(resolvedProjectTitle);
    const directorOnboardingScope = useUserStore((state) => state.user?.id?.trim() || "");
    // 选中、悬停和面板属于这个页面实例。切画布时这些 id 不属于新画布，
    // 不清空会同时污染选中高亮和创作助手请求的归属校验（后端按画布校验选中对象）。
    const [pageUi] = useState(createCanvasPageUiStore);
    const selectedNodeIds = pageUi((state) => state.selectedNodeIds);
    const setSelectedNodeIds = pageUi((state) => state.setSelectedNodeIds);
    const selectedConnectionId = pageUi((state) => state.selectedConnectionId);
    const setSelectedConnectionId = pageUi((state) => state.setSelectedConnectionId);
    const hoveredNodeId = pageUi((state) => state.hoveredNodeId);
    // Overview LOD: the node under the pointer is promoted to a full DOM card.
    const lodHoverNodeId = pageUi((state) => state.lodHoverNodeId);
    const activeMediaNodeId = pageUi((state) => state.activeMediaNodeId);
    useEffect(() => {
        pageUi.getState().resetForProject();
    }, [pageUi, projectId]);
    // While the overview canvas is active it culls every frame itself, so
    // camera previews need not re-render this page to refresh virtualization.
    const lodActiveRef = useRef(false);
    const lodEnterScaleRef = useRef(0);
    const contextMenu = pageUi((state) => state.contextMenu);
    const preferences = useCanvasPreferences();
    const {
        snapToGrid,
        showConnections,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        mediaPerformanceMode,
        theme,
        resolvedCanvasAppearance,
        applyCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
        setCanvasAppearance,
        setShowConnections,
        focusMode,
        enterFocusMode,
        exitFocusMode,
        toggleFocusMode,
    } = preferences;
    const workspaceMode: CanvasWorkspaceMode = "professional";
    const dialogs = useCanvasProjectDialogs(pageUi);
    const {
        setGenerationHistoryOpen,
        textEditorNodeId,
        setVersionCompareRootId,
    } = dialogs;
    const setToolbarNodeId = pageUi((state) => state.setToolbarNodeId);
    const nodeImageSettingsOpen = pageUi((state) => state.nodeImageSettingsOpen);
    const setNodeImageSettingsOpen = pageUi((state) => state.setNodeImageSettingsOpen);
    const dialogNodeId = pageUi((state) => state.dialogNodeId);
    const setDialogNodeId = pageUi((state) => state.setDialogNodeId);
    const [shortcutRequestNonce, setShortcutRequestNonce] = useState(0);

    const activeTaskQuery = useCanvasActiveTasks(projectId, projectLoaded);
    const activeTasks = activeTaskQuery.tasks;
    const selectedNodeIdsRef = useRef(selectedNodeIds);

    const { adoptExternalSnapshot, syncPassiveNodesToHistory, beginFileBatch, getHistoryCleanupContext, historyPausedRef, historyState, redoCanvas, resetHistory, undoCanvas } = useCanvasHistory({
        pageUi,
        projectId,
        projectLoaded,
        nodes,
        connections,
        nodesRef,
        connectionsRef,
        chatSessions,
        activeChatId,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        setNodes,
        setConnections,
        setChatSessions,
        setActiveChatId,
        applyCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
    });

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            cleanupAssetImages({ extra, ...getHistoryCleanupContext() });
        },
        [cleanupAssetImages, getHistoryCleanupContext],
    );

    const { loadError, retryLoad, addedSkills, clearCanvasFiles, currentProject, renameCurrentProject, restoreCanvasProjectVersion, saveCanvasProject, updateProject } = useCanvasProjectLifecycle({
        adoptNodes,
        passiveMediaUpdatesRef,
        projectId,
        projectLoaded,
        nodes,
        connections,
        chatSessions,
        activeChatId,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        viewport,
        nodesRef,
        connectionsRef,
        chatSessionsRef,
        activeChatIdRef,
        viewportRef,
        historyPausedRef,
        setNodes,
        setConnections,
        setChatSessions,
        setActiveChatId,
        setCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
        setViewport,
        setProjectLoaded,
        resetHistory,
        adoptExternalSnapshot,
        syncPassiveNodesToHistory,
        cleanupCanvasFiles,
    });

    const readLiveCanvasContent = useCallback(() => ({
        nodes: nodesRef.current,
        connections: connectionsRef.current,
        chatSessions: chatSessionsRef.current,
        activeChatId: activeChatIdRef.current,
        viewport: viewportRef.current,
    }), [activeChatIdRef, chatSessionsRef, connectionsRef, nodesRef, viewportRef]);
    const projectMenu = useCanvasProjectMenu({
        projectId,
        currentProject,
        workspaceTitle: displayWorkspaceTitle,
        readLiveContent: readLiveCanvasContent,
        renameCurrentProject,
    });
    const projectGroupSwitcher = useCanvasProjectGroupSwitcher(projectId, readOnly || isEmbeddedRuntime());
    const cloudSyncIndicator = useCanvasCloudSyncIndicator({
        canvasId: projectId,
        enabled: !readOnly && cloudSyncAvailable,
        localRevision: currentStoredProject?.revision ?? currentProject?.revision,
    });

    const canvasMainRef = useRef<HTMLElement>(null);
    const assistantDockable = useCanvasAssistantDockable(canvasMainRef, projectLoaded);
    const versions = useCanvasVersionHistory(projectId, restoreCanvasProjectVersion, currentProject, assistantDockable);
    const internalAssistantEnabled = !isEmbeddedRuntime();
    const liveFollowActiveRef = useRef(false);
    const refreshLinkedProjectRef = useRef<(() => void) | null>(null);
    // 画布右侧只有一个栏位：助手和版本记录互斥，谁被打开另一个就让位。
    const assistant = useCanvasAssistant({
        canvasId: projectId,
        onCanvasChanged: async (canvasId, changedNodeIds) => {
            if (canvasId !== projectId) return;
            await refreshLocalCanvasProjectIfChanged(canvasId).then(() => {
                if (liveFollowActiveRef.current) return;
                highlightAssistantNodes(containerRef.current, changedNodeIds, { preserveLive: true });
            }).catch(() => undefined);
            refreshLinkedProjectRef.current?.();
        },
    });
    const rightPanel = resolveCanvasRightPanel(assistant.open, versions.open);
    const openVersions = () => { assistant.setOpen(false); setVersionCompareRootId(null); versions.show(); };
    const toggleVersions = () => {
        if (!versions.open) { assistant.setOpen(false); }
        setVersionCompareRootId(null);
        versions.toggle();
    };
    const toggleAssistant = useCallback(() => {
        const next = !assistant.open;
        if (next) { versions.close(); }
        assistant.setOpen(next);
    }, [assistant, versions]);
    const { setOpen: setAssistantOpen } = assistant;
    const { close: closeVersions } = versions;
    const openAssistant = useCallback(() => {
        exitFocusMode();
        closeVersions();
        setAssistantOpen(true);
    }, [closeVersions, exitFocusMode, setAssistantOpen]);
    const toggleDirectorAssistant = useCallback(() => {
        if (focusMode || rightPanel !== "assistant") {
            openAssistant();
            return;
        }
        toggleAssistant();
    }, [focusMode, openAssistant, rightPanel, toggleAssistant]);
    const composerRequestSeqRef = useRef(0);
    const queuedHandoffKeyRef = useRef<string | null>(null);
    const prevProjectIdRef = useRef(projectId);
    const [pendingComposerRequest, setPendingComposerRequest] = useState<AssistantComposerRequest | null>(null);
    const [outlineOpen, setOutlineOpen] = useState(false);
    const [assistantDropActive, setAssistantDropActive] = useState(false);
    useEffect(() => {
        if (prevProjectIdRef.current === projectId) return;
        prevProjectIdRef.current = projectId;
        queuedHandoffKeyRef.current = null;
        setPendingComposerRequest(null);
        setAssistantDropActive(false);
    }, [projectId]);
    useEffect(() => {
        if (!projectId) return;
        useWorkspaceMultiProjectStore.getState().markCanvasVisited(projectId);
        if (!readOnly && internalAssistantEnabled) {
            void useWorkspaceMultiProjectStore.getState().refreshSummary({ activeCanvasId: projectId });
        }
    }, [assistant.streaming, internalAssistantEnabled, projectId, readOnly]);
    const requestAssistantDraft = useCallback((text: string, nodeIds?: string[], options?: { autoSend?: boolean }) => {
        if (nodeIds?.length) {
            const selection = new Set(nodeIds);
            selectedNodeIdsRef.current = selection;
            setSelectedNodeIds(selection);
            setSelectedConnectionId(null);
        }
        openAssistant();
        setPendingComposerRequest({ id: ++composerRequestSeqRef.current, text, nodeIds, autoSend: options?.autoSend });
    }, [openAssistant, selectedNodeIdsRef, setSelectedConnectionId, setSelectedNodeIds]);
    const requestAssistantNodeDrop = useCallback((nodeIds: string[]) => {
        if (!nodeIds.length || readOnly || !internalAssistantEnabled) return;
        openAssistant();
        setPendingComposerRequest({ id: ++composerRequestSeqRef.current, text: "", nodeIds, insertNodeTokens: true });
    }, [internalAssistantEnabled, openAssistant, readOnly]);
    const askNodeAssistant = useCallback((node: CanvasNodeData, prompt?: string, options?: { autoSend?: boolean }) => {
        if (prompt) {
            requestAssistantDraft(prompt, [node.id], options);
            return;
        }
        requestAssistantNodeDrop([node.id]);
    }, [requestAssistantDraft, requestAssistantNodeDrop]);
    const consumePendingComposerRequest = useCallback((requestId: number) => {
        setPendingComposerRequest((current) => {
            if (current?.id !== requestId) return current;
            if (current.handoffKey) {
                CONSUMED_HANDOFF_KEYS.add(current.handoffKey);
                if (CONSUMED_HANDOFF_KEYS.size > 100) {
                    const oldest = CONSUMED_HANDOFF_KEYS.values().next().value;
                    if (oldest !== undefined) CONSUMED_HANDOFF_KEYS.delete(oldest);
                }
            }
            return null;
        });
    }, []);
    const linkedProjectId = shortDramaEnabled ? currentProject?.projectId || "" : "";
    // 助手只接受属于当前画布的选中项：切画布那一帧仍可能残留旧 id，这里做硬约束，
    // 不让跨画布的 id 进入请求（后端会按画布校验并拒绝整个回合）。
    const { selectedIds: assistantSelectedNodeIds, askSelectedNodes } = useCanvasSelectionContext(projectId, resolvedProjectTitle || currentProject?.title, nodes, selectedNodeIds, projectLoaded, openAssistant);
    // 助手的 @ 菜单覆盖整张画布，而不是只覆盖能当生成输入的资源节点。
    const assistantMentionReferences = useMemo(() => buildCanvasAgentMentionReferences(nodes), [nodes]);
    // 扩展节点（对比/图表/调色）要读自己的上游才能渲染，经 Context 下发；
    // 取上游复用 canvas-resource-references 的实现，别在这里另写一份。必须 memo——
    // 每帧新对象会让所有节点跟着重渲染，错题本里多条崩溃都出在画布高频更新。
    const nodeGraphContext = useMemo<CanvasNodeGraphContextValue>(() => ({ getUpstreamNodes: (nodeId: string) => getContextResourceNodes(nodeId, nodes, connections), getNode: (nodeId: string) => nodes.find((node) => node.id === nodeId) }), [connections, nodes]);

    // 旧内置 Agent 的深链参数（?agent=1 / ?conversation=）仍然存在于历史书签里。
    // 画布不再有 Agent 停靠面板，这里只把参数剥离，让旧链接落到正常可用的画布，
    // 画布会话数据本身保留在项目记录中。
    const { setTimelineNodeId, setTimelineOpen } = dialogs;
    useEffect(() => {
        if (!projectLoaded) return;
        const openTimeline = searchParams.get("panel") === "timeline" && !readOnly;
        const hasLegacyAgent = searchParams.has("agent") || searchParams.has("conversation");
        if (!openTimeline && !hasLegacyAgent) return;
        if (openTimeline) {
            setTimelineNodeId(null);
            setTimelineOpen(true);
        }
        const next = new URLSearchParams(searchParams);
        next.delete("agent");
        next.delete("conversation");
        next.delete("panel");
        setSearchParams(next, { replace: true });
    }, [projectLoaded, readOnly, searchParams, setSearchParams, setTimelineNodeId, setTimelineOpen]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId, setNodeImageSettingsOpen]);

    useLayoutEffect(() => {
        selectedNodeIdsRef.current = selectedNodeIds;
    }, [selectedNodeIds]);

    // 停靠栏挤压画布时补偿一半位移：用户正在看的那块内容留在原处，视野不跳。
    const dockedPanelWidth = !assistantDockable ? 0
        : rightPanel === "assistant" ? assistant.width
        : rightPanel === "versions" ? CANVAS_VERSION_SIDEBAR_WIDTH : 0;
    useCanvasDockedViewport(dockedPanelWidth, viewportState);

    const viewportController = useCanvasViewportController({
        pageUi,
        projectId,
        containerRef,
        containerRectRef,
        size,
        viewport,
        viewportRef,
        nodesRef,
        selectedNodeIdsRef,
        setViewport,
        setVirtualizationViewport,
        virtualizationPausedRef: lodActiveRef,
        lodEnterScaleRef,
    });
    const { focusCanvasNode, getCanvasCenter, getCanvasVisibleBounds, returnToPreviousLocation, screenToCanvas } = viewportController;
    const jumpReturnStack = pageUi((state) => state.jumpReturnStack);
    const activeJumpReturnAnchor = !focusMode && !versions.preview && jumpReturnStack.length
        ? jumpReturnStack[jumpReturnStack.length - 1] ?? null
        : null;

    // Pan only the viewport (never the node) when a newly connected target
    // crosses the visible canvas safe area, including under the Agent dock.
    const keepConnectedNodeVisible = useCanvasConnectedNodeVisibility({
        size,
        containerRef,
        viewportRef,
        nodesRef,
        connectionsRef,
        setViewport,
    });

    const editGenerationInputRef = useRef<((node: CanvasNodeData) => void) | undefined>(undefined);
    const generation = useCanvasGenerationOrchestration({
        pageUi,
        readOnly,
        onEditGenerationInput: (target) => editGenerationInputRef.current?.(target),
        projectId,
        linkedProjectId,
        domainProjectId: currentProject?.projectId,
        projectLoaded,
        addedSkills,
        assets,
        nodes,
        connections,
        nodesRef,
        connectionsRef,
        setNodes,
        setConnections,
        setGenerationHistoryOpen,
        getCanvasCenter,
    });

    useExternalMcpActivityToast(!readOnly && !isWebWorkspaceMode());

    const uploads = useCanvasUpload({
        pageUi,
        canvasId: projectId,
        domainProjectId: linkedProjectId,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        getCanvasCenter,
        beginFileBatch,
        onMediaPasted: viewportController.followCanvasNodes,
        screenToCanvas,
        setNodes,
        setConnections,
        onCancelNodeGeneration: generation.cancelNodeGeneration,
    });

    const mediaSelection = useCanvasProjectMediaAndSelection({
        projectId,
        linkedProjectId,
        readOnly,
        addedSkills,
        projectLoaded,
        mediaPerformanceMode,
        showConnections,
        snapToGrid,
        defaultDrawingEngine,
        assets,
        assetsHydrated,
        effectiveConfig,
        searchParams,
        setSearchParams,
        pageUi,
        selectedNodeIds,
        selectedNodeIdsRef,
        selectedConnectionId,
        hoveredNodeId,
        lodHoverNodeId,
        activeMediaNodeId,
        nodeImageSettingsOpen,
        contextMenu,
        lodActiveRef,
        lodEnterScaleRef,
        historyPausedRef,
        viewportState,
        viewportController,
        document,
        dialogs,
        generation,
        uploads,
        keepConnectedNodeVisible,
        getCanvasVisibleBounds,
        cleanupCanvasFiles,
        message,
        onRequestAssistantDraft: readOnly || !internalAssistantEnabled ? undefined : requestAssistantDraft,
        onDropNodesToAssistant: readOnly || !internalAssistantEnabled ? undefined : requestAssistantNodeDrop,
        onAssistantDropHoverChange: setAssistantDropActive,
    });
    useEffect(() => {
        if (!mediaSelection.selectionController.isNodeDragging) setAssistantDropActive(false);
    }, [mediaSelection.selectionController.isNodeDragging]);
    editGenerationInputRef.current = mediaSelection.canvasNodeActions.editGenerationInput;

    const agentFollow = useCanvasAgentFollow({
        projectId,
        projectLoaded,
        containerRef,
        nodes,
        nodesRef,
        connections,
        assistantStreaming: assistant.streaming,
        awaitingDecision: (assistant.pendingDecisionCards?.length ?? 0) > 0,
        takeoverActive: Boolean(assistant.pendingTakeover),
        onAutoTakeover: ({ nodeId, nodeTitle }) => {
            if (readOnly || !internalAssistantEnabled) return;
            void assistant.requestTakeover({
                trigger: "auto_edit",
                triggerNodeId: nodeId,
                triggerNodeTitle: nodeTitle,
            });
        },
        forceAutoFollow: Boolean(navState.autoFollow),
        followCanvasNodes: viewportController.followCanvasNodes,
        cancelViewportTransition: viewportController.cancelViewportTransition,
    });
    liveFollowActiveRef.current = agentFollow.visible;

    const actions = useCanvasProjectActions({
        pageUi,
        projectId,
        workspaceMode,
        currentProject,
        linkedProjectId,
        workspaceTitle: resolvedProjectTitle || undefined,
        shortDramaEnabled,
        localOnly,
        readOnly,
        internalAssistantEnabled,
        assistantWorking: Boolean(assistant.streaming || agentFollow.working || pendingComposerRequest?.autoSend),
        assistantAwaitingDecision: (assistant.pendingDecisionCards?.length ?? 0) > 0,
        projectLoaded,
        focusMode,
        config,
        theme,
        searchParams,
        setSearchParams,
        selectedNodeIds,
        selectedNodeIdsRef,
        selectedConnectionId,
        shortcutRequestNonceSetter: setShortcutRequestNonce,
        activeTasks,
        versions,
        clearCanvasFiles,
        enterFocusMode,
        exitFocusMode,
        toggleFocusMode,
        toggleAssistant,
        openAssistant,
        undoCanvas,
        redoCanvas,
        saveCanvasProject,
        updateProject,
        viewportState,
        viewportController,
        document,
        dialogs,
        generation,
        uploads,
        mediaSelection,
        message,
    });

    const { linkedProjectQuery, timelineAssetInsert, mediaTools, nodeOperations, nodeEditor, handleProjectFolderInsert, renderModel, dialogNode } = mediaSelection;
    const refetchLinkedProject = linkedProjectQuery.refetch;
    refreshLinkedProjectRef.current = () => {
        if (linkedProjectId) void refetchLinkedProject();
    };
    const wasAssistantStreamingRef = useRef(assistant.streaming);
    useEffect(() => {
        const wasStreaming = wasAssistantStreamingRef.current;
        wasAssistantStreamingRef.current = assistant.streaming;
        if (!projectId || !wasStreaming || assistant.streaming) return;
        void refreshLocalCanvasProjectIfChanged(projectId)
            .catch(() => undefined)
            .finally(() => {
                if (linkedProjectId) void refetchLinkedProject();
            });
    }, [assistant.streaming, linkedProjectId, projectId, refetchLinkedProject]);
    const { handleFrameToggle, toggleBatchExpanded } = nodeEditor;
    const { deleteNodes, setPrimaryVersion } = nodeOperations;
    const { nodeById, toolbarNode } = renderModel;
    const { clearCanvas, locateAssistantNodes, locateProjectStyleNode, styles, director } = actions;
    const { timelineSeekRequest, consumeTimelineSeekRequest } = useCanvasUiCommandBridge(projectId, { readOnly, nodesRef, selectedNodeIdsRef, pageUi, viewportController, dialogs, mediaTools, openAssistant, closeAssistant: () => assistant.setOpen(false), setCloudSyncOpen });

    const openedNavAssistantKeyRef = useRef<string | null>(null);
    useEffect(() => {
        if (!projectId) return;
        const handoffKey = `${projectId}:${location.key}`;
        if (navState.openAssistant && internalAssistantEnabled && !readOnly && openedNavAssistantKeyRef.current !== handoffKey) {
            openedNavAssistantKeyRef.current = handoffKey;
            openAssistant();
        }
        if (
            navState.launchpadSubmission
            && internalAssistantEnabled
            && !readOnly
            && queuedHandoffKeyRef.current !== handoffKey
            && !CONSUMED_HANDOFF_KEYS.has(handoffKey)
        ) {
            queuedHandoffKeyRef.current = handoffKey;
            openedNavAssistantKeyRef.current = handoffKey;
            openAssistant();
            setPendingComposerRequest({
                id: ++composerRequestSeqRef.current,
                handoffKey,
                ...navState.launchpadSubmission,
                autoSend: true,
            });
        }
    }, [internalAssistantEnabled, location.key, navState.launchpadSubmission, navState.openAssistant, openAssistant, projectId, readOnly]);

    const { fitCanvasContent } = viewportController;
    const appliedNavFocusKeyRef = useRef<string | null>(null);
    useEffect(() => {
        if (!projectLoaded || size.width <= 0 || size.height <= 0) return;
        if (navState.openAssistant && internalAssistantEnabled && !readOnly && rightPanel !== "assistant") return;
        const focusKey = `${projectId}:${location.key}`;
        if (appliedNavFocusKeyRef.current === focusKey) return;
        if (!nodes.length) {
            appliedNavFocusKeyRef.current = focusKey;
            return;
        }
        let innerFrame = 0;
        const outerFrame = window.requestAnimationFrame(() => {
            innerFrame = window.requestAnimationFrame(() => {
                if (appliedNavFocusKeyRef.current === focusKey) return;
                appliedNavFocusKeyRef.current = focusKey;
                if (navState.focusNodeIds?.length) {
                    locateAssistantNodes(navState.focusNodeIds);
                    return;
                }
                if (liveFollowActiveRef.current) return;
                if (
                    shouldAutoFitCanvasOnOpen({
                        savedViewport: currentProject?.viewport,
                        nodes: nodesRef.current,
                        viewportSize: size,
                        fromLaunchpad: navState.fromLaunchpad,
                    })
                ) {
                    fitCanvasContent();
                }
            });
        });
        return () => {
            window.cancelAnimationFrame(outerFrame);
            if (innerFrame) window.cancelAnimationFrame(innerFrame);
        };
    }, [currentProject?.viewport, fitCanvasContent, internalAssistantEnabled, locateAssistantNodes, location.key, navState.focusNodeIds, navState.fromLaunchpad, navState.openAssistant, nodes.length, nodesRef, projectId, projectLoaded, readOnly, rightPanel, size]);

    const handleImportTemplateBundle = useImportShowcaseTemplateBundle();
    const stageCollab = useCanvasStageCollab({
        projectId, previewActive: Boolean(versions.preview),
        readOnly, internalAssistantEnabled, assistantDockable, openAssistant,
        composerRequestSeqRef, setPendingComposerRequest, nodeById,
        activeDirectorNode: renderModel.activeDirectorNode, activeScriptNode: renderModel.activeScriptNode, previewNode: renderModel.previewNode,
        directorNodeId: dialogs.directorNodeId, characterReferenceNodeId: dialogs.characterReferenceNodeId,
        timelineOpen: dialogs.timelineOpen, timelineNodeId: dialogs.timelineNodeId,
        textEditorNodeId: dialogs.textEditorNodeId, drawingNodeId: dialogs.drawingNodeId, subtitleNodeId: dialogs.subtitleNodeId,
        assistantSelectedNodeIds,
    });
    if (!projectLoaded && loadError)
        return (
            <main className="flex h-full flex-col items-center justify-center gap-4">
                <p role="alert">{loadError}</p>
                <Button onClick={retryLoad}>重新加载</Button>
                <Link to="/canvas">返回画布库</Link>
            </main>
        );
    if (!projectLoaded) return <CanvasRefreshShell />;

    const modalAbove = cloudSyncOpen || uploads.uploadModalOpen || Boolean(dialogs.subtitleNodeId || mediaTools.subtitleEraseNodeId || mediaTools.soundDialog);
    const assistantPanelOpen = rightPanel === "assistant" && !focusMode && !versions.preview;
    const floatingRightToggleVisible = Boolean(
        internalAssistantEnabled && !focusMode && !versions.preview && !assistantPanelOpen && !versions.open,
    );

    return (
        <>
            <a
                href="#canvas-main"
                onClick={(event) => { event.preventDefault(); canvasMainRef.current?.focus(); }}
                className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[var(--z-toast)] focus:rounded-md focus:border focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg"
            >
                {l("跳转到画布主内容", "Skip to canvas content")}
            </a>
            <main
                ref={canvasMainRef}
                id="canvas-main"
                data-canvas-readonly={readOnly ? "true" : "false"}
                data-right-toggle-floating={floatingRightToggleVisible ? "true" : undefined}
                tabIndex={-1}
                className="relative flex h-full min-h-0 overflow-hidden outline-none"
                style={{ background: resolvedCanvasAppearance.background, color: theme.node.text, ["--workspace-right-toggle-reserve" as string]: floatingRightToggleVisible ? "44px" : "0px" } as CSSProperties}
            >
                {!focusMode && !versions.preview && shortDramaEnabled && currentProject?.projectId ? (
                    <CanvasProjectSidebar
                        projectId={currentProject.projectId}
                        detail={linkedProjectQuery.data}
                        onAddChapter={uploads.handleProjectChapterInsert}
                        onLocateStyle={locateProjectStyleNode}
                        onOpenAssets={() => timelineAssetInsert.openProjectAssets()}
                    />
                ) : null}
                <CanvasOverlayLayerProvider>
                    <CanvasStagePortalProvider value={stageCollab.stagePortalValue}>
                    <div className="canvas-editor-shell relative flex min-w-0 flex-1" data-canvas-editor-panel-open={dialogNode || textEditorNodeId ? "true" : "false"} data-canvas-toolbar-node={toolbarNode?.id || undefined}>
                        <section ref={stageCollab.stageSectionRef} data-canvas-editor inert={Boolean(versions.preview)} style={{ visibility: versions.preview ? "hidden" : undefined, opacity: versions.preview ? 0 : undefined }} className="relative min-w-0 flex-1 flex flex-col min-h-0 overflow-hidden">
                            {!focusMode ? (
                                <CanvasTopBar
                                    syncStatus={<CanvasSyncStatus projectId={projectId} onOpenVersions={openVersions} />}
                                    readOnly={readOnly}
                                    onDuplicateProject={projectMenu.duplicateCurrentProject}
                                    versionsOpen={versions.open}
                                    onToggleVersions={toggleVersions}
                                    onOpenCloudSync={!readOnly && cloudSyncAvailable ? () => setCloudSyncOpen(true) : undefined}
                                    cloudSyncOpen={cloudSyncOpen}
                                    cloudSyncIndicator={cloudSyncIndicator}
                                    onOpenTimeline={readOnly ? undefined : () => { dialogs.setTimelineNodeId(null); dialogs.setTimelineOpen(true); }}
                                    timelineOpen={Boolean(dialogs.timelineOpen || dialogs.timelineNodeId)}
                                    title={displayWorkspaceTitle}
                                    titleDraft={projectMenu.titleDraft}
                                    isTitleEditing={projectMenu.titleEditing}
                                    onTitleDraftChange={projectMenu.setTitleDraft}
                                    onStartTitleEditing={projectMenu.startTitleEditing}
                                    onFinishTitleEditing={projectMenu.finishTitleEditing}
                                    onCancelTitleEditing={projectMenu.cancelTitleEditing}
                                    projectGroup={projectGroupSwitcher}
                                    onOpenSearch={() => dialogs.setNodeSearchOpen(true)}
                                    projectContext={
                                        shortDramaEnabled && currentProject?.projectId
                                            ? {
                                                  ...mediaSelection.canvasContext,
                                                  projectId: currentProject.projectId,
                                                  projectName: linkedProjectQuery.data?.project?.name || resolvedProjectTitle || currentProject.title,
                                              }
                                            : undefined
                                    }
                                    onEnterFocusMode={enterFocusMode}
                                />
                            ) : null}

                            <div className="canvas-top-hud-stack">
                            <CanvasAgentFollowHud
                                visible={agentFollow.visible}
                                working={agentFollow.working}
                                followEnabled={agentFollow.followEnabled}
                                pausedByUser={agentFollow.pausedByUser}
                                statusText={agentFollow.statusText}
                                hasTargetNodes={agentFollow.hasTargetNodes}
                                canTakeover={!readOnly && internalAssistantEnabled && assistant.streaming}
                                pendingTakeover={assistant.pendingTakeover}
                                takeoverBusy={assistant.takeoverBusy}
                                takeoverFeedback={assistant.takeoverFeedback}
                                onJumpToActive={agentFollow.jumpToActive}
                                onToggleFollow={agentFollow.toggleFollow}
                                onRequestTakeover={() => void assistant.requestTakeover({ trigger: "manual" })}
                                onHandbackTakeover={(opts) => assistant.handbackTakeover(opts)}
                            />
                            <CanvasJumpReturnPill
                                anchor={activeJumpReturnAnchor}
                                onReturn={returnToPreviousLocation}
                                onDismiss={() => pageUi.getState().clearJumpReturnStack()}
                            />
                            </div>

                            <CanvasProjectStage
                                projectId={projectId}
                                currentProject={currentProject}
                                workspaceMode={workspaceMode}
                                shortDramaEnabled={shortDramaEnabled}
                                readOnly={readOnly}
                                assets={assets}
                                effectiveConfig={effectiveConfig}
                                searchParams={searchParams}
                                shortcutRequestNonce={shortcutRequestNonce}
                                pageUi={pageUi}
                                versions={versions}
                                activeTaskQuery={activeTaskQuery}
                                historyState={historyState}
                                undoCanvas={undoCanvas}
                                redoCanvas={redoCanvas}
                                openVersions={openVersions}
                                toggleVersions={toggleVersions}
                                nodeGraphContext={nodeGraphContext}
                                preferences={preferences}
                                viewportState={viewportState}
                                viewportController={viewportController}
                                document={document}
                                dialogs={dialogs}
                                generation={generation}
                                uploads={uploads}
                                mediaSelection={mediaSelection}
                                actions={actions}
                                askSelectedNodes={askSelectedNodes}
                                onAskNodeAssistant={readOnly || !internalAssistantEnabled ? undefined : askNodeAssistant}
                                agentSpotlightEdgeIds={agentFollow.activeEdgeIds}
                                agentSpotlight={agentFollow.stageSpotlight}
                                outlineOpen={outlineOpen}
                                onOutlineOpenChange={setOutlineOpen}
                                onReferenceNodesToAssistant={readOnly || !internalAssistantEnabled ? undefined : requestAssistantNodeDrop}
                            />

                            <CanvasUploadModal open={uploads.uploadModalOpen} onClose={uploads.closeUploadModal} onUpload={uploads.handleUploadFiles} onImportUrl={uploads.handleImportUrl} />
                            <input ref={uploads.imageInputRef} type="file" accept={CANVAS_UPLOAD_ACCEPT} multiple className="hidden" onChange={uploads.handleImageInputChange} />

                            <CanvasProjectEditorDialogs
                                projectId={projectId}
                                readOnly={readOnly}
                                theme={theme}
                                config={effectiveConfig}
                                document={document}
                                dialogs={dialogs}
                                renderModel={renderModel}
                                generation={generation}
                                nodeEditor={nodeEditor}
                                mediaTools={mediaTools}
                                styles={styles}
                                director={director}
                                viewport={viewport}
                                viewportSize={size}
                                onFocusNode={focusCanvasNode}
                                onOpenNodePromptPanel={(nodeId) => {
                                    const selection = new Set([nodeId]);
                                    selectedNodeIdsRef.current = selection;
                                    setSelectedNodeIds(selection);
                                    setSelectedConnectionId(null);
                                    setDialogNodeId(nodeId);
                                }}
                                onSearchFocusNode={(nodeId) => {
                                    const target = nodeById.get(nodeId);
                                    const parent = target?.parentId ? nodeById.get(target.parentId) : null;
                                    if (parent?.metadata?.frame?.collapsed) {
                                        handleFrameToggle(parent.id); if (parent.metadata.folder) { focusCanvasNode(parent.id); return; }
                                    }
                                    const batchRoot = target?.metadata?.batchRootId ? nodeById.get(target.metadata.batchRootId) : null;
                                    if (batchRoot && !batchRoot.metadata?.imageBatchExpanded) toggleBatchExpanded(batchRoot.id);
                                    const selection = new Set([nodeId]);
                                    selectedNodeIdsRef.current = selection; setSelectedNodeIds(selection); setSelectedConnectionId(null); focusCanvasNode(nodeId);
                                }}
                                onRequestAssistantDraft={internalAssistantEnabled && !readOnly ? (text) => requestAssistantDraft(text) : undefined}
                                onQuoteMediaRegion={internalAssistantEnabled && !readOnly ? stageCollab.requestAssistantMediaRegion : undefined}
                                timeline={{
                                    project: currentProject?.timeline || null,
                                    onSave: (next) => persistCanvasTimeline(projectId, next),
                                    onUpdate: (next) => updateProject(projectId, { timeline: next }),
                                    onOpenAssetLibrary: timelineAssetInsert.openTimelineAssetLibrary,
                                    onOpenProjectAssets: () => timelineAssetInsert.openProjectAssets("all", undefined, "timeline"),
                                    onUploadLocalFiles: uploads.uploadTimelineMedia,
                                    onAddExportedVideo: async (video) => {
                                        const created = await uploads.handleAssetsInsert([{
                                            kind: "video",
                                            title: video.title || video.fileName.replace(/\.mp4$/i, ""),
                                            url: resourceFileUrl(video.resourceId),
                                            storageKey: resourceStorageKey(video.resourceId),
                                            width: video.width,
                                            height: video.height,
                                            durationMs: video.durationMs,
                                            bytes: video.size,
                                            mimeType: "video/mp4",
                                        }]);
                                        return created.length > 0;
                                    },
                                    addNodeToTimelineRef: timelineAssetInsert.timelineAddNodeRef,
                                    addMediaToTimelineRef: timelineAssetInsert.timelineMediaAddRef,
                                    externalSeekRequest: timelineSeekRequest,
                                    onConsumeExternalSeek: consumeTimelineSeekRequest,
                                    pendingNodesRequest: dialogs.pendingTimelineNodesRequest,
                                    onConsumePendingNodes: (seq) =>
                                        dialogs.setPendingTimelineNodesRequest((current) => (current?.seq === seq ? null : current)),
                                    onRequestRegionComment: internalAssistantEnabled && !readOnly ? stageCollab.toggleStageCapture : undefined,
                                }}
                                onDeleteNodes={deleteNodes}
                                onFlush={flushCanvasStorePersistence}
                                onClearCanvas={clearCanvas}
                                onSetPrimaryVersion={setPrimaryVersion}
                                assets={{
                                    pickerOpen: uploads.assetPickerOpen,
                                    multiple: timelineAssetInsert.assetInsertScope === "canvas",
                                    onInsertLibrary: timelineAssetInsert.handleLibraryAssetsInsert,
                                    onClosePicker: uploads.closeAssetPicker,
                                    projectOpen: timelineAssetInsert.projectAssetOpen,
                                    detail: linkedProjectQuery.data,
                                    initialCategory: timelineAssetInsert.projectAssetInitialCategory,
                                    initialMediaKind: timelineAssetInsert.projectAssetInitialMediaKind,
                                    initialFolderId: timelineAssetInsert.projectAssetInitialFolderId,
                                    onCloseProject: timelineAssetInsert.closeProjectAssets,
                                    onInsertProject: timelineAssetInsert.handleTimelineProjectAssetsInsert,
                                    onInsertFolder: timelineAssetInsert.projectAssetScope === "canvas" ? handleProjectFolderInsert : undefined,
                                }}
                            />
                            <div
                                ref={stageCollab.setStagePortalHost}
                                data-canvas-stage-portal="true"
                                className="pointer-events-none absolute inset-0 z-[var(--z-popover)] overflow-hidden"
                            />
                            <CanvasStageRegionCapture
                                active={Boolean(stageCollab.stageCaptureActive && !readOnly && !versions.preview)}
                                stageRootRef={stageCollab.stageSectionRef}
                                nodeById={nodeById}
                                onQuoteRegion={stageCollab.requestAssistantMediaRegion}
                                onExit={stageCollab.closeStageCapture}
                            />
                        </section>
                        {versions.preview ? <CanvasVersionPreview key={versions.preview.key} preview={versions.preview} busy={versions.restoring || versions.confirming} onReturn={versions.returnToCurrent} onShowVersions={versions.show} /> : null}
                    </div>
                    </CanvasStagePortalProvider>
                </CanvasOverlayLayerProvider>
                <CanvasAgentQuickQuote
                    enabled={Boolean(projectLoaded && !readOnly && internalAssistantEnabled && !versions.preview)}
                    workspaceRootRef={canvasMainRef}
                    resolveFallbackContext={stageCollab.resolveFallbackContext}
                    onToggleAssistant={toggleDirectorAssistant}
                    onToggleStageCapture={stageCollab.toggleStageCapture}
                    onQuoteToAssistant={stageCollab.requestAssistantQuote}
                    onInsertSelectedNodes={requestAssistantNodeDrop}
                    onFocusAssistant={stageCollab.focusAssistantComposer}
                />
                {rightPanel === "assistant" && !focusMode && !versions.preview ? (
                    <CanvasAssistantSidebar
                        assistant={assistant}
                        nodes={nodes}
                        canvasTitle={displayWorkspaceTitle}
                        dockable={assistantDockable}
                        modalAbove={modalAbove}
                        readOnly={readOnly}
                        handoffFromLaunchpad={Boolean(navState.fromLaunchpad && navState.launchpadSubmission)}
                        handoffKey={location.key}
                        handoffSourceRect={navState.handoffSourceRect}
                        selectedNodeIds={assistantSelectedNodeIds}
                        references={assistantMentionReferences}
                        onLocateNodes={locateAssistantNodes}
                        onOpenModelSettings={() => navigateToSettings({ section: "models" })}
                        onImportTemplateBundle={readOnly ? undefined : handleImportTemplateBundle}
                        pendingComposerRequest={pendingComposerRequest}
                        onConsumeComposerRequest={consumePendingComposerRequest}
                        nodeDropActive={assistantDropActive}
                        stageCaptureActive={stageCollab.stageCaptureActive}
                        onToggleStageCapture={stageCollab.toggleStageCapture}
                    />
                ) : null}
                <CanvasVersionHistory history={versions} modalAbove={modalAbove} />
                {floatingRightToggleVisible ? <CanvasGlobalRightToggle expanded={false} onToggle={toggleAssistant} /> : null}
            </main>
            <CloudSyncModal
                open={cloudSyncOpen}
                canvasId={projectId}
                canvasTitle={displayWorkspaceTitle}
                onClose={() => setCloudSyncOpen(false)}
                onCanvasUpdated={(updatedId) => {
                    if (updatedId === projectId) {
                        void refreshLocalCanvasProjectIfChanged(projectId);
                    }
                }}
            />
            <InteractiveTourOverlay />
        </>
    );
}
