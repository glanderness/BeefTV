import { Crop, Film, Loader2, MessageSquareText, Quote, RotateCcw, UserRound, X } from "lucide-react";
import { useEffect, useState } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import {
    formatNormalizedRegionLabel,
    formatQuoteTimestamp,
    type AssistantComposerQuote,
} from "@/lib/canvas/canvas-agent-quote";
import { resourceStorageKey } from "@/services/api/resources";
import type { PendingAssistantUpload } from "./canvas-assistant-attachments";

type Props = {
    quotes: AssistantComposerQuote[];
    pendingUploads?: readonly PendingAssistantUpload[];
    onRetryUpload?: (upload: PendingAssistantUpload) => void;
    onRemove: (id: string) => void;
};

function QuoteKindIcon({ kind }: { kind: AssistantComposerQuote["kind"] }) {
    if (kind === "image-region") return <Crop className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
    if (kind === "video-frame" || kind === "timeline") return <Film className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
    if (kind === "entity") return <UserRound className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
    return <Quote className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
}

function QuoteVisualThumb({
    file,
    resourceId,
    alt,
    busy,
    hasError,
}: {
    file?: File;
    resourceId?: string;
    alt: string;
    busy: boolean;
    hasError: boolean;
}) {
    const [blobUrl, setBlobUrl] = useState("");
    useEffect(() => {
        if (!file || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
            setBlobUrl("");
            return;
        }
        const url = URL.createObjectURL(file);
        setBlobUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [file]);

    const storageKey = resourceId ? resourceStorageKey(resourceId) : "";
    return (
        <span className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-[6px] border border-white/10 bg-black/25">
            {blobUrl ? (
                <img src={blobUrl} alt={alt} className="size-full object-contain" />
            ) : storageKey ? (
                <CachedResourceImage
                    eager
                    storageKey={storageKey}
                    src=""
                    alt={alt}
                    className="size-full object-contain"
                    fallback={<Crop className="size-3.5 opacity-60" aria-hidden="true" />}
                />
            ) : (
                <Crop className="size-3.5 opacity-60" aria-hidden="true" />
            )}
            {busy ? (
                <span
                    aria-label="正在保存框选截图"
                    className="absolute inset-0 grid place-items-center bg-black/48"
                >
                    <Loader2 className="size-3.5 animate-spin text-white" aria-hidden="true" />
                </span>
            ) : hasError ? (
                <span
                    aria-label="截图保存失败"
                    className="absolute inset-0 grid place-items-center bg-red-950/65 text-red-200"
                >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                </span>
            ) : null}
        </span>
    );
}

export function CanvasAssistantQuoteChips({ quotes, pendingUploads, onRetryUpload, onRemove }: Props) {
    if (!quotes.length) return null;
    const uploadByQuoteId = new Map<string, PendingAssistantUpload>();
    for (const item of pendingUploads || []) {
        if (item.quoteId) uploadByQuoteId.set(item.quoteId, item);
    }

    return (
        <div
            data-testid="assistant-quote-chips"
            className="flex flex-wrap items-center gap-1.5"
            role="list"
            aria-label="已引用的上下文片段"
        >
            {quotes.map((quote) => {
                const linkedUpload = uploadByQuoteId.get(quote.id);
                const hasVisual = Boolean(linkedUpload || quote.attachmentResourceId);
                const metaLine = [
                    typeof quote.timestampSec === "number" ? formatQuoteTimestamp(quote.timestampSec) : "",
                    quote.excerpt ? quote.excerpt.replace(/\s+/g, " ").trim() : "",
                ]
                    .filter(Boolean)
                    .join(" · ");
                const commentText = quote.comment?.replace(/\s+/g, " ").trim() || "";
                const fullTooltip = [
                    quote.sourceLabel,
                    typeof quote.timestampSec === "number" ? formatQuoteTimestamp(quote.timestampSec) : "",
                    quote.region ? formatNormalizedRegionLabel(quote.region) : "",
                    quote.excerpt ? quote.excerpt.replace(/\s+/g, " ").trim() : "",
                    commentText ? `评论：${commentText}` : "",
                ].filter(Boolean).join(" · ");

                if (hasVisual) {
                    const busy = Boolean(linkedUpload?.busy);
                    const hasError = Boolean(linkedUpload && !linkedUpload.busy && linkedUpload.error);
                    return (
                        <div
                            key={quote.id}
                            role="listitem"
                            data-testid="assistant-quote-chip"
                            data-quote-visual="true"
                            title={fullTooltip}
                            className="group inline-flex max-w-full items-center gap-2 rounded-[10px] border py-1 pl-1 pr-1.5 text-xs"
                            style={{
                                borderColor: hasError ? "var(--destructive, #ef4444)" : "var(--border)",
                                background: "color-mix(in srgb, var(--muted) 72%, transparent)",
                                color: "var(--foreground)",
                            }}
                        >
                            <QuoteVisualThumb
                                file={linkedUpload?.file}
                                resourceId={quote.attachmentResourceId}
                                alt={quote.sourceLabel}
                                busy={busy}
                                hasError={hasError}
                            />
                            <div className="flex min-w-0 max-w-[180px] flex-col gap-0.5 leading-tight">
                                <span className="truncate text-[12px] font-medium">{quote.sourceLabel}</span>
                                <span
                                    className="truncate text-[11px] opacity-70"
                                    style={{ fontVariantNumeric: "tabular-nums" }}
                                >
                                    {hasError
                                        ? (linkedUpload?.error || "截图保存失败")
                                        : (commentText || metaLine || (busy ? "保存中…" : "局部画面"))}
                                </span>
                            </div>
                            {hasError && linkedUpload && onRetryUpload ? (
                                <button
                                    type="button"
                                    aria-label="重试上传"
                                    onClick={() => onRetryUpload(linkedUpload)}
                                    className="inline-flex h-5 shrink-0 items-center rounded px-1.5 text-[11px] font-medium hover:bg-black/10 dark:hover:bg-white/15"
                                >
                                    重试
                                </button>
                            ) : null}
                            <button
                                type="button"
                                aria-label={`移除引用：${quote.sourceLabel}`}
                                onClick={() => onRemove(quote.id)}
                                className="grid size-5 shrink-0 place-items-center rounded-md opacity-60 transition-opacity hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                            >
                                <X className="size-3" />
                            </button>
                        </div>
                    );
                }

                if (commentText) {
                    return (
                        <div
                            key={quote.id}
                            role="listitem"
                            data-testid="assistant-quote-chip"
                            data-quote-comment="true"
                            title={fullTooltip}
                            className="inline-flex max-w-full items-start gap-2 rounded-[10px] border px-2.5 py-1.5 text-xs"
                            style={{
                                borderColor: "var(--border)",
                                background: "color-mix(in srgb, var(--muted) 72%, transparent)",
                                color: "var(--foreground)",
                            }}
                        >
                            <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                            <div className="flex min-w-0 max-w-[240px] flex-col gap-0.5 leading-snug">
                                <span className="truncate text-[11px] opacity-70">
                                    {quote.sourceLabel}
                                    {metaLine ? ` · “${metaLine}”` : ""}
                                </span>
                                <span className="truncate text-[12px] font-medium">{commentText}</span>
                            </div>
                            <button
                                type="button"
                                aria-label={`移除评论：${quote.sourceLabel}`}
                                onClick={() => onRemove(quote.id)}
                                className="grid size-5 shrink-0 place-items-center rounded-md opacity-60 transition-opacity hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                            >
                                <X className="size-3" />
                            </button>
                        </div>
                    );
                }

                return (
                    <span
                        key={quote.id}
                        role="listitem"
                        data-testid="assistant-quote-chip"
                        title={fullTooltip}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs leading-5"
                        style={{
                            borderColor: "var(--border)",
                            background: "color-mix(in srgb, var(--muted) 72%, transparent)",
                            color: "var(--foreground)",
                        }}
                    >
                        <QuoteKindIcon kind={quote.kind} />
                        <span className="max-w-[135px] shrink-0 truncate font-medium">{quote.sourceLabel}</span>
                        {metaLine ? (
                            <span className="min-w-0 flex-1 truncate opacity-70">{metaLine}</span>
                        ) : null}
                        <button
                            type="button"
                            aria-label={`移除引用：${quote.sourceLabel}`}
                            onClick={() => onRemove(quote.id)}
                            className="ml-0.5 grid size-4 shrink-0 place-items-center rounded-full opacity-65 transition-opacity hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                        >
                            <X className="size-3" />
                        </button>
                    </span>
                );
            })}
        </div>
    );
}
