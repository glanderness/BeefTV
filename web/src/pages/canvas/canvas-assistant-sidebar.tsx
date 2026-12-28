import type { CanvasAssistantSidebarProps } from "./canvas-assistant-sidebar-types";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { InsertAssetPayload } from "@/lib/canvas/asset-insert-payload";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { insertCanvasNodeTokensInDraft } from "@/lib/canvas/canvas-node-dnd";
import { canvasResourceMentionToken, collectAssistantSelectedNodeIds, referencedAssetIdsInPrompt, referencedNodeIdsInPrompt, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { ProviderExternalAssetSnapshot } from "@/lib/provider-external-assets";
import { getActiveUserScope, onStorageNamespaceChange } from "@/lib/user-scope";
import { hasAssistantStreamingOutput, optOutAssistantMandate, type AssistantAttachment, type CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import { getAssistantPersonalization, type AssistantPromptTemplate } from "@/services/api/assistant-personalization";
import { normalizeAssistantDefaultAutoBudgetCny } from "@/services/api/workspace-settings";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { resolveEffectivePendingMandate } from "./canvas-assistant-execution-menu";
import { invalidateAddedSkillsCache, listAddedSkills, type Skill } from "@/services/api/skills";
import { assistantAttachmentMentionReferences, assistantAttachmentMentionToken, attachmentRangeError, CREATE_LAUNCHPAD_DRAFT_KEY, readAssistantInputDraft, restoreAssistantDraftAttachments, resolveAssistantExternalChatReferences, resolveAssistantAssetSelection, resolveCanvasReferenceForAssistant, saveAssistantInputDraft, snapshotFromExternalMentionReference, type AssistantInputDraft, type PreparedAssistantInputDraft } from "@/services/assistant-attachments";
import { formatQuotesForAssistantPrompt, type AssistantComposerQuote } from "@/lib/canvas/canvas-agent-quote";
import { CanvasAssistantQuoteChips } from "./canvas-assistant-quote-chips";
import { CanvasAssistantAttachments } from "./canvas-assistant-attachments";
import { useCanvasAssistantUploads } from "./use-canvas-assistant-uploads";
import { measureLaunchpadComposerRect, useLaunchpadHandoffMorph } from "./launchpad-canvas-morph";
import { ASSISTANT_ATTACHMENT_LIMIT, ASSISTANT_CONTINUE_PROMPT, ASSISTANT_CHECK_RESULTS_PROMPT, appendAssistantDraft, assistantStatusNotice, formatAssistantMentionText } from "./canvas-assistant-copy";
import { prioritizeSkills, rememberSkill } from "@/pages/extensions/skill-launch";
import { useAssetStore } from "@/stores/use-asset-store";
import { DIRECTOR_STYLE_STARTERS, type ProposalLowResSampleAction, type ProposalReproposeAction } from "./canvas-assistant-director-actions";
import { CanvasAssistantComposer } from "./canvas-assistant-composer";
import { CanvasAssistantHeader } from "./canvas-assistant-header";
import { CanvasAssistantTranscriptLog } from "./canvas-assistant-transcript";
import { buildCandidatePickPrompt, type AssistantCompareCandidate } from "./canvas-assistant-version-compare";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { filterVisiblePluginSlotEntries } from "@/lib/plugins/plugin-surface-visibility";
import { useCreatorModeStore } from "@/stores/use-creator-mode-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import { ASSISTANT_MAX_WIDTH, ASSISTANT_MIN_WIDTH } from "./use-canvas-assistant";
import { useAssistantTranscriptScroll } from "./use-assistant-transcript-scroll";
import { useAssistantDraftTemplates } from "./use-assistant-draft-templates";
import { CanvasAssistantLaunchpadWave } from "./canvas-assistant-launchpad-wave";
import { CanvasAssistantPageLaunchpad } from "./canvas-assistant-page-launchpad";
import { normalizeEnsuredCanvasResult, resolveShowcaseSubmission } from "../create/create-showcase-cases";
import { useShowcaseCatalog } from "@/services/api/showcase";
import { CreateShowcaseWall } from "../create/create-showcase-wall";
import { LaunchpadShowcaseRefCard, LaunchpadShowcaseTemplateMenu, useLaunchpadShowcase } from "../create/use-launchpad-showcase";
import { CanvasAssistantErrorCard, CanvasAssistantOverlays, CanvasAssistantSkillChips, CanvasAssistantStatusNotice, useBizUnauthenticated } from "./canvas-assistant-overlays";
import "./canvas-assistant-sidebar.css";
import "./canvas-assistant-motion.css";
import { Button } from "@/components/ui/base/buttons";

export { CanvasAssistantPlan } from "./canvas-assistant-plan";
export type { AssistantPageStarter } from "./canvas-assistant-page-launchpad";

export function CanvasAssistantSidebar(props: CanvasAssistantSidebarProps) {
    const { assistant, dockable, readOnly, selectedNodeIds, references, onLocateNodes, onRunProposal, onOpenModelSettings } = props;
    const isPage = props.layout === "page";
    const [draft, setDraft] = useState("");
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const [attachments, setAttachments] = useState<AssistantAttachment[]>([]);
    const [quotes, setQuotes] = useState<AssistantComposerQuote[]>([]);
    const quotesRef = useRef(quotes);
    quotesRef.current = quotes;
    const hiddenQuoteResourceIds = useMemo(
        () => new Set(quotes.flatMap((q) => (q.attachmentResourceId ? [q.attachmentResourceId] : []))),
        [quotes],
    );
    const [pickedAssetReferences, setPickedAssetReferences] = useState<CanvasResourceReference[]>([]);
    const attachmentReferences = useMemo(
        () => assistantAttachmentMentionReferences(attachments.filter((a) => !hiddenQuoteResourceIds.has(a.resourceId))),
        [attachments, hiddenQuoteResourceIds],
    );
    const mergedReferences = useMemo(() => {
        if (!pickedAssetReferences.length) return references;
        const existingAssetIds = new Set(references.map((item) => item.assetId).filter(Boolean));
        return [...references, ...pickedAssetReferences.filter((item) => item.assetId && !existingAssetIds.has(item.assetId))];
    }, [pickedAssetReferences, references]);
    const composerReferences = useMemo(() => [...attachmentReferences, ...references], [attachmentReferences, references]);
    const [attachmentReferenceRequest, setAttachmentReferenceRequest] = useState<{ reference: CanvasResourceReference } | null>(null);
    const [externalReferences, setExternalReferences] = useState<Record<string, ProviderExternalAssetSnapshot>>({});
    const [pendingMandateDraft, setPendingMandateDraft] = useState<CreateAssistantMandateInput | null | undefined>(undefined);
    const defaultAutoBudgetCny = useWorkspaceSettingsStore((s) => normalizeAssistantDefaultAutoBudgetCny(s.preferences.assistantDefaultAutoBudgetCny));
    const canAutoArmDefaultMandate = !assistant.activeMandate && (!assistant.canvasId || ((assistant.historyLoaded || assistant.mandateLoaded) && !assistant.hasPriorMandate));
    const attachmentCount = useRef(0);
    const [inputError, setInputError] = useState("");
    const [draftRead, setDraftRead] = useState<{ identity: string; scope: string; status: "ready" | "error" } | null>(null);
    const [draftRetry, setDraftRetry] = useState<{ prepared?: PreparedAssistantInputDraft }>();
    const [restoredPreparedDraft, setRestoredPreparedDraft] = useState<PreparedAssistantInputDraft>();
    const draftWriteVersion = useRef(0);
    const [bibleOpen, setBibleOpen] = useState(false);
    const [sessionsMenuOpen, setSessionsMenuOpen] = useState(false);
    const [skillInstallOpen, setSkillInstallOpen] = useState(false);
    const [skillCreateOpen, setSkillCreateOpen] = useState(false);
    const [skillInstallGeneration, setSkillInstallGeneration] = useState(0);
    const [referencePickerOpen, setReferencePickerOpen] = useState(false);
    const [assetPickerGeneration, setAssetPickerGeneration] = useState<number | null>(null);
    const [availableSkills, setAvailableSkills] = useState<Skill[]>([]);
    const [availablePrompts, setAvailablePrompts] = useState<AssistantPromptTemplate[]>([]);
    const [skillsLoading, setSkillsLoading] = useState(false);
    const [skillsError, setSkillsError] = useState("");
    const [creatingCanvas, setCreatingCanvas] = useState(false);
    const [composerCaretRequest, setComposerCaretRequest] = useState<{ offset: number; key: number } | null>(null);
    const creatingCanvasGenRef = useRef(0);
    const continueInFlightRef = useRef(false);
    const mountedRef = useRef(true);
    const inputGeneration = useRef(0);
    const draftIdentity = assistant.canvasId || (isPage ? CREATE_LAUNCHPAD_DRAFT_KEY : "");
    const draftScope = useSyncExternalStore(onStorageNamespaceChange, getActiveUserScope, getActiveUserScope);
    const preparedDraft = props.preparedInputDraft;
    const incomingDraft = preparedDraft?.identity === draftIdentity && preparedDraft.scope === draftScope && draftRetry?.prepared !== preparedDraft
        ? preparedDraft
        : undefined;
    const [selectionAttached, setSelectionAttached] = useState(true);
    const [resultSelection, setResultSelection] = useState<AssistantInputDraft["resultSelection"]>(null);
    const [activeSidePanelId, setActiveSidePanelId] = useState<string>("assistant");
    const lastConsumedComposerRequestIdRef = useRef<number | null>(null);
    const liveNodeIds = props.nodes ? new Set(props.nodes.map((node) => node.id)) : null;
    const rawResultNodeIds = assistant.sessionId && resultSelection?.sessionId === assistant.sessionId ? resultSelection.nodeIds : [];
    const resultNodeIds = liveNodeIds ? rawResultNodeIds.filter((id) => liveNodeIds.has(id)) : rawResultNodeIds;
    const sidebarRef = useRef<HTMLDivElement | null>(null);
    const mediaReferences = references.filter(item => ["image", "video", "audio"].includes(item.kind));

    const onSkillsLoadedRef = useRef(props.onSkillsLoaded);
    onSkillsLoadedRef.current = props.onSkillsLoaded;

    const draftStatus = draftRead?.identity === draftIdentity && draftRead.scope === draftScope ? draftRead.status : "loading";
    const inputReady = draftStatus === "ready";
    const [entryExpired, setEntryExpired] = useState(false);
    const waitingForEntry = isPage && !entryExpired && draftStatus !== "error" && (!inputReady || !assistant.status);
    useEffect(() => {
        if (!waitingForEntry) return;
        // Let fast draft and status reads settle together. Slow reads keep their normal loading and retry UI.
        const timer = window.setTimeout(() => setEntryExpired(true), 140);
        return () => window.clearTimeout(timer);
    }, [waitingForEntry]);
    const templateAppliedRef = useRef<((starterId?: string) => void) | null>(null);
    const templateCancelRef = useRef<(() => void) | null>(null);
    const clearInputError = useCallback((choice?: { starterId?: string }) => {
        setInputError("");
        templateAppliedRef.current?.(choice?.starterId);
    }, []);
    const cancelTemplateSelection = useCallback(() => {
        templateCancelRef.current?.();
    }, []);
    const templates = useAssistantDraftTemplates({
        draft, setDraft, identity: draftIdentity, ready: inputReady, starters: props.pageStarters,
        initialPrompt: isPage ? props.initialPrompt : undefined, initialSkillId: isPage ? props.initialSkillId : undefined,
        availableSkills, onApply: clearInputError, onCancel: cancelTemplateSelection,
    });
    const { skills: selectedSkills, requestedSkillId, automaticSkillId, template, restore: restoreTemplates } = templates;
    const activeStarterId = template?.starterId ?? null;
    const { uploads, addFiles, removeUpload, cancelAllUploads, removeQuote, enqueueQuotesWithUploads, retryUpload, pendingRef } = useCanvasAssistantUploads({
        inputReady, readOnly, inputGenerationRef: inputGeneration, attachmentCountRef: attachmentCount,
        quotesRef, setAttachments, setQuotes, setInputError,
    });
    attachmentCount.current = attachments.length + uploads.length;
    const quickSendRef = useRef<(() => void) | null>(null);
    const { data: defaultShowcaseCases } = useShowcaseCatalog();
    const showcaseCatalogCases = props.pageShowcaseCases ?? defaultShowcaseCases;
    const showcase = useLaunchpadShowcase({
        cases: showcaseCatalogCases,
        draft,
        setDraft,
        activeStarterId,
        onApplyTemplate: (item, overridePrompt) => templates.chooseTemplate({ prompt: overridePrompt ?? item.promptTemplate, starterId: `showcase:${item.id}`, skillId: item.skillId }),
        onClearTemplate: templates.clearTemplate,
        onAttachFiles: (files) => pendingRef.current?.(files),
        readyForQuickSend: inputReady && !requestedSkillId && uploads.length === 0,
        onQuickSend: () => quickSendRef.current?.(),
        onImportTemplateBundle: props.onImportTemplateBundle,
    });
    templateAppliedRef.current = showcase.handleTemplateApplied;
    templateCancelRef.current = showcase.cancelPendingSelection;
    const { resetShowcase } = showcase;
    const restoreDraft = useCallback((saved: AssistantInputDraft | null | undefined) => {
        setDraft(saved?.text || "");
        setAttachments(saved ? restoreAssistantDraftAttachments(saved.attachments || []) : []);
        setExternalReferences(saved?.externalReferences || {});
        restoreTemplates(saved && !isPage ? { ...saved, requestedSkillId: undefined } : saved);
        setResultSelection(saved?.resultSelection ?? null);
        setPendingMandateDraft(saved && "pendingMandateChoice" in saved ? saved.pendingMandateChoice : undefined);
    }, [isPage, restoreTemplates]);

    if (incomingDraft && restoredPreparedDraft !== incomingDraft) {
        // Render the target draft without committing a disabled editor in between.
        setRestoredPreparedDraft(incomingDraft);
        restoreDraft(incomingDraft.draft);
        setDraftRead({ identity: draftIdentity, scope: draftScope, status: incomingDraft.draft === undefined ? "error" : "ready" });
    }

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            inputGeneration.current += 1;
        };
    }, []);

    useLayoutEffect(() => {
        const generation = ++inputGeneration.current;
        setAssetPickerGeneration(null);
        setAttachmentReferenceRequest(null);
        setPickedAssetReferences([]);
        setPendingMandateDraft(undefined);
        setQuotes([]);
        cancelAllUploads();
        setInputError("");
        setSkillInstallOpen(false);
        setSkillCreateOpen(false);
        setReferencePickerOpen(false);
        setBibleOpen(false);
        setCreatingCanvas(false);
        if (!isPage) setAvailableSkills([]);

        if (incomingDraft) return;
        setDraftRead(null);
        restoreDraft(null);
        const finish = (saved: AssistantInputDraft | null | undefined) => {
            if (generation !== inputGeneration.current) return;
            restoreDraft(saved);
            setDraftRead({ identity: draftIdentity, scope: draftScope, status: saved === undefined ? "error" : "ready" });
        };
        void readAssistantInputDraft(draftIdentity).then(finish, () => finish(undefined));
    }, [draftIdentity, draftRetry, draftScope, incomingDraft, isPage, restoreDraft]);

    useEffect(() => {
        if (!inputReady) return;
        const generation = inputGeneration.current;
        const version = ++draftWriteVersion.current;
        const persistedAttachments = attachments.filter((item) => !hiddenQuoteResourceIds.has(item.resourceId));
        void saveAssistantInputDraft(draftIdentity, {
            text: draft,
            attachments: persistedAttachments,
            skills: selectedSkills,
            externalReferences,
            requestedSkillId,
            resultSelection,
            template,
            automaticSkillId,
            ...(pendingMandateDraft !== undefined ? { pendingMandateChoice: pendingMandateDraft } : {}),
        })
            .catch(() => { if (generation === inputGeneration.current && version === draftWriteVersion.current) setInputError("未发送内容暂时无法保存，请保持窗口打开。"); });
    }, [attachments, draft, draftIdentity, draftScope, hiddenQuoteResourceIds, inputReady, externalReferences, pendingMandateDraft, selectedSkills, requestedSkillId, resultSelection, template, automaticSkillId]);

    const loadPrompts = useCallback(async () => {
        try {
            const data = await getAssistantPersonalization();
            if (!mountedRef.current) return;
            setAvailablePrompts(data.prompts);
        } catch {
            // Optional personalization list; keep slash menu usable for skills even if unavailable.
        }
    }, []);

    const loadSkills = useCallback(async (forceRefresh = false) => {
        setSkillsLoading(true);
        setSkillsError("");
        try {
            if (forceRefresh) invalidateAddedSkillsCache();
            const data = await listAddedSkills();
            if (!mountedRef.current) return;
            const added = data.skills.filter(skill => skill.status === 1 && skill.isAdded);
            setAvailableSkills(added);
            onSkillsLoadedRef.current?.(added);
        } catch {
            if (!mountedRef.current) return;
            setSkillsError("没有读到已安装技能，请重试。");
        } finally {
            if (mountedRef.current) setSkillsLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!isPage) return;
        void loadSkills();
    }, [isPage, loadSkills]);

    const requestedSkillMissing = Boolean(requestedSkillId && !availableSkills.some(
        skill => skill.skillId === requestedSkillId && skill.versionId && skill.contentHash,
    ));
    useEffect(() => {
        if (requestedSkillMissing) {
            void loadSkills(true);
        }
    }, [requestedSkillId, requestedSkillMissing, loadSkills]);

    // 新的一条选择又可以被带上：用户移除只对当前这条消息生效。
    useEffect(() => {
        setSelectionAttached(true);
    }, [selectedNodeIds.join(",")]);

    const hasReceivedOutput = hasAssistantStreamingOutput(assistant.streamed, assistant.reasoning);
    const [slowStreamingHint, setSlowStreamingHint] = useState(false);
    useEffect(() => {
        setSlowStreamingHint(false);
        if (!assistant.streaming || hasReceivedOutput) return;
        const timer = setTimeout(() => setSlowStreamingHint(true), 12_000);
        return () => clearTimeout(timer);
    }, [assistant.streaming, hasReceivedOutput]);

    const turnCount = assistant.turns.length;
    const latestTurnId = assistant.turns.at(-1)?.turnId;
    const rawSidePanelEntries = usePluginSlot("canvas.sidePanel");
    const pluginSurfaceVisibility = usePluginStore((state) => state.surfaceVisibility);
    const allowPluginSidebarByDefault = useCreatorModeStore((state) => state.allowPluginSidebarByDefault);
    const sidePanelEntries = useMemo(
        () =>
            filterVisiblePluginSlotEntries(
                rawSidePanelEntries,
                "canvas.sidePanel",
                pluginSurfaceVisibility,
                allowPluginSidebarByDefault,
            ),
        [rawSidePanelEntries, pluginSurfaceVisibility, allowPluginSidebarByDefault],
    );
    const activePluginPanel = sidePanelEntries.find((entry) => entry.payload.id === activeSidePanelId);
    const ActivePluginPanelComp = activePluginPanel?.payload.component;
    const showPageLaunchpad = isPage
        && (!assistant.canvasId || assistant.historyLoaded)
        && !assistant.historyError
        && turnCount === 0
        && !assistant.pendingUserText
        && !assistant.pendingAttachments.length
        && !assistant.streaming;
    const { logRef, threadRef, scrolledBack, followLatest, followAfterSend, onScroll } = useAssistantTranscriptScroll(
        `${draftIdentity}:${assistant.sessionId || ""}`,
        !showPageLaunchpad && (isPage || !ActivePluginPanelComp),
        latestTurnId,
    );

    const bizUnauthenticated = useBizUnauthenticated();
    const notice = assistant.status && !assistant.status.available && assistant.status.reason !== "host_starting" ? assistantStatusNotice(assistant.status.reason) : null;
    const composerDisabled = readOnly || !inputReady || bizUnauthenticated;
    const composerReason = readOnly ? "这个画布是只读的，不能让助手改动。" : draftStatus === "error" ? "未能读取草稿，请重新读取后继续。" : bizUnauthenticated ? undefined : !inputReady ? "正在读取未发送内容…" : undefined;
    const attachedIds = [...new Set([...(selectionAttached ? selectedNodeIds : []), ...resultNodeIds])];
    const assetId = useMemo(() => referencedAssetIdsInPrompt(draft)[0], [draft]);
    const assetKind = useAssetStore(state => assetId ? state.assets.find(asset => asset.id === assetId)?.kind : undefined);
    const nodeId = useMemo(() => referencedNodeIdsInPrompt(draft)[0], [draft]) || attachedIds[0];
    const contextKind = assetKind || attachmentReferences[0]?.kind || (nodeId && mergedReferences.find(ref => ref.nodeId === nodeId)?.kind);
    const choices = useMemo(() => prioritizeSkills(availableSkills, contextKind), [availableSkills, contextKind]);
    const prepareResultCheck = useCallback((nodeIds: string[]) => {
        if (!inputReady || readOnly || assistant.streaming || assistant.sessionBusy || assistant.compacting || !assistant.sessionId) return;
        setDraft(current => appendAssistantDraft(current, ASSISTANT_CHECK_RESULTS_PROMPT));
        setResultSelection(current => ({ sessionId: assistant.sessionId!, nodeIds: [...new Set([...(current?.sessionId === assistant.sessionId ? current.nodeIds : []), ...nodeIds])] }));
    }, [assistant.compacting, assistant.sessionId, assistant.sessionBusy, assistant.streaming, inputReady, readOnly]);

    const insertDroppedNodeTokens = useCallback((nodeIds: string[]) => {
        if (readOnly || !inputReady || !nodeIds.length) return;
        setActiveSidePanelId("assistant");
        const inserted = insertCanvasNodeTokensInDraft(draftRef.current, nodeIds);
        draftRef.current = inserted.nextValue;
        setDraft(inserted.nextValue);
        setComposerCaretRequest((prev) => ({ offset: inserted.cursor, key: (prev?.key || 0) + 1 }));
    }, [inputReady, readOnly]);

    const { pendingComposerRequest, onConsumeComposerRequest } = props;
    const { optimisticHandoffText, fallbackPendingMandate, shouldMorph, suppressCssEntry } = useLaunchpadHandoffMorph({
        isPage, dockable, canvasId: assistant.canvasId,
        handoffFromLaunchpad: props.handoffFromLaunchpad, handoffKey: props.handoffKey, handoffSourceRect: props.handoffSourceRect, sidebarRef,
        pendingRequestText: pendingComposerRequest?.text, pendingRequestAutoSend: pendingComposerRequest?.autoSend, pendingRequestMandate: pendingComposerRequest?.initialMandate,
        activeMandate: assistant.activeMandate, pendingUserText: assistant.pendingUserText, streaming: assistant.streaming, turnCount: assistant.turns.length,
    });

    useEffect(() => {
        if (!pendingComposerRequest || !inputReady || readOnly) return;
        if (lastConsumedComposerRequestIdRef.current === pendingComposerRequest.id) return;
        lastConsumedComposerRequestIdRef.current = pendingComposerRequest.id;
        setActiveSidePanelId("assistant");
        if (pendingComposerRequest.insertNodeTokens && pendingComposerRequest.nodeIds?.length) {
            insertDroppedNodeTokens(pendingComposerRequest.nodeIds);
            onConsumeComposerRequest?.(pendingComposerRequest.id);
            return;
        }
        if (pendingComposerRequest.focusOnly) {
            setComposerCaretRequest((prev) => ({ offset: draftRef.current.length, key: (prev?.key || 0) + 1 }));
            onConsumeComposerRequest?.(pendingComposerRequest.id);
            return;
        }
        setSelectionAttached(true);
        const canAutoSend = Boolean(
            pendingComposerRequest.autoSend
            && assistant.canvasId
            && !assistant.streaming
            && !assistant.sessionBusy
            && !assistant.compacting
            && !assistant.awaitingReceipt
            && !assistant.supplementBusy,
        );
        if (canAutoSend) {
            if (pendingComposerRequest.optOutDefaultMandate) {
                setPendingMandateDraft(null);
            }
            followAfterSend();
            void assistant.send(
                pendingComposerRequest.text,
                pendingComposerRequest.nodeIds || [],
                pendingComposerRequest.references || [],
                {
                    ...(pendingComposerRequest.attachments?.length ? { attachments: pendingComposerRequest.attachments } : {}),
                    ...(pendingComposerRequest.skills?.length ? { skills: pendingComposerRequest.skills } : {}),
                    ...(pendingComposerRequest.initialMandate ? { initialMandate: pendingComposerRequest.initialMandate } : {}),
                    ...(pendingComposerRequest.optOutDefaultMandate ? { optOutDefaultMandate: true } : {}),
                },
            );
            onConsumeComposerRequest?.(pendingComposerRequest.id);
            return;
        }
        if (pendingComposerRequest.files?.length) addFiles(pendingComposerRequest.files);
        if (pendingComposerRequest.quotes?.length || pendingComposerRequest.quoteUploads?.length) {
            enqueueQuotesWithUploads(pendingComposerRequest.quotes, pendingComposerRequest.quoteUploads);
            setComposerCaretRequest((prev) => ({ offset: draftRef.current.length, key: (prev?.key || 0) + 1 }));
        }
        if (pendingComposerRequest.text.trim()) {
            setDraft((current) => current.trim() ? appendAssistantDraft(current, pendingComposerRequest.text) : pendingComposerRequest.text);
        }
        if (pendingComposerRequest.nodeIds?.length && assistant.sessionId) {
            setResultSelection((current) => ({
                sessionId: assistant.sessionId!,
                nodeIds: [...new Set([...(current?.sessionId === assistant.sessionId ? current.nodeIds : []), ...pendingComposerRequest.nodeIds!])],
            }));
        }
        onConsumeComposerRequest?.(pendingComposerRequest.id);
    }, [addFiles, assistant, enqueueQuotesWithUploads, followAfterSend, inputReady, insertDroppedNodeTokens, onConsumeComposerRequest, pendingComposerRequest, readOnly]);

    const requestLowResSample = useCallback((action: ProposalLowResSampleAction) => {
        if (readOnly || assistant.streaming || assistant.sessionBusy || assistant.compacting || assistant.awaitingReceipt) return;
        followAfterSend();
        const targetNodeIds = !props.nodes || props.nodes.some((node) => node.id === action.nodeId) ? [action.nodeId] : [];
        void assistant.send(action.prompt, targetNodeIds, [], {});
    }, [assistant, followAfterSend, props.nodes, readOnly]);

    const requestReproposeProposal = useCallback((action: ProposalReproposeAction) => {
        if (readOnly || assistant.streaming || assistant.sessionBusy || assistant.compacting || assistant.awaitingReceipt) return;
        followAfterSend();
        const targetNodeIds = !props.nodes
            ? action.nodeIds
            : action.nodeIds.filter((id) => props.nodes!.some((node) => node.id === id));
        void assistant.send(action.prompt, targetNodeIds, [], {});
    }, [assistant, followAfterSend, props.nodes, readOnly]);

    const handlePickVersionCandidate = useCallback((candidate: AssistantCompareCandidate, action: "upscale" | "proceed") => {
        if (readOnly || assistant.streaming || assistant.sessionBusy || assistant.compacting || assistant.awaitingReceipt) return;
        if (candidate.node.metadata?.batchRootId) {
            props.onSetBatchPrimary?.(candidate.node);
        } else if (candidate.node.metadata?.versionOfNodeId || candidate.node.metadata?.versionPrimary !== undefined) {
            props.onSetPrimaryVersion?.(candidate.node.id);
        }
        followAfterSend();
        void assistant.send(buildCandidatePickPrompt(candidate, action), [candidate.node.id], [], {});
    }, [assistant, followAfterSend, props.onSetBatchPrimary, props.onSetPrimaryVersion, readOnly]);

    const send = useCallback(async () => {
        const text = formatQuotesForAssistantPrompt(quotes, draft);
        const activeShowcaseCase = showcase.activeCase;
        const activeShowcaseHint = showcase.appliedHint;
        if (
            creatingCanvasGenRef.current === inputGeneration.current ||
            (!text.trim() && !attachments.length && !quotes.length && !activeShowcaseCase) ||
            readOnly ||
            !inputReady ||
            uploads.length ||
            attachments.some(item => attachmentRangeError(item)) ||
            assistant.awaitingReceipt ||
            assistant.sessionBusy ||
            assistant.compacting ||
            assistant.supplementBusy ||
            Boolean(requestedSkillId) ||
            (assistant.streaming && !assistant.canSupplement)
        ) return;
        const currentAttachments = [...attachments];
        const currentSkills = [...selectedSkills];
        const currentPendingMandate = resolveEffectivePendingMandate({ pendingMandateDraft, fallbackPendingMandate: null, defaultAutoBudgetCny, canAutoArmDefaultMandate, permissionMode: assistant.permissionMode });
        const quoteNodeIds = quotes.flatMap((item) => [...(item.nodeId ? [item.nodeId] : []), ...(item.nodeIds || [])]);
        const currentAttachedIds = collectAssistantSelectedNodeIds([...new Set([...attachedIds, ...quoteNodeIds])], text, assistant.canvasId, props.nodes, assistant.streaming);
        // @ 引用到的素材库素材由界面按用户原文推导后交给后端校验归属：
        // 模型不能自己声明要读哪些素材。
        const assetReferences = [...new Set([...referencedAssetIdsInPrompt(text), ...currentAttachments.flatMap(item => item.assetId ? [item.assetId] : [])])]
            .map((id) => ({ kind: "asset" as const, id }));
        const resourceReferences = [...new Set(currentAttachments.flatMap(item => ((!item.assetId && !item.nodeId) || item.kind === "file") && item.resourceId ? [item.resourceId] : []))]
            .map((id) => ({ kind: "resource" as const, id }));
        const externalResolved = resolveAssistantExternalChatReferences(text, externalReferences);
        if (!externalResolved.ok) {
            setInputError(externalResolved.error);
            return;
        }
        const starterTitle = props.pageStarters?.find((item) => item.id === activeStarterId)?.title
            ?? showcaseCatalogCases.find((item) => `showcase:${item.id}` === activeStarterId)?.title;

        const sendGeneration = inputGeneration.current;
        const shouldHandoffToCanvas = Boolean(!assistant.canvasId && !readOnly && props.onHandoffToCanvas);
        const handoffSourceRect = shouldHandoffToCanvas ? measureLaunchpadComposerRect() : null;
        let targetCanvasId = assistant.canvasId;
        let seededNodeIds: string[] = [];
        if (!targetCanvasId && props.onEnsureCanvas) {
            creatingCanvasGenRef.current = sendGeneration;
            setCreatingCanvas(true);
            setInputError("");
            try {
                const titleText = formatAssistantMentionText(
                    attachmentReferences.reduce((title, reference) => (
                        title.replaceAll(canvasResourceMentionToken(reference), `@${reference.label}`)
                    ), text),
                    { nodes: props.nodes, references: mergedReferences, assets: useAssetStore.getState().assets },
                );
                const mentionLabels = [
                    ...attachmentReferences.map((reference) => reference.label),
                    ...mergedReferences.map((reference) => reference.label),
                ].filter(Boolean);
                const ensured = normalizeEnsuredCanvasResult(await props.onEnsureCanvas({
                    text: titleText,
                    skills: currentSkills,
                    starterTitle,
                    mentionLabels,
                    handoffToCanvas: shouldHandoffToCanvas,
                    showcaseCase: activeShowcaseCase ?? undefined,
                    showcaseHint: activeShowcaseHint,
                }));
                targetCanvasId = ensured.id;
                seededNodeIds = ensured.seededNodeIds;
            } catch (error) {
                if (mountedRef.current && sendGeneration === inputGeneration.current) {
                    setInputError(error instanceof Error ? error.message : "没能创建创作画布，请重试。");
                }
                return;
            } finally {
                if (creatingCanvasGenRef.current === sendGeneration) creatingCanvasGenRef.current = 0;
                if (mountedRef.current && sendGeneration === inputGeneration.current) setCreatingCanvas(false);
            }
            if (!mountedRef.current || sendGeneration !== inputGeneration.current || !targetCanvasId) return;
        }
        followAfterSend();
        currentSkills.forEach(skill => rememberSkill(skill.skillId));
        setInputError("");
        const resolvedReferences = [...assetReferences, ...resourceReferences, ...externalResolved.references];
        const submission = resolveShowcaseSubmission(activeShowcaseCase, activeShowcaseHint, text, currentAttachedIds, seededNodeIds);
        const shouldPersistOptOut = Boolean(targetCanvasId && !assistant.canvasId && pendingMandateDraft === null && assistant.permissionMode !== "read-only");
        if (shouldPersistOptOut && targetCanvasId) {
            try {
                await optOutAssistantMandate(targetCanvasId);
            } catch (error) {
                if (mountedRef.current && sendGeneration === inputGeneration.current) {
                    setInputError(error instanceof Error ? error.message : "没能保存「生成前确认」设置，请重试。");
                }
                return;
            }
            if (!mountedRef.current || sendGeneration !== inputGeneration.current) return;
        }
        if (shouldHandoffToCanvas && targetCanvasId && props.onHandoffToCanvas) {
            if (!assistant.canvasId && draftIdentity) {
                void saveAssistantInputDraft(draftIdentity, {
                    text: "",
                    attachments: [],
                    skills: [],
                    externalReferences: {},
                    resultSelection: null,
                    ...(pendingMandateDraft === null ? { pendingMandateChoice: null } : {}),
                }).catch(() => undefined);
            }
            const finalSourceRect = measureLaunchpadComposerRect() ?? handoffSourceRect;
            setQuotes([]);
            cancelAllUploads();
            props.onHandoffToCanvas(targetCanvasId, {
                text: submission.text,
                nodeIds: submission.nodeIds,
                references: resolvedReferences,
                attachments: currentAttachments,
                skills: currentSkills,
                ...(currentPendingMandate ? { initialMandate: currentPendingMandate } : {}),
                ...(pendingMandateDraft === null && assistant.permissionMode !== "read-only" ? { optOutDefaultMandate: true } : {}),
                autoSend: true,
            }, seededNodeIds, finalSourceRect);
            return;
        }
        setDraft("");
        setQuotes([]);
        cancelAllUploads();
        setResultSelection(null);
        setAttachments([]);
        setExternalReferences({});
        restoreTemplates();
        resetShowcase();
        setPendingMandateDraft(undefined);
        if (!assistant.canvasId && draftIdentity) {
            void saveAssistantInputDraft(draftIdentity, { text: "", attachments: [], skills: [], externalReferences: {}, resultSelection: null }).catch(() => undefined);
        }
        void assistant.send(
            submission.text,
            submission.nodeIds,
            resolvedReferences,
            {
                attachments: currentAttachments,
                skills: currentSkills,
                ...(currentPendingMandate ? { initialMandate: currentPendingMandate } : {}),
                ...(shouldPersistOptOut ? { optOutDefaultMandate: true } : {}),
                ...(targetCanvasId && targetCanvasId !== assistant.canvasId ? { canvasId: targetCanvasId } : {}),
            },
        );
    }, [activeStarterId, assistant, attachedIds, attachmentReferences, attachments, canAutoArmDefaultMandate, defaultAutoBudgetCny, draft, draftIdentity, inputReady, externalReferences, followAfterSend, mergedReferences, pendingMandateDraft, props.nodes, props.onEnsureCanvas, props.onHandoffToCanvas, quotes, showcaseCatalogCases, props.pageStarters, readOnly, requestedSkillId, resetShowcase, restoreTemplates, selectedSkills, showcase.activeCase, showcase.appliedHint, uploads.length]);
    quickSendRef.current = () => { void send(); };

    const startResize = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = sidebarRef.current?.getBoundingClientRect().width ?? assistant.width;
        const move = (moveEvent: PointerEvent) => assistant.setWidth(startWidth + (startX - moveEvent.clientX));
        const done = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", done);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", done);
    }, [assistant]);

    const sessionsDisabled = assistant.streaming || assistant.sessionBusy || assistant.compacting || creatingCanvas;

    const noticeElement = notice ? <CanvasAssistantStatusNotice notice={notice} variant="sidebar" statusBusy={assistant.statusBusy} onOpenModelSettings={onOpenModelSettings} onRestartHost={() => void assistant.restartHost()} /> : null;
    const studioNoticeElement = notice ? <CanvasAssistantStatusNotice notice={notice} variant="studio" statusBusy={assistant.statusBusy} onOpenModelSettings={onOpenModelSettings} onRestartHost={() => void assistant.restartHost()} /> : null;
    const errorElement = assistant.error ? <CanvasAssistantErrorCard error={assistant.error} canRetry={assistant.canRetry} historyError={assistant.historyError} historyLoading={assistant.historyLoading} onRetry={() => { followAfterSend(); assistant.retryLast(); }} onReloadHistory={() => void assistant.reloadHistory()} onDismiss={assistant.dismissError} /> : null;

    const confirmAssetReferences = (payloads: InsertAssetPayload[]) => {
        if (!mountedRef.current || inputGeneration.current !== assetPickerGeneration || !inputReady) return;
        const selected = payloads.map(resolveAssistantAssetSelection);
        const snapshots = Object.fromEntries(selected.flatMap((item) => item.external ? [[item.external.key, item.external.snapshot]] : []));
        setExternalReferences((current) => ({ ...current, ...snapshots }));
        const localRefs = selected.flatMap((item) => item.external ? [] : [item.reference]);
        if (localRefs.length) {
            setPickedAssetReferences((current) => {
                const next = new Map(current.map((item) => [item.assetId || item.id, item]));
                for (const ref of localRefs) next.set(ref.assetId || ref.id, ref);
                return [...next.values()];
            });
        }
        setDraft((current) => {
            const additions = [...new Set(selected.map(({ token }) => token))].filter(token => !current.includes(token));
            return additions.length ? appendAssistantDraft(current, additions.join(" ")) : current;
        });
        setInputError("");
    };
    const installSkill = readOnly ? undefined : () => {
        setSkillInstallGeneration(inputGeneration.current);
        setSkillInstallOpen(true);
    };
    const visibleSkillChips = showcase.activeCase
        ? selectedSkills.filter((skill) => skill.skillId !== showcase.activeCase?.skillId)
        : selectedSkills;
    const skillChips = inputReady && visibleSkillChips.length > 0 ? (
        <CanvasAssistantSkillChips
            skills={visibleSkillChips}
            isPage={isPage}
            isLaunchpad={showPageLaunchpad}
            onRemove={templates.removeSkill}
        />
    ) : null;

    const composerElement = (
        <CanvasAssistantComposer
            variant="studio"
            studioLaunchpad={showPageLaunchpad}
            studioSidebar={!isPage}
            studioNotice={isPage ? studioNoticeElement : undefined}
            value={inputReady ? draft : ""}
            onChange={setDraft}
            onSend={() => void send()}
            onStop={() => void assistant.stop()}
            streaming={assistant.streaming}
            permissionMode={assistant.permissionMode}
            permissionLocked={assistant.permissionLocked}
            onPermissionChange={assistant.setPermissionMode}
            thinkingLevel={assistant.thinkingLevel}
            onThinkingLevelChange={(level) => void assistant.setThinkingLevel(level)}
            hostModel={assistant.status?.model}
            activeMandate={assistant.activeMandate}
            pendingMandateDraft={resolveEffectivePendingMandate({ pendingMandateDraft, fallbackPendingMandate, defaultAutoBudgetCny, canAutoArmDefaultMandate, permissionMode: assistant.permissionMode })}
            mandateBusy={assistant.mandateBusy}
            onCreateMandate={!readOnly && Boolean(assistant.canvasId) ? (input) => void assistant.createMandate(input) : undefined}
            onSetPendingMandate={!readOnly && !assistant.activeMandate ? setPendingMandateDraft : undefined}
            onRevokeMandate={!readOnly && Boolean(assistant.canvasId) ? () => {
                setPendingMandateDraft(null);
                void assistant.revokeActiveMandate();
            } : undefined}
            onOptOutMandate={!readOnly && Boolean(assistant.canvasId) ? () => {
                setPendingMandateDraft(null);
                void assistant.optOutDefaultMandate();
            } : undefined}
            contextUsage={assistant.contextUsage}
            canCompact={Boolean(assistant.sessionId?.startsWith("durable:")) && assistant.turns.length > 0}
            compacting={assistant.compacting}
            compactNotice={assistant.compactNotice}
            onCompact={() => void assistant.compactContext()}
            disabled={composerDisabled}
            disabledReason={composerReason}
            references={inputReady ? composerReferences : references}
            selectedAssetReferences={inputReady ? pickedAssetReferences : undefined}
            attachmentReferenceRequest={attachmentReferenceRequest}
            persistedExternalReferences={externalReferences}
            onSelectExternalReference={(reference) => {
                const resolved = snapshotFromExternalMentionReference(reference);
                if (!resolved) return;
                setExternalReferences((current) => ({ ...current, [resolved.key]: resolved.snapshot }));
                setInputError("");
            }}
            selectedCount={attachedIds.length}
            selectionAttached={attachedIds.length > 0}
            onDetachSelection={() => { setSelectionAttached(false); setResultSelection(null); }}
            modelBusy={assistant.modelBusy}
            canSupplement={assistant.canSupplement}
            supplementBusy={assistant.supplementBusy}
            hasAttachments={inputReady && (attachments.length > 0 || quotes.length > 0 || Boolean(showcase.activeCase))}
            sendBlocked={Boolean(requestedSkillId)}
            inputBusy={creatingCanvas || !inputReady || assistant.awaitingReceipt || uploads.length > 0 || attachments.some(item => Boolean(attachmentRangeError(item)))}
            onFiles={addFiles}
            onOpenAssetLibrary={inputReady ? () => {
                setReferencePickerOpen(false);
                setAssetPickerGeneration(inputGeneration.current);
            } : undefined}
            onOpenReferences={assistant.canvasId ? () => setReferencePickerOpen(value => !value) : undefined}
            onOpenSkills={() => { setReferencePickerOpen(false); void loadSkills(); }}
            onOpenTemplates={() => setReferencePickerOpen(false)}
            renderTemplates={showcaseCatalogCases.length ? (close) => <LaunchpadShowcaseTemplateMenu showcase={showcase} cases={showcaseCatalogCases} onClose={close} /> : undefined}
            onCreateSkill={isPage && !readOnly ? () => setSkillCreateOpen(true) : undefined}
            availableSkills={choices.skills}
            suggestedSkillId={choices.suggestedId}
            availablePrompts={availablePrompts}
            selectedSkills={inputReady ? selectedSkills : []}
            skillsLoading={skillsLoading}
            skillsError={skillsError}
            onRequestSkills={loadSkills}
            onRequestPrompts={loadPrompts}
            onInstallSkill={installSkill}
            onSelectSlashSkill={templates.toggleSkill}
            onDropNodes={insertDroppedNodeTokens}
            nodeDropActive={props.nodeDropActive}
            stageCaptureActive={props.stageCaptureActive}
            onToggleStageCapture={!isPage && !readOnly ? props.onToggleStageCapture : undefined}
            externalCaretRequest={composerCaretRequest}
            skillChips={skillChips}
            inputContent={<>
                <CanvasAssistantQuoteChips
                    quotes={quotes}
                    pendingUploads={inputReady ? uploads : []}
                    onRetryUpload={retryUpload}
                    onRemove={removeQuote}
                />
                {inputReady && showcase.activeCase ? (
                    <LaunchpadShowcaseRefCard activeCase={showcase.activeCase} appliedHint={showcase.appliedHint} disabled={composerDisabled || creatingCanvas} onReopenPreview={() => showcase.openPreview(showcase.activeCase!, null)} onClear={showcase.clearCase} />
                ) : null}
                <CanvasAssistantAttachments
                    attachments={inputReady ? attachments : []}
                    pendingUploads={inputReady ? uploads : []}
                    hiddenResourceIds={hiddenQuoteResourceIds}
                    onChange={(index, value) => setAttachments(items => items.map((item, i) => i === index ? value : item))}
                    onReference={composerDisabled ? undefined : (attachment) => {
                        const reference = attachmentReferences.find(item => item.mentionToken === assistantAttachmentMentionToken(attachment));
                        if (reference) setAttachmentReferenceRequest({ reference });
                    }}
                    onRemove={index => {
                        const token = assistantAttachmentMentionToken(attachments[index]);
                        const remaining = attachments.filter((_, i) => i !== index);
                        if (!remaining.some(item => assistantAttachmentMentionToken(item) === token)) {
                            setDraft(current => current.replaceAll(token, ""));
                        }
                        setAttachments(remaining);
                    }}
                    onRetryUpload={retryUpload}
                    onRemoveUpload={removeUpload}
                />
                {inputError ? <p className="canvas-assistant-meta" role="status">{inputError}</p> : null}
                {(isPage || showcase.activeCase) && inputReady && requestedSkillId ? (
                    <div className="canvas-assistant-notice" role="status">
                        <span>{skillsLoading ? "正在读取所选技能…" : skillsError || "所选技能尚未安装。可安装后重新读取，或跳过这个技能。"}</span>
                        {!skillsLoading ? (
                            <>
                                <Button size="sm" onClick={() => void loadSkills(true)}>重新读取</Button>
                                <Button size="sm" onClick={() => templates.removeSkill(requestedSkillId)}>{selectedSkills.length ? "跳过模板技能" : "仅发送提示词"}</Button>
                            </>
                        ) : null}
                    </div>
                ) : null}
                {draftStatus === "error" ? <Button size="sm" onClick={() => setDraftRetry({ prepared: preparedDraft })}>重新读取草稿</Button> : null}
                {referencePickerOpen && inputReady ? <div className="canvas-assistant-picker" aria-label="画布参考素材">{mediaReferences.length ? mediaReferences.map(reference => <button type="button" key={reference.id} onClick={() => { try { const picked = resolveCanvasReferenceForAssistant(reference); if (picked.kind === "external") { setExternalReferences((current) => ({ ...current, [picked.key]: picked.snapshot })); setDraft((current) => appendAssistantDraft(current, picked.mentionToken)); } else { if (attachmentCount.current >= ASSISTANT_ATTACHMENT_LIMIT) throw new Error(`一次最多添加 ${ASSISTANT_ATTACHMENT_LIMIT} 个文件或素材`); attachmentCount.current++; setAttachments(items => [...items, picked.attachment]); } setInputError(""); setReferencePickerOpen(false); } catch (error) { setInputError(error instanceof Error ? error.message : "无法添加素材"); } }}>{reference.title || reference.label}</button>) : <span className="canvas-assistant-meta">当前画布暂无可用素材</span>}</div> : null}
            </>}
        />
    );

    const logChildren = (
        <CanvasAssistantTranscriptLog
            assistant={assistant}
            isPage={isPage}
            readOnly={readOnly}
            inputReady={inputReady}
            composerDisabled={composerDisabled}
            slowStreamingHint={slowStreamingHint}
            optimisticHandoffText={optimisticHandoffText}
            nodes={props.nodes}
            references={mergedReferences}
            proposalFeedback={props.proposalFeedback}
            runningProposalIds={props.runningProposalIds}
            continuation={props.continuation}
            errorElement={errorElement}
            onLocateNodes={onLocateNodes}
            onOpenInCanvas={props.onOpenInCanvas}
            onRunProposal={onRunProposal}
            onReproposeProposal={requestReproposeProposal}
            onPickEmptyDraft={prompt => templates.chooseTemplate({ prompt })}
            onRequestLowResSample={requestLowResSample}
            onPickVersionCandidate={handlePickVersionCandidate}
            onCheckResults={prepareResultCheck}
            onContinueTurn={() => {
                if (continueInFlightRef.current) return;
                const hasRichDraft = Boolean(draft.trim() || attachments.length || quotes.length || selectedSkills.length || uploads.length || requestedSkillId);
                const canQuickContinue = !readOnly && inputReady && assistant.historyLoaded && !assistant.historyError && !assistant.streaming && !assistant.awaitingReceipt && !assistant.sessionBusy && !assistant.compacting && !assistant.supplementBusy && !hasRichDraft;
                if (!canQuickContinue) { setDraft(current => appendAssistantDraft(current, ASSISTANT_CONTINUE_PROMPT)); return; }
                if (assistant.error) assistant.dismissError();
                continueInFlightRef.current = true;
                followAfterSend();
                void Promise.resolve(assistant.send(ASSISTANT_CONTINUE_PROMPT, attachedIds, [])).finally(() => { continueInFlightRef.current = false; });
            }}
            onQuickAttachFiles={!readOnly && inputReady ? addFiles : undefined}
            onQuickOpenAssets={!readOnly && inputReady ? () => {
                setReferencePickerOpen(false);
                setAssetPickerGeneration(inputGeneration.current);
            } : undefined}
            onQuickReply={!readOnly && inputReady ? (replyText) => {
                followAfterSend();
                void assistant.send(replyText, attachedIds, []);
            } : undefined}
        />
    );

    const content = (
        <div
            ref={props.pagePanelRef}
            className="canvas-assistant-panel"
            data-layout={isPage ? "page" : "sidebar"}
            data-launchpad={isPage && showPageLaunchpad ? "true" : "false"}
            data-canvas-no-zoom
            inert={isPage && props.switchingProject}
        >
            {isPage && showPageLaunchpad ? <CanvasAssistantLaunchpadWave /> : null}
            {!(isPage && !assistant.canvasId) ? (
                <CanvasAssistantHeader
                    isPage={isPage}
                    canvasId={assistant.canvasId}
                    canvasTitle={props.canvasTitle}
                    pageHeaderActions={props.pageHeaderActions}
                    voiceDirector={{ nodeCount: props.nodes?.length ?? 0, readOnly, busy: assistant.streaming, lastTurnId: assistant.turns.at(-1)?.turnId, lastTurnCancelled: assistant.turns.at(-1)?.cancelled, lastTurnError: assistant.turns.at(-1)?.error ?? undefined, hasPendingProposal: Boolean(assistant.turns.at(-1)?.proposals?.some((p) => p.status === "pending")), lastSummary: assistant.turns.at(-1)?.reply || "", onDispatch: (t) => void assistant.send(t, [], [], {}), onSteer: (t) => void assistant.send(t, [], [], {}), onCancel: () => void assistant.stop() }}
                    onRenameProject={props.onRenameProject}
                    sessions={assistant.sessions}
                    sessionId={assistant.sessionId}
                    sessionsDisabled={sessionsDisabled}
                    sessionsMenuOpen={sessionsMenuOpen}
                    onSessionsMenuOpenChange={setSessionsMenuOpen}
                    onOpenBible={() => setBibleOpen(true)}
                    onStartNewSession={() => void assistant.startNewSession()}
                    onActivateSession={(sessionId) => void assistant.activateSession(sessionId)}
                    onDeleteSession={(sessionId) => void assistant.deleteSession(sessionId)}
                    onCloseSidebar={() => assistant.setOpen(false)}
                />
            ) : null}

            {!isPage && sidePanelEntries.length > 0 ? (
                <div className="flex items-center gap-1 border-b border-[var(--border)] px-3 py-1.5 text-xs">
                    <button
                        type="button"
                        className={`rounded-md px-2 py-1 font-medium ${!activePluginPanel ? "bg-[var(--muted)] text-[var(--foreground)]" : "text-[var(--muted-foreground)]"}`}
                        onClick={() => setActiveSidePanelId("assistant")}
                    >
                        创作助手
                    </button>
                    {sidePanelEntries.map((entry) => (
                        <button
                            key={entry.entryId}
                            type="button"
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${activePluginPanel?.entryId === entry.entryId ? "bg-[var(--muted)] text-[var(--foreground)]" : "text-[var(--muted-foreground)]"}`}
                            onClick={() => setActiveSidePanelId(entry.payload.id)}
                        >
                            {entry.payload.icon}
                            <span>{entry.payload.title}</span>
                        </button>
                    ))}
                </div>
            ) : null}

            {!isPage && ActivePluginPanelComp ? (
                <div className="min-h-0 flex-1 overflow-y-auto p-3">
                    <ActivePluginPanelComp canvasId={assistant.canvasId ?? undefined} selectedNodeIds={selectedNodeIds} />
                </div>
            ) : showPageLaunchpad ? (
                <CanvasAssistantPageLaunchpad
                    heroEyebrow={props.heroEyebrow}
                    heroTitle={props.heroTitle}
                    heroSubtitle={props.heroSubtitle}
                    composer={composerElement}
                    error={errorElement}
                    starters={props.pageStarters}
                    styleStarters={DIRECTOR_STYLE_STARTERS}
                    activeStarterId={activeStarterId}
                    startersDisabled={composerDisabled || creatingCanvas}
                    launchingToCanvas={creatingCanvas}
                    onSelectStarter={starter => templates.chooseTemplate({ prompt: starter.prompt, starterId: starter.id, skillId: starter.skillId })}
                    onSelectStyleStarter={starter => templates.chooseTemplate({ prompt: starter.draft })}
                    showcaseSection={props.showShowcaseWall !== false && props.pageShowcaseCases?.length ? (
                        <CreateShowcaseWall cases={props.pageShowcaseCases} activeCaseId={showcase.activeCase?.id} disabled={composerDisabled || creatingCanvas} onSelectCase={showcase.selectCase} />
                    ) : undefined}
                />
            ) : (
                <>
                    {!isPage ? noticeElement : null}

                    <div className="canvas-assistant-transcript">
                        <div ref={logRef} className="canvas-assistant-log" role="region" aria-label="对话消息" tabIndex={0} onScroll={onScroll}>
                            <div ref={threadRef} className={isPage ? "canvas-assistant-thread canvas-assistant-page-thread" : "canvas-assistant-thread"}>
                                {logChildren}
                            </div>
                        </div>
                        {scrolledBack ? <button type="button" className="canvas-assistant-jump-latest" aria-label="回到最新消息"
                            onClick={() => { followLatest(); logRef.current?.focus({ preventScroll: true }); }}>
                            <ArrowDown size={16} aria-hidden="true" />
                        </button> : null}
                    </div>

                    {isPage ? <div className="canvas-assistant-page-composer-dock">{composerElement}</div> : composerElement}
                </>
            )}

            <CanvasAssistantOverlays
                pendingTemplate={Boolean(templates.pendingTemplate)}
                onCancelTemplate={templates.cancelTemplate}
                onConfirmTemplate={templates.confirmTemplate}
                assetPickerOpen={assetPickerGeneration !== null}
                onCloseAssetPicker={() => setAssetPickerGeneration(null)}
                onConfirmAssetReferences={confirmAssetReferences}
                skillCreateOpen={skillCreateOpen}
                onCloseSkillCreate={() => setSkillCreateOpen(false)}
                onSavedCreatedSkill={() => { setSkillCreateOpen(false); void loadSkills(true); }}
                skillInstallOpen={skillInstallOpen}
                onCloseSkillInstall={() => setSkillInstallOpen(false)}
                onInstalledSkill={(skill) => {
                    if (skillInstallGeneration !== inputGeneration.current) return;
                    setSkillInstallOpen(false);
                    if (!skill.versionId || !/^[a-f0-9]{64}$/i.test(skill.contentHash)) {
                        setInputError("技能已安装，但没有读到可用版本，请重新读取技能。");
                        void loadSkills(true);
                        return;
                    }
                    templates.addSkill(skill);
                    void loadSkills(true);
                }}
                canvasId={assistant.canvasId}
                bibleOpen={bibleOpen}
                onCloseBible={() => setBibleOpen(false)}
                nodes={props.nodes}
                showcase={showcase}
            />
        </div>
    );

    if (isPage) {
        return (
            <section className="canvas-assistant-page-shell" aria-label="BeefTV Agent" aria-busy={props.switchingProject || undefined}
                data-agent-entry={waitingForEntry ? "pending" : "ready"}>
                {content}
                {props.switchingProject ? <span className="canvas-assistant-project-switch-status" role="status">正在打开项目…</span> : null}
            </section>
        );
    }

    if (!dockable) {
        return (
            <AppDrawer
                flush
                open={assistant.open && !props.modalAbove}
                destroyOnHidden={!props.modalAbove}
                placement="right"
                title={null}
                closable={false}
                onClose={() => assistant.setOpen(false)}
                size="min(380px, 92vw)"
                aria-label="BeefTV Agent"
            >
                {content}
            </AppDrawer>
        );
    }

    return (
        <aside ref={sidebarRef} className="canvas-assistant-sidebar" data-handoff-enter={shouldMorph || (props.handoffFromLaunchpad && !props.handoffSourceRect) ? "true" : undefined} data-handoff-morph={suppressCssEntry ? "true" : undefined} aria-label="BeefTV Agent" style={{ width: assistant.width, flexBasis: assistant.width }}>
            <button
                type="button"
                className="canvas-assistant-resize"
                aria-label="调整 Agent 宽度"
                onPointerDown={startResize}
                onKeyDown={(event) => {
                    if (event.key === "ArrowLeft") assistant.setWidth(Math.min(ASSISTANT_MAX_WIDTH, assistant.width + 16));
                    if (event.key === "ArrowRight") assistant.setWidth(Math.max(ASSISTANT_MIN_WIDTH, assistant.width - 16));
                }}
            />
            {content}
        </aside>
    );
}
