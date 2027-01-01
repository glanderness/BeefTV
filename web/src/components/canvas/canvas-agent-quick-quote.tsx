import { MessageSquarePlus, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { isTextEditableTarget } from "@/lib/backspace-navigation-guard";
import { l, useI18n } from "@/i18n";
import { triggerActiveStageRegionCapture } from "@/components/canvas/canvas-stage-region-capture";
import { triggerActiveMediaRegionQuote } from "@/components/canvas/image-viewer/canvas-media-region-selector";
import {
    computeInlineCommentPopoverPosition,
    computeQuickQuotePillPosition,
    extractSelectedQuoteFromDocument,
    type AssistantComposerQuote,
    type StageRect,
} from "@/lib/canvas/canvas-agent-quote";
import {
    formatShortcutLabel,
    getActiveShortcut,
    matchesShortcutEvent,
    useShortcutCombo,
} from "@/stores/use-shortcuts-store";

type FallbackContext = {
    sourceLabel: string;
    kind: AssistantComposerQuote["kind"];
    nodeId?: string;
    entityId?: string;
    summary?: string;
    selectedNodeIds?: string[];
};

type Props = {
    enabled: boolean;
    /** Root DOM element of the canvas workspace (limits floating selection pill to canvas + docked modals + agent log). */
    workspaceRootRef: { current: HTMLElement | null };
    /** Resolves current open workbench/node context when Cmd+L is pressed without selected text. */
    resolveFallbackContext: () => FallbackContext | null;
    onToggleAssistant: () => void;
    onToggleStageCapture?: () => void;
    onQuoteToAssistant: (quote: AssistantComposerQuote) => void;
    onInsertSelectedNodes: (nodeIds: string[]) => void;
    onFocusAssistant: () => void;
};

type PillState = {
    quote: AssistantComposerQuote;
    left: number;
    top: number;
    anchorRect: StageRect | null;
    clientRects: StageRect[];
    minTop: number;
};

type InlineCommentState = {
    quote: AssistantComposerQuote;
    anchorRect: StageRect | null;
    clientRects: StageRect[];
    minTop: number;
    comment: string;
};

function closestFromEventTarget(target: EventTarget | null, selector: string): Element | null {
    if (!target || typeof target !== "object") return null;
    if ("closest" in target && typeof (target as Element).closest === "function") {
        return (target as Element).closest(selector);
    }
    const parent = "parentElement" in target ? (target as Node).parentElement : null;
    return parent && typeof parent.closest === "function" ? parent.closest(selector) : null;
}

function resolveQuickQuoteMinTop(anchorEl: Element): number {
    const insideFloatingOverlay = Boolean(
        anchorEl.closest("[data-slot='modal-container'], [data-slot='drawer-section']") &&
            !anchorEl.closest(".app-modal-stage-docked"),
    );
    if (insideFloatingOverlay) return 12;
    const topbar = document.querySelector(".canvas-topbar");
    if (!topbar) return 12;
    const rect = topbar.getBoundingClientRect();
    return rect.height > 0 ? Math.max(12, Math.round(rect.bottom) + 8) : 12;
}

export function CanvasAgentQuickQuote({
    enabled,
    workspaceRootRef,
    resolveFallbackContext,
    onToggleAssistant,
    onToggleStageCapture,
    onQuoteToAssistant,
    onInsertSelectedNodes,
    onFocusAssistant,
}: Props) {
    useI18n();
    const quoteCombo = useShortcutCombo("assistant-quote");
    const shortcutHint = formatShortcutLabel(quoteCombo);
    const [pill, setPill] = useState<PillState | null>(null);
    const [commenting, setCommenting] = useState<InlineCommentState | null>(null);
    const commentingRef = useRef<InlineCommentState | null>(null);
    commentingRef.current = commenting;
    const commentInputRef = useRef<HTMLInputElement | null>(null);
    const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
    const selectionGestureRef = useRef<"pointer" | "keyboard" | null>(null);
    const composingRef = useRef(false);

    useEffect(() => {
        if (!commenting) return;
        const timer = window.setTimeout(() => {
            commentInputRef.current?.focus();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [commenting?.quote.id]);

    const resolveFallbackRef = useRef(resolveFallbackContext);
    resolveFallbackRef.current = resolveFallbackContext;

    const triggerCmdL = useCallback(async () => {
        // 0. If inline comment popover is open, Cmd+L commits the active comment cleanly instead of self-quoting.
        if (commentingRef.current) {
            const activeComment = commentingRef.current;
            const trimmed = activeComment.comment.trim();
            onQuoteToAssistant({
                ...activeComment.quote,
                ...(trimmed ? { comment: trimmed } : {}),
            });
            setCommenting(null);
            window.getSelection()?.removeAllRanges?.();
            return;
        }
        // 1. Active stage-wide capture or media viewer region box takes highest priority.
        if (await triggerActiveStageRegionCapture()) {
            setPill(null);
            return;
        }
        if (await triggerActiveMediaRegionQuote()) {
            setPill(null);
            return;
        }
        // 2. Highlighted text anywhere in canvas, docked workbenches, or Agent transcript.
        const fallback = resolveFallbackRef.current();
        const extracted = extractSelectedQuoteFromDocument(
            document,
            fallback ? { sourceLabel: fallback.sourceLabel, kind: fallback.kind, nodeId: fallback.nodeId, entityId: fallback.entityId } : undefined,
            1,
        );
        if (extracted) {
            onQuoteToAssistant(extracted.quote);
            setPill(null);
            return;
        }
        // 3. Open sub-workbench (3D Director / Entity Card / Timeline / Viewer / Text / Script / Drawing).
        if (fallback && (fallback.kind !== "node" || fallback.nodeId || fallback.summary)) {
            onQuoteToAssistant({
                id: `quote-ctx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                kind: fallback.kind,
                sourceLabel: fallback.sourceLabel,
                excerpt: fallback.summary,
                nodeId: fallback.nodeId,
                entityId: fallback.entityId,
            });
            setPill(null);
            return;
        }
        // 4. Canvas selected nodes -> insert @node tokens cleanly.
        if (fallback?.selectedNodeIds?.length) {
            onInsertSelectedNodes(fallback.selectedNodeIds);
            setPill(null);
            return;
        }
        // 5. Fallback: open & focus BeefTV Agent.
        onFocusAssistant();
    }, [onFocusAssistant, onInsertSelectedNodes, onQuoteToAssistant]);

    // Capture-phase global shortcuts (Cmd/Ctrl+L to quote into Agent, Cmd/Ctrl+J to toggle Agent)
    // Stay alive across ALL docked sub-workbenches (3D Director, EntityCard, Timeline, Script, Viewer, etc.).
    useEffect(() => {
        if (!enabled) return;
        const onCompositionStart = () => { composingRef.current = true; setPill(null); };
        const onCompositionEnd = () => { composingRef.current = false; };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || composingRef.current) return;
            if (document.querySelector(".account-settings-modal, [data-slot='confirm-dialog'], [role='alertdialog'], [data-shortcut-recording='true']")) return;
            const editingText = isTextEditableTarget(event.target) || isTextEditableTarget(document.activeElement);
            const regionCombo = getActiveShortcut("assistant-region");
            const quoteCombo = getActiveShortcut("assistant-quote");
            const assistantCombo = getActiveShortcut("assistant");
            const allowsWhileTyping = (combo: { mod?: boolean; alt?: boolean; key: string }) =>
                Boolean(combo.mod || combo.alt || /^f([1-9]|1[0-2])$/i.test(combo.key));
            if (onToggleStageCapture && (!editingText || allowsWhileTyping(regionCombo)) && matchesShortcutEvent(event, regionCombo)) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) onToggleStageCapture();
                return;
            }
            if ((!editingText || allowsWhileTyping(quoteCombo)) && matchesShortcutEvent(event, quoteCombo)) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) void triggerCmdL();
                return;
            }
            if ((!editingText || allowsWhileTyping(assistantCombo)) && matchesShortcutEvent(event, assistantCombo)) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) onToggleAssistant();
            }
        };
        window.addEventListener("compositionstart", onCompositionStart, true);
        window.addEventListener("compositionend", onCompositionEnd, true);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("compositionstart", onCompositionStart, true);
            window.removeEventListener("compositionend", onCompositionEnd, true);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [enabled, onToggleAssistant, onToggleStageCapture, triggerCmdL]);

    // Floating Antigravity-style "评论 / 问助手 ⌘L" micro-pill on text selection (>= 2 chars).
    useEffect(() => {
        if (!enabled) {
            setPill(null);
            setCommenting(null);
            return;
        }
        const updatePillFromSelection = () => {
            if (composingRef.current) {
                setPill(null);
                return;
            }
            const root = workspaceRootRef.current;
            const active = document.activeElement;
            const sel = window.getSelection();
            const anchorNode = sel && !sel.isCollapsed && sel.rangeCount > 0 ? sel.getRangeAt(0).commonAncestorContainer : active;
            const anchorEl = anchorNode ? (anchorNode.nodeType === 1 ? (anchorNode as Element) : anchorNode.parentElement) : null;
            if (!anchorEl) {
                setPill(null);
                return;
            }
            if (anchorEl.closest("[data-agent-inline-comment='true']")) {
                setPill(null);
                return;
            }
            // Only show pill for selections inside the canvas workspace (including docked modals & agent log)
            // or inside an open workspace modal.
            const insideWorkspace = Boolean(root?.contains(anchorEl) || anchorEl.closest("[data-agent-quote-source], .app-modal-stage-docked"));
            if (!insideWorkspace) {
                setPill(null);
                return;
            }
            const fallback = resolveFallbackRef.current();
            const extracted = extractSelectedQuoteFromDocument(
                document,
                fallback ? { sourceLabel: fallback.sourceLabel, kind: fallback.kind, nodeId: fallback.nodeId, entityId: fallback.entityId } : undefined,
                2,
            );
            if (!extracted) {
                setPill(null);
                return;
            }
            const minTop = resolveQuickQuoteMinTop(anchorEl);
            const placed = computeQuickQuotePillPosition({
                rect: extracted.rect,
                pointer: lastPointerRef.current,
                isEditableSelection: extracted.isEditableSelection,
                usePointerAnchor: selectionGestureRef.current === "pointer",
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                minTop,
                halfWidthMargin: 136,
            });
            setPill({
                quote: extracted.quote,
                left: placed.left,
                top: placed.top,
                anchorRect: extracted.isEditableSelection
                    ? { left: placed.left - 8, top: placed.top, width: 16, height: 32 }
                    : extracted.rect,
                clientRects: extracted.clientRects ?? (extracted.rect && !extracted.isEditableSelection ? [extracted.rect] : []),
                minTop,
            });
        };

        let timer: number | null = null;
        const scheduleUpdate = () => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(updatePillFromSelection, 30);
        };
        const onMouseDown = (event: MouseEvent) => {
            if (closestFromEventTarget(event.target, "[data-agent-selection-pill='true'], [data-agent-inline-comment='true']")) return;
            pointerDownRef.current = { x: event.clientX, y: event.clientY };
            selectionGestureRef.current = null;
            setPill(null);
            setCommenting(null);
        };
        const onMouseUp = (event: MouseEvent) => {
            if (closestFromEventTarget(event.target, "[data-agent-selection-pill='true'], [data-agent-inline-comment='true']")) return;
            lastPointerRef.current = { x: event.clientX, y: event.clientY };
            const down = pointerDownRef.current;
            pointerDownRef.current = null;
            const moved = down ? Math.hypot(event.clientX - down.x, event.clientY - down.y) : 0;
            // Plain single clicks never create a text selection (and clicking buttons like zoom must never re-open a stale pill).
            if (event.detail < 2 && moved < 4) {
                if (timer !== null) window.clearTimeout(timer);
                setPill(null);
                return;
            }
            selectionGestureRef.current = "pointer";
            scheduleUpdate();
        };
        const onKeyUp = (event: KeyboardEvent) => {
            if (closestFromEventTarget(event.target, "[data-agent-inline-comment='true']")) return;
            if (event.key === "Escape") {
                setPill(null);
                setCommenting(null);
                return;
            }
            if (event.key === "Tab" || event.key === "Enter" || event.key === "F2") {
                setPill(null);
                return;
            }
            selectionGestureRef.current = "keyboard";
            scheduleUpdate();
        };
        const onInput = (event: Event) => {
            if (closestFromEventTarget(event.target, "[data-agent-inline-comment='true']")) return;
            setPill(null);
        };
        const onScroll = (event: Event) => {
            if (closestFromEventTarget(event.target, "[data-agent-inline-comment='true']")) {
                return;
            }
            setPill(null);
            // Keep unsaved inline comment text intact on background scroll, but clear fixed highlight rects so they never drift.
            setCommenting((prev) => (prev && prev.clientRects.length > 0 ? { ...prev, clientRects: [] } : prev));
        };
        const onResize = () => {
            setPill(null);
            setCommenting((prev) => (prev && prev.clientRects.length > 0 ? { ...prev, clientRects: [] } : prev));
        };
        const onWindowBlur = () => {
            setPill(null);
        };

        document.addEventListener("mouseup", onMouseUp, true);
        document.addEventListener("keyup", onKeyUp, true);
        document.addEventListener("input", onInput, true);
        document.addEventListener("mousedown", onMouseDown, true);
        window.addEventListener("scroll", onScroll, true);
        window.addEventListener("resize", onResize);
        window.addEventListener("blur", onWindowBlur);
        return () => {
            if (timer !== null) window.clearTimeout(timer);
            document.removeEventListener("mouseup", onMouseUp, true);
            document.removeEventListener("keyup", onKeyUp, true);
            document.removeEventListener("input", onInput, true);
            document.removeEventListener("mousedown", onMouseDown, true);
            window.removeEventListener("scroll", onScroll, true);
            window.removeEventListener("resize", onResize);
            window.removeEventListener("blur", onWindowBlur);
        };
    }, [enabled, workspaceRootRef]);

    const submitInlineComment = useCallback(() => {
        if (!commenting) return;
        const trimmed = commenting.comment.trim();
        onQuoteToAssistant({
            ...commenting.quote,
            ...(trimmed ? { comment: trimmed } : {}),
        });
        setCommenting(null);
        window.getSelection()?.removeAllRanges?.();
    }, [commenting, onQuoteToAssistant]);

    const handleInlinePopoverKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.stopPropagation();
        if (event.key === "Escape") {
            event.preventDefault();
            setCommenting(null);
        }
    }, []);

    const handleInlineCommentKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.stopPropagation();
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submitInlineComment();
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            setCommenting(null);
        }
    }, [submitInlineComment]);

    if (!enabled || (!pill && !commenting) || typeof document === "undefined") return null;

    if (commenting) {
        const placed = computeInlineCommentPopoverPosition({
            rect: commenting.anchorRect,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            minTop: commenting.minTop,
        });
        const excerptPreview = commenting.quote.excerpt?.replace(/\s+/g, " ").trim() || "";
        return createPortal(
            <>
                {commenting.clientRects.map((rect, index) => (
                    <div
                        key={`hl-${index}`}
                        aria-hidden="true"
                        data-testid="agent-text-inline-comment-highlight"
                        className="pointer-events-none fixed z-[calc(var(--z-dialog-popover)-1)] rounded-[3px]"
                        style={{
                            left: rect.left,
                            top: rect.top,
                            width: rect.width,
                            height: rect.height,
                            background: "color-mix(in srgb, var(--primary) 24%, transparent)",
                            boxShadow: "inset 0 -1.5px 0 color-mix(in srgb, var(--primary) 70%, transparent)",
                        }}
                    />
                ))}
                <div
                    data-agent-inline-comment="true"
                    data-testid="agent-text-inline-comment-popover"
                    data-canvas-keyboard-scope="true"
                    data-canvas-no-zoom
                    className="fixed z-[var(--z-dialog-popover)] flex flex-col gap-2 rounded-xl border p-2.5 text-xs shadow-2xl backdrop-blur-md"
                    style={{
                        left: placed.left,
                        top: placed.top,
                        width: placed.width,
                        background: "var(--popover, #18181b)",
                        borderColor: "var(--border, rgba(255,255,255,0.16))",
                        color: "var(--popover-foreground, #ffffff)",
                    }}
                    onKeyDown={handleInlinePopoverKeyDown}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                >
                    <div className="flex items-center gap-1.5 text-[12px] leading-[18px]">
                        <MessageSquarePlus className="size-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate font-medium" title={commenting.quote.sourceLabel}>
                            {commenting.quote.sourceLabel}
                        </span>
                        <button
                            type="button"
                            aria-label={l("取消评论", "Cancel comment")}
                            onClick={() => setCommenting(null)}
                            className="grid size-6 shrink-0 place-items-center rounded-md opacity-70 transition hover:bg-black/10 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/50 dark:hover:bg-white/10"
                        >
                            <X className="size-3.5" />
                        </button>
                    </div>
                    {excerptPreview ? (
                        <div
                            className="line-clamp-2 rounded-md border px-2 py-1 text-[12px] leading-[18px]"
                            style={{
                                borderColor: "var(--border)",
                                background: "var(--background)",
                                color: "var(--muted-foreground)",
                            }}
                            title={excerptPreview}
                        >
                            “{excerptPreview}”
                        </div>
                    ) : null}
                    <div className="flex items-center gap-1.5">
                        <input
                            ref={commentInputRef}
                            type="text"
                            data-testid="agent-text-inline-comment-input"
                            value={commenting.comment}
                            onChange={(event) =>
                                setCommenting((prev) => (prev ? { ...prev, comment: event.target.value } : null))
                            }
                            onKeyDown={handleInlineCommentKeyDown}
                            placeholder={l("写下评论，回车加入待发列表…", "Add comment, press Enter to queue…")}
                            aria-label={l("划词评论意见", "Inline selection comment")}
                            className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--border)] px-2.5 text-[13px] focus-visible:border-[var(--primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/40"
                            style={{
                                background: "var(--background)",
                                color: "var(--foreground)",
                            }}
                        />
                        <button
                            type="button"
                            data-testid="agent-text-inline-comment-submit"
                            title={l("加入输入框，可继续划选多处后一起发送", "Queue comment into composer; keep selecting to batch multiple comments")}
                            onClick={submitInlineComment}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-3 text-xs font-medium transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/50"
                            style={{
                                background: "var(--primary)",
                                color: "var(--primary-foreground)",
                            }}
                        >
                            <MessageSquarePlus className="size-3.5" aria-hidden="true" />
                            <span>{l("添加评论", "Comment")}</span>
                        </button>
                    </div>
                </div>
            </>,
            document.body,
        );
    }

    if (!pill) return null;

    return createPortal(
        <div
            data-agent-selection-pill="true"
            className="fixed z-[var(--z-dialog-popover)] inline-flex h-8 -translate-x-1/2 items-center whitespace-nowrap rounded-full border p-0.5 text-xs font-medium shadow-lg backdrop-blur-md"
            style={{
                left: pill.left,
                top: pill.top,
                background: "var(--popover, #18181b)",
                borderColor: "var(--border, rgba(255,255,255,0.16))",
                color: "var(--popover-foreground, #ffffff)",
            }}
            onMouseDown={(event) => {
                // Keep text selection intact and avoid blurring active editor before quote capture.
                event.preventDefault();
                event.stopPropagation();
            }}
        >
            <button
                type="button"
                data-testid="agent-selection-comment-btn"
                onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setCommenting({
                        quote: pill.quote,
                        anchorRect: pill.anchorRect,
                        clientRects: pill.clientRects,
                        minTop: pill.minTop,
                        comment: "",
                    });
                    setPill(null);
                }}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 transition-colors hover:bg-black/10 dark:hover:bg-white/10"
                title={l("就地为选中文字写评论，可连续标注多处后一并发送", "Write an inline comment for this selection and batch-send")}
            >
                <MessageSquarePlus className="size-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                <span>{l("评论", "Comment")}</span>
            </button>
            <span
                aria-hidden="true"
                className="mx-0.5 h-3.5 w-px shrink-0"
                style={{ background: "var(--border, rgba(255,255,255,0.16))" }}
            />
            <button
                type="button"
                data-testid="agent-selection-ask-pill"
                onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onQuoteToAssistant(pill.quote);
                    setPill(null);
                }}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 transition-colors hover:bg-black/10 dark:hover:bg-white/10"
            >
                <Sparkles className="size-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                <span>{l("问助手", "Ask Assistant")}</span>
                <kbd className="shrink-0 rounded bg-black/10 px-1 py-0.5 font-mono text-[11px] opacity-75 dark:bg-white/10">
                    {shortcutHint}
                </kbd>
            </button>
        </div>,
        document.body,
    );
}
