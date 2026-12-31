import { ChevronDown, LocateFixed } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";

import { useI18n } from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { findCanvasGenerationTaskTarget } from "@/lib/canvas/canvas-generation-task-identity";
import { formatTaskKind, generationTaskShowsProgress, generationTaskStageLabel, generationTaskStatusLabel, isCloudQueuedStage, operationLabelByValue } from "@/lib/generation-task-display";
import { configuredModelDisplayName } from "@/lib/model-selection";
import { isRetrievableActive, isTaskActiveInPanel, readTaskOutcome, taskStopActionKind, taskStopActionLabel } from "@/lib/task-outcome";
import type { GenerationTask } from "@/services/api/task-center";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { useConfigStore } from "@/stores/use-config-store";
import { useGenerationDeliveryProgress } from "@/stores/use-generation-delivery-progress";
import type { CanvasNodeData } from "@/types/canvas";

function TaskElapsedLabel({ startedAt, completedAt, useCompletedDuration, active, label, color }: {
    startedAt: number;
    completedAt: number;
    useCompletedDuration: boolean;
    active: boolean;
    label: string;
    color: string;
}) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active || useCompletedDuration) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1_000);
        return () => window.clearInterval(timer);
    }, [active, useCompletedDuration]);
    const elapsed = formatDuration(Math.max(0, (useCompletedDuration ? completedAt : now) - (Number.isFinite(startedAt) ? startedAt : now)));
    return (
        <span className="justify-self-end leading-5 tabular-nums" aria-label={`${label} ${elapsed}`} title={label} style={{ color }}>
            {elapsed}
        </span>
    );
}

// 顶栏是绝对定位浮层，面板必须按调用方传入的 topInset 避让；专注模式隐藏顶栏时传小间距。
export function CanvasActiveTaskPanel({ tasks, nodes, align = "right", topInset = "var(--canvas-topbar-offset)", onCancelTask, onLocateNode, refreshFailed, refreshing, onRefresh }: {
    tasks: GenerationTask[];
    nodes: readonly CanvasNodeData[];
    align?: "left" | "right";
    topInset?: string;
    onCancelTask?: (task: GenerationTask) => void;
    onLocateNode: (nodeId: string) => void;
    refreshFailed?: boolean;
    refreshing?: boolean;
    onRefresh?: () => void;
}) {
    const { l } = useI18n();
    const theme = canvasThemes[useActiveTheme()];
    const config = useConfigStore((state) => state.config);
    const listId = useId();
    const [open, setOpen] = useState(false);
    const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
    const visibleTasks = useMemo(() => tasks.flatMap((task) => {
        if (!isTaskActiveInPanel(task)) return [];
        const target = findCanvasGenerationTaskTarget(task, nodes);
        if (!target || (target.metadata?.taskId && target.metadata.taskId !== task.id)) return [];
        return [{ task, targetId: target.id }];
    }), [tasks, nodes]);

    useEffect(() => {
        if (expandedTaskId && !visibleTasks.some(({ task }) => task.id === expandedTaskId)) setExpandedTaskId(null);
    }, [expandedTaskId, visibleTasks]);

    if (!visibleTasks.length) return null;

    return (
        <section
            data-canvas-no-zoom
            aria-label={l("当前画布生成任务", "Active generation tasks")}
            className={`canvas-active-task-panel absolute z-[var(--z-panel-floating)] w-[var(--canvas-panel-width)] overflow-hidden rounded-[var(--panel-radius)] border ${align === "left" ? "left-3" : "right-3"}`}
            style={{ top: `var(--canvas-active-task-top, ${topInset})`, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, boxShadow: `0 8px 24px ${theme.spatial.shadow}` }}
        >
            <button
                type="button"
                className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs hover:bg-foreground/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => setOpen((value) => !value)}
            >
                <span className="flex-1 font-semibold">{l("生成任务", "Tasks")}</span>
                <span className="tabular-nums" style={{ color: theme.node.muted }} aria-live="polite">{refreshFailed ? l("刷新失败", "Refresh failed") : l(`${visibleTasks.length} 项`, `${visibleTasks.length} active`)}</span>
                <ChevronDown className={`size-3.5 shrink-0 ${open ? "rotate-180" : ""}`} style={{ color: theme.node.muted }} aria-hidden />
            </button>

            <ul id={listId} hidden={!open} className="thin-scrollbar m-0 max-h-[min(70vh,520px)] list-none overflow-y-auto border-t p-0" style={{ borderColor: theme.toolbar.border }}>
                {open && refreshFailed && <li className="flex items-center justify-between gap-2 border-b px-3.5 py-2 text-xs" style={{ borderColor: theme.toolbar.border }}>
                    <span role="status">{l("刷新失败，显示上次状态", "Refresh failed; showing last known status")}</span>
                    <button type="button" className="shrink-0 hover:underline" disabled={refreshing} onClick={onRefresh}>{l("重试刷新", "Retry")}</button>
                </li>}
                {open && visibleTasks.map(({ task, targetId }) => {
                    const expanded = expandedTaskId === task.id;
                    return (
                        <ActiveTaskRow
                            key={task.id}
                            task={task}
                            modelName={task.model && configuredModelDisplayName(config, task.model)}
                            panelOpen={open}
                            theme={theme}
                            expanded={expanded}
                            onToggle={() => setExpandedTaskId((current) => (current === task.id ? null : task.id))}
                            onCancelTask={onCancelTask}
                            onLocate={() => onLocateNode(targetId)}
                        />
                    );
                })}
            </ul>
        </section>
    );
}

