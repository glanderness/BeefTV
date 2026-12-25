import type { CanvasNodeData } from "@/types/canvas";

export type VoiceSelectedNodeBrief = {
    id: string;
    title: string;
    type: string;
    status?: string;
    promptSnippet?: string;
    model?: string;
    durationSec?: number;
};

export type VoiceNodeOutlineItem = {
    id: string;
    title: string;
    type: string;
};

export type VoicePlaybackBrief = {
    source: "video-viewer" | "timeline";
    nodeId: string | null;
    title: string;
    currentTimeMs: number;
    durationMs: number;
    formattedTime: string;
    playing: boolean;
    activeClipNodeId?: string | null;
    activeClipTitle?: string;
    subtitleText?: string;
};

export type VoiceCanvasBrief = {
    canvasId: string;
    title: string;
    nodeCount: number;
    assistantBusy: boolean;
    readOnly: boolean;
    selectedNodes: VoiceSelectedNodeBrief[];
    outline: VoiceNodeOutlineItem[];
    playback: VoicePlaybackBrief | null;
    pendingApprovalSummary?: string;
};

export type VoiceVisualSnapshot = {
    base64Jpeg: string;
    label: string;
    fingerprint: string;
    contextNote?: string;
};

const MAX_SELECTED_BRIEF = 4;
const MAX_OUTLINE_ITEMS = 24;
const MAX_PROMPT_SNIPPET = 140;
const MAX_SNAPSHOT_EDGE_PX = 512;
const SNAPSHOT_JPEG_QUALITY = 0.65;

function clipText(raw: unknown, maxLen: number): string {
    if (typeof raw !== "string") return "";
    const cleaned = raw.replace(/\s+/g, " ").trim();
    if (!cleaned) return "";
    if (cleaned.length <= maxLen) return cleaned;
    return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function formatTimecodeMs(ms: number): string {
    const safeMs = Math.max(0, Number.isFinite(ms) ? ms : 0);
    const totalSec = safeMs / 1000;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec - mins * 60;
    return `${String(mins).padStart(2, "0")}:${secs < 10 ? "0" : ""}${secs.toFixed(1)}`;
}

function summarizeSelectedNode(node: CanvasNodeData): VoiceSelectedNodeBrief {
    const meta = node.metadata;
    const rawPrompt = meta?.prompt
        || meta?.characterPrompt
        || (node.type === "text" || node.type === "markdown" || node.type === "script" ? meta?.content : "");
    const promptSnippet = clipText(rawPrompt, MAX_PROMPT_SNIPPET);
    const durationSec = typeof meta?.durationMs === "number" && meta.durationMs > 0
        ? Number((meta.durationMs / 1000).toFixed(1))
        : undefined;
    return {
        id: node.id,
        title: clipText(node.title || node.type, 48) || node.id,
        type: String(node.type),
        ...(meta?.taskStatus ? { status: String(meta.taskStatus) } : {}),
        ...(promptSnippet ? { promptSnippet } : {}),
        ...(meta?.model ? { model: String(meta.model) } : {}),
        ...(durationSec !== undefined ? { durationSec } : {}),
    };
}

export function buildVoiceCanvasBrief(input: {
    canvasId: string;
    title: string;
    nodes: readonly CanvasNodeData[];
    selectedNodeIds: readonly string[];
    assistantBusy: boolean;
    readOnly: boolean;
    playback: VoicePlaybackBrief | null;
    pendingApprovalSummary?: string;
}): VoiceCanvasBrief {
    const selectedSet = new Set(input.selectedNodeIds);
    const selectedNodes: CanvasNodeData[] = [];
    const others: CanvasNodeData[] = [];
    for (const node of input.nodes) {
        if (selectedSet.has(node.id)) selectedNodes.push(node);
        else others.push(node);
    }

    const orderedOutline = [...selectedNodes, ...others].slice(0, MAX_OUTLINE_ITEMS).map((node) => ({
        id: node.id,
        title: clipText(node.title || node.type, 40) || node.id,
        type: String(node.type),
    }));

    return {
        canvasId: input.canvasId,
        title: clipText(input.title, 60) || "未命名画布",
        nodeCount: input.nodes.length,
        assistantBusy: input.assistantBusy,
        readOnly: input.readOnly,
        selectedNodes: selectedNodes.slice(0, MAX_SELECTED_BRIEF).map(summarizeSelectedNode),
        outline: orderedOutline,
        playback: input.playback,
        ...(input.pendingApprovalSummary ? { pendingApprovalSummary: input.pendingApprovalSummary } : {}),
    };
}

function encodeCanvasToJpegBase64(width: number, height: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void): string | null {
    if (typeof document === "undefined" || width <= 0 || height <= 0) return null;
    const scale = Math.min(1, MAX_SNAPSHOT_EDGE_PX / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    try {
        draw(ctx, targetW, targetH);
        const dataUrl = canvas.toDataURL("image/jpeg", SNAPSHOT_JPEG_QUALITY);
        const comma = dataUrl.indexOf(",");
        if (comma < 0) return null;
        return dataUrl.slice(comma + 1) || null;
    } catch {
        // Cross-origin tainted canvas cannot be exported; caller degrades gracefully.
        return null;
    }
}

function findActiveVideoElement(source: "video-viewer" | "timeline"): HTMLVideoElement | null {
    if (typeof document === "undefined") return null;
    const selectors = source === "video-viewer"
        ? [".media-viewer-video-frame video"]
        : ["[data-agent-quote-kind='timeline'] video", ".ant-modal video"];
    for (const selector of selectors) {
        const list = Array.from(document.querySelectorAll<HTMLVideoElement>(selector));
        const ready = list.find((el) => el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0);
        if (ready) return ready;
    }
    return null;
}

function pickNodeVisualUrl(node: CanvasNodeData): string | null {
    const meta = node.metadata;
    if (!meta) return null;
    const candidates: Array<string | undefined> = node.type === "video"
        ? [meta.lastFrameUrl, meta.previewContent, meta.directorCoverUrl]
        : node.type === "director"
            ? [meta.directorCoverUrl, meta.previewContent, meta.content]
            : node.type === "drawing"
                ? [meta.drawingPreviewUrl, meta.previewContent, meta.content]
                : node.type === "image"
                    ? [meta.previewContent, meta.content]
                    : [meta.previewContent, meta.directorCoverUrl, meta.drawingPreviewUrl];
    for (const raw of candidates) {
        if (typeof raw !== "string") continue;
        const url = raw.trim();
        if (!url) continue;
        if (url.startsWith("data:image/") || url.startsWith("blob:") || url.startsWith("/") || url.startsWith("https://") || url.startsWith("http://")) {
            return url;
        }
    }
    return null;
}

async function loadImageBase64(url: string): Promise<string | null> {
    if (typeof Image === "undefined") return null;
    if (url.startsWith("data:image/jpeg;base64,")) {
        const img = await loadHtmlImage(url);
        if (!img) return null;
        return encodeCanvasToJpegBase64(img.naturalWidth || img.width, img.naturalHeight || img.height, (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h));
    }
    const img = await loadHtmlImage(url);
    if (img) {
        const encoded = encodeCanvasToJpegBase64(img.naturalWidth || img.width, img.naturalHeight || img.height, (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h));
        if (encoded) return encoded;
    }
    if (typeof createImageBitmap === "function" && (url.startsWith("blob:") || url.startsWith("/"))) {
        try {
            const resp = await fetch(url);
            if (!resp.ok) return null;
            const bitmap = await createImageBitmap(await resp.blob());
            try {
                return encodeCanvasToJpegBase64(bitmap.width, bitmap.height, (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h));
            } finally {
                bitmap.close();
            }
        } catch {
            return null;
        }
    }
    return null;
}

function loadHtmlImage(url: string): Promise<HTMLImageElement | null> {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        const timer = setTimeout(() => resolve(null), 4_000);
        img.onload = () => {
            clearTimeout(timer);
            resolve(img);
        };
        img.onerror = () => {
            clearTimeout(timer);
            resolve(null);
        };
        img.src = url;
    });
}

