import { Crop, Film, Quote, UserRound, X } from "lucide-react";

import {
    formatNormalizedRegionLabel,
    formatQuoteTimestamp,
    type AssistantComposerQuote,
} from "@/lib/canvas/canvas-agent-quote";

type Props = {
    quotes: AssistantComposerQuote[];
    onRemove: (id: string) => void;
};

function QuoteKindIcon({ kind }: { kind: AssistantComposerQuote["kind"] }) {
    if (kind === "image-region") return <Crop className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
    if (kind === "video-frame" || kind === "timeline") return <Film className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
    if (kind === "entity") return <UserRound className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
    return <Quote className="size-3 shrink-0 opacity-75" aria-hidden="true" />;
}

export function CanvasAssistantQuoteChips({ quotes, onRemove }: Props) {
    if (!quotes.length) return null;
    return (
        <div
            data-testid="assistant-quote-chips"
            className="flex flex-wrap items-center gap-1.5 px-2.5 pt-2 pb-1"
            role="list"
            aria-label="已引用的上下文片段"
        >
            {quotes.map((quote) => {
                const detail = quote.excerpt
                    ? quote.excerpt.replace(/\s+/g, " ").trim()
                    : quote.region
                      ? formatNormalizedRegionLabel(quote.region)
                      : typeof quote.timestampSec === "number"
                        ? formatQuoteTimestamp(quote.timestampSec)
                        : "";
                const fullTooltip = [quote.sourceLabel, detail].filter(Boolean).join("： ");
                return (
                    <span
                        key={quote.id}
                        role="listitem"
                        data-testid="assistant-quote-chip"
                        title={fullTooltip}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-tight"
                        style={{
                            borderColor: "var(--border)",
                            background: "color-mix(in srgb, var(--primary) 9%, transparent)",
                            color: "var(--foreground)",
                        }}
                    >
                        <QuoteKindIcon kind={quote.kind} />
                        <span className="max-w-[135px] shrink-0 truncate font-medium">{quote.sourceLabel}</span>
                        {detail ? (
                            <span className="min-w-0 flex-1 truncate opacity-75">{detail}</span>
                        ) : null}
                        <button
                            type="button"
                            aria-label={`移除引用：${quote.sourceLabel}`}
                            onClick={() => onRemove(quote.id)}
                            className="ml-0.5 grid size-4 shrink-0 place-items-center rounded hover:bg-black/10 dark:hover:bg-white/15"
                        >
                            <X className="size-3" />
                        </button>
                    </span>
                );
            })}
        </div>
    );
}
