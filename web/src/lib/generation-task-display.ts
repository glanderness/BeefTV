import { l } from "@/i18n";
import { isTaskOutcomeReconciling, isTaskOutcomeSubmissionUncertain, normalizeTaskOutcome, taskOutcomeCopy } from "@/lib/task-outcome";
import type { GenerationTask, TaskStatus } from "@/services/api/task-center";

export const statusLabel: Record<TaskStatus, string> = {
    queued: "排队中",
    running: "生成中",
    text_replay: "失败",
    succeeded: "已完成",
    failed: "失败",
    cancelled: "已取消",
};

type GenerationTaskDisplayTarget = Pick<GenerationTask, "status" | "stage"> & {
    outcome?: GenerationTask["outcome"];
    providerCancelStatus?: GenerationTask["providerCancelStatus"];
};

export function isGenerationTaskSubmissionUncertain(task: GenerationTaskDisplayTarget) {
    const outcome = normalizeTaskOutcome(task.outcome);
    if (outcome) {
        return isTaskOutcomeSubmissionUncertain(outcome);
    }
    return task.stage === "submission_unknown";
}

const STATUS_LABEL_EN: Record<TaskStatus, string> = {
    queued: "Queued",
    running: "Generating",
    text_replay: "Failed",
    succeeded: "Completed",
    failed: "Failed",
    cancelled: "Cancelled",
};

export function generationTaskStatusLabel(task: GenerationTaskDisplayTarget) {
    const outcome = normalizeTaskOutcome(task.outcome);
    if (outcome) {
        return taskOutcomeCopy(outcome, undefined, { providerCancelStatus: task.providerCancelStatus, stage: task.stage }).badge;
    }
    if (task.stage === "recovery_stopped") return l("待取回结果", "Ready to retrieve");
    if (isGenerationTaskSubmissionUncertain(task)) return l("提交结果待确认", "Confirming submission");
    if (task.stage === "delivery_paused" || task.stage === "delivery_timed_out") return l("待取回结果", "Ready to retrieve");
    return l(statusLabel[task.status], STATUS_LABEL_EN[task.status]);
}

export function generationTaskStageLabel(task: GenerationTaskDisplayTarget) {
    const outcome = normalizeTaskOutcome(task.outcome);
    if (
        outcome &&
        (outcome.phase === "retrievable" ||
            isTaskOutcomeReconciling(outcome) ||
            outcome.reason === "cancelled_result_unconfirmed" ||
            (outcome.phase === "failed" && (task.providerCancelStatus === "requested" || task.providerCancelStatus === "uncertain" || task.stage === "recovery_stopped")))
    ) {
        return taskOutcomeCopy(outcome, undefined, { providerCancelStatus: task.providerCancelStatus, stage: task.stage }).reason;
    }
    if (!outcome && task.stage === "recovery_stopped") return l("已停止自动取回，原任务结果仍会保留", "Auto-fetch paused; original result is kept");
    if (isGenerationTaskSubmissionUncertain(task)) return l("为避免重复创建上游任务，未自动重试", "Not auto-retried to avoid duplicate runs");
    if (task.stage === "delivery_paused") return l("已暂停取回结果", "Result download paused");
    if (task.stage === "delivery_timed_out") return l("下载超时，可继续取回原结果", "Download timed out; resume to fetch");
    if (task.stage === "generating") return l("生成中", "Generating");
    if (task.stage === "queued") return l("排队中", "Queued");
    const cloudQueued = cloudQueuedStageDisplay(task.stage);
    if (cloudQueued) return cloudQueued.title;
    if (task.stage === "等待队列调度") return l(task.stage, "Waiting in queue");
    if (task.stage === "后端接管任务") return l(task.stage, "Queued on server");
    if (task.stage === "正在连接上游" || task.stage === "调用生成模型") return l(task.stage, "Starting generation");
    return task.stage || generationTaskStatusLabel(task);
}

export const CLOUD_QUEUED_STAGE_PREFIX = "云端正常排队中";

export function isCloudQueuedStage(stage?: string) {
    return typeof stage === "string" && stage.trim().startsWith(CLOUD_QUEUED_STAGE_PREFIX);
}

export function cloudQueuedStageDisplay(stage?: string): { title: string; detail: string } | null {
    if (!isCloudQueuedStage(stage)) return null;
    const trimmed = stage!.trim();
    const match = trimmed.match(/[（(]([^）)]+)[）)]/);
    const positionDetail = match?.[1]?.trim();
    return {
        title: l("任务正常排队中", "Queued"),
        detail: positionDetail
            ? l(`${positionDetail} · 轮到后自动开始`, `${positionDetail.replace(/第\s*(\d+)\s*位/, "#$1 in queue")} · Starting automatically`)
            : l("请勿重复提交，轮到后自动开始", "Queued — will start automatically"),
    };
}

