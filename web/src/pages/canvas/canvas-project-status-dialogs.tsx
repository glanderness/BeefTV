import { Button } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { Check, Copy, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { CanvasImagePreview } from "@/components/canvas/canvas-image-preview";
import { resolveCanvasImageBatchPreview } from "@/lib/canvas/canvas-batch-preview";
import { TaskDetailItem } from "./canvas-project-feedback";
import { generationTaskShowsProgress, generationTaskStageLabel, generationTaskStatusLabel } from "@/lib/generation-task-display";
import { buildTaskDiagnosticCopy, formatTaskTimestamp, taskQueryIdentifiers, taskTimelineItems } from "@/lib/task-detail-diagnostics";
import { canRecoverTaskOutcome, isTaskOutcomeReconciling, readTaskOutcome, taskOutcomeCopy, taskStopActionKind, taskStopActionLabel } from "@/lib/task-outcome";
import { formatTaskLog, type GenerationTask, type TaskLog } from "@/services/api/task-center";
import { CanvasNodeType, type CanvasImageHistoryItem, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { CanvasVideoViewer } from "@/components/canvas/image-viewer/canvas-video-viewer";
import type { MediaRegionQuotePayload } from "@/components/canvas/image-viewer/canvas-media-region-selector";

import { modelDisplayName, useEffectiveConfig } from "@/stores/use-config-store";
import { resolveImageUrl } from "@/services/image-storage";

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
    const previewSource = useResolvedPreviewSource(previewNode);
    const hasBatchImagePreview = useMemo(
        () => previewNode?.type === CanvasNodeType.Image && Boolean(resolveCanvasImageBatchPreview(previewNode, previewVideoNodes)),
        [previewNode, previewVideoNodes],
    );
    const stopAction = task ? taskStopActionKind(task) : null;
    const stopLabel = stopAction ? taskStopActionLabel(stopAction) : null;
    const [copiedKey, setCopiedKey] = useState("");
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
    const showRetrieve = Boolean(task && onRetrieveTask && canRecoverTaskOutcome(outcome));
    const diagnosticCopy = task ? buildTaskDiagnosticCopy(task, { modelName, statusLabel, reason: statusReason }) : "";
    const identifiers = task ? taskQueryIdentifiers(task) : [];
    const providerTaskIdentifier = identifiers.find((item) => item.key === "providerTask");
    const requestIdentifier = identifiers.find((item) => item.key === "request");
    const extraIdentifiers = identifiers.filter((item) => item.key === "trace" || item.key === "operation");
    const timeline = task ? taskTimelineItems(task) : [];
    const rawError = task?.error?.trim() || "";
    const reconciling = Boolean(outcome && isTaskOutcomeReconciling(outcome));
    const showRawError = Boolean(!reconciling && rawError && rawError !== statusReason && !statusReason.includes(rawError));
    return (
        <>
            <AppModal title="任务详情" open={Boolean(task)} footer={null} width="min(720px, calc(100vw - 32px))" onCancel={onCloseTask}>
                {task ? (
                    <div className="space-y-4 text-sm">
                        {taskError ? <p role="status" className="text-xs" style={{ color: theme.node.muted }}>任务详情暂时无法刷新，正在重试。</p> : null}
                        <div className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 space-y-1.5">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: theme.node.fill }}>{statusLabel}</span>
                                        <span className="text-xs" style={{ color: theme.node.muted }}>{modelName}</span>
                                        {generationTaskShowsProgress(task) ? <span className="text-xs tabular-nums" style={{ color: theme.node.muted }}>{task.progress ?? 0}%</span> : null}
                                    </div>
                                    <p className="text-xs leading-relaxed">{statusReason}</p>
                                    {statusAction ? <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>{statusAction}</p> : null}
                                    {showRawError ? <p role="status" className="whitespace-pre-wrap break-words text-xs" style={{ color: theme.node.muted }}>{rawError}</p> : null}
                                </div>
                                {showRetrieve || (onCancelTask && stopLabel) ? (
                                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                                        {showRetrieve ? <Button loading={retrievingTaskId === task.id} onClick={() => onRetrieveTask?.(task)}>取回结果</Button> : null}
                                        {onCancelTask && stopLabel ? (
                                            <Button danger={stopAction === "cancel"} icon={<XCircle className="size-4" />} onClick={() => onCancelTask(task)}>
                                                {stopLabel}
                                            </Button>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                            {showRetrieve ? <p className="mt-2 text-xs leading-relaxed" style={{ color: theme.node.muted }}>查询原任务并取回生成结果，不会重新生成。</p> : null}
                        </div>

                        <div className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold" style={{ color: theme.node.muted }}>查询标识</span>
                                <Button
                                    size="small"
                                    icon={copiedKey === "diagnostics" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                    onClick={() => void handleCopy("diagnostics", diagnosticCopy)}
                                >
                                    {copiedKey === "diagnostics" ? "已复制" : "复制排查信息"}
                                </Button>
                            </div>
                            <div className="space-y-2">
                                {[
                                    { key: "task" as const, label: "任务 ID", value: task.id },
                                    { key: "providerTask" as const, label: "上游任务 ID", value: providerTaskIdentifier?.value || "" },
                                    { key: "request" as const, label: "请求 ID", value: requestIdentifier?.value || "" },
                                    ...extraIdentifiers,
                                ].map((item) => (
                                    <div key={item.key} className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5" style={{ background: theme.node.fill }}>
                                        <div className="min-w-0">
                                            <div className="text-xs" style={{ color: theme.node.muted }}>{item.label}</div>
                                            <div className={`break-words font-mono text-xs [overflow-wrap:anywhere] ${item.value ? "select-all" : ""}`} style={item.value ? undefined : { color: theme.node.muted }}>{item.value || "未记录"}</div>
                                        </div>
                                        {item.value ? (
                                            <button
                                                type="button"
                                                aria-label={`复制${item.label}`}
                                                title={`复制${item.label}`}
                                                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-opacity hover:opacity-70 focus-visible:outline focus-visible:outline-1"
                                                style={{ color: theme.node.muted }}
                                                onClick={() => void handleCopy(item.key, item.value)}
                                            >
                                                {copiedKey === item.key ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                            </button>
                                        ) : null}
                                    </div>
                                ))}
                            </div>
                            <p className="mt-2 text-xs leading-5" style={{ color: theme.node.muted }}>任务 ID 用于本地服务查询；上游任务 ID 用于服务商查询；请求 ID 用于接口排查。</p>
                        </div>

                        {timeline.length ? (
                            <div className="grid grid-cols-2 gap-3 rounded-lg border p-3 sm:grid-cols-4" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                                {timeline.map((item) => <TaskDetailItem key={item.label} label={item.label} value={item.value} />)}
                            </div>
                        ) : null}

                        <details className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                            <summary className="cursor-pointer text-xs font-semibold" style={{ color: theme.node.muted }}>提示词与生成参数</summary>
                            <div className="mt-3 space-y-3">
                                <div>
                                    <div className="mb-1 text-xs" style={{ color: theme.node.muted }}>提示词</div>
                                    <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md p-2.5 text-xs leading-5" style={{ background: theme.node.fill }}>{task.prompt || "未记录"}</div>
                                </div>
                                <TaskGenerationParameters inputJson={task.inputJson} theme={theme} />
                            </div>
                        </details>

                        <details className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                            <summary className="cursor-pointer text-xs font-semibold" style={{ color: theme.node.muted }}>
                                任务日志{taskLoading ? "（加载中…）" : taskLogs.length ? `（${taskLogs.length} 条）` : ""}
                            </summary>
                            <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-neutral-950 p-3 text-[var(--fs-label)] leading-5 text-neutral-100">
                                {taskLoading ? "加载中..." : taskLogs.length ? taskLogs.map((log) => `[${formatTaskTimestamp(log.createdAt) || log.createdAt}] ${log.level.toUpperCase()} ${formatTaskLog(log)}`).join("\n") : "暂无日志"}
                            </pre>
                        </details>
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

function TaskGenerationParameters({ inputJson, theme }: { inputJson?: string; theme: CanvasProjectStatusDialogsProps["theme"] }) {
    const fields = taskParameterRows(inputJson);
    return (
        <div>
            <div className="mb-1 text-xs" style={{ color: theme.node.muted }}>生成参数</div>
            {fields.length ? (
                <div className="grid grid-cols-2 gap-x-5 gap-y-1 rounded-md p-2.5 sm:grid-cols-3" style={{ background: theme.node.fill }}>
                    {fields.map((field) => <TaskDetailItem key={field.label} label={field.label} value={field.value} />)}
                </div>
            ) : (
                <div className="rounded-md p-2.5 text-xs" style={{ background: theme.node.fill, color: theme.node.muted }}>暂无参数记录</div>
            )}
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
