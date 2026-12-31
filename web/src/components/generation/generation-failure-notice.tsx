import { AlertCircle, ArrowUpRight, CheckCircle2, Clock3, Copy, CopyPlus, Eye, Image as ImageIcon, LoaderCircle, Music2, Pencil, RefreshCw, Video } from "lucide-react";
import { useState, type ReactNode } from "react";

import { isEnglishLocale } from "@/i18n/store";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { formatGenerationDiagnostics, formatUpstreamFailureDetail, type GenerationFailureContext, type GenerationFailureExplanation } from "@/lib/generation-error";
import { resolveFailureDisplayCopy, type FailureBillingBadge, type FailureReferenceTarget } from "@/lib/generation-failure-ux";
import { getDiagnosticTraceId } from "@/services/diagnostics/client-diagnostics";

export type FailureReferenceTargetAction = FailureReferenceTarget & {
    onLocate: () => void;
};

export type FailureNoticeTone = "error" | "recovering" | "reconciling" | "neutral";

export type FailureNoticeAction = {
    label: string;
    onClick: () => void;
    icon?: ReactNode;
};

type GenerationFailureNoticeProps = {
    explanation: GenerationFailureExplanation;
    context?: GenerationFailureContext;
    compact?: boolean;
    compactShort?: boolean;
    inlineStatusBadge?: {
        tone: "error" | "neutral" | "success";
        label: string;
        ariaLabel: string;
    };
    tone?: FailureNoticeTone;
    hideUpstreamDetail?: boolean;
    onRetry?: () => void;
    retryLabel?: string;
    onOpenDetails?: () => void;
    retryDisabled?: boolean;
    summaryOnly?: boolean;
    billingBadge?: FailureBillingBadge;
    channelLabel?: string;
    stageHint?: string;
    referenceTargets?: FailureReferenceTargetAction[];
    primaryAction?: FailureNoticeAction;
    branchAction?: FailureNoticeAction;
};

