import { MessageSquarePlus, X } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

import {
    formatQuoteTimestamp,
    type NormalizedMediaRegion,
} from "@/lib/canvas/canvas-agent-quote";

type Props = {
    sourceLabel: string;
    timestampSec?: number;
    region?: NormalizedMediaRegion;
    comment: string;
    onCommentChange: (value: string) => void;
    busy: boolean;
    quoteShortcutHint?: string;
    box: { left: number; top: number; width: number; height: number };
    containerWidth: number;
    containerHeight: number;
    dataAttrName: "data-stage-capture-actions" | "data-region-actions";
    actionsTestId: string;
    submitTestId: string;
    onSubmit: (autoSend: boolean) => void;
    onClear: () => void;
};

const POPOVER_WIDTH = 340;
const POPOVER_HEIGHT = 96;

/**
 * Antigravity-style floating inline comment composer anchored to a drawn region box.
 * Always queues the cropped quote + optional comment into the right-hand BeefTV Agent
 * composer so users can accumulate multiple region comments before sending.
 */
export function RegionInlineCommentPopover({
    sourceLabel,
    timestampSec,
    region,
    comment,
    onCommentChange,
    busy,
    quoteShortcutHint = "⌘L",
    box,
    containerWidth,
    containerHeight,
    dataAttrName,
    actionsTestId,
    submitTestId,
    onSubmit,
    onClear,
}: Props) {
    const inputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            inputRef.current?.focus();
        }, 0);
        return () => window.clearTimeout(timer);
    }, []);

    const safeWidth = Math.max(320, containerWidth || 640);
    const safeHeight = Math.max(200, containerHeight || 400);
    const left = Math.max(12, Math.min(box.left, safeWidth - POPOVER_WIDTH - 12));
    const belowTop = box.top + box.height + 10;
    const aboveTop = box.top - POPOVER_HEIGHT - 10;
    const top = belowTop + POPOVER_HEIGHT <= safeHeight - 8
        ? belowTop
        : aboveTop >= 8
            ? aboveTop
            : Math.max(8, safeHeight - POPOVER_HEIGHT - 8);

    const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.stopPropagation();
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            onSubmit(false);
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            onClear();
        }
    };

    const markerProps = { [dataAttrName]: "true" };

    return (
        <div
            {...markerProps}
            data-testid={actionsTestId}
            data-canvas-keyboard-scope="true"
            className="absolute z-40 flex w-[340px] max-w-[calc(100%-24px)] flex-col gap-2 rounded-xl border border-white/15 bg-neutral-950/95 p-2.5 text-xs text-white shadow-2xl backdrop-blur-md"
            style={{ left, top }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="flex items-center gap-1.5 text-[12px] leading-[18px]">
                <MessageSquarePlus className="size-3.5 shrink-0 text-sky-400" />
                <span className="min-w-0 flex-1 truncate font-medium text-white/95" title={sourceLabel}>
                    {sourceLabel}
                </span>
                {typeof timestampSec === "number" && Number.isFinite(timestampSec) ? (
                    <span
                        className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[11px] text-amber-300"
                        style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                        {formatQuoteTimestamp(timestampSec)}
                    </span>
                ) : null}
                <button
                    type="button"
                    aria-label="取消框选"
                    onClick={onClear}
                    className="grid size-6 shrink-0 place-items-center rounded-md text-white/70 transition hover:bg-white/10 hover:text-white"
                >
                    <X className="size-3.5" />
                </button>
            </div>

            <div className="flex items-center gap-1.5">
                <input
                    ref={inputRef}
                    type="text"
                    data-testid="region-inline-comment-input"
                    value={comment}
                    disabled={busy}
                    onChange={(e) => onCommentChange(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="写下修改意见，回车加入右侧对话…"
                    aria-label="框选区域修改意见"
                    className="h-8 min-w-0 flex-1 rounded-lg border border-white/15 bg-white/8 px-2.5 text-[13px] text-white placeholder:text-white/45 focus:border-sky-400 focus:outline-none disabled:opacity-60"
                />
                <button
                    type="button"
                    data-testid={submitTestId}
                    disabled={busy}
                    title={`添加评论到右侧输入框（${quoteShortcutHint}），可继续框选多处后一起发送`}
                    onClick={() => onSubmit(false)}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-sky-500 px-3 text-xs font-medium text-white transition hover:bg-sky-400 disabled:opacity-50"
                >
                    <MessageSquarePlus className="size-3.5" />
                    <span>{busy ? "截取中…" : "评论"}</span>
                </button>
            </div>
        </div>
    );
}
