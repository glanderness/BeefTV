export type AssistantQuoteKind = "text" | "entity" | "director" | "timeline" | "image-region" | "video-frame" | "node";

export type NormalizedMediaRegion = {
    x: number;
    y: number;
    width: number;
    height: number;
};

export type AssistantComposerQuote = {
    id: string;
    kind: AssistantQuoteKind;
    sourceLabel: string;
    excerpt?: string;
    comment?: string;
    nodeId?: string;
    nodeIds?: string[];
    entityId?: string;
    timestampSec?: number;
    region?: NormalizedMediaRegion;
    attachmentResourceId?: string;
};

const MAX_EXCERPT_CHARS = 600;

export function normalizeQuoteExcerpt(raw: string): string {
    const cleaned = raw.replace(/\r\n/g, "\n").trim();
    if (!cleaned) return "";
    if (cleaned.length <= MAX_EXCERPT_CHARS) return cleaned;
    return `${cleaned.slice(0, MAX_EXCERPT_CHARS - 1).trimEnd()}…`;
}

export function mergeAssistantComposerQuotes(
    current: readonly AssistantComposerQuote[],
    incoming: readonly AssistantComposerQuote[],
    maxItems = 6,
): AssistantComposerQuote[] {
    if (!incoming.length) return [...current];
    const next = [...current];
    for (const item of incoming) {
        const dupIndex = next.findIndex(
            (existing) =>
                existing.sourceLabel === item.sourceLabel &&
                existing.excerpt === item.excerpt &&
                existing.nodeId === item.nodeId &&
                JSON.stringify(existing.nodeIds || null) === JSON.stringify(item.nodeIds || null) &&
                existing.timestampSec === item.timestampSec &&
                JSON.stringify(existing.region || null) === JSON.stringify(item.region || null),
        );
        if (dupIndex === -1) {
            next.push(item);
        } else if (item.comment?.trim() && item.comment.trim() !== next[dupIndex]?.comment?.trim()) {
            next[dupIndex] = { ...next[dupIndex]!, comment: item.comment.trim() };
        }
    }
    return next.slice(-maxItems);
}

export function clampNormalizedRegion(region: NormalizedMediaRegion): NormalizedMediaRegion {
    const x = Math.max(0, Math.min(0.99, region.x));
    const y = Math.max(0, Math.min(0.99, region.y));
    const width = Math.max(0.01, Math.min(1 - x, region.width));
    const height = Math.max(0.01, Math.min(1 - y, region.height));
    return {
        x: Number(x.toFixed(4)),
        y: Number(y.toFixed(4)),
        width: Number(width.toFixed(4)),
        height: Number(height.toFixed(4)),
    };
}

export function formatNormalizedRegionLabel(region: NormalizedMediaRegion): string {
    const clamped = clampNormalizedRegion(region);
    const x1 = Math.round(clamped.x * 100);
    const y1 = Math.round(clamped.y * 100);
    const x2 = Math.round((clamped.x + clamped.width) * 100);
    const y2 = Math.round((clamped.y + clamped.height) * 100);
    return `区域 X ${x1}%–${x2}%, Y ${y1}%–${y2}%`;
}

export function formatQuoteTimestamp(seconds: number): string {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const mins = Math.floor(safe / 60);
    const secs = safe - mins * 60;
    return `${String(mins).padStart(2, "0")}:${secs < 10 ? "0" : ""}${secs.toFixed(1)}`;
}

/**
 * Formats attached quote chips into structured, compact Markdown context prepended to the user's message.
 * Keeps the composer input clean while ensuring BeefTV Agent gets exact source, text, timestamp, and box coordinates.
 */