export async function captureVisualSnapshot(input: {
    nodes: readonly CanvasNodeData[];
    selectedNodeIds: readonly string[];
    playback: VoicePlaybackBrief | null;
}): Promise<VoiceVisualSnapshot | null> {
    if (input.playback) {
        const videoEl = findActiveVideoElement(input.playback.source);
        if (videoEl) {
            const b64 = encodeCanvasToJpegBase64(videoEl.videoWidth, videoEl.videoHeight, (ctx, w, h) => {
                ctx.drawImage(videoEl, 0, 0, w, h);
            });
            if (b64) {
                const bucket = Math.floor(input.playback.currentTimeMs / 1500);
                const label = `${input.playback.activeClipTitle || input.playback.title} · ${input.playback.formattedTime}`;
                return {
                    base64Jpeg: b64,
                    label,
                    fingerprint: `video:${input.playback.activeClipNodeId || input.playback.nodeId || "tl"}:${bucket}`,
                    contextNote: `当前审片画面：${label}${input.playback.subtitleText ? `，字幕「${clipText(input.playback.subtitleText, 80)}」` : ""}`,
                };
            }
        }
    }

    const selectedSet = new Set(input.selectedNodeIds);
    const targetNode = input.nodes.find((node) => selectedSet.has(node.id) && pickNodeVisualUrl(node))
        || (input.playback?.activeClipNodeId ? input.nodes.find((n) => n.id === input.playback!.activeClipNodeId && pickNodeVisualUrl(n)) : undefined)
        || (input.playback?.nodeId ? input.nodes.find((n) => n.id === input.playback!.nodeId && pickNodeVisualUrl(n)) : undefined);
    if (!targetNode) return null;

    const url = pickNodeVisualUrl(targetNode);
    if (!url) return null;
    const base64Jpeg = await loadImageBase64(url);
    if (!base64Jpeg) return null;
    const label = clipText(targetNode.title || targetNode.type, 24) || targetNode.id;
    return {
        base64Jpeg,
        label,
        fingerprint: `node:${targetNode.id}:${url.slice(-48)}`,
        contextNote: `当前选中节点「${label}」（${targetNode.type}）的画面缩略图`,
    };
}
