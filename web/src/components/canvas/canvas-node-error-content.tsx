import { Download, UserRound } from "lucide-react";
import { useContext, useMemo } from "react";

import { useI18n } from "@/i18n";
import { GenerationFailureNotice, type FailureReferenceTargetAction } from "@/components/generation/generation-failure-notice";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { isTeamBillingFailureMessage } from "@/services/api/beeftv-connection";
import { canRecoverManagedToolNode, isVideoSubtitleEraseNode } from "@/lib/canvas/canvas-ai-upscale-task";
import { canRecoverOrRetryDepthCapture } from "@/lib/canvas/canvas-depth-capture";
import { applyPrimaryImageHistoryItem, resolveCanvasNodeImageHistory } from "@/lib/canvas/canvas-image-history";
import { authoritativeNodeOutcome } from "@/lib/canvas/canvas-node-failure-state";
import { canvasNodeFailureView } from "@/lib/canvas/canvas-node-failure-view";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { formatUpstreamFailureDetail } from "@/lib/generation-error";
import { matchFailureReferenceTargets } from "@/lib/canvas/canvas-generation-failure-ux";
import {
    isCreativeInputFailureCategory,
    resolveFailureBillingBadge,
    resolveFailureChannelLabel,
    resolveModerationStageHint,
} from "@/lib/generation-failure-ux";
import { useConfigStore } from "@/stores/use-config-store";
import { isFileUploadOverlayActive } from "@/lib/canvas/canvas-file-upload";
import { usesCanvasCustomNodeContent } from "@/lib/canvas/canvas-node-content-policy";
import { isRetrievableActive, isTaskOutcomeReconciling, nodeBadgeFromOutcome, readNodeTaskOutcome } from "@/lib/task-outcome";
import { canvasNodeDiagnosticContext } from "@/services/diagnostics/canvas-media-diagnostics";
import { useAssetStore } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import { CanvasNodeGraphContext } from "./canvas-node-graph-context";
import { CanvasNodeGenerationProgress, isActiveBackgroundProgressNode } from "./canvas-node-generation-progress";
import { CanvasHistoryRestoreAction } from "./canvas-node-history-stack";

export type CanvasNodeErrorContentProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    readOnly?: boolean;
    mentionReferences?: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    onReloadResource?: (node: CanvasNodeData) => void;
    onOpenTaskDetails?: (node: CanvasNodeData) => void;
};

const EMPTY_NODES: CanvasNodeData[] = [];
const EMPTY_REFERENCES: CanvasResourceReference[] = [];

const INLINE_SHORT_ERROR_NODE_TYPES: ReadonlySet<string> = new Set([
    CanvasNodeType.Audio,
    CanvasNodeType.Image,
    CanvasNodeType.Video,
    CanvasNodeType.Text,
]);

/** Single source of truth for suppressing the outer corner badge and rendering it inline on short error cards. */
export function resolveInlineShortErrorBadge(
    node: CanvasNodeData,
    options?: { isEditingContent?: boolean; isBatchRoot?: boolean },
) {
    if (
        node.height > 160 ||
        node.metadata?.status !== "error" ||
        !INLINE_SHORT_ERROR_NODE_TYPES.has(node.type) ||
        options?.isBatchRoot ||
        Boolean(node.metadata?.batchRootId) ||
        isFileUploadOverlayActive(node.metadata) ||
        usesCanvasCustomNodeContent(node, Boolean(options?.isEditingContent)) ||
        isActiveBackgroundProgressNode(node)
    ) {
        return undefined;
    }
    const failureView = canvasNodeFailureView(node);
    if (failureView.cardSubmissionUncertain) return undefined;
    const resolvedOutcome = authoritativeNodeOutcome(node.metadata) ?? readNodeTaskOutcome(node.metadata);
    const taskStage = node.metadata?.taskStage?.trim() || "";
    if (
        resolvedOutcome?.phase === "fetching" ||
        resolvedOutcome?.phase === "retrievable" ||
        resolvedOutcome?.reason === "result_target_unavailable" ||
        isRetrievableActive(resolvedOutcome, taskStage) ||
        isTaskOutcomeReconciling(resolvedOutcome)
    ) {
        return undefined;
    }
    const badge = nodeBadgeFromOutcome(failureView.outcome, node.metadata?.status, {
        stage: node.metadata?.taskStage,
        resultPending: failureView.canReload,
    });
    return badge?.tone === "error" ? badge : undefined;
}