export function generationTaskShowsProgress(task: GenerationTaskDisplayTarget) {
    const outcome = normalizeTaskOutcome(task.outcome);
    if (outcome && outcome.phase !== "running" && outcome.phase !== "fetching") return false;
    if (!outcome && task.stage === "recovery_stopped") return false;
    if (isGenerationTaskSubmissionUncertain(task) || task.stage === "delivery_paused" || task.stage === "delivery_timed_out") return false;
    if (isCloudQueuedStage(task.stage)) return false;
    // 排队、后端接管和连接供应商都没有真实百分比。只有上游状态响应
    // 已经写回任务后才显示进度，避免所有图片/视频长期停在同一个假数值。
    if (["等待队列调度", "后端接管任务", "正在连接上游", "调用生成模型"].includes(task.stage || "")) return false;
    return true;
}

/** 上游百分比多久没动，就不再把它画成一根停住的进度条。 */
export const GENERATION_PROGRESS_STALL_MS = 60_000;

export const GENERATION_VIDEO_EXPECTATION = "视频通常要几分钟，可以先做别的。";

export type GenerationProgressRecord = { progress: number; changedAt: number };

/**
 * 记录上游百分比最后一次变化的时间（只在客户端记，不改任务数据）。
 * 百分比没变就原样返回旧记录，变了或第一次看到就以 now 作为变化时间。
 */
export function trackGenerationProgressChange(previous: GenerationProgressRecord | undefined, progress: number, now: number): GenerationProgressRecord {
    if (previous && previous.progress === progress) return previous;
    return { progress, changedAt: now };
}

export type GenerationProgressDisplay = {
    /** none：不画进度条；determinate：按真实百分比画；indeterminate：百分比久未变化，改为循环扫描。 */
    bar: "none" | "determinate" | "indeterminate";
    /** 只在 determinate 时给出，永远是上游返回的真实值。 */
    percent: number | null;
    /** 视频任务进行中给出的一句预期说明。 */
    expectation: string | null;
};

export function generationProgressDisplay(input: {
    status: GenerationTask["status"];
    progress: number | null;
    progressChangedAt?: number;
    now: number;
    isVideo: boolean;
}): GenerationProgressDisplay {
    const active = input.status === "queued" || input.status === "running";
    const expectation = active && input.isVideo ? GENERATION_VIDEO_EXPECTATION : null;
    if (input.progress === null) return { bar: "none", percent: null, expectation };
    const stalled = input.status === "running"
        && input.progressChangedAt !== undefined
        && input.now - input.progressChangedAt >= GENERATION_PROGRESS_STALL_MS;
    if (stalled) return { bar: "indeterminate", percent: null, expectation };
    return { bar: "determinate", percent: input.progress, expectation };
}

/** 已用时间，例如「3分12秒」「1时05分」。 */
export function formatGenerationElapsed(elapsedMs: number) {
    const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
    if (seconds < 60) return l(`${seconds}秒`, `${seconds}s`);
    const minutes = Math.floor(seconds / 60);
    return minutes < 60
        ? l(`${minutes}分${seconds % 60}秒`, `${minutes}m ${seconds % 60}s`)
        : l(`${Math.floor(minutes / 60)}时${minutes % 60}分`, `${Math.floor(minutes / 60)}h ${minutes % 60}m`);
}

export const operationOptions = [
    { label: "文生视频", value: "text_to_video" },
    { label: "图生视频", value: "image_to_video" },
    { label: "全模态参考", value: "reference_to_video" },
    { label: "视频续写", value: "extend" },
    { label: "视频局部修改", value: "inpaint" },
    { label: "元素替换", value: "replace_element" },
    { label: "镜头/运镜调整", value: "camera_motion" },
    { label: "风格迁移", value: "style_transfer" },
    { label: "参考音频生成视频", value: "audio_to_video" },
    { label: "结果版本对比", value: "compare_versions" },
];

export const operationLabelByValue = new Map(operationOptions.map((item) => [item.value, item.label]));

export const taskTypeLabel: Record<string, string> = {
    canvas_image: "画布生图",
    canvas_video: "画布视频",
    canvas_audio: "画布音频",
    canvas_text: "画布文本",
};

export function formatTaskKind(task: GenerationTask) {
    const typeLabel = taskTypeLabel[task.type];
    const operationLabel = task.operation ? operationLabelByValue.get(task.operation) : "";

    if (task.type === "canvas_video" && operationLabel) return `${typeLabel || "画布视频"} · ${operationLabel}`;
    if (typeLabel) return typeLabel;
    if (operationLabel) return operationLabel;
    if (task.type.startsWith("video_")) return "视频任务";
    return "生成任务";
}
