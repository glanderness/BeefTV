import { isTaskOutcomeReconciling, readTaskOutcome } from "@/lib/task-outcome";
import { getDiagnosticTraceId } from "@/services/diagnostics/client-diagnostics";
import type { GenerationTask } from "@/services/api/task-center";

export type TaskQueryIdentifier = {
    key: "task" | "providerTask" | "request" | "trace" | "operation";
    label: string;
    value: string;
};

export type TaskTimelineItem = {
    label: string;
    value: string;
};

/** 固定 24 小时制时间格式，避免跟随系统语言在中文界面里出现 PM/AM 或不同日期顺序。 */
export function formatTaskTimestamp(value?: string): string {
    if (!value?.trim()) return "";
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return value.trim();
    const date = new Date(timestamp);
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function latestRequestId(task: GenerationTask): string {
    const direct = task.failureDiagnostics?.requestId?.trim();
    if (direct) return direct;
    const requests = task.failureDiagnostics?.requests;
    if (!Array.isArray(requests)) return "";
    for (let index = requests.length - 1; index >= 0; index -= 1) {
        const requestId = requests[index]?.requestId?.trim();
        if (requestId) return requestId;
    }
    return "";
}

function taskTraceId(task: GenerationTask): string {
    return task.traceId?.trim() || getDiagnosticTraceId(task.id) || "";
}

function providerTaskId(task: GenerationTask): string {
    return task.providerRequestId?.trim() || task.failureDiagnostics?.providerTaskId?.trim() || "";
}

export function taskQueryIdentifiers(task: GenerationTask): TaskQueryIdentifier[] {
    const rows: TaskQueryIdentifier[] = [];
    const add = (key: TaskQueryIdentifier["key"], label: string, value?: string) => {
        const trimmed = value?.trim();
        if (trimmed) rows.push({ key, label, value: trimmed });
    };
    add("task", "任务 ID", task.id);
    add("providerTask", "上游任务 ID", providerTaskId(task));
    add("request", "请求 ID", latestRequestId(task));
    add("trace", "Trace ID", taskTraceId(task));
    add("operation", "操作 ID", task.clientOperationId);
    return rows;
}

export function taskTimelineItems(task: GenerationTask, nowMs = Date.now()): TaskTimelineItem[] {
    const rows: TaskTimelineItem[] = [];
    const add = (label: string, value: string) => {
        if (value) rows.push({ label, value });
    };
    add("创建时间", formatTaskTimestamp(task.createdAt));
    add("开始时间", formatTaskTimestamp(task.startedAt));
    const outcome = readTaskOutcome(task);
    const reconciling = Boolean(outcome && isTaskOutcomeReconciling(outcome));
    if (reconciling) add("核对截止时间", formatTaskTimestamp(outcome?.reconcileDeadline));
    if (!reconciling) {
        add("完成时间", formatTaskTimestamp(task.completedAt));
        add("耗时", taskDurationText(task, nowMs));
    }
    return rows;
}

function taskDurationText(task: GenerationTask, nowMs = Date.now()): string {
    const start = Date.parse(task.startedAt || task.createdAt);
    const end = task.completedAt ? Date.parse(task.completedAt) : task.status === "queued" || task.status === "running" ? nowMs : Number.NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
    const totalSeconds = Math.max(0, Math.round((end - start) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return minutes ? `${minutes}分 ${seconds}秒` : `${seconds}秒`;
}

export function buildTaskDiagnosticCopy(
    task: GenerationTask,
    options: { modelName?: string; statusLabel?: string; reason?: string } = {},
): string {
    const lines: string[] = [];
    const add = (label: string, value?: string) => {
        const trimmed = value?.trim();
        if (trimmed) lines.push(`${label}：${trimmed}`);
    };
    add("任务 ID", task.id);
    add("上游任务 ID", providerTaskId(task));
    add("请求 ID", latestRequestId(task));
    add("Trace ID", taskTraceId(task));
    add("操作 ID", task.clientOperationId);
    add("渠道", task.provider);
    add("模型", options.modelName || task.model);
    add("状态", options.statusLabel);
    add("阶段", task.stage);
    add("错误码", task.errorCode);
    add("说明", options.reason);
    if (task.error && task.error.trim() !== options.reason?.trim()) add("原始错误", task.error);
    for (const item of taskTimelineItems(task)) add(item.label, item.value);
    return lines.join("\n");
}