export function resolveCanvasNodeBackgroundProgress(node: CanvasNodeData, readOnly?: boolean) {
    const batchChild = Boolean(node.metadata?.batchRootId);
    const localDepthAction = canRecoverOrRetryDepthCapture(node);
    const subtitleEraseNode = isVideoSubtitleEraseNode(node);
    const managedToolAction = Boolean(node.metadata?.workflowOperation?.id.endsWith(".ai-upscale") || subtitleEraseNode);
    const active = !batchChild && !localDepthAction && !managedToolAction && isActiveBackgroundProgressNode(node);
    return {
        active,
        canReload: active && !readOnly && canvasNodeFailureView(node).canReload,
    };
}

export function CanvasNodeErrorContent({
    node,
    theme,
    readOnly = false,
    mentionReferences = EMPTY_REFERENCES,
    onRetry,
    onReloadResource,
    onOpenTaskDetails,
}: CanvasNodeErrorContentProps) {
    const { l } = useI18n();
    const { updateNode, restorePreviousHistoryImage, duplicate, focusNode, editGenerationInput, canEditGenerationInput } = useCanvasNodeActions();
    const { getUpstreamNodes, getNode } = useContext(CanvasNodeGraphContext);
    const failureView = canvasNodeFailureView(node);
    const explanation = failureView.explanation;
    const batchChild = Boolean(node.metadata?.batchRootId);
    const localDepthAction = canRecoverOrRetryDepthCapture(node);
    const subtitleEraseNode = isVideoSubtitleEraseNode(node);
    const managedToolAction = Boolean(node.metadata?.workflowOperation?.id.endsWith(".ai-upscale") || subtitleEraseNode);
    const managedToolQueryOnly = canRecoverManagedToolNode(node);
    const showUnifiedBackgroundProgress = !batchChild && !localDepthAction && !managedToolAction && isActiveBackgroundProgressNode(node);
    const canReload = !readOnly && failureView.canReload;
    const retryBlocked = managedToolQueryOnly ? false : failureView.retryBlocked;
    const submissionUncertain = failureView.cardSubmissionUncertain;

    const diagnosticContext = useMemo(
        () => ({
            ...canvasNodeDiagnosticContext(node),
            model: node.metadata?.model,
            createdAt: node.metadata?.taskCreatedAt,
            stage: node.metadata?.taskStage,
            providerRequestId: node.metadata?.taskProviderRequestId,
            failureDiagnostics: node.metadata?.taskFailureDiagnostics,
            errorSummary: node.metadata?.generationErrorSummary,
            providerCode: node.metadata?.generationProviderCode,
            completedAt: node.metadata?.taskCompletedAt,
            updatedAt: node.metadata?.taskUpdatedAt,
        }),
        [node],
    );

    const directUpstream = getUpstreamNodes?.(node.id) ?? EMPTY_NODES;
    const originId = node.metadata?.generatedFromNodeId;
    const originNode = originId ? getNode?.(originId) : undefined;
    const originUpstream = originId && originId !== node.id ? getUpstreamNodes?.(originId) ?? EMPTY_NODES : EMPTY_NODES;
    const candidateUpstream = useMemo(() => {
        const list = [...directUpstream, ...originUpstream];
        if (
            originNode &&
            (originNode.type === CanvasNodeType.Image || originNode.type === CanvasNodeType.Video || originNode.type === CanvasNodeType.Audio) &&
            !list.some((item) => item.id === originNode.id)
        ) {
            list.push(originNode);
        }
        return list;
    }, [directUpstream, originNode, originUpstream]);

    const config = useConfigStore((state) => state.config);
    const channelLabel = useMemo(
        () => resolveFailureChannelLabel(config, node.metadata?.model),
        [config, node.metadata?.model],
    );
    const billingBadge = useMemo(
        () =>
            resolveFailureBillingBadge({
                explanation,
                outcome: authoritativeNodeOutcome(node.metadata),
                taskId: node.metadata?.taskId,
                isLocalTool: localDepthAction || managedToolAction,
            }),
        [explanation, localDepthAction, managedToolAction, node.metadata],
    );

    const stageHint = useMemo(() => resolveModerationStageHint(explanation), [explanation]);

    const upstreamDetail = useMemo(
        () => (batchChild ? "" : formatUpstreamFailureDetail(explanation, diagnosticContext)),
        [batchChild, diagnosticContext, explanation],
    );

    const referenceTargets = useMemo<FailureReferenceTargetAction[] | undefined>(() => {
        if (batchChild || submissionUncertain || !focusNode) return undefined;
        const matched = matchFailureReferenceTargets({
            explanation,
            upstreamDetail,
            mentionReferences,
            upstreamNodes: candidateUpstream,
        });
        if (!matched.length) return undefined;
        return matched.map((target) => ({
            ...target,
            onLocate: () => focusNode(target.nodeId),
        }));
    }, [batchChild, candidateUpstream, explanation, focusNode, mentionReferences, submissionUncertain, upstreamDetail]);

    const canOfferInputActions =
        !readOnly &&
        !batchChild &&
        !canReload &&
        !submissionUncertain &&
        !localDepthAction &&
        !managedToolAction &&
        isCreativeInputFailureCategory(explanation.category);

    const resolvedOutcome = authoritativeNodeOutcome(node.metadata) ?? readNodeTaskOutcome(node.metadata);
    const taskStage = node.metadata?.taskStage?.trim() || "";
    const activeRetrieve = isRetrievableActive(resolvedOutcome, taskStage);
    const noticeTone =
        resolvedOutcome?.phase === "fetching" || activeRetrieve
            ? "recovering"
            : resolvedOutcome?.phase === "retrievable" || resolvedOutcome?.reason === "result_target_unavailable"
              ? "neutral"
              : isTaskOutcomeReconciling(resolvedOutcome) || submissionUncertain
                ? "reconciling"
                : "error";

    const canEditPrompt = canEditGenerationInput ? canEditGenerationInput(node) : true;
    const primaryAction = canReload && onReloadResource
        ? {
              label: l("继续取回", "Resume fetch"),
              icon: <Download className="size-3.5 shrink-0" aria-hidden />,
              onClick: () => onReloadResource(node),
          }
        : canOfferInputActions && editGenerationInput && canEditPrompt
          ? { label: l("修改提示词", "Edit prompt"), onClick: () => editGenerationInput(node) }
          : undefined;
    const branchAction = canOfferInputActions && duplicate
        ? { label: l("复制分支", "Duplicate branch"), onClick: () => duplicate(node) }
        : undefined;

    const beefAccount = useOptionalBeefTVConnection();
    const canOfferSwitchPersonalWallet =
        !readOnly &&
        Boolean(beefAccount?.connection?.activeTeamId) &&
        isTeamBillingFailureMessage([
            explanation.reason,
            explanation.action,
            upstreamDetail,
            diagnosticContext.errorSummary,
            diagnosticContext.failureDiagnostics?.summary,
        ].filter(Boolean).join(" "));

    if (showUnifiedBackgroundProgress) {
        return (
            <CanvasNodeGenerationProgress
                node={node}
                theme={theme}
                readOnly={readOnly}
                canReload={canReload}
                onReloadResource={onReloadResource}
                onOpenTaskDetails={onOpenTaskDetails}
            />
        );
    }

    const isShortCard = node.height <= 160;
    const inlineStatusBadge = resolveInlineShortErrorBadge(node);
    return (
        <div
            data-canvas-no-zoom
            data-canvas-wheel-scroll
            data-canvas-live-scale
            data-compact-short={isShortCard ? "true" : undefined}
            className={`canvas-node-error-content flex max-w-[320px] flex-col items-center overflow-y-auto text-center ${isShortCard ? "gap-1 px-2.5 py-1.5" : "gap-1.5 px-3 pb-2 pt-6"}`}
            style={{
                boxSizing: "border-box",
                width: `min(320px, calc(${Math.max(1, node.width)}px * var(--canvas-live-scale, 1)))`,
                maxHeight: `calc(${Math.max(1, node.height)}px * var(--canvas-live-scale, 1))`,
                transform: "scale(var(--canvas-live-inverse-scale, 1))",
                transformOrigin: "center center",
            }}
        >
            <div className="my-auto w-full" style={{ color: theme.node.text }}>
                <GenerationFailureNotice
                    compact
                    compactShort={isShortCard}
                    inlineStatusBadge={inlineStatusBadge}
                    tone={noticeTone}
                    hideUpstreamDetail={noticeTone !== "error"}
                    summaryOnly={batchChild}
                    explanation={explanation}
                    context={diagnosticContext}
                    billingBadge={billingBadge}
                    channelLabel={channelLabel}
                    stageHint={stageHint}
                    referenceTargets={referenceTargets}
                    primaryAction={primaryAction}
                    branchAction={branchAction}
                    onOpenDetails={node.metadata?.taskId && onOpenTaskDetails ? () => onOpenTaskDetails(node) : undefined}
                    retryDisabled={retryBlocked}
                    onRetry={!readOnly && !retryBlocked && onRetry ? () => onRetry(node) : undefined}
                    retryLabel={
                        failureView.recoveryRoute === "history"
                            ? l("生成历史", "History")
                            : managedToolQueryOnly
                              ? l("取回原结果", "Fetch result")
                              : managedToolAction
                                ? subtitleEraseNode
                                    ? l("重新配置", "Reconfigure")
                                    : l("重试未提交项", "Retry unsent")
                                : localDepthAction && node.metadata?.taskStatus === "succeeded"
                                  ? l("恢复结果", "Restore result")
                                  : node.metadata?.isBatchRoot
                                    ? l("重新生成失败项", "Retry failed")
                                    : l("重新生成", "Regenerate")
                    }
                />
            </div>
            {canOfferSwitchPersonalWallet ? (
                <button
                    type="button"
                    disabled={beefAccount?.busy}
                    className="inline-flex h-7 items-center gap-1.5 rounded-[var(--r-md)] border px-2.5 text-xs font-medium transition-colors"
                    style={{
                        borderColor: theme.node.stroke,
                        background: theme.toolbar.itemHover,
                        color: theme.node.text,
                    }}
                    onClick={(event) => {
                        event.stopPropagation();
                        void beefAccount?.switchActiveSpace("");
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                >
                    <UserRound className="size-3.5" aria-hidden="true" />
                    {l("切回个人空间", "Switch to personal")}
                </button>
            ) : null}
            {!canReload && !readOnly ? (
                <CanvasHistoryRestoreAction
                    node={node}
                    theme={theme}
                    onRestore={
                        restorePreviousHistoryImage
                            ? (target) => {
                                  void restorePreviousHistoryImage(target.id);
                              }
                            : updateNode
                              ? (target) =>
                                    updateNode(target.id, (current) => {
                                        const list = resolveCanvasNodeImageHistory(current);
                                        const latest = list[list.length - 1];
                                        return latest ? applyPrimaryImageHistoryItem(current, latest, useAssetStore.getState().assets) : current;
                                    })
                              : undefined
                    }
                />
            ) : null}
        </div>
    );
}