export function formatQuotesForAssistantPrompt(quotes: readonly AssistantComposerQuote[], userText: string): string {
    const trimmedUser = userText.trim();
    if (!quotes.length) return userText;
    const blocks = quotes.map((quote) => {
        const metaParts: string[] = [quote.sourceLabel.trim() || "引用内容"];
        const targetNodeIds = [...new Set([...(quote.nodeId ? [quote.nodeId] : []), ...(quote.nodeIds || [])])];
        for (const id of targetNodeIds) metaParts.push(`@[node:${id}]`);
        if (quote.entityId) metaParts.push(`主体卡ID:${quote.entityId}`);
        if (typeof quote.timestampSec === "number" && Number.isFinite(quote.timestampSec)) {
            metaParts.push(`时间 ${formatQuoteTimestamp(quote.timestampSec)}`);
        }
        if (quote.region) {
            const clamped = clampNormalizedRegion(quote.region);
            metaParts.push(formatNormalizedRegionLabel(clamped));
            if (quote.kind === "image-region") {
                metaParts.push(`maskRegion=${JSON.stringify(clamped)}`);
            } else if (quote.kind === "video-frame" || quote.kind === "timeline") {
                metaParts.push(`region=${JSON.stringify(clamped)}`);
            }
        }
        const header = `> [引用 · ${metaParts.join(" · ")}]`;
        const excerpt = quote.excerpt ? normalizeQuoteExcerpt(quote.excerpt) : "";
        const comment = quote.comment?.trim() || "";
        const quoteBlock = excerpt
            ? `${header}\n${excerpt.split("\n").map((line) => `> ${line}`).join("\n")}`
            : header;
        return comment ? `${quoteBlock}\n${comment}` : quoteBlock;
    });
    const prefix = blocks.join("\n\n");
    return trimmedUser ? `${prefix}\n\n${trimmedUser}` : prefix;
}

type QuoteAnchorMetadata = {
    sourceLabel: string;
    kind: AssistantQuoteKind;
    nodeId?: string;
    entityId?: string;
};

const QUOTE_EXCLUDED_CHROME_SELECTOR = [
    "[data-assistant-composer-root='true']",
    "[data-agent-inline-comment='true']",
    ".canvas-assistant-composer",
    "[data-agent-quick-quote='off']",
    ".canvas-topbar",
    ".canvas-outline-dock",
    ".canvas-zoom-menu",
    ".canvas-assistant-header",
    ".canvas-node-external-header",
    ".canvas-project-sidebar",
    "[data-slot='dropdown']",
    "[data-slot='dropdown-submenu']",
    "[data-slot='select-dropdown']",
    "[data-slot='popover']",
    "[data-slot='popconfirm']",
    "[data-slot='tooltip']",
    "[role='menu']",
    "[role='menubar']",
    "[role='toolbar']",
    "[role='tablist']",
].join(", ");

const NON_CONTENT_INTERACTIVE_SELECTOR = [
    "button",
    "[role='button']",
    "[role='menuitem']",
    "[role='menuitemcheckbox']",
    "[role='menuitemradio']",
    "[role='option']",
    "[role='tab']",
].join(", ");

export function isQuoteExcludedTarget(el: Element | null, isEditable = false): boolean {
    if (!el) return true;
    if (el.closest(QUOTE_EXCLUDED_CHROME_SELECTOR)) return true;
    if (isEditable) {
        const tag = el.tagName?.toUpperCase();
        if (tag === "INPUT") {
            const input = el as HTMLInputElement;
            if (input.type === "search") return true;
            const inputMode = input.getAttribute?.("inputmode")?.toLowerCase();
            if (inputMode === "numeric" || inputMode === "decimal") return true;
        }
        return false;
    }
    return Boolean(el.closest(NON_CONTENT_INTERACTIVE_SELECTOR));
}

