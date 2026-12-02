import { canvasNodeVideoPreviewStorageKey, canvasNodeVideoPreviewUrl } from "@/lib/canvas/canvas-media-preview";
import { ownedResourceStorageKey } from "@/services/api/resources";
import type { AssistantTurn } from "@/services/api/agent-assistant";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { assistantChangedNodeIds, assistantProposalProgress } from "./canvas-assistant-copy";

export type AssistantCompareCandidate = {
    node: CanvasNodeData;
    title: string;
    kind: "image" | "video";
    versionLabel: string;
    qualityLabel: string;
    durationLabel: string;
    modelLabel: string;
    isLowResSample: boolean;
    isPrimary: boolean;
    previewUrl?: string;
    storageKey?: string;
};

export type AssistantTurnComparisonGroup = {
    mode: "sample" | "multi-version";
    candidates: AssistantCompareCandidate[];
};

const LOW_RES_QUALITIES = new Set(["360p", "480p", "540p"]);

function isReadyMediaNode(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video) return false;
    const meta = node.metadata || {};
    if (meta.status === "loading" || meta.status === "error") return false;
    if (meta.taskStatus === "queued" || meta.taskStatus === "running" || meta.taskStatus === "failed" || meta.taskStatus === "cancelled") {
        return false;
    }
    return Boolean(meta.content || meta.storageKey || (node.type === CanvasNodeType.Video && canvasNodeVideoPreviewUrl(node)));
}

function isLowResVideoCandidate(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Video) return false;
    const quality = (node.metadata?.vquality || "").trim().toLowerCase();
    if (LOW_RES_QUALITIES.has(quality)) return true;
    return node.metadata?.draft === "true";
}

function formatDurationLabel(node: CanvasNodeData) {
    const durationMs = typeof node.metadata?.durationMs === "number" ? node.metadata.durationMs : 0;
    if (durationMs > 0) return `${Math.max(1, Math.round(durationMs / 1000))}s`;
    const seconds = Number.parseFloat(String(node.metadata?.seconds || ""));
    if (Number.isFinite(seconds) && seconds > 0) return `${Math.round(seconds)}s`;
    return "";
}

function formatQualityLabel(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Video) {
        return (node.metadata?.vquality || "").trim();
    }
    return (node.metadata?.size || "").trim();
}

function buildCandidate(node: CanvasNodeData, index: number, batchRoot?: CanvasNodeData): AssistantCompareCandidate {
    const isVideo = node.type === CanvasNodeType.Video;
    const previewUrl = isVideo ? canvasNodeVideoPreviewUrl(node) : node.metadata?.content;
    const storageKey = isVideo
        ? canvasNodeVideoPreviewStorageKey(node)
        : ownedResourceStorageKey(node.metadata?.storageKey, previewUrl);
    const isPrimary = Boolean(
        node.metadata?.versionPrimary
        || (batchRoot?.metadata?.primaryImageId && batchRoot.metadata.primaryImageId === node.id),
    );
    const fallbackLetter = String.fromCharCode(65 + (index % 26));
    const versionLabel = node.metadata?.versionLabel?.trim() || (isLowResVideoCandidate(node) ? "试样" : `版本 ${fallbackLetter}`);
    return {
        node,
        title: node.title?.trim() || (isVideo ? "视频片段" : "图片方案"),
        kind: isVideo ? "video" : "image",
        versionLabel,
        qualityLabel: formatQualityLabel(node),
        durationLabel: isVideo ? formatDurationLabel(node) : "",
        modelLabel: (node.metadata?.model || "").trim(),
        isLowResSample: isLowResVideoCandidate(node),
        isPrimary,
        previewUrl,
        storageKey: storageKey || undefined,
    };
}

export function resolveTurnComparisonGroup(
    turn: AssistantTurn,
    nodes: CanvasNodeData[],
): AssistantTurnComparisonGroup | null {
    if (!nodes.length) return null;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const collectedIds: string[] = [];
    const seen = new Set<string>();
    const addId = (id?: string) => {
        if (!id || seen.has(id)) return;
        const target = byId.get(id);
        if (!target || !isReadyMediaNode(target)) return;
        seen.add(id);
        collectedIds.push(id);
    };

    for (const proposal of turn.proposals || []) {
        const progress = assistantProposalProgress(proposal, nodes);
        for (const nodeId of progress.nodeIds) addId(nodeId);
    }
    for (const nodeId of assistantChangedNodeIds(turn.change)) addId(nodeId);

    // Pull sibling variants belonging to the same version family or batch root so A/B versions compare together.
    const familyRoots = new Set<string>();
    const batchRoots = new Set<string>();
    for (const id of collectedIds) {
        const node = byId.get(id);
        if (!node) continue;
        if (node.metadata?.versionOfNodeId) familyRoots.add(node.metadata.versionOfNodeId);
        if (node.metadata?.batchRootId) batchRoots.add(node.metadata.batchRootId);
        if (node.metadata?.isBatchRoot) batchRoots.add(node.id);
    }
    for (const node of nodes) {
        if (familyRoots.has(node.id) || (node.metadata?.versionOfNodeId && familyRoots.has(node.metadata.versionOfNodeId))) {
            addId(node.id);
        }
        if (node.metadata?.batchRootId && batchRoots.has(node.metadata.batchRootId)) {
            addId(node.id);
        }
    }

    const candidates = collectedIds
        .slice(0, 6)
        .map((id, index) => {
            const node = byId.get(id)!;
            const batchRoot = node.metadata?.batchRootId ? byId.get(node.metadata.batchRootId) : undefined;
            return buildCandidate(node, index, batchRoot);
        });

    if (!candidates.length) return null;
    const hasLowResSample = candidates.some((item) => item.isLowResSample);
    if (candidates.length >= 2) {
        return { mode: hasLowResSample ? "sample" : "multi-version", candidates };
    }
    if (hasLowResSample) {
        return { mode: "sample", candidates };
    }
    return null;
}

export function buildCandidatePickPrompt(candidate: AssistantCompareCandidate, action: "upscale" | "proceed") {
    const token = `@[node:${candidate.node.id}]`;
    if (action === "upscale") {
        return `我选中了 ${token}（${candidate.title}）这版试样，请按这个画面和动作方向升级为高清正式版（720p/1080p）并继续推进剩余镜头。`;
    }
    return `我选中了 ${token}（${candidate.title}）作为定稿版本，请以它为准继续后续制作。`;
}
