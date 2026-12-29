import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import type { CanvasStagePortalValue } from "@/components/canvas/canvas-stage-portal";
import type { MediaRegionQuotePayload } from "@/components/canvas/image-viewer/canvas-media-region-selector";
import {
    resolveCanvasActiveQuoteFallback,
    type ActiveCanvasQuoteFallback,
    type AssistantComposerQuote,
} from "@/lib/canvas/canvas-agent-quote";
import type { CanvasNodeData } from "@/types/canvas";
import type { AssistantComposerRequest } from "./canvas-assistant-director-actions";

type UseCanvasStageCollabOptions = {
    projectId: string;
    previewActive: boolean;
    readOnly: boolean;
    internalAssistantEnabled: boolean;
    assistantDockable: boolean;
    openAssistant: () => void;
    composerRequestSeqRef: MutableRefObject<number>;
    setPendingComposerRequest: Dispatch<SetStateAction<AssistantComposerRequest | null>>;
    nodeById: Map<string, CanvasNodeData>;
    activeDirectorNode: CanvasNodeData | null;
    activeScriptNode: CanvasNodeData | null;
    previewNode: CanvasNodeData | null;
    directorNodeId: string | null;
    characterReferenceNodeId: string | null;
    timelineOpen: boolean;
    timelineNodeId: string | null;
    textEditorNodeId: string | null;
    drawingNodeId: string | null;
    subtitleNodeId: string | null;
    assistantSelectedNodeIds: string[];
};

export function useCanvasStageCollab(options: UseCanvasStageCollabOptions) {
    const {
        projectId,
        previewActive,
        readOnly,
        internalAssistantEnabled,
        assistantDockable,
        openAssistant,
        composerRequestSeqRef,
        setPendingComposerRequest,
        nodeById,
        activeDirectorNode,
        activeScriptNode,
        previewNode,
        directorNodeId,
        characterReferenceNodeId,
        timelineOpen,
        timelineNodeId,
        textEditorNodeId,
        drawingNodeId,
        subtitleNodeId,
        assistantSelectedNodeIds,
    } = options;

    const [stagePortalHost, setStagePortalHost] = useState<HTMLDivElement | null>(null);
    const stageSectionRef = useRef<HTMLElement | null>(null);
    const [stageCaptureActive, setStageCaptureActive] = useState(false);

    const toggleStageCapture = useCallback(() => {
        if (readOnly || !internalAssistantEnabled || previewActive) return;
        setStageCaptureActive((prev) => !prev);
    }, [internalAssistantEnabled, previewActive, readOnly]);

    const closeStageCapture = useCallback(() => {
        setStageCaptureActive(false);
    }, []);

    useEffect(() => {
        setStageCaptureActive(false);
    }, [previewActive, projectId, readOnly]);

    const requestAssistantQuote = useCallback((quote: AssistantComposerQuote) => {
        if (readOnly || !internalAssistantEnabled) return;
        openAssistant();
        setPendingComposerRequest({
            id: ++composerRequestSeqRef.current,
            text: "",
            quotes: [quote],
        });
    }, [composerRequestSeqRef, internalAssistantEnabled, openAssistant, readOnly, setPendingComposerRequest]);

    const requestAssistantMediaRegion = useCallback((payload: MediaRegionQuotePayload) => {
        if (readOnly || !internalAssistantEnabled) return;
        openAssistant();
        const trimmedComment = payload.comment?.trim() || "";
        setPendingComposerRequest({
            id: ++composerRequestSeqRef.current,
            text: trimmedComment,
            autoSend: Boolean(payload.autoSend && trimmedComment),
            quotes: [payload.quote],
            quoteUploads: payload.file ? [{ quoteId: payload.quote.id, file: payload.file }] : undefined,
        });
    }, [composerRequestSeqRef, internalAssistantEnabled, openAssistant, readOnly, setPendingComposerRequest]);

    const focusAssistantComposer = useCallback(() => {
        if (readOnly || !internalAssistantEnabled) return;
        openAssistant();
        setPendingComposerRequest({ id: ++composerRequestSeqRef.current, text: "", focusOnly: true });
    }, [composerRequestSeqRef, internalAssistantEnabled, openAssistant, readOnly, setPendingComposerRequest]);

    const stagePortalValue = useMemo<CanvasStagePortalValue>(() => ({
        container: stagePortalHost,
        docked: Boolean(assistantDockable && stagePortalHost),
    }), [assistantDockable, stagePortalHost]);

    const resolveFallbackContext = useCallback((): ActiveCanvasQuoteFallback | null => {
        const activeShot = activeDirectorNode?.metadata?.directorStage?.shots?.find(
            (s) => s.id === activeDirectorNode.metadata?.directorStage?.activeShotId,
        );
        const charNode = characterReferenceNodeId ? nodeById.get(characterReferenceNodeId) : null;
        const tlNode = timelineNodeId ? nodeById.get(timelineNodeId) : null;
        return resolveCanvasActiveQuoteFallback({
            directorNode: directorNodeId && activeDirectorNode
                ? { id: activeDirectorNode.id, title: activeDirectorNode.title, activeShotName: activeShot?.name }
                : null,
            characterNode: charNode
                ? { id: charNode.id, title: charNode.title, characterAssetId: charNode.metadata?.characterAssetId }
                : null,
            timelineOpen,
            timelineNode: tlNode ? { id: tlNode.id, title: tlNode.title } : null,
            previewNode: previewNode ? { id: previewNode.id, title: previewNode.title, type: previewNode.type } : null,
            textNode: textEditorNodeId ? nodeById.get(textEditorNodeId) ?? null : null,
            scriptNode: activeScriptNode ? { id: activeScriptNode.id, title: activeScriptNode.title } : null,
            drawingNode: drawingNodeId ? nodeById.get(drawingNodeId) ?? null : null,
            subtitleNode: subtitleNodeId ? nodeById.get(subtitleNodeId) ?? null : null,
            selectedNodeIds: assistantSelectedNodeIds,
        });
    }, [
        activeDirectorNode,
        activeScriptNode,
        assistantSelectedNodeIds,
        characterReferenceNodeId,
        directorNodeId,
        drawingNodeId,
        nodeById,
        previewNode,
        subtitleNodeId,
        textEditorNodeId,
        timelineNodeId,
        timelineOpen,
    ]);

    return {
        stageSectionRef,
        setStagePortalHost,
        stagePortalValue,
        stageCaptureActive,
        toggleStageCapture,
        closeStageCapture,
        requestAssistantQuote,
        requestAssistantMediaRegion,
        focusAssistantComposer,
        resolveFallbackContext,
    };
}
