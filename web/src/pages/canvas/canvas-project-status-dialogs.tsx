import { AppModal } from "@/components/ui/product/app-modal";
import { AlertCircle, Check, CheckCircle2, ChevronRight, Copy, Download, LoaderCircle, PauseCircle, XCircle } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";

import { CanvasImagePreview } from "@/components/canvas/canvas-image-preview";
import { resolveCanvasImageBatchPreview } from "@/lib/canvas/canvas-batch-preview";
import { TaskDetailItem } from "./canvas-project-feedback";
import { generationTaskShowsProgress, generationTaskStageLabel, generationTaskStatusLabel } from "@/lib/generation-task-display";
import { DEFAULT_GENERATION_ERROR_MESSAGE } from "@/lib/generation-error-classifiers";
import { resolveFailureChannelLabel, resolveFailureDisplayCopy, isThirdPartyChannelProvider } from "@/lib/generation-failure-ux";
import { buildTaskDiagnosticCopy, formatTaskTimestamp, taskLifecycleSteps, taskQueryIdentifiers, taskTimelineItems, taskUpstreamFailureDetail } from "@/lib/task-detail-diagnostics";
import { canRecoverTaskOutcome, isRetrievableActive, isTaskOutcomeReconciling, readTaskOutcome, taskOutcomeCopy, taskStopActionKind, taskStopActionLabel } from "@/lib/task-outcome";
import { formatTaskLog, type GenerationTask, type TaskLog } from "@/services/api/task-center";
import { CanvasNodeType, type CanvasImageHistoryItem, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { CanvasVideoViewer } from "@/components/canvas/image-viewer/canvas-video-viewer";
import type { MediaRegionQuotePayload } from "@/components/canvas/image-viewer/canvas-media-region-selector";

import { modelDisplayName, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { resolveImageUrl } from "@/services/image-storage";
import "./canvas-task-detail-dialog.css";
import { Button } from "@/components/ui/base/buttons";

type CanvasProjectStatusDialogsProps = {
    projectId?: string;
    readOnly?: boolean;
    theme: { node: { stroke: string; panel: string; muted: string; fill: string } };
    task: GenerationTask | null;
    taskLogs: TaskLog[];
    taskLoading: boolean;
    taskError?: boolean;
    onCloseTask: () => void;
    onCancelTask?: (task: GenerationTask) => void;
    onRetrieveTask?: (task: GenerationTask) => void;
    retrievingTaskId?: string | null;
    previewNode: CanvasNodeData | null;
    previewVideoNodes?: CanvasNodeData[];
    onSelectPreviewNode?: (nodeId: string) => void;
    onClosePreview: () => void;
    onSelectPrimaryImage?: (nodeId: string, item: CanvasImageHistoryItem) => Promise<boolean> | boolean | void;
    onSetBatchPrimary?: (childNode: CanvasNodeData) => void;
    onRemoveHistoryItem?: (nodeId: string, itemId: string, discoveredItems?: CanvasImageHistoryItem[]) => void;
    onSyncDiscoveredHistory?: (nodeId: string, discoveredItems: CanvasImageHistoryItem[]) => void;
    onApplyImageParameters?: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onOpenNodeInfo?: (nodeId: string) => void;
    onQuoteMediaRegion?: (payload: MediaRegionQuotePayload) => void;
    clearConfirmOpen: boolean;
    onCancelClear: () => void;
    onConfirmClear: () => void;
};

export function CanvasProjectStatusDialogs({ projectId, readOnly, theme, task, taskLogs, taskLoading, taskError, previewNode, previewVideoNodes, onSelectPreviewNode, clearConfirmOpen, onCloseTask, onCancelTask, onRetrieveTask, retrievingTaskId, onClosePreview, onSelectPrimaryImage, onSetBatchPrimary, onRemoveHistoryItem, onSyncDiscoveredHistory, onApplyImageParameters, onOpenNodeInfo, onQuoteMediaRegion, onCancelClear, onConfirmClear }: CanvasProjectStatusDialogsProps) {
    const config = useEffectiveConfig();
    const rawConfig = useConfigStore((state) => state.config);
    const previewSource = useResolvedPreviewSource(previewNode);
    const hasBatchImagePreview = useMemo(
        () => previewNode?.type === CanvasNodeType.Image && Boolean(resolveCanvasImageBatchPreview(previewNode, previewVideoNodes)),
        [previewNode, previewVideoNodes],
    );
    const stopAction = task ? taskStopActionKind(task) : null;
    const stopLabel = stopAction ? taskStopActionLabel(stopAction) : null;
    const [copiedKey, setCopiedKey] = useState("");
    const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
    useEffect(() => {
        setDiagnosticsOpen(false);
    }, [task?.id]);
    const handleCopy = async (key: string, value: string) => {
        if (!value) return;
        try {
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(value);
            } else {
                const area = document.createElement("textarea");
                area.value = value;
                area.style.position = "fixed";
                area.style.opacity = "0";
                document.body.appendChild(area);
                area.select();
                const copied = document.execCommand("copy");
                area.remove();
                if (!copied) return;
            }
            setCopiedKey(key);
            window.setTimeout(() => setCopiedKey((current) => (current === key ? "" : current)), 1600);
        } catch {
            // Restricted WebViews may reject clipboard writes; keep the detail view usable.
        }
    };
    const outcome = task && !(taskLoading && !task.outcome) ? readTaskOutcome(task) : undefined;
    const outcomeCopy = task && outcome ? taskOutcomeCopy(outcome, undefined, { providerCancelStatus: task.providerCancelStatus, stage: task.stage }) : undefined;
    const statusLabel = outcomeCopy?.badge || (task ? generationTaskStatusLabel(task) : "");
    const statusReason = outcomeCopy?.reason || task?.error || (task ? generationTaskStageLabel(task) : "");
    const statusAction = outcomeCopy?.action || "";
    const rawTaskModel = resolveTaskModelKey(task);
    const modelName = rawTaskModel ? modelDisplayName(config, rawTaskModel) : "默认模型";
    const channelLabel = task ? resolveFailureChannelLabel(rawConfig, rawTaskModel, task.provider) : "";
    const showRetrieve = Boolean(task && onRetrieveTask && canRecoverTaskOutcome(outcome));
    const identifiers = task ? taskQueryIdentifiers(task) : [];
    const timeline = task ? taskTimelineItems(task) : [];
    const lifecycleSteps = task ? taskLifecycleSteps(task, outcome) : [];
    const isThirdPartyChannel = isThirdPartyChannelProvider(task?.provider);
    const displaySteps = isThirdPartyChannel
        ? lifecycleSteps.map((step) => (step.key === "queue" ? { ...step, label: "渠道排队" } : step))
        : lifecycleSteps;
    const rawError = task?.error?.trim() || "";
    const reconciling = Boolean(outcome && isTaskOutcomeReconciling(outcome));
    const retrievable = outcome?.phase === "retrievable";
    const activeRetrieve = Boolean(task && isRetrievableActive(outcome, task.stage, task));
    const hideRawErrorInHero = reconciling || retrievable;
    const upstreamFailureDetail = task && !hideRawErrorInHero ? taskUpstreamFailureDetail(task) : "";
    const failureDisplay = resolveFailureDisplayCopy({
        reason: statusReason,
        action: statusAction,
        upstreamDetail: upstreamFailureDetail,
        channelLabel,
        inDetailsDialog: true,
    });
    const displayReason = hideRawErrorInHero ? statusReason : failureDisplay.reason;
    const displayAction = hideRawErrorInHero ? statusAction : failureDisplay.action;
    const bareUpstreamDetail = failureDisplay.bareDetail;
    const isRedundantFallbackRaw =
        rawError === DEFAULT_GENERATION_ERROR_MESSAGE ||
        (Boolean(failureDisplay.suggestSwitchChannel) && rawError === "模型服务暂时不可用");
    const showRawError = Boolean(
        rawError &&
            !isRedundantFallbackRaw &&
            rawError !== displayReason &&
            rawError !== statusReason &&
            !displayReason.includes(rawError) &&
            !statusReason.includes(rawError),
    );
    const showUpstreamFailureDetail = Boolean(
        failureDisplay.detail &&
            bareUpstreamDetail !== displayReason &&
            bareUpstreamDetail !== rawError &&
            !displayReason.includes(bareUpstreamDetail) &&
            !rawError.includes(bareUpstreamDetail),
    );
    const diagnosticCopy = task ? buildTaskDiagnosticCopy(task, { modelName, channelLabel, statusLabel, reason: displayReason }) : "";
    const badgeTone =
        outcome?.phase === "ready"
            ? "success"
            : reconciling
              ? "warning"
              : outcome?.phase === "running" || outcome?.phase === "fetching"
                ? "loading"
                : retrievable
                  ? "warning"
                  : outcome?.reason === "result_target_unavailable"
                    ? "neutral"
                    : outcome?.phase === "failed"
                      ? "error"
                      : "neutral";
    const billingPillLabel =
        retrievable || outcome?.phase === "fetching"
            ? "不重复扣费"
            : outcome?.phase === "failed" && outcome.regenerate === "allowed"
              ? outcome.reason === "not_charged" || outcome.reason === "request_not_sent"
                ? "本次未扣费"
                : outcome.reason === "refunded"
                  ? "未扣费 · 已自动退回"
                  : ""
              : "";
    const shortTaskId = task?.id ? `ID …${task.id.slice(-4)}` : "";
    const diagnosticsSummary = [
        shortTaskId,
        taskLoading ? "日志加载中" : taskLogs.length ? `${taskLogs.length} 条日志` : "",
    ].filter(Boolean).join(" · ");
    const isPauseAction = stopAction === "pause_download" || stopAction === "stop_retrieve";
    return (
        <>
            <AppModal title="任务详情" open={Boolean(task)} footer={null} width="min(700px, calc(100vw - 32px))" onCancel={onCloseTask}>
                {task ? (
                    <div className="task-detail-dialog">
                        {taskError ? <p role="status" className="text-xs" style={{ color: "var(--ui-muted)" }}>任务详情暂时无法刷新，正在重试。</p> : null}
                        <section className="task-detail-card task-detail-hero">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 flex-1 space-y-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="task-detail-badge" data-tone={badgeTone}>
                                            {badgeTone === "loading" || activeRetrieve ? (
                                                <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
                                            ) : null}
                                            <span>{statusLabel}</span>
                                        </span>
                                        <span className="text-xs" style={{ color: "var(--ui-muted)" }}>{modelName}</span>
                                        {channelLabel ? <span className="text-xs" style={{ color: "var(--ui-muted)" }}>渠道：{channelLabel}</span> : null}
                                        {generationTaskShowsProgress(task) ? <span className="text-xs tabular-nums" style={{ color: "var(--ui-muted)" }}>{task.progress ?? 0}%</span> : null}
                                        {billingPillLabel ? (
                                            <span className="task-detail-billing-pill">
                                                <CheckCircle2 className="size-3 shrink-0" aria-hidden />
                                                <span>{billingPillLabel}</span>
                                            </span>
                                        ) : null}
                                    </div>
                                    <div className="space-y-0.5">
                                        <p className="task-detail-reason">{displayReason}</p>
                                        {displayAction ? <p className="task-detail-action-hint">{displayAction}</p> : null}
                                    </div>
                                    {!hideRawErrorInHero && showRawError ? <p role="status" className="task-detail-inset whitespace-pre-wrap break-words px-2.5 py-1.5 text-xs" style={{ color: "var(--ui-muted)" }}>{rawError}</p> : null}
                                    {!hideRawErrorInHero && showUpstreamFailureDetail ? <p role="status" className="task-detail-inset whitespace-pre-wrap break-words px-2.5 py-1.5 text-xs" style={{ color: "var(--ui-ink)" }}>{failureDisplay.detail}</p> : null}
                                </div>
                                {showRetrieve || (onCancelTask && stopLabel) ? (
                                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                                        {showRetrieve ? (
                                            <Button
                                                variant={activeRetrieve ? "default" : "primary"}
                                                icon={<Download className="size-3.5" aria-hidden />}
                                                loading={retrievingTaskId === task.id}
                                                onClick={() => onRetrieveTask?.(task)}
                                            >
                                                {activeRetrieve ? "立即重试（免费）" : "继续取回"}
                                            </Button>
                                        ) : null}
                                        {onCancelTask && stopLabel ? (
                                            <Button
                                                danger={stopAction === "cancel"}
                                                icon={isPauseAction ? <PauseCircle className="size-3.5" aria-hidden /> : <XCircle className="size-3.5" aria-hidden />}
                                                onClick={() => onCancelTask(task)}
                                            >
                                                {stopLabel}
                                            </Button>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>

                            <div className="task-detail-stepper" aria-label="任务阶段">
                                {displaySteps.map((step, index) => (
                                    <Fragment key={step.key}>
                                        {index > 0 ? <span className="task-detail-step-line" data-done={step.state === "done" || step.state === "active" || step.state === "warning" || step.state === "error"} aria-hidden /> : null}
                                        <span className="task-detail-step" data-state={step.state}>
                                            <span className="task-detail-step-dot" aria-hidden>
                                                {step.state === "done" ? (
                                                    <Check className="size-3" strokeWidth={2.5} />
                                                ) : step.state === "active" ? (
                                                    <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
                                                ) : step.state === "warning" ? (
                                                    <AlertCircle className="size-3" />
                                                ) : step.state === "error" ? (
                                                    <XCircle className="size-3" />
                                                ) : (
                                                    <span className="size-1.5 rounded-full" style={{ background: "currentColor" }} />
                                                )}
                                            </span>
                                            <span>{step.label}</span>
                                        </span>
                                    </Fragment>
                                ))}
                            </div>
                        </section>

                        {timeline.length ? (
                            <section className="task-detail-card task-detail-timeline">
                                {timeline.map((item) => <TaskDetailItem key={item.label} label={item.label} value={item.value} />)}
                            </section>
                        ) : null}

                        <section className="task-detail-card space-y-3">
                            <div className="flex items-center justify-between gap-2">
                                <h3 className="task-detail-section-title">提示词与生成参数</h3>
                                {task.prompt?.trim() ? (
                                    <button
                                        type="button"
                                        className="task-detail-copy-btn"
                                        onClick={() => void handleCopy("prompt", task.prompt || "")}
                                    >
                                        {copiedKey === "prompt" ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                                        <span>{copiedKey === "prompt" ? "已复制" : "复制提示词"}</span>
                                    </button>
                                ) : null}
                            </div>
                            <div className="task-detail-inset max-h-32 overflow-y-auto whitespace-pre-wrap px-3 py-2 text-xs leading-5" style={{ color: task.prompt ? "var(--ui-ink)" : "var(--ui-muted)" }}>
                                {task.prompt || "未记录"}
                            </div>
                            <TaskGenerationParameters inputJson={task.inputJson} />
                        </section>

                        <section className="task-detail-card">
                            <div className="flex items-center justify-between gap-3">
                                <button
                                    type="button"
                                    className="task-detail-disclosure-trigger"
                                    aria-expanded={diagnosticsOpen}
                                    onClick={() => setDiagnosticsOpen((open) => !open)}
                                >
                                    <ChevronRight className={`size-3.5 shrink-0 transition-transform ${diagnosticsOpen ? "rotate-90" : ""}`} style={{ color: "var(--ui-muted)" }} aria-hidden />
                                    <span className="task-detail-section-title">排查信息与日志</span>
                                    {diagnosticsSummary ? <span className="truncate text-[var(--fs-label)]" style={{ color: "var(--ui-muted)" }}>{diagnosticsSummary}</span> : null}
                                </button>
                                <button
                                    type="button"
                                    className="task-detail-copy-btn"
                                    onClick={() => void handleCopy("diagnostics", diagnosticCopy)}
                                >
                                    {copiedKey === "diagnostics" ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                                    <span>{copiedKey === "diagnostics" ? "已复制" : "复制排查信息"}</span>
                                </button>
                            </div>
                            {diagnosticsOpen ? (
                                <div className="mt-3 space-y-3 border-t pt-3" style={{ borderColor: "var(--ui-line)" }}>
                                    {hideRawErrorInHero && showRawError ? (
                                        <div className="space-y-1">
                                            <div className="task-detail-id-label">
                                                {reconciling ? "核对期间参考信息" : "最近一次取回提示（自动重试中）"}
                                            </div>
                                            <div className="task-detail-inset space-y-1 px-3 py-2 text-xs">
                                                <p role="status" className="m-0 whitespace-pre-wrap break-words" style={{ color: "var(--ui-ink)" }}>{rawError}</p>
                                                <p className="m-0 text-[var(--fs-label)]" style={{ color: "var(--ui-muted)" }}>
                                                    {reconciling
                                                        ? "以上仅为提交时的提示，未生成会自动退回，无需重新生成。"
                                                        : "以上仅为刚才连接时的提示，生成结果已保留，无需重新生成。"}
                                                </p>
                                            </div>
                                        </div>
                                    ) : null}
                                    {identifiers.length ? (
                                        <div className="space-y-1.5">
                                            {identifiers.map((item) => (
                                                <div key={item.key} className="task-detail-inset task-detail-id-row">
                                                    <div className="min-w-0">
                                                        <div className="task-detail-id-label">{item.label}</div>
                                                        <div className="task-detail-id-value">{item.value}</div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        aria-label={`复制${item.label}`}
                                                        title={`复制${item.label}`}
                                                        className="task-detail-icon-btn"
                                                        onClick={() => void handleCopy(item.key, item.value)}
                                                    >
                                                        {copiedKey === item.key ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
                                                    </button>
                                                </div>
                                            ))}
                                            <p className="m-0 pt-0.5 text-[var(--fs-label)]" style={{ color: "var(--ui-muted)" }}>遇到问题时点本栏右侧「复制排查信息」发给客服即可，无需手动对照各编号。</p>
                                        </div>
                                    ) : null}
                                    <div className="space-y-1">
                                        <div className="task-detail-id-label">任务日志{taskLoading ? "（加载中…）" : taskLogs.length ? `（${taskLogs.length} 条）` : ""}</div>
                                        {taskLoading || taskLogs.length ? (
                                            <pre className="task-detail-log-box m-0">
                                                {taskLoading ? "加载中..." : taskLogs.map((log) => `[${formatTaskTimestamp(log.createdAt) || log.createdAt}] ${log.level.toUpperCase()} ${formatTaskLog(log)}`).join("\n")}
                                            </pre>
                                        ) : (
                                            <div className="task-detail-inset px-3 py-2 text-xs" style={{ color: "var(--ui-muted)" }}>暂无日志</div>
                                        )}
                                    </div>
                                </div>
                            ) : null}
                        </section>
                    </div>
                ) : null}
            </AppModal>


            {previewNode?.type === CanvasNodeType.Video ? (
                <CanvasVideoViewer
                    node={previewNode}
                    videos={previewVideoNodes}
                    onSelectNode={onSelectPreviewNode}
                    onClose={onClosePreview}
                    onOpenNodeInfo={onOpenNodeInfo}
                    onQuoteMediaRegion={readOnly ? undefined : onQuoteMediaRegion}
                />
            ) : null}

            {previewNode?.type === CanvasNodeType.Image && (previewSource || previewNode.metadata?.storageKey || previewNode.metadata?.imageHistory?.length || hasBatchImagePreview) ? (
                <CanvasImagePreview
                    src={previewSource}
                    alt={previewNode.title || "图片"}
                    node={previewNode}
                    batchNodes={previewVideoNodes}
                    projectId={projectId}
                    readOnly={readOnly}
                    onClose={onClosePreview}
                    onSelectPrimary={onSelectPrimaryImage}
                    onSetBatchPrimary={onSetBatchPrimary}
                    onRemoveHistoryItem={onRemoveHistoryItem}
                    onSyncDiscoveredHistory={onSyncDiscoveredHistory}
                    onApplyParameters={onApplyImageParameters}
                    onOpenNodeInfo={onOpenNodeInfo}
                    onQuoteMediaRegion={readOnly ? undefined : onQuoteMediaRegion}
                />
            ) : null}

            <AppModal
                variant="confirm"
                title="清空画布？"
                open={clearConfirmOpen}
                onCancel={onCancelClear}
                onOk={onConfirmClear}
                okText="清空"
                okButtonProps={{ danger: true }}
                cancelText="取消"
            >
                <p className="text-sm opacity-60">这会删除当前画布上的所有节点和连线。</p>
            </AppModal>
        </>
    );
}

function useResolvedPreviewSource(node: CanvasNodeData | null) {
    const [source, setSource] = useState("");
    useEffect(() => {
        let cancelled = false;
        if (!node || node.type !== CanvasNodeType.Image) {
            setSource("");
            return;
        }
        const content = node.metadata?.content || "";
        const fallback = node.metadata?.previewContent || content;
        if (!node.metadata?.storageKey) {
            setSource(fallback);
            return;
        }
        setSource("");
        void resolveImageUrl(node.metadata.storageKey, fallback, { cacheMiss: true })
            .then((resolved) => { if (!cancelled) setSource(resolved || fallback); })
            .catch(() => { if (!cancelled) setSource(fallback); });
        return () => { cancelled = true; };
    }, [node]);
    return source;
}

function resolveTaskModelKey(task: GenerationTask | null): string {
    const direct = task?.model?.trim();
    if (direct) return direct;
    if (!task?.inputJson) return "";
    try {
        const input = asRecord(JSON.parse(task.inputJson));
        const config = asRecord(input.config);
        const fromConfig = typeof config.model === "string" ? config.model.trim() : "";
        if (fromConfig) return fromConfig;
        return typeof input.model === "string" ? input.model.trim() : "";
    } catch {
        return "";
    }
}

function TaskGenerationParameters({ inputJson }: { inputJson?: string }) {
    const fields = taskParameterRows(inputJson);
    if (!fields.length) return null;
    return (
        <div className="task-detail-inset grid grid-cols-2 gap-x-5 gap-y-2 px-3 py-2.5 sm:grid-cols-3">
            {fields.map((field) => <TaskDetailItem key={field.label} label={field.label} value={field.value} />)}
        </div>
    );
}

function taskParameterRows(inputJson?: string) {
    if (!inputJson) return [] as Array<{ label: string; value: string }>;
    let input: Record<string, unknown>;
    try {
        const parsed: unknown = JSON.parse(inputJson);
        input = asRecord(parsed);
    } catch {
        return [] as Array<{ label: string; value: string }>;
    }
    const config = asRecord(input.config);
    const rows: Array<{ label: string; value: string }> = [];
    const add = (label: string, value: unknown) => {
        if (value === undefined || value === null || value === "") return;
        rows.push({ label, value: String(value) });
    };
    add("尺寸 / 比例", config.size);
    add("分辨率", config.vquality || config.quality);
    add("秒数", config.videoSeconds === undefined ? undefined : `${config.videoSeconds} 秒`);
    add("生成数量", config.count);
    add("生成声音", booleanLabel(config.videoGenerateAudio));
    add("水印", booleanLabel(config.videoWatermark));
    add("音色", config.audioVoice);
    add("音频格式", config.audioFormat);
    add("音频速度", config.audioSpeed);
    addReference("引用图片", input.referenceImages, "图片");
    addReference("引用视频", input.referenceVideos, "视频");
    addReference("引用音频", input.referenceAudios, "音频");
    return rows;

    function addReference(label: string, value: unknown, kind: string) {
        if (!Array.isArray(value) || !value.length) return;
        const names = value
            .map((item) => (typeof item === "object" && item !== null && "name" in item ? String((item as { name?: unknown }).name || "") : ""))
            .filter(Boolean);
        const suffix = names.length ? `（${names.slice(0, 3).join("、")}${names.length > 3 ? "…" : ""}）` : "";
        rows.push({ label, value: `${value.length} 个${kind}${suffix}` });
    }
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function booleanLabel(value: unknown) {
    if (value === true || value === "true") return "开启";
    if (value === false || value === "false") return "关闭";
    return "";
}
