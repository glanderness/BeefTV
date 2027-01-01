import { memo, useEffect, useRef, useState, type RefObject } from "react";
import { AlertCircle, Clock3, Download, FileText, Pause, Square } from "lucide-react";
import { l, useI18n } from "@/i18n";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { generationDeliveryProgressView, generationTaskFetchingResult } from "@/lib/generation-delivery-progress";
import { cloudQueuedStageDisplay, formatGenerationElapsed, generationProgressDisplay, generationTaskShowsProgress, isGenerationTaskSubmissionUncertain, trackGenerationProgressChange, type GenerationProgressRecord } from "@/lib/generation-task-display";
import { operationProgressView, type OperationProgress } from "@/lib/operation-progress";
import { isRetrievableActive, isTaskOutcomeReconciling, normalizeTaskOutcome, readNodeTaskOutcome, taskStopActionKind, taskStopActionLabel } from "@/lib/task-outcome";
import type { GenerationTask } from "@/services/api/task-center";
import { useGenerationDeliveryProgress } from "@/stores/use-generation-delivery-progress";
import { useGenerationTaskTelemetry } from "@/stores/use-generation-task-telemetry";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import "./canvas-node-generation-progress.css";

type Props = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    operation?: OperationProgress;
    readOnly?: boolean;
    canReload?: boolean;
    onReloadResource?: (node: CanvasNodeData) => void;
    onOpenTaskDetails?: (node: CanvasNodeData) => void;
    onCancelTask?: (node: CanvasNodeData) => void;
};

function resolveBackgroundOutcome(metadata?: CanvasNodeData["metadata"]) {
    if (!metadata) return undefined;
    return normalizeTaskOutcome(metadata.taskOutcome) ?? readNodeTaskOutcome(metadata);
}

export function isActiveBackgroundProgressNode(node: CanvasNodeData): boolean {
    if (node.metadata?.status !== "error" || node.metadata?.batchRootId) return false;
    const outcome = resolveBackgroundOutcome(node.metadata);
    if (!outcome) return false;
    if (outcome.phase === "fetching") return true;
    if (outcome.phase === "retrievable") {
        return isRetrievableActive(outcome, node.metadata?.taskStage);
    }
    return isTaskOutcomeReconciling(outcome);
}

