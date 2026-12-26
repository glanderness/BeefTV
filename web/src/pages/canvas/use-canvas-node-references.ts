import { useCallback, useEffect, useRef } from "react";
import { nanoid } from "nanoid";
import { applyCanvasConnectionPromptSync, reorderCanvasResourceConnections, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import {
    cleanupRemovedConnectionsReferenceMetadata,
    matchingReferenceReplacementFiles,
    referenceReplacementLabel,
    replaceCanvasNodeReference,
} from "@/lib/canvas/canvas-reference-replace";
import { connectAndAppendCanvasResourceMention, connectCanvasResourceMention, registerCanvasPickConnectHandler } from "@/lib/canvas/canvas-text-mention";
import { entityAssetToInsertPayload, getLiveEntityCardsSnapshot } from "@/lib/entity-card";
import { useAssetStore } from "@/stores/use-asset-store";
import { buildCanvasCharacterPayloadNode } from "./canvas-upload-asset-payload";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";
import type { useCanvasDocumentState } from "./use-canvas-document-state";
import type { useCanvasUpload } from "./use-canvas-upload";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import { createCanvasMediaOperation } from "./canvas-media-operation";
import { useFeedback } from "@/components/ui/product/feedback";

type Options = {
    projectId: string;
    document: ReturnType<typeof useCanvasDocumentState>;
    pageUi: CanvasPageUiStoreHook;
    uploads: Pick<ReturnType<typeof useCanvasUpload>, "replaceNodeMedia">;
};

export function useCanvasNodeReferences({ projectId, document, pageUi, uploads }: Options) {
    const { message } = useFeedback();
    const { nodesRef, connectionsRef, setNodes, setConnections } = document;
    const { replaceNodeMedia } = uploads;
    const { setSelectedConnectionId } = pageUi.getState();
    const canvasIdRef = useRef(projectId);
    canvasIdRef.current = projectId;
    const { lifetime, mountedRef } = useCanvasOwnerLifetime(projectId);
    const handleReplaceNodeReference = useCallback(
        (targetNodeId: string, oldReference: { id: string; nodeId?: string; label?: string; title?: string }, sourceNodeId: string) => {
            const result = replaceCanvasNodeReference(nodesRef.current, connectionsRef.current, targetNodeId, oldReference, sourceNodeId);
            if (!result.notice) return;
            nodesRef.current = result.nodes;
            connectionsRef.current = result.connections;
            setNodes(result.nodes);
            setConnections(result.connections);
            message.success(result.notice);
        },
        [connectionsRef, message, nodesRef, setConnections, setNodes],
    );

    const handleReplaceNodeReferenceFiles = useCallback(
        (_targetNodeId: string, oldReference: CanvasResourceReference, files: File[]) => {
            const file = matchingReferenceReplacementFiles(oldReference.kind, files)[0];
            if (!file || !oldReference.nodeId) return;
            const label = referenceReplacementLabel(oldReference.kind);
            const operation = createCanvasMediaOperation(lifetime, projectId, () => canvasIdRef.current, () => mountedRef.current);
            void replaceNodeMedia(oldReference.nodeId, file).then((success: boolean) => {
                if (operation.isCurrent() && success) {
                    message.success(`${label}已替换`);
                }
            }).catch(error => { if (operation.isCurrent()) void message.error(error instanceof Error ? error.message : `${label}替换失败`); });
        },
        [message, replaceNodeMedia, lifetime, projectId, mountedRef],
    );

    const handleRemoveNodeReference = useCallback(
        (targetNodeId: string, reference: CanvasResourceReference) => {
            const referenceNodeId = reference.nodeId;
            if (!referenceNodeId) return;
            // 生成节点可能通过配置节点接收参考，只移除参考来源边，保留目标到配置节点的主链。
            const previousNodes = nodesRef.current;
            const previousConnections = connectionsRef.current;
            const configNodeId = previousConnections.find((connection) => {
                if (connection.fromNodeId !== targetNodeId) return false;
                return previousNodes.find((node) => node.id === connection.toNodeId)?.type === CanvasNodeType.Config;
            })?.toNodeId;
            const removedConnectionIds = new Set(previousConnections.filter((connection) => connection.fromNodeId === referenceNodeId && (connection.toNodeId === targetNodeId || connection.toNodeId === configNodeId)).map((connection) => connection.id));
            if (!removedConnectionIds.size) return;
            const nextConnections = previousConnections.filter((connection) => !removedConnectionIds.has(connection.id));
            const promptSyncedNodes = applyCanvasConnectionPromptSync(previousNodes, previousConnections, previousNodes, nextConnections);
            const nextNodes = cleanupRemovedConnectionsReferenceMetadata(promptSyncedNodes, previousConnections, nextConnections, undefined, previousNodes);
            if (nextNodes !== previousNodes) {
                nodesRef.current = nextNodes;
                setNodes(nextNodes);
            }
            connectionsRef.current = nextConnections;
            setConnections(nextConnections);
            setSelectedConnectionId((current) => (current && removedConnectionIds.has(current) ? null : current));
        },
        [connectionsRef, nodesRef, setConnections, setNodes, setSelectedConnectionId],
    );

    const handleReorderNodeReferences = useCallback(
        (targetNodeId: string, orderedNodeIds: string[]) => {
            const previousNodes = nodesRef.current;
            const previousConnections = connectionsRef.current;
            const nextConnections = reorderCanvasResourceConnections(targetNodeId, orderedNodeIds, previousNodes, previousConnections);
            if (nextConnections === previousConnections) return;
            const nextNodes = applyCanvasConnectionPromptSync(previousNodes, previousConnections, previousNodes, nextConnections);
            if (nextNodes !== previousNodes) {
                nodesRef.current = nextNodes;
                setNodes(nextNodes);
            }
            connectionsRef.current = nextConnections;
            setConnections(nextConnections);
        },
        [connectionsRef, nodesRef, setConnections, setNodes],
    );

    const addTextReference = useCallback((nodeId: string, reference: CanvasResourceReference) => {
        if (reference.active || reference.kind === "skill") return reference;
        if (reference.assetId && reference.kind === "character") {
            const targetNode = nodesRef.current.find((node) => node.id === nodeId);
            if (!targetNode) return reference;
            const existingEntityNode = nodesRef.current.find(
                (node) => node.metadata?.workflowKind === "character" && node.metadata?.characterAssetId === reference.assetId,
            );
            let sourceNodeId = existingEntityNode?.id;
            let baseNodes = nodesRef.current;
            if (!sourceNodeId) {
                const liveEntities = getLiveEntityCardsSnapshot();
                const entity = liveEntities.find((item) => item.id === reference.assetId)
                    ?? useAssetStore.getState().assets.find((item) => item.kind === "entity" && item.id === reference.assetId);
                if (!entity || entity.kind !== "entity") return reference;
                const payload = entityAssetToInsertPayload(entity);
                const existingEntityCount = baseNodes.filter((item) => item.metadata?.workflowKind === "character").length;
                const entityNode = buildCanvasCharacterPayloadNode(payload, {
                    x: targetNode.position.x - 368 + 160,
                    y: targetNode.position.y + existingEntityCount * 288 + 130,
                });
                sourceNodeId = entityNode.id;
                baseNodes = [...baseNodes, entityNode];
            }
            if (sourceNodeId === nodeId) return undefined;
            try {
                const linked = connectCanvasResourceMention(baseNodes, connectionsRef.current, nodeId, sourceNodeId, nanoid());
                nodesRef.current = linked.nodes;
                connectionsRef.current = linked.connections;
                setNodes(linked.nodes);
                setConnections(linked.connections);
                return linked.reference;
            } catch (cause) {
                message.warning(cause instanceof Error ? cause.message : "主体卡引用失败");
                return undefined;
            }
        }
        if (reference.assetId) return reference;
        if (!reference.nodeId || reference.nodeId === nodeId) return undefined;
        try {
            const linked = connectCanvasResourceMention(nodesRef.current, connectionsRef.current, nodeId, reference.nodeId, nanoid());
            nodesRef.current = linked.nodes;
            connectionsRef.current = linked.connections;
            setNodes(linked.nodes);
            setConnections(linked.connections);
            return linked.reference;
        } catch (cause) {
            message.warning(cause instanceof Error ? cause.message : "节点引用失败");
            return undefined;
        }
    }, [connectionsRef, message, nodesRef, setConnections, setNodes]);

    const handlePickConnectNodeReference = useCallback((targetNodeId: string, sourceNodeId: string) => {
        if (!targetNodeId || !sourceNodeId || targetNodeId === sourceNodeId) return undefined;
        try {
            const linked = connectAndAppendCanvasResourceMention(nodesRef.current, connectionsRef.current, targetNodeId, sourceNodeId, nanoid());
            nodesRef.current = linked.nodes;
            connectionsRef.current = linked.connections;
            setNodes(linked.nodes);
            setConnections(linked.connections);
            return linked.reference;
        } catch (cause) {
            message.warning(cause instanceof Error ? cause.message : "点选连线引用失败");
            return undefined;
        }
    }, [connectionsRef, message, nodesRef, setConnections, setNodes]);

    registerCanvasPickConnectHandler(projectId, handlePickConnectNodeReference);
    useEffect(() => registerCanvasPickConnectHandler(projectId, handlePickConnectNodeReference), [handlePickConnectNodeReference, projectId]);

    return { handleReplaceNodeReference, handleReplaceNodeReferenceFiles, handleRemoveNodeReference, handleReorderNodeReferences, addTextReference, handlePickConnectNodeReference };
}
