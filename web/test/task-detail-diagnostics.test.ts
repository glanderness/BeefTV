import { describe, expect, test } from "bun:test";

import { buildTaskDiagnosticCopy, formatTaskTimestamp, taskLifecycleSteps, taskQueryIdentifiers, taskTimelineItems, taskUpstreamFailureDetail } from "../src/lib/task-detail-diagnostics";
import type { GenerationTask } from "../src/services/api/task-center";

function task(overrides: Partial<GenerationTask> = {}): GenerationTask {
    return {
        id: "task-local-1",
        type: "canvas_video",
        status: "failed",
        prompt: "测试提示词",
        attempts: 1,
        createdAt: "2026-12-19T06:36:45.000Z",
        updatedAt: "2026-12-19T06:36:45.000Z",
        ...overrides,
    };
}

describe("task detail diagnostics", () => {
    test("formats timestamps in a fixed 24-hour format independent of locale", () => {
        const local = new Date(2026, 11, 19, 14, 36, 45);
        expect(formatTaskTimestamp(local.toISOString())).toBe("2026-12-19 14:36:45");
        expect(formatTaskTimestamp("")).toBe("");
        expect(formatTaskTimestamp("not-a-date")).toBe("not-a-date");
    });

    test("collects local task ID, upstream task ID, request ID, trace ID and operation ID", () => {
        const rows = taskQueryIdentifiers(task({
            id: "task-local-1",
            providerRequestId: "provider-task-9",
            traceId: "trace-abc",
            clientOperationId: "op-1",
            failureDiagnostics: {
                source: "upstream_http",
                requestId: "",
                requests: [
                    { operation: "submit", method: "POST", dispatched: true, outcome: "http_error", requestId: "req-submit", startedAt: "2026-12-19T06:36:45.000Z", durationMs: 120 },
                    { operation: "poll", method: "GET", dispatched: true, outcome: "response_received", requestId: "req-poll", startedAt: "2026-12-19T06:36:46.000Z", durationMs: 80 },
                ],
            },
        }));

        expect(rows).toEqual([
            { key: "task", label: "任务 ID", value: "task-local-1" },
            { key: "providerTask", label: "上游任务 ID", value: "provider-task-9" },
            { key: "request", label: "请求 ID", value: "req-poll" },
            { key: "trace", label: "Trace ID", value: "trace-abc" },
            { key: "operation", label: "操作 ID", value: "op-1" },
        ]);
    });

    test("falls back to diagnostics providerTaskId and direct requestId", () => {
        const rows = taskQueryIdentifiers(task({
            providerRequestId: "",
            failureDiagnostics: { source: "upstream_response", providerTaskId: "provider-task-diag", requestId: "req-direct" },
        }));
        expect(rows.find((item) => item.key === "providerTask")?.value).toBe("provider-task-diag");
        expect(rows.find((item) => item.key === "request")?.value).toBe("req-direct");
    });

    test("reconcile tasks show deadline instead of completion and duration", () => {
        const deadline = new Date(2026, 11, 19, 15, 21, 0).toISOString();
        const items = taskTimelineItems(task({
            createdAt: new Date(2026, 11, 19, 14, 36, 45).toISOString(),
            startedAt: new Date(2026, 11, 19, 14, 37, 0).toISOString(),
            completedAt: new Date(2026, 11, 19, 14, 36, 45).toISOString(),
            outcome: { phase: "failed", regenerate: "blocked", reason: "settlement_pending", reconcileDeadline: deadline },
        }), Date.parse("2026-12-19T07:00:00.000Z"));

        expect(items).toEqual([
            { label: "创建时间", value: "2026-12-19 14:36:45" },
            { label: "开始时间", value: "2026-12-19 14:37:00" },
            { label: "核对截止时间", value: "2026-12-19 15:21:00" },
        ]);
    });

    test("completed tasks show completion time and duration", () => {
        const items = taskTimelineItems(task({
            status: "succeeded",
            createdAt: new Date(2026, 11, 19, 14, 0, 0).toISOString(),
            startedAt: new Date(2026, 11, 19, 14, 0, 5).toISOString(),
            completedAt: new Date(2026, 11, 19, 14, 1, 10).toISOString(),
            outcome: { phase: "ready", regenerate: "allowed", reason: "result_ready" },
        }), Date.parse("2026-12-19T07:00:00.000Z"));

        expect(items).toEqual([
            { label: "创建时间", value: "2026-12-19 14:00:00" },
            { label: "开始时间", value: "2026-12-19 14:00:05" },
            { label: "完成时间", value: "2026-12-19 14:01:10" },
            { label: "执行耗时", value: "1分 5秒" },
        ]);
    });

    test("diagnostic copy includes queryable identifiers and status", () => {
        const text = buildTaskDiagnosticCopy(task({
            id: "task-local-1",
            providerRequestId: "provider-task-9",
            provider: "vertical-test",
            model: "vertical-video",
            stage: "submission_unknown",
            error: "上游原始错误：HTTP 429",
            errorCode: "provider_reconcile_pending",
            outcome: { phase: "failed", regenerate: "blocked", reason: "settlement_pending", reconcileDeadline: new Date(2026, 11, 19, 15, 21, 0).toISOString() },
            failureDiagnostics: { source: "upstream_http", requestId: "req-direct" },
        }), { modelName: "Vertical Video", statusLabel: "正在核对", reason: "正在核对，预计 15:21 前有结论" });

        expect(text).toContain("任务 ID：task-local-1");
        expect(text).toContain("上游任务 ID：provider-task-9");
        expect(text).toContain("请求 ID：req-direct");
        expect(text).toContain("渠道：vertical-test");
        expect(text).toContain("模型：Vertical Video");
        expect(text).toContain("状态：正在核对");
        expect(text).toContain("错误码：provider_reconcile_pending");
        expect(text).toContain("说明：正在核对，预计 15:21 前有结论");
        expect(text).toContain("原始错误：上游原始错误：HTTP 429");
        expect(text).toContain("核对截止时间：2026-12-19 15:21:00");
    });

    test("running reconciling task shows warning step and reconcile deadline instead of elapsed", () => {
        const deadline = new Date(2026, 11, 24, 17, 37, 51).toISOString();
        const reconcilingTask = task({
            status: "running",
            stage: "正在核对结果",
            createdAt: new Date(2026, 11, 24, 17, 7, 51).toISOString(),
            startedAt: new Date(2026, 11, 24, 17, 7, 51).toISOString(),
            outcome: { phase: "running", regenerate: "blocked", reason: "reconcile_pending", reconcileDeadline: deadline },
        });
        expect(taskLifecycleSteps(reconcilingTask).find((step) => step.key === "generate")?.state).toBe("warning");
        expect(taskTimelineItems(reconcilingTask)).toEqual([
            { label: "创建时间", value: "2026-12-24 17:07:51" },
            { label: "开始时间", value: "2026-12-24 17:07:51" },
            { label: "核对截止时间", value: "2026-12-24 17:37:51" },
        ]);
    });

    test("retrievable and fetching tasks label cloud completion instead of finished", () => {
        const created = new Date(2026, 11, 19, 14, 0, 0).toISOString();
        const started = new Date(2026, 11, 19, 14, 0, 5).toISOString();
        const completed = new Date(2026, 11, 19, 14, 1, 10).toISOString();
        expect(taskTimelineItems(task({
            status: "succeeded",
            createdAt: created,
            startedAt: started,
            completedAt: completed,
            outcome: { phase: "retrievable", regenerate: "blocked", reason: "delivery_pending" },
        }))).toEqual([
            { label: "创建时间", value: "2026-12-19 14:00:00" },
            { label: "开始时间", value: "2026-12-19 14:00:05" },
            { label: "云端生成完成", value: "2026-12-19 14:01:10" },
            { label: "生成耗时", value: "1分 5秒" },
        ]);

        const fetchingItems = taskTimelineItems(task({
            status: "running",
            createdAt: created,
            startedAt: started,
            outcome: { phase: "fetching", regenerate: "blocked", reason: "result_fetching" },
        }), new Date(2026, 11, 19, 14, 0, 45).getTime());
        expect(fetchingItems).toEqual([
            { label: "创建时间", value: "2026-12-19 14:00:00" },
            { label: "开始时间", value: "2026-12-19 14:00:05" },
            { label: "已用时", value: "40秒" },
        ]);
    });

    test("taskLifecycleSteps maps every stage across submit, queue, generate, and deliver", () => {
        expect(taskLifecycleSteps(task({ status: "running", stage: "正在提交生成任务" })).map((s) => s.state)).toEqual(["active", "pending", "pending", "pending"]);
        expect(taskLifecycleSteps(task({ status: "running", stage: "云端正常排队中（排队第 2 位）" })).map((s) => s.state)).toEqual(["done", "active", "pending", "pending"]);
        expect(taskLifecycleSteps(task({ status: "running", stage: "视频生成中", outcome: { phase: "running", regenerate: "blocked", reason: "task_running" } })).map((s) => s.state)).toEqual(["done", "done", "active", "pending"]);
        expect(taskLifecycleSteps(task({ status: "succeeded", outcome: { phase: "fetching", regenerate: "blocked", reason: "result_fetching" } })).map((s) => s.state)).toEqual(["done", "done", "done", "active"]);
        expect(taskLifecycleSteps(task({ status: "succeeded", stage: "正在取回结果", outcome: { phase: "retrievable", regenerate: "blocked", reason: "delivery_pending" } })).map((s) => s.state)).toEqual(["done", "done", "done", "active"]);
        expect(taskLifecycleSteps(task({ status: "succeeded", stage: "delivery_paused", outcome: { phase: "retrievable", regenerate: "blocked", reason: "delivery_pending" } })).map((s) => s.state)).toEqual(["done", "done", "done", "warning"]);
        expect(taskLifecycleSteps(task({ status: "failed", stage: "submission_unknown", outcome: { phase: "retrievable", regenerate: "blocked", reason: "submission_unknown" } })).map((s) => s.state)).toEqual(["done", "done", "active", "pending"]);
        expect(taskLifecycleSteps(task({ status: "failed", stage: "recovery_stopped", outcome: { phase: "retrievable", regenerate: "blocked", reason: "submission_unknown" } })).map((s) => s.state)).toEqual(["done", "done", "warning", "pending"]);
        expect(taskLifecycleSteps(task({ status: "failed", outcome: { phase: "failed", regenerate: "blocked", reason: "settlement_pending" } })).map((s) => s.state)).toEqual(["done", "done", "warning", "pending"]);
        expect(taskLifecycleSteps(task({ status: "succeeded", outcome: { phase: "ready", regenerate: "allowed", reason: "result_ready" } })).map((s) => s.state)).toEqual(["done", "done", "done", "done"]);
        expect(taskLifecycleSteps(task({ status: "failed", outcome: { phase: "failed", regenerate: "allowed", reason: "request_not_sent" } })).map((s) => s.state)).toEqual(["error", "pending", "pending", "pending"]);
        expect(taskLifecycleSteps(task({ status: "failed", startedAt: "2026-12-19T06:36:46.000Z", outcome: { phase: "failed", regenerate: "allowed", reason: "refunded" } })).map((s) => s.state)).toEqual(["done", "done", "error", "pending"]);
    });

    test("taskUpstreamFailureDetail and diagnostic copy expose sanitized plugin failure summary", () => {
        const failedTask = task({
            status: "failed",
            error: "生成失败。请查看详情后再决定是否重试。",
            failureDiagnostics: {
                source: "unknown",
                summary: "Lumen：provider_unavailable",
                requests: [{ operation: "submit", method: "POST", dispatched: true, outcome: "response_received", startedAt: "2026-12-29T15:28:02Z", durationMs: 2260 }],
            },
        });
        expect(taskUpstreamFailureDetail(failedTask)).toBe("上游返回：Lumen：provider_unavailable");
        const copied = buildTaskDiagnosticCopy(failedTask, { modelName: "seedance-2.0-fast", channelLabel: "光屿 Lumen", statusLabel: "失败", reason: failedTask.error });
        expect(copied).toContain("错误摘要：Lumen：provider_unavailable");
        expect(copied).toContain("渠道：光屿 Lumen");
        expect(copied).not.toContain("错误码：unknown");
        expect(copied).not.toContain("请查看详情后再决定是否重试");

        const unsentTask = task({
            status: "failed",
            error: "生成失败。请查看详情后再决定是否重试。",
            failureDiagnostics: {
                source: "unknown",
                summary: "internal debug detail",
                requests: [{ operation: "submit", method: "POST", dispatched: false, outcome: "not_dispatched", startedAt: "2026-12-29T15:28:02Z", durationMs: 10 }],
            },
        });
        expect(taskUpstreamFailureDetail(unsentTask)).toBe("");
    });
});