export function GenerationFailureNotice({
    explanation,
    context,
    compact,
    compactShort,
    inlineStatusBadge,
    tone,
    hideUpstreamDetail,
    onRetry,
    retryLabel,
    onOpenDetails,
    retryDisabled,
    summaryOnly,
    billingBadge,
    channelLabel,
    stageHint,
    referenceTargets,
    primaryAction,
    branchAction,
}: GenerationFailureNoticeProps) {
    const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
    const resolvedTone: FailureNoticeTone = tone ?? (explanation.uncertain ? "neutral" : "error");
    const diagnostics = formatGenerationDiagnostics(explanation, { ...context, traceId: context?.traceId || getDiagnosticTraceId(context?.taskId || explanation.taskId) });
    const rawUpstreamDetail =
        hideUpstreamDetail || summaryOnly || (compact && Boolean(onOpenDetails) && explanation.moderation)
            ? ""
            : formatUpstreamFailureDetail(explanation, context);
    const displayCopy = resolveFailureDisplayCopy({
        reason: explanation.reason,
        action: explanation.action,
        upstreamDetail: rawUpstreamDetail,
        channelLabel,
    });
    const showRetry = Boolean(onRetry) && !explanation.blockManualRetry && !retryDisabled;
    const showInlineCopyDiagnostics = !summaryOnly && Boolean(diagnostics) && !(compact && Boolean(onOpenDetails));
    const retryIsPrimary = showRetry && !primaryAction && !explanation.uncertain && resolvedTone === "error" && !displayCopy.suggestSwitchChannel;
    const toneClass = resolvedTone !== "error" ? ` is-tone-${resolvedTone}` : "";
    const reassuringClass = displayCopy.isReassuringOnly ? " is-reassuring" : "";
    const copyDiagnostics = async () => {
        try {
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(diagnostics);
            } else {
                const copied = fallbackCopy(diagnostics);
                if (!copied) throw new Error("copy failed");
            }
            setCopyState("copied");
            window.setTimeout(() => setCopyState("idle"), 1600);
        } catch {
            setCopyState("failed");
            window.setTimeout(() => setCopyState("idle"), 2200);
        }
    };
    const fullReasonTitle = compactShort
        ? [displayCopy.reason, displayCopy.action, displayCopy.detail].filter(Boolean).join(" — ")
        : undefined;
    return (
        <div className={`generation-failure-notice${compact ? " is-compact" : ""}${compactShort ? " is-compact-short" : ""}${explanation.uncertain ? " is-uncertain" : ""}${toneClass}${reassuringClass}`}>
            {!summaryOnly && (inlineStatusBadge || billingBadge) ? (
                <div className="generation-failure-meta">
                    {inlineStatusBadge ? (
                        <span
                            data-node-status-badge={inlineStatusBadge.tone}
                            aria-label={inlineStatusBadge.ariaLabel}
                            className="generation-failure-status-pill"
                        >
                            <AlertCircle className="size-3 shrink-0" aria-hidden />
                            <span>{inlineStatusBadge.label}</span>
                        </span>
                    ) : null}
                    {billingBadge ? (
                        <span className="generation-failure-billing-pill">
                            <CheckCircle2 className="size-3 shrink-0" aria-hidden />
                            <span>{billingBadge.label}</span>
                        </span>
                    ) : null}
                </div>
            ) : null}
            <p className="generation-failure-reason" title={fullReasonTitle}>
                {resolvedTone === "recovering" ? (
                    <LoaderCircle className="generation-failure-status-icon is-spinning size-3.5 shrink-0" aria-hidden />
                ) : resolvedTone === "reconciling" ? (
                    <Clock3 className="generation-failure-status-icon size-3.5 shrink-0" aria-hidden />
                ) : null}
                <span>{displayCopy.reason}</span>
            </p>
            {!summaryOnly && !compactShort && displayCopy.action ? <p className="generation-failure-action">{displayCopy.action}</p> : null}
            {!summaryOnly && !compactShort && stageHint ? <p className="generation-failure-stage-hint">{stageHint}</p> : null}
            {!summaryOnly && referenceTargets?.length ? (
                <div className="generation-failure-ref-list">
                    {referenceTargets.map((target) => {
                        const badgeText = target.badgeLabel.replace(/^@/, "");
                        const cleanTitle = target.title.replace(/^@/, "").trim();
                        const showTitle = Boolean(cleanTitle && cleanTitle !== badgeText);
                        const kindIcon =
                            target.kind === "video" ? (
                                <Video className="size-3 shrink-0" aria-hidden />
                            ) : target.kind === "audio" ? (
                                <Music2 className="size-3 shrink-0" aria-hidden />
                            ) : (
                                <ImageIcon className="size-3 shrink-0" aria-hidden />
                            );
                            const isEn = isEnglishLocale();
                            const actionVerb = target.exact === false ? (isEn ? "Check" : "排查") : (isEn ? "Locate" : "定位");
                            return (
                            <button
                                key={target.nodeId}
                                type="button"
                                className="generation-failure-ref-chip"
                                title={
                                    isEn
                                        ? `${target.exact === false ? "Check related asset" : "Locate"} @${badgeText}${showTitle ? ` · ${cleanTitle}` : ""}`
                                        : (target.exact === false ? `排查关联素材 @${badgeText}${showTitle ? ` · ${cleanTitle}` : ""}` : `定位到 @${badgeText}${showTitle ? ` · ${cleanTitle}` : ""}`)
                                }
                                onClick={(event) => {
                                    event.stopPropagation();
                                    target.onLocate();
                                }}
                                onMouseDown={(event) => event.stopPropagation()}
                            >
                                <span className="generation-failure-ref-thumb" aria-hidden>
                                    {target.kind !== "audio" && (target.storageKey || target.previewUrl) ? (
                                        <CachedResourceImage
                                            storageKey={target.storageKey}
                                            src={target.previewUrl}
                                            previewSize={128}
                                            eager
                                            alt=""
                                            className="size-full object-cover"
                                            fallback={kindIcon}
                                        />
                                    ) : (
                                        kindIcon
                                    )}
                                </span>
                                <span className="generation-failure-ref-label">
                                    <span>{actionVerb} @{badgeText}</span>
                                    {showTitle ? <span className="generation-failure-ref-title"> · {cleanTitle}</span> : null}
                                </span>
                                <ArrowUpRight className="size-3 shrink-0 opacity-65" aria-hidden />
                            </button>
                        );
                    })}
                </div>
            ) : null}
            {!compactShort && displayCopy.detail ? <p className="generation-failure-upstream">{displayCopy.detail}</p> : null}
            <div className="generation-failure-actions">
                {primaryAction ? (
                    <button
                        type="button"
                        className="generation-failure-button is-primary"
                        style={{
                            background: "var(--control-check-bg)",
                            color: "var(--control-check-fg)",
                        }}
                        onClick={(event) => {
                            event.stopPropagation();
                            primaryAction.onClick();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        {primaryAction.icon ?? <Pencil className="size-3.5 shrink-0" aria-hidden />}
                        {primaryAction.label}
                    </button>
                ) : null}
                {showRetry ? (
                    <button
                        type="button"
                        className={`generation-failure-button${retryIsPrimary ? " is-primary" : ""}`}
                        style={
                            retryIsPrimary
                                ? {
                                      background: "var(--control-check-bg)",
                                      color: "var(--control-check-fg)",
                                  }
                                : undefined
                        }
                        onClick={(event) => {
                            event.stopPropagation();
                            onRetry?.();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        <RefreshCw className="size-3.5 shrink-0" aria-hidden />
                        {retryLabel || (isEnglishLocale() ? "Regenerate" : "重新生成")}
                    </button>
                ) : null}
                {branchAction ? (
                    <button
                        type="button"
                        className="generation-failure-button"
                        onClick={(event) => {
                            event.stopPropagation();
                            branchAction.onClick();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        <CopyPlus className="size-3.5 shrink-0" aria-hidden />
                        {branchAction.label}
                    </button>
                ) : null}
                {onOpenDetails ? (
                    <button
                        type="button"
                        className="generation-failure-button"
                        onClick={(event) => {
                            event.stopPropagation();
                            onOpenDetails();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        <Eye className="size-3.5 shrink-0" aria-hidden />
                        {isEnglishLocale()
                            ? (explanation.uncertain ? "Check task status" : "View details")
                            : (explanation.uncertain ? "查看原任务" : "查看详情")}
                    </button>
                ) : null}
                {showInlineCopyDiagnostics ? (
                    <button
                        type="button"
                        className="generation-failure-button"
                        onClick={(event) => {
                            event.stopPropagation();
                            void copyDiagnostics();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        <Copy className="size-3.5 shrink-0" aria-hidden />
                        {isEnglishLocale()
                            ? (copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy diagnostics")
                            : (copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制排查信息")}
                    </button>
                ) : null}
            </div>
        </div>
    );
}

function fallbackCopy(value: string) {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
}
