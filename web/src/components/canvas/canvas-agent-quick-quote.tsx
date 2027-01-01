import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { isTextEditableTarget } from "@/lib/backspace-navigation-guard";
import { l, useI18n } from "@/i18n";
import { triggerActiveStageRegionCapture } from "@/components/canvas/canvas-stage-region-capture";
import { triggerActiveMediaRegionQuote } from "@/components/canvas/image-viewer/canvas-media-region-selector";
import {
    computeQuickQuotePillPosition,
    extractSelectedQuoteFromDocument,
    type AssistantComposerQuote,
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
};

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
    const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
    const selectionGestureRef = useRef<"pointer" | "keyboard" | null>(null);
    const composingRef = useRef(false);

    const resolveFallbackRef = useRef(resolveFallbackContext);
    resolveFallbackRef.current = resolveFallbackContext;

    const triggerCmdL = useCallback(async () => {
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

    // Floating Antigravity-style "问助手 ⌘L" micro-pill on text selection (>= 2 chars).
    useEffect(() => {
        if (!enabled) {
            setPill(null);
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
            const placed = computeQuickQuotePillPosition({
                rect: extracted.rect,
                pointer: lastPointerRef.current,
                isEditableSelection: extracted.isEditableSelection,
                usePointerAnchor: selectionGestureRef.current === "pointer",
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                minTop: resolveQuickQuoteMinTop(anchorEl),
            });
            setPill({ quote: extracted.quote, left: placed.left, top: placed.top });
        };

        let timer: number | null = null;
        const scheduleUpdate = () => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(updatePillFromSelection, 30);
        };
        const onMouseDown = (event: MouseEvent) => {
            if ((event.target as Element | null)?.closest("[data-agent-selection-pill='true']")) return;
            pointerDownRef.current = { x: event.clientX, y: event.clientY };
            selectionGestureRef.current = null;
            setPill(null);
        };
        const onMouseUp = (event: MouseEvent) => {
            if ((event.target as Element | null)?.closest("[data-agent-selection-pill='true']")) return;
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
            if (event.key === "Escape") {
                setPill(null);
                return;
            }
            if (event.key === "Tab" || event.key === "Enter" || event.key === "F2") {
                setPill(null);
                return;
            }
            selectionGestureRef.current = "keyboard";
            scheduleUpdate();
        };
        const onInput = () => setPill(null);
        const onScroll = () => setPill(null);
        const onResize = () => setPill(null);
        const onWindowBlur = () => setPill(null);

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

    if (!enabled || !pill || typeof document === "undefined") return null;

    return createPortal(
        <button
            type="button"
            data-agent-selection-pill="true"
            data-testid="agent-selection-ask-pill"
            onMouseDown={(event) => {
                // Keep text selection intact and avoid blurring active editor before quote capture.
                event.preventDefault();
                event.stopPropagation();
            }}
            onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onQuoteToAssistant(pill.quote);
                setPill(null);
            }}
            className="fixed z-[var(--z-dialog-popover)] inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 text-xs font-medium shadow-lg backdrop-blur-md transition-transform hover:scale-[1.03]"
            style={{
                left: pill.left,
                top: pill.top,
                background: "var(--popover, #18181b)",
                borderColor: "var(--border, rgba(255,255,255,0.16))",
                color: "var(--popover-foreground, #ffffff)",
            }}
        >
            <Sparkles className="size-3.5 text-[var(--primary)]" />
            <span>{l("问助手", "Ask Assistant")}</span>
            <kbd className="rounded bg-black/10 px-1 py-0.5 font-mono text-[11px] opacity-75 dark:bg-white/10">
                {shortcutHint}
            </kbd>
        </button>,
        document.body,
    );
}
