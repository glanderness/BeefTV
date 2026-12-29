import { explainGenerationError, formatUpstreamFailureDetail } from "@/lib/generation-error";
import { DEFAULT_GENERATION_ERROR_MESSAGE } from "@/lib/generation-error-classifiers";
import { isCloudQueuedStage } from "@/lib/generation-task-display";
import { isRetrievableActive, isTaskOutcomeReconciling, readTaskOutcome, type TaskOutcome } from "@/lib/task-outcome";
import { getDiagnosticTraceId } from "@/services/diagnostics/client-diagnostics";
import type { GenerationTask } from "@/services/api/task-center";

export type TaskLifecycleStepKey = "submit" | "queue" | "generate" | "deliver";
export type TaskLifecycleStepState = "done" | "active" | "warning" | "error" | "pending";
export type TaskLifecycleStep = {
    key: TaskLifecycleStepKey;
    label: string;
    state: TaskLifecycleStepState;
};

const SUBMITTING_STAGES = new Set(["正在准备生成任务", "正在准备参考素材", "正在提交生成任务"]);

export function taskLifecycleSteps(task: GenerationTask, outcome?: TaskOutcome): TaskLifecycleStep[] {
    const resolvedOutcome = outcome ?? readTaskOutcome(task);
    const stage = task.stage?.trim() || "";
    const states: Record<TaskLifecycleStepKey, TaskLifecycleStepState> = {
        submit: "pending",
        queue: "pending",
        generate: "pending",
        deliver: "pending",
    };

    if (resolvedOutcome?.phase === "ready") {
        states.submit = "done";
        states.queue = "done";
        states.generate = "done";
        states.deliver = "done";
    } else if (resolvedOutcome?.phase === "fetching") {
        states.submit = "done";
        states.queue = "done";
        states.generate = "done";
        states.deliver = "active";
    } else if (resolvedOutcome?.phase === "retrievable") {
        states.submit = "done";
        states.queue = "done";
        const activeRetrieve = isRetrievableActive(resolvedOutcome, task.stage, task);
        if (task.status === "succeeded" || resolvedOutcome.reason === "delivery_pending") {
            states.generate = "done";
            states.deliver = activeRetrieve ? "active" : "warning";
        } else {
            states.generate = activeRetrieve ? "active" : "warning";
            states.deliver = "pending";
        }
    } else if (isTaskOutcomeReconciling(resolvedOutcome)) {
        states.submit = "done";
        states.queue = "done";
        states.generate = "warning";
        states.deliver = "pending";
    } else if (resolvedOutcome?.phase === "failed") {
        if (resolvedOutcome.reason === "request_not_sent") {
            states.submit = "error";
        } else if (task.startedAt || task.providerRequestId) {
            states.submit = "done";
            states.queue = "done";
            states.generate = "error";
        } else {
            states.submit = "done";
            states.queue = "error";
        }
    } else if (SUBMITTING_STAGES.has(stage)) {
        states.submit = "active";
    } else if (task.status === "queued" || isCloudQueuedStage(stage)) {
        states.submit = "done";
        states.queue = "active";
    } else {
        states.submit = "done";
        states.queue = "done";
        states.generate = "active";
    }

    return [
        { key: "submit", label: "已提交", state: states.submit },
        { key: "queue", label: "云端排队", state: states.queue },
        { key: "generate", label: "模型生成", state: states.generate },
        { key: "deliver", label: "取回入库", state: states.deliver },
    ];
}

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
    const awaitingDelivery = outcome?.phase === "retrievable" || outcome?.phase === "fetching";
    if (reconciling) {
        add("核对截止时间", formatTaskTimestamp(outcome?.reconcileDeadline));
        return rows;
    }
    if (awaitingDelivery) {
        if (task.completedAt) {
            add("云端生成完成", formatTaskTimestamp(task.completedAt));
            add("生成耗时", taskDurationText(task, nowMs));
        } else {
            add("已用时", taskDurationText(task, nowMs));
        }
        return rows;
    }
    add("完成时间", formatTaskTimestamp(task.completedAt));
    add(task.startedAt && task.completedAt ? "执行耗时" : "耗时", taskDurationText(task, nowMs));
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

export function taskUpstreamFailureDetail(task: GenerationTask): string {
    if (!task.failureDiagnostics?.summary?.trim()) return "";
    const explanation = explainGenerationError({
        code: task.errorCode,
        message: task.error,
        stage: task.stage,
        taskId: task.id,
        requestId: task.providerRequestId,
    });
    return formatUpstreamFailureDetail(explanation, {
        taskId: task.id,
        stage: task.stage,
        providerRequestId: task.providerRequestId,
        failureDiagnostics: task.failureDiagnostics,
    });
}

export function buildTaskDiagnosticCopy(
    task: GenerationTask,
    options: { modelName?: string; channelLabel?: string; statusLabel?: string; reason?: string } = {},
): string {
    const lines: string[] = [];
    const add = (label: string, value?: string) => {
        const trimmed = value?.trim();
        if (trimmed) lines.push(`${label}：${trimmed}`);
    };
    const outcome = readTaskOutcome(task);
    const bareDetail = taskUpstreamFailureDetail(task).replace(/^上游返回：/, "").trim();
    const rawReason = options.reason?.trim() || "";
    const reasonText =
        bareDetail && rawReason === DEFAULT_GENERATION_ERROR_MESSAGE ? "" : rawReason;
    const errorText = task.error?.trim() || "";
    const steps = taskLifecycleSteps(task, outcome);
    const failedStep = steps.find((step) => step.state === "error");
    const stageText =
        outcome?.phase === "failed" && failedStep?.key === "generate" && SUBMITTING_STAGES.has(task.stage?.trim() || "")
            ? "模型生成"
            : task.stage;
    add("任务 ID", task.id);
    add("上游任务 ID", providerTaskId(task));
    add("请求 ID", latestRequestId(task));
    add("Trace ID", taskTraceId(task));
    add("操作 ID", task.clientOperationId);
    add("渠道", options.channelLabel || task.provider);
    add("模型", options.modelName || task.model);
    add("状态", options.statusLabel);
    add("阶段", stageText);
    if (task.errorCode && task.errorCode.trim().toLowerCase() !== "unknown") add("错误码", task.errorCode);
    add("说明", reasonText);
    if (
        errorText &&
        errorText !== reasonText &&
        !(bareDetail && errorText === DEFAULT_GENERATION_ERROR_MESSAGE)
    ) {
        add("原始错误", task.error);
    }
    if (bareDetail && bareDetail !== reasonText && bareDetail !== errorText && !reasonText.includes(bareDetail) && !errorText.includes(bareDetail)) {
        add("错误摘要", bareDetail);
    }
    for (const item of taskTimelineItems(task)) add(item.label, item.value);
    return lines.join("\n");
}