export function computeQuickQuotePillPosition(input: {
    rect: StageRect | null;
    pointer: { x: number; y: number } | null;
    isEditableSelection: boolean;
    usePointerAnchor: boolean;
    viewportWidth: number;
    viewportHeight: number;
    minTop?: number;
    pillHeight?: number;
    gap?: number;
    halfWidthMargin?: number;
}): { left: number; top: number; placement: "above" | "below" } {
    const pillHeight = input.pillHeight ?? 32;
    const gap = input.gap ?? 8;
    const minTop = Math.max(12, input.minTop ?? 12);
    const maxBottom = Math.max(minTop + pillHeight, input.viewportHeight - 12);
    const halfWidth = Math.min(input.halfWidthMargin ?? 92, Math.floor(input.viewportWidth / 2));

    const pointerNearRect = Boolean(
        input.pointer &&
            (!input.rect ||
                (input.pointer.x >= input.rect.left - 24 &&
                    input.pointer.x <= input.rect.left + input.rect.width + 24 &&
                    input.pointer.y >= input.rect.top - 24 &&
                    input.pointer.y <= input.rect.top + input.rect.height + 24)),
    );
    const anchorByPointer = Boolean(input.isEditableSelection && input.usePointerAnchor && input.pointer && pointerNearRect);

    const rawLeft = anchorByPointer
        ? input.pointer!.x
        : input.rect
          ? input.rect.left + input.rect.width / 2
          : (input.pointer?.x ?? input.viewportWidth / 2);
    const anchorTop = anchorByPointer
        ? input.pointer!.y - 8
        : input.rect
          ? input.rect.top
          : (input.pointer?.y ?? 120);
    const anchorBottom = anchorByPointer
        ? input.pointer!.y + 12
        : input.rect
          ? input.rect.top + input.rect.height
          : anchorTop + 20;

    const aboveTop = anchorTop - pillHeight - gap;
    const belowTop = anchorBottom + gap;
    let placement: "above" | "below" = "above";
    let top = aboveTop;
    if (aboveTop < minTop) {
        placement = "below";
        top = Math.min(maxBottom - pillHeight, Math.max(minTop, belowTop));
    } else if (aboveTop + pillHeight > maxBottom) {
        top = Math.max(minTop, maxBottom - pillHeight);
    }

    const left = Math.max(halfWidth, Math.min(input.viewportWidth - halfWidth, rawLeft));
    return { left, top, placement };
}

export function computeInlineCommentPopoverPosition(input: {
    rect: StageRect | null;
    viewportWidth: number;
    viewportHeight: number;
    minTop?: number;
    popoverWidth?: number;
    popoverHeight?: number;
    gap?: number;
}): { left: number; top: number; width: number; placement: "below" | "above" } {
    const margin = 12;
    const width = Math.min(input.popoverWidth ?? 340, Math.max(240, input.viewportWidth - margin * 2));
    const height = input.popoverHeight ?? 136;
    const gap = input.gap ?? 10;
    const minTop = Math.max(margin, input.minTop ?? margin);
    const maxBottom = Math.max(minTop + height, input.viewportHeight - margin);

    const anchor = input.rect ?? {
        left: Math.round(input.viewportWidth / 2),
        top: Math.round(input.viewportHeight * 0.35),
        width: 0,
        height: 20,
    };
    const desiredLeft = anchor.left + anchor.width / 2 - width / 2;
    const left = Math.max(margin, Math.min(input.viewportWidth - width - margin, Math.round(desiredLeft)));

    const belowTop = Math.round(anchor.top + anchor.height + gap);
    const aboveTop = Math.round(anchor.top - height - gap);
    if (belowTop + height <= maxBottom) {
        return { left, top: Math.max(minTop, belowTop), width, placement: "below" };
    }
    if (aboveTop >= minTop) {
        return { left, top: aboveTop, width, placement: "above" };
    }
    return { left, top: Math.max(minTop, maxBottom - height), width, placement: "below" };
}

function resolveAnchorMetadata(el: Element | null, fallbackSource?: QuoteAnchorMetadata): QuoteAnchorMetadata {
    const annotated = el?.closest<HTMLElement>("[data-agent-quote-source]");
    if (annotated) {
        const rawKind = annotated.dataset.agentQuoteKind as AssistantQuoteKind | undefined;
        return {
            sourceLabel: annotated.dataset.agentQuoteSource?.trim() || fallbackSource?.sourceLabel || "选中内容",
            kind: rawKind || fallbackSource?.kind || "text",
            nodeId: annotated.dataset.agentQuoteNodeId?.trim() || fallbackSource?.nodeId,
            entityId: annotated.dataset.agentQuoteEntityId?.trim() || fallbackSource?.entityId,
        };
    }
    const transcript = el?.closest<HTMLElement>(".canvas-assistant-log, .canvas-assistant-reply");
    if (transcript) {
        return { sourceLabel: "助手历史回复", kind: "text" };
    }
    const dialogTitle = el?.closest<HTMLElement>("[data-slot='modal-container'], [role='dialog']")?.querySelector<HTMLElement>("[data-slot='modal-title'], .viewer-heading")?.textContent?.trim();
    if (dialogTitle) {
        return {
            sourceLabel: dialogTitle,
            kind: fallbackSource?.kind || "text",
            nodeId: fallbackSource?.nodeId,
            entityId: fallbackSource?.entityId,
        };
    }
    return fallbackSource || { sourceLabel: "画布内容", kind: "text" };
}

