import { useEffect, useRef } from "react";

import type { AssistantComposerQuote } from "@/lib/canvas/canvas-agent-quote";
import type { AssistantAttachment, CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import { appendAssistantDraft } from "./canvas-assistant-copy";
import type { CanvasAssistantSidebarProps } from "./canvas-assistant-sidebar-types";

type PreparedAutoSendQuotes = {
    prompt: string;
    attachments: AssistantAttachment[];
    nodeIds: string[];
    resourceReferences: Array<{ kind: "resource"; id: string }>;
};

type UseAssistantComposerRequestOptions = {
    pendingComposerRequest: CanvasAssistantSidebarProps["pendingComposerRequest"];
    onConsumeComposerRequest: CanvasAssistantSidebarProps["onConsumeComposerRequest"];
    assistant: CanvasAssistantSidebarProps["assistant"];
    nodes: CanvasAssistantSidebarProps["nodes"];
    inputReady: boolean;
    readOnly: boolean;
    mountedRef: { current: boolean };
    inputGenerationRef: { current: number };
    draftRef: { current: string };
    lastConsumedComposerRequestIdRef: { current: number | null };
    setActiveSidePanelId: (id: string) => void;
    setSelectionAttached: (attached: boolean) => void;
    setPendingMandateDraft: React.Dispatch<React.SetStateAction<CreateAssistantMandateInput | null | undefined>>;
    setDraft: React.Dispatch<React.SetStateAction<string>>;
    setComposerCaretRequest: React.Dispatch<React.SetStateAction<{ offset: number; key: number } | null>>;
    setResultSelection: React.Dispatch<React.SetStateAction<{ sessionId: string; nodeIds: string[] } | null | undefined>>;
    insertDroppedNodeTokens: (nodeIds: string[]) => void;
    followAfterSend: () => void;
    addFiles: (files: File[], opts?: { quoteId?: string; skipAssetLibrary?: boolean }) => void;
    enqueueQuotesWithUploads: (
        incomingQuotes?: readonly AssistantComposerQuote[],
        quoteUploads?: ReadonlyArray<{ quoteId: string; file: File }>,
    ) => void;
    prepareAutoSendQuotes: (
        text: string,
        incomingQuotes?: readonly AssistantComposerQuote[],
        quoteUploads?: ReadonlyArray<{ quoteId: string; file: File }>,
    ) => Promise<PreparedAutoSendQuotes>;
};

export function useAssistantComposerRequest({
    pendingComposerRequest,
    onConsumeComposerRequest,
    assistant,
    nodes,
    inputReady,
    readOnly,
    mountedRef,
    inputGenerationRef,
    draftRef,
    lastConsumedComposerRequestIdRef,
    setActiveSidePanelId,
    setSelectionAttached,
    setPendingMandateDraft,
    setDraft,
    setComposerCaretRequest,
    setResultSelection,
    insertDroppedNodeTokens,
    followAfterSend,
    addFiles,
    enqueueQuotesWithUploads,
    prepareAutoSendQuotes,
}: UseAssistantComposerRequestOptions) {
    const assistantBusyRef = useRef(false);
    assistantBusyRef.current = Boolean(
        assistant.streaming
        || assistant.sessionBusy
        || assistant.compacting
        || assistant.awaitingReceipt
        || assistant.supplementBusy,
    );
    const liveNodesRef = useRef(nodes);
    liveNodesRef.current = nodes;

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

        const queueIntoComposer = (req: NonNullable<CanvasAssistantSidebarProps["pendingComposerRequest"]>) => {
            if (req.files?.length) addFiles(req.files);
            if (req.quotes?.length || req.quoteUploads?.length) {
                enqueueQuotesWithUploads(req.quotes, req.quoteUploads);
            }
            let nextText = draftRef.current;
            if (req.text.trim()) {
                nextText = nextText.trim() ? appendAssistantDraft(nextText, req.text) : req.text;
                draftRef.current = nextText;
                setDraft(nextText);
            }
            if (req.quotes?.length || req.quoteUploads?.length || req.text.trim()) {
                setComposerCaretRequest((prev) => ({ offset: nextText.length, key: (prev?.key || 0) + 1 }));
            }
            if (req.nodeIds?.length && assistant.sessionId) {
                setResultSelection((current) => ({
                    sessionId: assistant.sessionId!,
                    nodeIds: [...new Set([...(current?.sessionId === assistant.sessionId ? current.nodeIds : []), ...req.nodeIds!])],
                }));
            }
        };

        const targetCanvasId = assistant.canvasId;
        const canAutoSend = Boolean(pendingComposerRequest.autoSend && targetCanvasId && !assistantBusyRef.current);
        if (canAutoSend && targetCanvasId) {
            if (pendingComposerRequest.optOutDefaultMandate) setPendingMandateDraft(null);
            followAfterSend();
            const sendGeneration = inputGenerationRef.current;
            const filterLiveIds = (ids: readonly string[]) => {
                const live = liveNodesRef.current;
                if (!live) return [...new Set(ids)];
                const liveSet = new Set(live.map((n) => n.id));
                return [...new Set(ids.filter((id) => liveSet.has(id)))];
            };
            const opts = {
                canvasId: targetCanvasId,
                ...(pendingComposerRequest.attachments?.length ? { attachments: pendingComposerRequest.attachments } : {}),
                ...(pendingComposerRequest.skills?.length ? { skills: pendingComposerRequest.skills } : {}),
                ...(pendingComposerRequest.initialMandate ? { initialMandate: pendingComposerRequest.initialMandate } : {}),
                ...(pendingComposerRequest.optOutDefaultMandate ? { optOutDefaultMandate: true } : {}),
            };
            if (pendingComposerRequest.quotes?.length || pendingComposerRequest.quoteUploads?.length) {
                const reqSnapshot = pendingComposerRequest;
                void prepareAutoSendQuotes(reqSnapshot.text, reqSnapshot.quotes, reqSnapshot.quoteUploads)
                    .then(({ prompt, attachments: up, nodeIds: qn, resourceReferences }) => {
                        if (!mountedRef.current || sendGeneration !== inputGenerationRef.current) return;
                        if (assistantBusyRef.current) {
                            queueIntoComposer(reqSnapshot);
                            return;
                        }
                        const mergedNodeIds = filterLiveIds([...(reqSnapshot.nodeIds || []), ...qn]);
                        const mergedRefs = [...(reqSnapshot.references || []), ...resourceReferences];
                        const mergedAttachments = [...(reqSnapshot.attachments || []), ...up];
                        return assistant.send(prompt, mergedNodeIds, mergedRefs, {
                            ...opts,
                            ...(mergedAttachments.length ? { attachments: mergedAttachments } : {}),
                        });
                    })
                    .catch(() => {
                        if (!mountedRef.current || sendGeneration !== inputGenerationRef.current) return;
                        queueIntoComposer(reqSnapshot);
                    });
            } else {
                const mergedNodeIds = filterLiveIds(pendingComposerRequest.nodeIds || []);
                void assistant.send(pendingComposerRequest.text, mergedNodeIds, pendingComposerRequest.references || [], opts);
            }
            onConsumeComposerRequest?.(pendingComposerRequest.id);
            return;
        }

        queueIntoComposer(pendingComposerRequest);
        onConsumeComposerRequest?.(pendingComposerRequest.id);
    }, [
        addFiles,
        assistant,
        draftRef,
        enqueueQuotesWithUploads,
        followAfterSend,
        inputGenerationRef,
        inputReady,
        insertDroppedNodeTokens,
        lastConsumedComposerRequestIdRef,
        mountedRef,
        onConsumeComposerRequest,
        pendingComposerRequest,
        prepareAutoSendQuotes,
        readOnly,
        setActiveSidePanelId,
        setComposerCaretRequest,
        setDraft,
        setPendingMandateDraft,
        setResultSelection,
        setSelectionAttached,
    ]);
}