function ActiveTaskRow({ task, modelName, panelOpen, theme, expanded, onToggle, onCancelTask, onLocate }: {
    task: GenerationTask;
    modelName?: string;
    panelOpen: boolean;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    expanded: boolean;
    onToggle: () => void;
    onCancelTask?: (task: GenerationTask) => void;
    onLocate: () => void;
}) {
    const { l } = useI18n();
    const detailsId = useId();
    const deliveryProgress = useGenerationDeliveryProgress((state) => (task.id ? state.byTask[task.id] : undefined));
    const outcome = readTaskOutcome(task);
    const isRetrievable = outcome?.phase === "retrievable";
    const isFetching = outcome?.phase === "fetching";
    const deliveryPercent =
        deliveryProgress && deliveryProgress.totalBytes > 0
            ? Math.min(100, Math.floor((Math.max(0, deliveryProgress.downloadedBytes) * 100) / deliveryProgress.totalBytes))
            : null;
    const kind = (task.operation && operationLabelByValue.get(task.operation)) || formatTaskKind(task);
    const title = modelName && modelName.split(/\s*·\s*/).at(-1) !== kind ? `${modelName} · ${kind}` : modelName || kind;
    const status = generationTaskStatusLabel(task);
    const stage = generationTaskStageLabel(task);
    const activeRetrieve = isRetrievableActive(outcome, task.stage, task);
    const summary = activeRetrieve ? l("正在取回结果", "Retrieving result") : (status === "生成中" || status === "Generating") ? stage : status;
    const extraStage = stage !== summary ? stage : "";
    const progress =
        isFetching && deliveryPercent !== null
            ? deliveryPercent
            : generationTaskShowsProgress(task) && typeof task.progress === "number" && Number.isFinite(task.progress)
              ? Math.min(100, Math.round(task.progress))
              : 0;
    const startedAt = Date.parse(task.startedAt || task.createdAt);
    const completedAt = task.completedAt ? Date.parse(task.completedAt) : Number.NaN;
    const useCompletedDuration = isRetrievable && Number.isFinite(completedAt) && Number.isFinite(startedAt) && completedAt >= startedAt;
    const isWaiting = task.status === "queued" || isCloudQueuedStage(task.stage);
    const elapsedLabel = useCompletedDuration ? l("生成耗时", "Duration") : isWaiting ? l("已等待", "Waiting") : l("已运行", "Elapsed");
    const prompt = task.prompt?.trim();
    const stopAction = taskStopActionKind(task);
    const stopLabel = stopAction ? taskStopActionLabel(stopAction) : null;
    const statusDotColor = isWaiting ? "var(--palette-status-warning)" : "var(--palette-status-loading)";
    const statusDotPulse = !useCompletedDuration;
    const rowLayout = "grid grid-cols-[minmax(0,1fr)_auto_0.875rem] items-center gap-2";

    const heading = (
        <>
            <span className="flex min-w-0 items-center gap-1.5">
                <span
                    className={`size-1.5 shrink-0 rounded-full ${statusDotPulse ? "animate-pulse motion-reduce:animate-none" : ""}`}
                    style={{ background: statusDotColor }}
                    aria-hidden="true"
                />
                <span className="truncate font-medium leading-5" title={title}>{title}</span>
            </span>
            <TaskElapsedLabel
                startedAt={startedAt}
                completedAt={completedAt}
                useCompletedDuration={useCompletedDuration}
                active={panelOpen}
                label={elapsedLabel}
                color={theme.node.muted}
            />
            <ChevronDown className={`size-3.5 ${expanded ? "rotate-180" : ""}`} style={{ color: theme.node.muted }} aria-hidden />
        </>
    );

    return (
        <li className="border-b px-3.5 py-2.5 text-xs last:border-b-0" style={{ borderColor: theme.toolbar.border }}>
            <button
                type="button"
                className={`${rowLayout} w-full rounded-sm text-left focus-visible:outline focus-visible:outline-2`}
                onClick={onToggle}
                aria-expanded={expanded}
                aria-controls={detailsId}
            >
                {heading}
            </button>
            <div className={`${rowLayout} mt-1`}>
                <span className="break-words leading-4" style={{ color: theme.node.muted }}>
                    {summary}
                    {progress > 0 && <span className="whitespace-nowrap tabular-nums"> · {progress}%</span>}
                </span>
                {onCancelTask && stopLabel && (
                    <button
                        type="button"
                        className="inline-flex h-6 shrink-0 items-center justify-self-end whitespace-nowrap rounded-md border px-2 font-medium leading-none transition-colors hover:bg-foreground/5 focus-visible:outline focus-visible:outline-2"
                        style={{
                            borderColor: theme.toolbar.border,
                            background: theme.node.panel,
                            color: stopAction === "cancel" ? theme.accent.danger : theme.node.text,
                        }}
                        onClick={(event) => {
                            event.stopPropagation();
                            onCancelTask?.(task);
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        {stopLabel}
                    </button>
                )}
            </div>
            <div className="relative mt-2 w-full overflow-hidden rounded-full" style={{ height: 3, background: "color-mix(in srgb, var(--ui-ink) 12%, transparent)" }} aria-hidden="true">
                {progress > 0 ? (
                    <div
                        className="h-full w-full origin-left rounded-full transition-transform duration-200 ease-out motion-reduce:transition-none"
                        style={{
                            transform: `scaleX(${Math.max(0, Math.min(1, progress / 100))})`,
                            background: statusDotColor,
                            opacity: 0.95,
                        }}
                    />
                ) : (
                    <div
                        className="canvas-node-progress-indeterminate absolute inset-y-0 left-0 rounded-full"
                        style={{ background: statusDotColor }}
                    />
                )}
            </div>
            <div id={detailsId} hidden={!expanded} className="mt-2 space-y-1 break-words leading-4" style={{ color: theme.node.muted }}>
                {extraStage && <div>{extraStage}</div>}
                <button
                    type="button"
                    title={l("定位到画布节点", "Locate on canvas")}
                    className="group flex w-full items-start gap-2 rounded-sm text-left leading-4 hover:text-foreground focus-visible:outline focus-visible:outline-2"
                    onClick={onLocate}
                    onMouseDown={(event) => event.stopPropagation()}
                >
                    {prompt && <span className="sr-only">{l("定位到画布节点", "Locate on canvas")}</span>}
                    <span className="line-clamp-2 min-w-0 flex-1">{prompt || l("定位到画布节点", "Locate on canvas")}</span>
                    <LocateFixed className="mt-0.5 size-3.5 shrink-0 opacity-70 group-hover:opacity-100" aria-hidden />
                </button>
            </div>
        </li>
    );
}

function formatDuration(value: number) {
    const totalSeconds = Math.floor(value / 1_000);
    const hours = Math.floor(totalSeconds / 3_600);
    const minutes = Math.floor((totalSeconds % 3_600) / 60);
    const seconds = totalSeconds % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