export type ExtractedSelectionQuote = {
    quote: AssistantComposerQuote;
    /** Approximate viewport anchor rectangle for placing the floating "问助手" pill. */
    rect: { left: number; top: number; width: number; height: number } | null;
    /** Individual line rectangles for highlighting non-editable DOM selections while typing an inline comment. */
    clientRects?: StageRect[];
    isEditableSelection: boolean;
};

/**
 * Extracts selected text from either a focused textarea/input or the DOM Selection API.
 * Ignores password inputs and selections inside the BeefTV Agent composer itself.
 */
export function extractSelectedQuoteFromDocument(
    doc: Document,
    fallbackSource?: QuoteAnchorMetadata,
    minChars = 1,
): ExtractedSelectionQuote | null {
    const active = doc.activeElement as (HTMLTextAreaElement | HTMLInputElement | null);
    const activeTag = active?.tagName?.toUpperCase();
    const isSelectableInput =
        activeTag === "TEXTAREA" ||
        (activeTag === "INPUT" && (!active?.type || ["text", "search", "url"].includes(active.type)));
    if (active && isSelectableInput) {
        if (isQuoteExcludedTarget(active, true)) return null;
        const start = active.selectionStart ?? 0;
        const end = active.selectionEnd ?? 0;
        if (end > start) {
            const excerpt = normalizeQuoteExcerpt(active.value.slice(start, end));
            if (excerpt.length >= minChars) {
                const anchor = resolveAnchorMetadata(active, fallbackSource);
                const rawFieldLabel = (active.getAttribute("aria-label") || active.getAttribute("placeholder") || "").trim();
                const isGenericField = !rawFieldLabel || /(编辑区|输入框|文本框)$/.test(rawFieldLabel);
                const sourceLabel = !isGenericField && !anchor.sourceLabel.includes(rawFieldLabel) && rawFieldLabel.length <= 16
                    ? `${anchor.sourceLabel} · ${rawFieldLabel}`
                    : anchor.sourceLabel;
                const box = active.getBoundingClientRect();
                return {
                    quote: {
                        id: `quote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                        kind: anchor.kind,
                        sourceLabel,
                        excerpt,
                        nodeId: anchor.nodeId,
                        entityId: anchor.entityId,
                    },
                    rect: box.width > 0 && box.height > 0 ? { left: box.left, top: box.top, width: box.width, height: box.height } : null,
                    isEditableSelection: true,
                };
            }
        }
    }

    const selection = doc.defaultView?.getSelection?.();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const excerpt = normalizeQuoteExcerpt(selection.toString());
    if (excerpt.length < minChars) return null;
    const range = selection.getRangeAt(0);
    const commonNode = range.commonAncestorContainer;
    const containerEl = commonNode.nodeType === 1 ? (commonNode as Element) : commonNode.parentElement;
    if (!containerEl || isQuoteExcludedTarget(containerEl, false)) return null;
    const anchor = resolveAnchorMetadata(containerEl, fallbackSource);
    const box = range.getBoundingClientRect();
    const rawClientRects = typeof range.getClientRects === "function" ? Array.from(range.getClientRects()) : [];
    const clientRects: StageRect[] = rawClientRects
        .filter((item) => item.width > 1 && item.height > 1)
        .map((item) => ({ left: item.left, top: item.top, width: item.width, height: item.height }));
    return {
        quote: {
            id: `quote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            kind: anchor.kind,
            sourceLabel: anchor.sourceLabel,
            excerpt,
            nodeId: anchor.nodeId,
            entityId: anchor.entityId,
        },
        rect: box.width > 0 || box.height > 0 ? { left: box.left, top: box.top, width: box.width, height: box.height } : null,
        clientRects: clientRects.length > 0 ? clientRects : undefined,
        isEditableSelection: false,
    };
}

/**
 * Computes the actual rendered media box inside an `object-contain` `<img>` or `<video>` element,
 * eliminating letterbox padding so dragged region coordinates map precisely to source pixels.
 */
export function computeContainedMediaRect(
    elementRect: { left: number; top: number; width: number; height: number },
    naturalWidth: number,
    naturalHeight: number,
): { left: number; top: number; width: number; height: number } {
    if (elementRect.width <= 0 || elementRect.height <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
        return elementRect;
    }
    const elemRatio = elementRect.width / elementRect.height;
    const mediaRatio = naturalWidth / naturalHeight;
    if (mediaRatio > elemRatio) {
        const renderedH = elementRect.width / mediaRatio;
        return {
            left: elementRect.left,
            top: elementRect.top + (elementRect.height - renderedH) / 2,
            width: elementRect.width,
            height: renderedH,
        };
    }
    const renderedW = elementRect.height * mediaRatio;
    return {
        left: elementRect.left + (elementRect.width - renderedW) / 2,
        top: elementRect.top,
        width: renderedW,
        height: elementRect.height,
    };
}

export type ActiveCanvasQuoteFallback = {
    sourceLabel: string;
    kind: AssistantQuoteKind;
    nodeId?: string;
    entityId?: string;
    summary?: string;
    selectedNodeIds?: string[];
};

export function resolveCanvasActiveQuoteFallback(input: {
    directorNode?: { id: string; title: string; activeShotName?: string } | null;
    characterNode?: { id: string; title: string; characterAssetId?: string } | null;
    timelineOpen?: boolean;
    timelineNode?: { id: string; title: string } | null;
    previewNode?: { id: string; title: string; type: string } | null;
    textNode?: { id: string; title: string } | null;
    scriptNode?: { id: string; title: string } | null;
    drawingNode?: { id: string; title: string } | null;
    subtitleNode?: { id: string; title: string } | null;
    selectedNodeIds: string[];
}): ActiveCanvasQuoteFallback | null {
    if (input.directorNode) {
        return {
            sourceLabel: `3D 导演台「${input.directorNode.title || "3D 导演片场"}」`,
            kind: "director",
            nodeId: input.directorNode.id,
            summary: input.directorNode.activeShotName ? `当前镜头：${input.directorNode.activeShotName}` : undefined,
        };
    }
    if (input.characterNode) {
        return {
            sourceLabel: `主体卡「${input.characterNode.title || "角色卡"}」`,
            kind: "entity",
            nodeId: input.characterNode.id,
            entityId: input.characterNode.characterAssetId,
        };
    }
    if (input.timelineOpen || input.timelineNode) {
        return {
            sourceLabel: input.timelineNode ? `多轨时间线「${input.timelineNode.title}」` : "多轨时间线",
            kind: "timeline",
            nodeId: input.timelineNode?.id,
        };
    }
    if (input.previewNode) {
        return {
            sourceLabel: `${input.previewNode.type === "video" ? "视频" : "图片"}「${input.previewNode.title || "预览"}」`,
            kind: input.previewNode.type === "video" ? "video-frame" : "image-region",
            nodeId: input.previewNode.id,
        };
    }
    if (input.scriptNode) {
        return { sourceLabel: `分镜脚本「${input.scriptNode.title || "分镜脚本"}」`, kind: "text", nodeId: input.scriptNode.id };
    }
    if (input.textNode) {
        return { sourceLabel: `文本「${input.textNode.title || "文本"}」`, kind: "text", nodeId: input.textNode.id };
    }
    if (input.subtitleNode) {
        return { sourceLabel: `字幕「${input.subtitleNode.title || "字幕"}」`, kind: "text", nodeId: input.subtitleNode.id };
    }
    if (input.drawingNode) {
        return { sourceLabel: `绘图画板「${input.drawingNode.title || "绘图"}」`, kind: "node", nodeId: input.drawingNode.id };
    }
    if (input.selectedNodeIds.length > 0) {
        return { sourceLabel: `已选 ${input.selectedNodeIds.length} 个节点`, kind: "node", selectedNodeIds: input.selectedNodeIds };
    }
    return null;
}

/**
 * Crops a normalized region [0..1] from a live `<img>`, `<video>`, or `<canvas>` element into a crisp PNG `File`.
 * Returns `null` gracefully (without throwing) if cross-origin canvas taint blocks pixel export.
 */
export async function cropMediaRegionToPngFile(
    mediaEl: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
    region: NormalizedMediaRegion,
    fileName = "region-quote.png",
): Promise<File | null> {
    const tag = mediaEl.tagName?.toUpperCase();
    const isVideo = tag === "VIDEO";
    const isCanvas = tag === "CANVAS";
    if (isVideo && (mediaEl as HTMLVideoElement).readyState < 2) return null;
    const natW = isVideo
        ? (mediaEl as HTMLVideoElement).videoWidth
        : isCanvas
          ? (mediaEl as HTMLCanvasElement).width
          : (mediaEl as HTMLImageElement).naturalWidth;
    const natH = isVideo
        ? (mediaEl as HTMLVideoElement).videoHeight
        : isCanvas
          ? (mediaEl as HTMLCanvasElement).height
          : (mediaEl as HTMLImageElement).naturalHeight;
    if (!natW || !natH) return null;

    const box = clampNormalizedRegion(region);
    const sx = Math.min(natW - 1, Math.max(0, Math.round(box.x * natW)));
    const sy = Math.min(natH - 1, Math.max(0, Math.round(box.y * natH)));
    const sw = Math.max(1, Math.min(natW - sx, Math.round(box.width * natW)));
    const sh = Math.max(1, Math.min(natH - sy, Math.round(box.height * natH)));

    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(sw, sh));
    const outW = Math.max(1, Math.round(sw * scale));
    const outH = Math.max(1, Math.round(sh * scale));

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    try {
        ctx.drawImage(mediaEl, sx, sy, sw, sh, 0, 0, outW, outH);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) return null;
        return new File([blob], fileName, { type: "image/png" });
    } catch {
        // Cross-origin un-CORS media cannot be read back from canvas; caller still attaches node + region coords.
        return null;
    }
}

export type StageRect = { left: number; top: number; width: number; height: number };

export function computeRectIntersectionArea(a: StageRect, b: StageRect): number {
    const x1 = Math.max(a.left, b.left);
    const y1 = Math.max(a.top, b.top);
    const x2 = Math.min(a.left + a.width, b.left + b.width);
    const y2 = Math.min(a.top + a.height, b.top + b.height);
    if (x2 <= x1 || y2 <= y1) return 0;
    return (x2 - x1) * (y2 - y1);
}

/**
 * Composites all visible `<img>`, `<video>`, `<canvas>` and labeled node frames intersecting `boxVp`
 * inside `stageRoot` into a single PNG File — works cleanly on multi-node canvas selections, 3D WebGL viewports,
 * timelines, character cards, and drawing boards in both Web and Desktop shells.
 */
export async function compositeStageRegionToPngFile(
    stageRoot: HTMLElement,
    boxVp: StageRect,
    fileName = "stage-region.png",
): Promise<File | null> {
    if (boxVp.width < 4 || boxVp.height < 4) return null;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const maxEdge = 1600;
    const scale = Math.min(dpr, maxEdge / Math.max(boxVp.width, boxVp.height));
    const outW = Math.max(1, Math.round(boxVp.width * scale));
    const outH = Math.max(1, Math.round(boxVp.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const stageBg = getComputedStyle(stageRoot).backgroundColor;
    ctx.fillStyle = stageBg && stageBg !== "rgba(0, 0, 0, 0)" ? stageBg : "#111214";
    ctx.fillRect(0, 0, outW, outH);

    // Draw subtle outlines for intersecting canvas nodes so spatial relationships remain legible.
    let drewNodeCount = 0;
    const nodeEls = Array.from(stageRoot.querySelectorAll<HTMLElement>("[data-node-id]"));
    for (const nodeEl of nodeEls) {
        const r = nodeEl.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || computeRectIntersectionArea(r, boxVp) <= 0) continue;
        drewNodeCount += 1;
        const dx = (r.left - boxVp.left) * scale;
        const dy = (r.top - boxVp.top) * scale;
        const dw = r.width * scale;
        const dh = r.height * scale;
        ctx.save();
        ctx.fillStyle = "rgba(255,255,255,0.04)";
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.lineWidth = Math.max(1, scale);
        ctx.fillRect(dx, dy, dw, dh);
        ctx.strokeRect(dx, dy, dw, dh);
        ctx.restore();
    }

    let drewMedia = false;
    const mediaEls = Array.from(stageRoot.querySelectorAll<HTMLImageElement | HTMLVideoElement | HTMLCanvasElement>("img, video, canvas"));
    for (const el of mediaEls) {
        if (el.closest("[data-stage-region-capture='true']")) continue;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
        const elemRect = el.getBoundingClientRect();
        if (elemRect.width < 8 || elemRect.height < 8) continue;
        const tag = el.tagName.toUpperCase();
        if (tag === "VIDEO" && (el as HTMLVideoElement).readyState < 2) continue;
        const natW = tag === "VIDEO" ? (el as HTMLVideoElement).videoWidth : tag === "CANVAS" ? (el as HTMLCanvasElement).width : (el as HTMLImageElement).naturalWidth;
        const natH = tag === "VIDEO" ? (el as HTMLVideoElement).videoHeight : tag === "CANVAS" ? (el as HTMLCanvasElement).height : (el as HTMLImageElement).naturalHeight;
        if (!natW || !natH) continue;

        const rendered = style.objectFit === "contain"
            ? computeContainedMediaRect(elemRect, natW, natH)
            : elemRect;
        if (computeRectIntersectionArea(rendered, boxVp) <= 0) continue;

        const ix1 = Math.max(rendered.left, boxVp.left);
        const iy1 = Math.max(rendered.top, boxVp.top);
        const ix2 = Math.min(rendered.left + rendered.width, boxVp.left + boxVp.width);
        const iy2 = Math.min(rendered.top + rendered.height, boxVp.top + boxVp.height);
        if (ix2 <= ix1 || iy2 <= iy1) continue;

        let cropLeft = 0;
        let cropTop = 0;
        let cropW = natW;
        let cropH = natH;
        if (style.objectFit === "cover") {
            const elemAspect = rendered.width / rendered.height;
            const mediaAspect = natW / natH;
            if (mediaAspect > elemAspect) {
                cropW = natH * elemAspect;
                cropLeft = (natW - cropW) / 2;
            } else if (mediaAspect < elemAspect) {
                cropH = natW / elemAspect;
                cropTop = (natH - cropH) / 2;
            }
        }

        const sx = Math.max(0, Math.min(natW - 1, Math.round(cropLeft + ((ix1 - rendered.left) / rendered.width) * cropW)));
        const sy = Math.max(0, Math.min(natH - 1, Math.round(cropTop + ((iy1 - rendered.top) / rendered.height) * cropH)));
        const sw = Math.max(1, Math.min(natW - sx, Math.round(((ix2 - ix1) / rendered.width) * cropW)));
        const sh = Math.max(1, Math.min(natH - sy, Math.round(((iy2 - iy1) / rendered.height) * cropH)));
        const dx = (ix1 - boxVp.left) * scale;
        const dy = (iy1 - boxVp.top) * scale;
        const dw = (ix2 - ix1) * scale;
        const dh = (iy2 - iy1) * scale;
        try {
            const clipHost = el.closest<HTMLElement>("[data-timeline-overlay-clip-id]") || el;
            const clipStyle = clipHost === el ? style : getComputedStyle(clipHost);
            const hostRect = clipHost.getBoundingClientRect();
            const radiusPx = parseFloat(clipStyle.borderTopLeftRadius || "0") || 0;
            const hostOpacity = Math.max(0, Math.min(1, Number(clipStyle.opacity) || 1));
            const elemOpacity = Math.max(0, Math.min(1, Number(style.opacity) || 1));
            ctx.save();
            ctx.globalAlpha = clipHost === el ? elemOpacity : hostOpacity * elemOpacity;
            if (radiusPx > 0.5 && hostRect.width > 0 && hostRect.height > 0) {
                const rx = (hostRect.left - boxVp.left) * scale;
                const ry = (hostRect.top - boxVp.top) * scale;
                const rw = hostRect.width * scale;
                const rh = hostRect.height * scale;
                const r = Math.min(radiusPx * scale, rw / 2, rh / 2);
                ctx.beginPath();
                if (typeof ctx.roundRect === "function") {
                    ctx.roundRect(rx, ry, rw, rh, r);
                } else {
                    ctx.rect(rx, ry, rw, rh);
                }
                ctx.clip();
            }
            ctx.drawImage(el, sx, sy, sw, sh, dx, dy, dw, dh);
            ctx.restore();
            drewMedia = true;
        } catch {
            // Skip cross-origin tainted element gracefully while keeping other elements.
        }
    }

    if (!drewMedia && drewNodeCount === 0) return null;
    try {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) return null;
        return new File([blob], fileName, { type: "image/png" });
    } catch {
        return null;
    }
}