function formatReconcileClock(deadline?: string): string {
    if (!deadline?.trim()) return "";
    const timestamp = Date.parse(deadline);
    if (!Number.isFinite(timestamp)) return "";
    const date = new Date(timestamp);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

const GenerationStatusGlyph = memo(function GenerationStatusGlyph({
    uncertain,
    strokeColor,
    activeColor,
}: {
    uncertain: boolean;
    strokeColor: string;
    activeColor: string;
}) {
    if (uncertain) {
        return <AlertCircle className="size-7 shrink-0" aria-hidden="true" />;
    }
    return (
        <svg
            viewBox="0 0 28 28"
            className="canvas-node-gen-ring size-7 shrink-0"
            aria-hidden="true"
        >
            <circle
                cx="14"
                cy="14"
                r="11"
                fill="none"
                stroke={strokeColor}
                strokeWidth="2.25"
            />
            <circle
                cx="14"
                cy="14"
                r="11"
                fill="none"
                stroke={activeColor}
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeDasharray="24 52"
            />
        </svg>
    );
});

export function CanvasNodeGenerationProgress({
    node,
    theme,
    operation,
    readOnly = false,
    canReload = false,
    onReloadResource,
    onOpenTaskDetails,
    onCancelTask,
}: Props) {
    useI18n();
    const rootRef = useRef<HTMLDivElement>(null);
    const taskId = node.metadata?.taskId;
    const liveTelemetry = useGenerationTaskTelemetry(state => taskId ? state.byTask[taskId] : undefined);
    // Before task creation, old task controls must not act on a previous result.
    const hasTaskIdentity = operation ? Boolean(operation.target?.taskId) : Boolean(taskId) || node.metadata?.fixture === "libtv-generating";
    const canCancelLocalLoading = !operation && !taskId && Boolean(onCancelTask) && node.metadata?.status === "loading";
    const backgroundOutcome = !operation && node.metadata?.status === "error" ? resolveBackgroundOutcome(node.metadata) : undefined;
    const liveOutcome = hasTaskIdentity ? (normalizeTaskOutcome(liveTelemetry?.outcome ?? node.metadata?.taskOutcome) ?? readNodeTaskOutcome(node.metadata)) : undefined;
    const reconcilingOutcome = backgroundOutcome && isTaskOutcomeReconciling(backgroundOutcome)
        ? backgroundOutcome
        : !operation && liveOutcome && isTaskOutcomeReconciling(liveOutcome)
            ? liveOutcome
            : undefined;
    const backgroundReconciling = Boolean(reconcilingOutcome);
    const backgroundRetrieving = Boolean(
        backgroundOutcome &&
            !backgroundReconciling &&
            (backgroundOutcome.phase === "fetching" || isRetrievableActive(backgroundOutcome, node.metadata?.taskStage)),
    );
    const displayTask = {
        outcome: hasTaskIdentity ? (liveTelemetry?.outcome ?? node.metadata?.taskOutcome) : undefined,
        status: ((hasTaskIdentity ? (liveTelemetry?.status ?? node.metadata?.taskStatus) : undefined) || "running") as GenerationTask["status"],
        stage: liveTelemetry?.stage ?? node.metadata?.taskStage,
        officialStatus: liveTelemetry?.officialStatus ?? node.metadata?.taskOfficialStatus,
    };
    const uncertain = !operation && !backgroundRetrieving && !backgroundReconciling && Boolean(taskId) && isGenerationTaskSubmissionUncertain(displayTask);
    const deliveryProgress = useGenerationDeliveryProgress(state => taskId ? state.byTask[taskId] : undefined);
    const fetching = backgroundRetrieving || generationTaskFetchingResult(displayTask, Boolean(deliveryProgress));
    const pendingStage = ["正在准备生成任务", "正在准备参考素材", "正在提交生成任务"].includes(displayTask.stage || "") ? displayTask.stage : undefined;
    const queued = displayTask.status === "queued";
    const cloudQueue = !uncertain && !operation && !deliveryProgress && !fetching && !backgroundReconciling && (displayTask.status === "running" || displayTask.status === "queued") ? cloudQueuedStageDisplay(displayTask.stage) : null;
    const activeStage = displayTask.stage === "超分处理中" ? displayTask.stage : undefined;
    const shellTitle = backgroundReconciling
        ? l("正在核对本次提交", "Verifying submission")
        : operation?.detail || (fetching ? l("正在取回结果", "Fetching result") : cloudQueue ? cloudQueue.title : queued ? l("排队中", "Queued") : generationStageLabel(pendingStage || activeStage) || l("生成中", "Generating"));
    const compactHeight = node.height <= 200;

    return (
        <div
            ref={rootRef}
            data-canvas-generation-progress
            role="status"
            aria-label={shellTitle}
            className={`relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-4 text-center ${compactHeight ? "gap-1.5 py-2" : "gap-2 py-2.5"}`}
            style={{ background: theme.node.fill, color: theme.node.activeStroke }}
        >
            <GenerationStatusGlyph
                uncertain={uncertain}
                strokeColor={theme.node.stroke}
                activeColor={theme.node.activeStroke}
            />
            <GenerationProgressDetails
                rootRef={rootRef}
                node={node}
                theme={theme}
                operation={operation}
                readOnly={readOnly}
                canReload={canReload}
                onReloadResource={onReloadResource}
                onOpenTaskDetails={onOpenTaskDetails}
                onCancelTask={onCancelTask}
                taskId={taskId}
                hasTaskIdentity={hasTaskIdentity}
                canCancelLocalLoading={canCancelLocalLoading}
                backgroundOutcome={backgroundOutcome}
                reconcilingOutcome={reconcilingOutcome}
                backgroundReconciling={backgroundReconciling}
                backgroundRetrieving={backgroundRetrieving}
                displayTask={displayTask}
                liveProgress={liveTelemetry?.progress ?? node.metadata?.taskProgress}
                deliveryProgress={deliveryProgress}
                fetching={fetching}
                pendingStage={pendingStage}
                queued={queued}
                cloudQueue={cloudQueue}
                activeStage={activeStage}
            />
        </div>
    );
}

type DetailsProps = {
    rootRef: RefObject<HTMLDivElement | null>;
    node: CanvasNodeData;
    theme: CanvasTheme;
    operation?: OperationProgress;
    readOnly: boolean;
    canReload: boolean;
    onReloadResource?: (node: CanvasNodeData) => void;
    onOpenTaskDetails?: (node: CanvasNodeData) => void;
    onCancelTask?: (node: CanvasNodeData) => void;
    taskId?: string;
    hasTaskIdentity: boolean;
    canCancelLocalLoading: boolean;
    backgroundOutcome: ReturnType<typeof resolveBackgroundOutcome>;
    reconcilingOutcome: ReturnType<typeof resolveBackgroundOutcome>;
    backgroundReconciling: boolean;
    backgroundRetrieving: boolean;
    displayTask: {
        outcome: CanvasNodeData["metadata"] extends infer M ? M extends { taskOutcome?: infer O } ? O : undefined : undefined;
        status: GenerationTask["status"];
        stage?: string;
        officialStatus?: string;
    };
    liveProgress?: number;
    deliveryProgress: ReturnType<typeof useGenerationDeliveryProgress.getState>["byTask"][string] | undefined;
    fetching: boolean;
    pendingStage?: string;
    queued: boolean;
    cloudQueue: ReturnType<typeof cloudQueuedStageDisplay>;
    activeStage?: string;
};

function GenerationProgressDetails({
    rootRef,
    node,
    theme,
    operation,
    readOnly,
    canReload,
    onReloadResource,
    onOpenTaskDetails,
    onCancelTask,
    taskId,
    hasTaskIdentity,
    canCancelLocalLoading,
    backgroundOutcome,
    reconcilingOutcome,
    backgroundReconciling,
    backgroundRetrieving,
    displayTask,
    liveProgress,
    deliveryProgress,
    fetching,
    pendingStage,
    queued,
    cloudQueue,
    activeStage,
}: DetailsProps) {
    useI18n();
    // Isolate the 1-second timer inside this details leaf so the outer ring never re-renders on tick.
    const now = useSecondTick(hasTaskIdentity || Boolean(operation) || canCancelLocalLoading, rootRef);
    const createdAt = operation?.startedAt ?? new Date(node.metadata?.taskCreatedAt || "").getTime();
    const progress = generationTaskShowsProgress(displayTask) && (Boolean(taskId) || node.metadata?.fixture === "libtv-generating") && typeof liveProgress === "number"
        ? Math.max(0, Math.min(100, Math.round(liveProgress)))
        : null;
    const record = progress !== null ? rememberProgressChange(taskId || node.id, progress, now) : undefined;
    const generation = generationProgressDisplay({ status: displayTask.status, progress, progressChangedAt: record?.changedAt, now, isVideo: node.type === CanvasNodeType.Video });
    const delivery = deliveryProgress ? generationDeliveryProgressView(deliveryProgress, now) : undefined;
    const isWaiting = queued || Boolean(cloudQueue);
    const elapsed = Number.isFinite(createdAt) ? `${isWaiting ? l("已等待", "Waiting") : l("已用", "Elapsed")} ${formatGenerationElapsed(now - createdAt)}` : l("刚刚开始", "Just started");
    const fileMetrics = operation ? operationProgressView(operation, now) : undefined;
    const metrics = fileMetrics || delivery;

    let subtitle = cloudQueue?.detail || "";
    if (backgroundReconciling) {
        const deadlineMs = reconcilingOutcome?.reconcileDeadline ? Date.parse(reconcilingOutcome.reconcileDeadline) : Number.NaN;
        if (Number.isFinite(deadlineMs) && deadlineMs <= now) {
            subtitle = l("核对已超时，可联系客服 · 请勿重复生成", "Verification timed out; contact support · Do not regenerate");
        } else {
            const clock = formatReconcileClock(reconcilingOutcome?.reconcileDeadline);
            subtitle = clock ? l(`预计 ${clock} 前有结论，请勿重复生成`, `Expected update by ${clock} · Do not regenerate`) : l("未生成自动退回，请勿重复生成", "Auto-refunded if unfulfilled · Do not regenerate");
        }
    } else if (backgroundRetrieving && !delivery) {
        subtitle = backgroundOutcome?.reason === "provider_result_pending"
            ? l("原任务仍在处理，请勿重复生成", "Original task still running · Do not regenerate")
            : backgroundOutcome?.reason === "evidence_unavailable"
                ? l("正在核实上次结果，请勿重复生成", "Verifying previous result · Do not regenerate")
                : l("结果已保留，请勿重复生成", "Result preserved · Do not regenerate");
    }

    const title = backgroundReconciling
        ? l("正在核对本次提交", "Verifying submission")
        : operation?.detail || delivery?.title || (fetching ? l("正在取回结果", "Fetching result") : cloudQueue ? cloudQueue.title : queued ? l("排队中", "Queued") : generationStageLabel(pendingStage || activeStage) || l("生成中", "Generating"));
    const percent = backgroundReconciling ? null : metrics ? metrics.percent : fetching || isWaiting || pendingStage ? null : generation.percent;
    const bar = backgroundReconciling || metrics || fetching || isWaiting || pendingStage ? percent === null ? "indeterminate" : "determinate" : generation.bar;
    const timing = backgroundReconciling ? "" : metrics?.timing || (!fetching ? elapsed : "");
    const controls = hasTaskIdentity && (!operation || displayTask.status !== "succeeded");
    const deliveryStopped = displayTask.stage === "delivery_paused" || displayTask.stage === "delivery_timed_out";
    const showReload = backgroundRetrieving && !readOnly && canReload && Boolean(onReloadResource);
    // 后台自动取回 / 核对态不在此处暴露取消按钮；停止自动取回统一收口在右上角「生成任务」面板和「任务详情」弹窗。
    const stopAction = !backgroundRetrieving && !backgroundReconciling && controls
        ? (taskStopActionKind(displayTask) ?? (displayTask.status === "succeeded" && !deliveryStopped ? "pause_download" : null))
        : null;
    const stopLabel = stopAction ? taskStopActionLabel(stopAction) : l("取消", "Cancel");
    const stopAriaLabel = stopAction === "pause_download"
        ? l("停止取回结果", "Pause download")
        : stopAction === "stop_retrieve"
            ? l("停止自动取回", "Stop automatic fetch")
            : l("取消生成任务", "Cancel generation task");

    const isPauseStop = stopAction === "pause_download" || stopAction === "stop_retrieve";
    const metaParts = [
        metrics?.size,
        metrics?.speed,
        fileMetrics?.count,
    ].filter(Boolean) as string[];
    const showControlsRow = controls || canCancelLocalLoading;
    const showProgressArea = hasTaskIdentity || Boolean(operation) || canCancelLocalLoading;
    const showBar = bar !== "none";
    const barRatio = percent === null ? 0 : Math.max(0, Math.min(1, percent / 100));

    return (
        <>
            <div className="flex max-w-full flex-col items-center gap-0.5">
                <span className="max-w-full text-xs font-semibold leading-4 break-words">{title}</span>
                {subtitle ? (
                    <span className="max-w-[268px] text-[var(--fs-label)] leading-4 break-words tabular-nums" style={{ color: theme.node.muted }}>
                        {subtitle}
                    </span>
                ) : null}
            </div>
            {showProgressArea ? (
                <div className="flex w-full max-w-[268px] flex-col items-center gap-1.5">
                    {showBar ? (
                        <div className="flex h-3.5 w-full items-center gap-2">
                            <div
                                role="progressbar"
                                aria-label={title}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={percent ?? undefined}
                                className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full"
                                style={{ background: theme.node.stroke }}
                            >
                                <div
                                    aria-hidden="true"
                                    data-hidden={bar === "indeterminate" ? undefined : "true"}
                                    className="canvas-node-progress-indeterminate absolute inset-y-0 left-0 rounded-full transition-opacity duration-200 motion-reduce:transition-none"
                                    style={{ background: theme.node.activeStroke }}
                                />
                                <div
                                    aria-hidden="true"
                                    className="absolute inset-0 origin-left rounded-full transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none"
                                    style={{
                                        background: theme.node.activeStroke,
                                        transform: `scaleX(${barRatio})`,
                                        opacity: bar === "determinate" ? 1 : 0,
                                    }}
                                />
                            </div>
                            {percent !== null ? (
                                <span className="shrink-0 text-[var(--fs-label)] font-medium leading-none tabular-nums" style={{ color: theme.node.text }}>
                                    {percent}%
                                </span>
                            ) : null}
                        </div>
                    ) : percent !== null ? (
                        <span className="text-[var(--fs-label)] font-medium leading-none tabular-nums" style={{ color: theme.node.text }}>
                            {percent}%
                        </span>
                    ) : null}
                    {metaParts.length > 0 || timing ? (
                        <div className="flex max-w-full flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-[var(--fs-label)] leading-4 tabular-nums" style={{ color: theme.node.muted }}>
                            {metaParts.map((part, index) => (
                                <span key={`${index}-${part}`} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                    {index > 0 ? <span aria-hidden="true">·</span> : null}
                                    <span>{part}</span>
                                </span>
                            ))}
                            {timing ? (
                                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                                    {metaParts.length > 0 ? <span aria-hidden="true">·</span> : null}
                                    {timing.startsWith("已用") || timing.startsWith("已等待") || timing.startsWith("Elapsed") || timing.startsWith("Waiting") ? <Clock3 className="inline size-3 shrink-0" /> : null}
                                    <span>{timing}</span>
                                </span>
                            ) : null}
                        </div>
                    ) : null}
                    {showControlsRow ? (
                        <div className="mt-0.5 flex items-center gap-1.5">
                            {controls ? (
                                <button
                                    type="button"
                                    className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[var(--fs-label)] font-medium focus-visible:outline focus-visible:outline-2"
                                    style={{ background: theme.toolbar.itemHover, color: theme.node.text }}
                                    onMouseDown={event => event.stopPropagation()}
                                    onClick={event => { event.stopPropagation(); onOpenTaskDetails?.(node); }}
                                >
                                    <FileText className="size-3" />{l("详情", "Details")}
                                </button>
                            ) : null}
                            {showReload ? (
                                <button
                                    type="button"
                                    className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[var(--fs-label)] font-medium focus-visible:outline focus-visible:outline-2"
                                    style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}
                                    onMouseDown={event => event.stopPropagation()}
                                    onClick={event => { event.stopPropagation(); onReloadResource?.(node); }}
                                >
                                    <Download className="size-3" />{l("继续取回", "Resume fetch")}
                                </button>
                            ) : null}
                            {onCancelTask && (canCancelLocalLoading || Boolean(stopAction)) ? (
                                <button
                                    type="button"
                                    className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[var(--fs-label)] font-medium focus-visible:outline focus-visible:outline-2"
                                    style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}
                                    onMouseDown={event => event.stopPropagation()}
                                    onClick={event => { event.stopPropagation(); onCancelTask(node); }}
                                    aria-label={stopAriaLabel}
                                >
                                    {isPauseStop ? <Pause className="size-3" /> : <Square className="size-3" />}
                                    {stopAction === "cancel" || !stopAction ? l("取消", "Cancel") : stopLabel}
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </>
    );
}

function generationStageLabel(stage?: string): string | undefined {
    if (stage === "正在准备生成任务") return l("正在准备生成任务", "Preparing generation task");
    if (stage === "正在准备参考素材") return l("正在准备参考素材", "Preparing references");
    if (stage === "正在提交生成任务") return l("正在提交生成任务", "Submitting task");
    if (stage === "超分处理中") return l("超分处理中", "Upscaling");
    return stage;
}

function useSecondTick(active: boolean, rootRef: RefObject<HTMLDivElement | null>) {
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!active) return;
        const viewport = rootRef.current?.closest<HTMLElement>("[data-canvas-viewport]");
        // The camera already transforms the card. Avoid invalidating its text
        // surface mid-gesture; the next tick uses wall time, so none is lost.
        const timer = window.setInterval(() => {
            if (viewport?.dataset.canvasViewportInteracting === "true") return;
            setTick(value => value + 1);
        }, 1000);
        return () => window.clearInterval(timer);
    }, [active, rootRef]);
    return Date.now();
}

const progressChangeByTask = new Map<string, GenerationProgressRecord>();
function rememberProgressChange(key: string, progress: number, now: number) {
    const previous = progressChangeByTask.get(key);
    const next = trackGenerationProgressChange(previous, progress, now);
    if (next !== previous) {
        progressChangeByTask.delete(key);
        progressChangeByTask.set(key, next);
        if (progressChangeByTask.size > 200) {
            const oldest = progressChangeByTask.keys().next().value;
            if (oldest !== undefined) progressChangeByTask.delete(oldest);
        }
    }
    return next;
}
