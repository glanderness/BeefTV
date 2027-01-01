import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Button as RACButton } from "react-aria-components";

import { Tooltip } from "@/components/ui/base/tooltip";
import { l, useI18n } from "@/i18n";
import { formatInlineCostEstimate, type InlineCostDisplay } from "@/lib/generation-cost-estimate";
import { cn } from "@/lib/utils";
import { estimateGenerationCost, type CostEstimate, type CostEstimateTarget, type GenerationCostEstimate } from "@/services/api/cost-estimate";

export type CostEstimateFetcher = (targets: CostEstimateTarget[], signal?: AbortSignal) => Promise<GenerationCostEstimate>;

const UNAVAILABLE_OFFICIAL_BASIS = "暂时没拉到价格，仍可直接提交（按官方当前价格扣费）；想先确认价格可稍后再试";

function unavailableOfficialEstimate(): CostEstimate {
    // Keep canonical Chinese in state so formatInlineCostEstimate localizes dynamically on locale switches.
    return {
        amount: null,
        unavailable: true,
        label: "暂未显示报价",
        basis: UNAVAILABLE_OFFICIAL_BASIS,
        text: UNAVAILABLE_OFFICIAL_BASIS,
    };
}

function isOfficialModelKey(modelKey: string): boolean {
    return modelKey.trim().startsWith("beeftv::");
}

export function useGenerationCostEstimateState(
    target: CostEstimateTarget | null,
    options?: {
        debounceMs?: number;
        fetcher?: CostEstimateFetcher;
        refreshKey?: string | number;
        isOfficial?: boolean;
    },
) {
    const targetKey = useMemo(() => (target ? JSON.stringify(target) : ""), [target]);
    const debounceMs = options?.debounceMs ?? (target?.kind === "audio" ? 220 : 60);
    const fetcherRef = useRef<CostEstimateFetcher>(options?.fetcher ?? estimateGenerationCost);
    fetcherRef.current = options?.fetcher ?? estimateGenerationCost;
    const refreshKey = options?.refreshKey ?? "";
    const isOfficialOverride = options?.isOfficial;
    const requestKey = targetKey ? `${targetKey}::${String(refreshKey)}::${String(isOfficialOverride ?? "")}` : "";
    const [state, setState] = useState<{ requestKey: string; modelKey?: string; estimate: CostEstimate | null }>({ requestKey: "", estimate: null });

    useEffect(() => {
        if (!targetKey || !requestKey) {
            setState({ requestKey: "", estimate: null });
            return;
        }
        const parsed = JSON.parse(targetKey) as CostEstimateTarget;
        const official = isOfficialOverride ?? isOfficialModelKey(parsed.modelKey);
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void fetcherRef.current([parsed], controller.signal)
                .then((result) => {
                    if (controller.signal.aborted) return;
                    const first = Array.isArray(result?.items) ? (result.items[0] ?? null) : null;
                    setState({
                        requestKey,
                        modelKey: parsed.modelKey,
                        estimate: first ?? (official ? unavailableOfficialEstimate() : null),
                    });
                })
                .catch(() => {
                    if (controller.signal.aborted) return;
                    setState({
                        requestKey,
                        modelKey: parsed.modelKey,
                        estimate: official ? unavailableOfficialEstimate() : null,
                    });
                });
        }, debounceMs);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [debounceMs, isOfficialOverride, requestKey, targetKey]);

    const current = Boolean(requestKey) && requestKey === state.requestKey;
    return {
        estimate: current ? state.estimate : null,
        previousEstimate: !current && target?.modelKey && target.modelKey === state.modelKey ? state.estimate : null,
        loading: Boolean(requestKey) && !current,
    };
}

export function GenerationCostLabel({
    display,
    className,
    style,
}: {
    display: InlineCostDisplay;
    className?: string;
    style?: CSSProperties;
}) {
    useI18n();
    return (
        <Tooltip title={display.tooltip} delay={150}>
            <RACButton
                data-testid="generation-cost-badge"
                data-unavailable={display.unavailable ? "true" : undefined}
                aria-label={`${l("价格预估：", "Est. cost: ")}${display.tooltip}`}
                className={cn(
                    "inline-flex shrink-0 cursor-default select-none items-center whitespace-nowrap border-0 bg-transparent p-0 tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    display.unavailable && "text-muted-foreground",
                    className,
                )}
                style={style}
            >
                <span>{display.label}</span>
            </RACButton>
        </Tooltip>
    );
}

export function GenerationCostBadge({
    target,
    hideVariableRate,
    refreshKey,
    fetcher,
    isOfficial,
    className,
    style,
}: {
    target: CostEstimateTarget | null;
    hideVariableRate?: boolean;
    refreshKey?: string | number;
    fetcher?: CostEstimateFetcher;
    isOfficial?: boolean;
    className?: string;
    style?: CSSProperties;
}) {
    const { locale } = useI18n();
    const { estimate } = useGenerationCostEstimateState(target, { fetcher, refreshKey, isOfficial });
    const display = useMemo(() => formatInlineCostEstimate(estimate, { hideVariableRate }), [estimate, hideVariableRate, locale]);
    if (!display) return null;
    return <GenerationCostLabel display={display} className={className} style={style} />;
}
