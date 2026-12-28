import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    CanvasAssistantApprovalCard,
} from "@/pages/canvas/canvas-assistant-approval-card";
import { ApprovalAutoBudgetRow } from "@/components/layout/workspace-approval-triage";
import {
    CanvasAssistantExecutionMenu,
    MANDATE_PRESET_AMOUNTS,
    resolveEffectivePendingMandate,
} from "@/pages/canvas/canvas-assistant-execution-menu";
import { CanvasAssistantTurnView } from "@/pages/canvas/canvas-assistant-turn";
import {
    extractHistoryPendingApprovals,
} from "@/pages/canvas/canvas-assistant-recovery";
import { useWorkspaceMultiProjectStore } from "@/stores/use-workspace-multi-project-store";
import { assistantLifecycleText } from "@/pages/canvas/canvas-assistant-copy";
import {
    confirmAssistantProduction,
    createAssistantMandate,
    decideAssistantApproval,
    ensureAgentUiSession,
    listAssistantMandates,
    resetAgentUiSession,
    revokeAssistantMandate,
    streamAgentChat,
    type AssistantGenerationProposal,
    type AssistantHistory,
    type AssistantPendingApproval,
    type AssistantTurn,
} from "@/services/api/agent-assistant";
import { apiClient, configureApiRuntime, http } from "@/services/api/request";
import * as requestRuntime from "@/services/api/request";
import {
    DEFAULT_ASSISTANT_DEFAULT_AUTO_BUDGET_CNY,
    normalizeAssistantDefaultAutoBudgetCny,
} from "@/services/api/workspace-settings";

describe("PR-5 Canvas Assistant ProductionMandate & Approval Card UI", () => {
    test("CanvasAssistantApprovalCard 展示批准本次、预算内自动放行（上限 ¥X）与拒绝按钮及报价摘要", () => {
        const approval: AssistantPendingApproval = {
            proposalId: "ap-shot-1",
            toolName: "canvas_generation_submit",
            opName: "canvas.generation.submit",
            summary: "即将生成 2 张首帧图",
            estimatedCny: 3.5,
            unquotedCount: 1,
            suggestedCapCny: 50,
            kinds: ["image", "media_review"],
            targets: [
                { nodeId: "n-1", title: "镜头 1 · 夜景街道", kind: "image", model: "seedream-5.0-pro" },
                { nodeId: "n-2", title: "镜头 2 · 室内特写", kind: "image", model: "seedream-5.0-pro" },
            ],
        };
        const html = renderToStaticMarkup(
            <CanvasAssistantApprovalCard
                approval={approval}
                onApproveOnce={() => {}}
                onApproveMandate={() => {}}
                onReject={() => {}}
            />,
        );
        expect(html).toContain("待批准 · 付费操作");
        expect(html).toContain("即将生成 2 张首帧图");
        expect(html).toContain("查看 2 项生成明细");
        expect(html).toContain("镜头 1 · 夜景街道");
        expect(html).toContain("seedream-5.0-pro");
        expect(html).toContain("约 ¥3.50 + 1 项无报价");
        expect(html).toContain("图片生成 · 媒体审片");
        expect(html).toContain("同时允许无报价/自带 Key 调用（限 4 次）");
        expect(html).toContain("批准本次");
        expect(html).toContain("预算内自动放行（上限 ¥50）");
        expect(html).toContain("拒绝");
    });

    test("CanvasAssistantApprovalCard 对工作区变更/插件/技能安装只展示单次确认与拒绝，不出现预算包按钮", () => {
        const approval: AssistantPendingApproval = {
            proposalId: "ap-eco-1",
            toolName: "workspace_channel_upsert",
            opName: "workspace.channel.upsert",
            summary: "配置模型渠道「DeepSeek 官方」（https://api.deepseek.com/v1，协议 openai）",
            kinds: ["workspace_config"],
        };
        const html = renderToStaticMarkup(
            <CanvasAssistantApprovalCard
                approval={approval}
                onApproveOnce={() => {}}
                onApproveMandate={() => {}}
                onReject={() => {}}
            />,
        );
        expect(html).toContain("待批准 · 工作区变更");
        expect(html).toContain("工作区配置");
        expect(html).toContain("配置模型渠道「DeepSeek 官方」");
        expect(html).toContain("确认执行");
        expect(html).toContain("拒绝");
        expect(html).not.toContain("预算内自动放行");
        expect(html).not.toContain("无报价/自带 Key");
    });

    test("ApprovalAutoBudgetRow 为付费审批提供预算内自动放行按钮，为 external_mcp 隐藏", () => {
        const paidHtml = renderToStaticMarkup(
            <ApprovalAutoBudgetRow
                approval={{
                    proposalId: "ap-triage-paid",
                    canvasId: "c-1",
                    toolName: "canvas_generation_submit",
                    summary: "生成 2 段视频",
                    estimatedCny: 6,
                    suggestedCapCny: 50,
                    kinds: ["video"],
                }}
                onApproveMandate={() => {}}
            />,
        );
        expect(paidHtml).toContain("预算内自动放行（¥50）");

        const mcpHtml = renderToStaticMarkup(
            <ApprovalAutoBudgetRow
                approval={{
                    proposalId: "ap-triage-mcp",
                    canvasId: "c-1",
                    toolName: "mcp__feishu__write",
                    summary: "调用外部工具",
                    kind: "external_mcp",
                    kinds: ["external_mcp"],
                }}
                onApproveMandate={() => {}}
            />,
        );
        expect(mcpHtml).toBe("");
    });

    test("CanvasAssistantApprovalCard 对 external_mcp 展示外部工具调用单次确认卡且不含预算包按钮", () => {
        const approval: AssistantPendingApproval = {
            proposalId: "ap-mcp-1",
            toolName: "mcp__feishu-review__reply_comment",
            opName: "mcp.tool.call",
            summary: "调用外部 MCP「feishu-review」的高危工具 reply_comment（可能修改或删除外部数据；doc_id=doc_123）",
            kind: "external_mcp",
            kinds: ["external_mcp"],
        };
        const html = renderToStaticMarkup(
            <CanvasAssistantApprovalCard
                approval={approval}
                onApproveOnce={() => {}}
                onApproveMandate={() => {}}
                onReject={() => {}}
            />,
        );
        expect(html).toContain("待批准 · 外部工具调用");
        expect(html).toContain("操作类型：外部工具调用");
        expect(html).toContain("feishu-review");
        expect(html).toContain("reply_comment");
        expect(html).toContain("确认执行");
        expect(html).toContain("拒绝");
        expect(html).not.toContain("预算内自动放行");
        expect(html).not.toContain("无报价/自带 Key");
    });

    test("CanvasAssistantTurnView 生成方案卡采用服务端 suggestedCapCny，无报价或已有预算包时不静默放行", () => {
        const proposal: AssistantGenerationProposal = {
            proposalId: "gp-1",
            kind: "image",
            nodeIds: ["n1"],
            model: "image-1",
            modelKey: "beeftv::image-1",
            suggestedCapCny: 50,
            estimate: { amount: 1.5, priced: 1, unknown: 0, text: "预计费用：¥1.50" },
        };
        const turn: AssistantTurn = {
            turnId: "t1",
            userText: "生成分镜图",
            selectedNodeIds: [],
            reply: "请确认",
            toolCalls: [],
            change: null,
            proposals: [proposal],
            error: null,
            cancelled: false,
            createdAt: "2026-11-28T00:00:00Z",
        };
        const withoutMandate = renderToStaticMarkup(
            <CanvasAssistantTurnView
                turn={turn}
                handledProposals={new Set()}
                hasActiveMandate={false}
                onLocate={() => {}}
                onUndo={() => {}}
                onRunProposal={() => {}}
                onDismissProposal={() => {}}
            />,
        );
        expect(withoutMandate).toContain("预算内自动放行（上限 ¥50）");

        const withUnknown = renderToStaticMarkup(
            <CanvasAssistantTurnView
                turn={{
                    ...turn,
                    proposals: [{ ...proposal, estimate: { amount: 0, priced: 0, unknown: 1, text: "暂无价格" } }],
                }}
                handledProposals={new Set()}
                hasActiveMandate={false}
                onLocate={() => {}}
                onUndo={() => {}}
                onRunProposal={() => {}}
                onDismissProposal={() => {}}
            />,
        );
        expect(withUnknown).not.toContain("预算内自动放行");

        const withMandate = renderToStaticMarkup(
            <CanvasAssistantTurnView
                turn={turn}
                handledProposals={new Set()}
                hasActiveMandate={true}
                onLocate={() => {}}
                onUndo={() => {}}
                onRunProposal={() => {}}
                onDismissProposal={() => {}}
            />,
        );
        expect(withMandate).not.toContain("预算内自动放行");

        const completedTurnWithToolError: AssistantTurn = {
            ...turn,
            error: null,
            cancelled: false,
            toolCalls: [{ tool: "media.inspect", args: { nodeId: "n1", mode: "frames" }, isError: true }],
        };
        const completedHtml = renderToStaticMarkup(
            <CanvasAssistantTurnView
                turn={completedTurnWithToolError}
                handledProposals={new Set()}
                hasActiveMandate={false}
                onLocate={() => {}}
                onUndo={() => {}}
                onRunProposal={() => {}}
                onDismissProposal={() => {}}
            />,
        );
        expect(completedHtml).not.toContain("canvas-assistant-failed");
        expect(completedHtml).not.toContain("部分画面未能查看");
        expect(completedHtml).not.toContain("复制排查信息");

        const completedWithWriteError = renderToStaticMarkup(
            <CanvasAssistantTurnView
                turn={{
                    ...turn,
                    error: null,
                    cancelled: false,
                    toolCalls: [
                        { tool: "media.inspect", args: { nodeId: "n1", mode: "frames" }, isError: true },
                        { tool: "canvas.node.update", args: { nodeId: "n1" }, isError: true },
                    ],
                }}
                handledProposals={new Set()}
                hasActiveMandate={false}
                onLocate={() => {}}
                onUndo={() => {}}
                onRunProposal={() => {}}
                onDismissProposal={() => {}}
            />,
        );
        expect(completedWithWriteError).toContain("canvas-assistant-failed");
        expect(completedWithWriteError).toContain("修改节点没有成功");
        expect(completedWithWriteError).not.toContain("部分画面未能查看");
        expect(completedWithWriteError).toContain("复制排查信息");

        const erroredTurnHtml = renderToStaticMarkup(
            <CanvasAssistantTurnView
                turn={{
                    ...turn,
                    error: "turn_timeout",
                    errorReason: "turn_timeout",
                    cancelled: false,
                    toolCalls: [{ tool: "media.inspect", args: { nodeId: "n1", mode: "frames" }, isError: true }],
                }}
                handledProposals={new Set()}
                hasActiveMandate={false}
                onLocate={() => {}}
                onUndo={() => {}}
                onRunProposal={() => {}}
                onDismissProposal={() => {}}
            />,
        );
        expect(erroredTurnHtml).toContain("部分画面未能查看");
        expect(erroredTurnHtml).toContain("复制排查信息");

        const reproposeTurn: AssistantTurn = {
            ...turn,
            proposals: [{ ...proposal, regenerate: true }],
        };
        const withRepropose = renderToStaticMarkup(
            <CanvasAssistantTurnView
                turn={reproposeTurn}
                handledProposals={new Set()}
                proposalFeedback={{ "gp-1": "画布刚有变动，请让助手重新确认方案。" }}
                hasActiveMandate={false}
                onLocate={() => {}}
                onUndo={() => {}}
                onRunProposal={() => {}}
                onReproposeProposal={() => {}}
                onDismissProposal={() => {}}
            />,
        );
        expect(withRepropose).toContain("重新提出方案");
        expect(withRepropose).not.toContain("确认并原地重做");
        expect(withRepropose).not.toContain("确认并生成");
        expect(withRepropose).not.toContain("预算内自动放行");
    });

    test("DEFAULT_ASSISTANT_DEFAULT_AUTO_BUDGET_CNY 默认为 100 且保留显式 0（生成前确认）", () => {
        expect(DEFAULT_ASSISTANT_DEFAULT_AUTO_BUDGET_CNY).toBe(100);
        expect(normalizeAssistantDefaultAutoBudgetCny(undefined)).toBe(100);
        expect(normalizeAssistantDefaultAutoBudgetCny(0)).toBe(0);
        expect(resolveEffectivePendingMandate({
            pendingMandateDraft: undefined,
            fallbackPendingMandate: null,
            defaultAutoBudgetCny: DEFAULT_ASSISTANT_DEFAULT_AUTO_BUDGET_CNY,
            canAutoArmDefaultMandate: true,
            permissionMode: "canvas",
        })).toEqual({ maxAmountCny: 100, maxUnquotedCount: 0 });
        expect(resolveEffectivePendingMandate({
            pendingMandateDraft: null,
            fallbackPendingMandate: null,
            defaultAutoBudgetCny: DEFAULT_ASSISTANT_DEFAULT_AUTO_BUDGET_CNY,
            canAutoArmDefaultMandate: true,
            permissionMode: "canvas",
        })).toBeNull();
        expect(resolveEffectivePendingMandate({
            pendingMandateDraft: undefined,
            fallbackPendingMandate: null,
            defaultAutoBudgetCny: DEFAULT_ASSISTANT_DEFAULT_AUTO_BUDGET_CNY,
            canAutoArmDefaultMandate: false,
            permissionMode: "canvas",
        })).toBeNull();
    });

    test("resolveEffectivePendingMandate 允许从未建过预算包的旧画布默认放行，且撤销/耗尽后不静默重建", () => {
        expect(resolveEffectivePendingMandate({
            pendingMandateDraft: undefined,
            fallbackPendingMandate: null,
            defaultAutoBudgetCny: 50,
            canAutoArmDefaultMandate: true,
            permissionMode: "canvas",
        })).toEqual({ maxAmountCny: 50, maxUnquotedCount: 0 });

        expect(resolveEffectivePendingMandate({
            pendingMandateDraft: null,
            fallbackPendingMandate: null,
            defaultAutoBudgetCny: 50,
            canAutoArmDefaultMandate: true,
            permissionMode: "canvas",
        })).toBeNull();

        expect(resolveEffectivePendingMandate({
            pendingMandateDraft: undefined,
            fallbackPendingMandate: null,
            defaultAutoBudgetCny: 50,
            canAutoArmDefaultMandate: false,
            permissionMode: "canvas",
        })).toBeNull();

        expect(resolveEffectivePendingMandate({
            pendingMandateDraft: undefined,
            fallbackPendingMandate: null,
            defaultAutoBudgetCny: 50,
            canAutoArmDefaultMandate: true,
            permissionMode: "read-only",
        })).toBeNull();
    });

    test("CanvasAssistantExecutionMenu 使用纯图标触发器且不展示冗余说明文案", () => {
        const html = renderToStaticMarkup(
            <CanvasAssistantExecutionMenu
                open={false}
                onOpenChange={() => {}}
                disabled={false}
                isStudio
                studioLaunchpad={false}
                permissionMode="canvas"
                activeMandate={{
                    id: "m-1",
                    canvasId: "c-1",
                    status: "active",
                    maxAmountCny: 100,
                    spentAmountCny: 0.12,
                    reservedAmountCny: 0,
                    remainingCny: 99.88,
                    maxUnquotedCount: 0,
                    usedUnquotedCount: 0,
                    remainingUnquoted: 0,
                    allowedKinds: ["image"],
                    createdAt: "2026-12-28T00:00:00Z",
                    expiresAt: "2026-12-28T03:00:00Z",
                }}
                pendingMandateDraft={null}
                mandateBusy={false}
            />,
        );
        expect(html).toContain('data-mode="auto"');
        expect(html).toContain('data-cap="¥100"');
        expect(html).toContain('data-active="true"');
        expect(html).not.toContain("免确认上限 ¥100");
        expect(html).not.toContain("canvas-assistant-autoconfirm-dot");
        expect(html).not.toContain("剩 ¥");
        expect(MANDATE_PRESET_AMOUNTS).toEqual([5, 20, 50, 100]);
    });

    test("extractHistoryPendingApprovals 与 store syncCanvasToolApprovals 正确保留、去重并清空休眠审批单", () => {
        const history: AssistantHistory = {
            sessionId: "durable:s1",
            turns: [],
            pendingApprovals: [{ proposalId: "ap-1", toolName: "canvas_generation_submit", summary: "镜1生成" }],
            active: {
                turnId: "t-active",
                userText: "做短片",
                selectedNodeIds: [],
                createdAt: "2026-11-28T00:00:00Z",
                status: "running",
                lifecycle: { type: "lifecycle", phase: "approval", toolName: "canvas_generation_submit" },
                pendingApprovals: [{ proposalId: "ap-1", toolName: "canvas_generation_submit", summary: "镜1生成" }],
            },
        };
        expect(assistantLifecycleText(history.active?.lifecycle)).toBe("等待你确认继续执行。");
        useWorkspaceMultiProjectStore.setState({ pendingApprovals: [], decidedProposals: {}, lastSignature: "" });
        const store = useWorkspaceMultiProjectStore.getState();
        store.syncCanvasToolApprovals("c-1", extractHistoryPendingApprovals(history), { mode: "replace", sessionId: "durable:s1" });
        expect(useWorkspaceMultiProjectStore.getState().pendingApprovals).toHaveLength(1);
        expect(useWorkspaceMultiProjectStore.getState().pendingApprovals[0].proposalId).toBe("ap-1");
        expect(useWorkspaceMultiProjectStore.getState().pendingApprovals[0].canvasId).toBe("c-1");

        store.syncCanvasToolApprovals("c-1", [{
            proposalId: "ap-1",
            toolName: "canvas_generation_submit",
            summary: "镜1生成（更新）",
        }], { mode: "upsert", sessionId: "durable:s1" });
        expect(useWorkspaceMultiProjectStore.getState().pendingApprovals).toHaveLength(1);
        expect(useWorkspaceMultiProjectStore.getState().pendingApprovals[0].summary).toBe("镜1生成（更新）");

        store.syncCanvasToolApprovals("c-1", [], { mode: "replace", sessionId: "durable:s1" });
        expect(useWorkspaceMultiProjectStore.getState().pendingApprovals).toEqual([]);
    });
});

describe("PR-5 NDJSON approval_required / heartbeat 流与 Go 预算包 API 契约", () => {
    let previousFetch: typeof fetch;
    let previousBaseURL: string;
    let httpGetSpy: ReturnType<typeof spyOn>;
    let httpPostSpy: ReturnType<typeof spyOn>;

    beforeEach(() => {
        previousFetch = globalThis.fetch;
        previousBaseURL = requestRuntime.apiBaseURL;
        configureApiRuntime("http://127.0.0.1:54321/api", "");
        resetAgentUiSession();
        httpGetSpy = spyOn(http, "get").mockResolvedValue({ mandates: [], activeMandate: null } as never);
        httpPostSpy = spyOn(http, "post").mockImplementation((async (url: string) => {
            if (url === "/assistant/ui-session") {
                return { token: "ui-token-pr5", expiresAt: new Date(Date.now() + 600_000).toISOString() };
            }
            return { ok: true };
        }) as never);
    });

    afterEach(() => {
        resetAgentUiSession();
        globalThis.fetch = previousFetch;
        httpGetSpy.mockRestore();
        httpPostSpy.mockRestore();
        configureApiRuntime(previousBaseURL, String(apiClient.defaults.headers.common["X-Desktop-Token"] || ""));
    });

    test("streamAgentChat 解析实时 approval_required、pending_approvals([]) 与 heartbeat(pendingApprovals: []) 事件", async () => {
        const encoder = new TextEncoder();
        const lines = [
            JSON.stringify({ type: "session", sessionId: "durable:s-live" }),
            JSON.stringify({ type: "approval_required", proposalId: "ap-live-1", toolName: "canvas_generation_submit", estimatedCny: 2.5, summary: "生成首帧" }),
            JSON.stringify({ type: "heartbeat", pendingApprovals: [{ proposalId: "ap-live-1", toolName: "canvas_generation_submit", estimatedCny: 2.5 }] }),
            JSON.stringify({ type: "pending_approvals", pendingApprovals: [] }),
            JSON.stringify({ type: "heartbeat", parked: true, pendingApprovals: [] }),
            JSON.stringify({ type: "turn_end", reply: "已完成", toolCalls: [], error: null, cancelled: false }),
        ].join("\n") + "\n";
        globalThis.fetch = (async () => new Response(
            new ReadableStream({
                start(controller) {
                    controller.enqueue(encoder.encode(lines));
                    controller.close();
                },
            }),
            { status: 200, headers: { "Content-Type": "application/x-ndjson" } },
        )) as unknown as typeof fetch;

        const approvals: AssistantPendingApproval[] = [];
        const snapshots: AssistantPendingApproval[][] = [];
        const heartbeats: AssistantPendingApproval[][] = [];
        await streamAgentChat("c1", "开始做片", {
            onApprovalRequired: (a) => approvals.push(a),
            onPendingApprovals: (list) => snapshots.push(list),
            onHeartbeat: (h) => { if (Array.isArray(h.pendingApprovals)) heartbeats.push(h.pendingApprovals); },
        });
        expect(approvals).toHaveLength(1);
        expect(approvals[0].proposalId).toBe("ap-live-1");
        expect(approvals[0].estimatedCny).toBe(2.5);
        expect(snapshots).toEqual([[]]);
        expect(heartbeats).toHaveLength(2);
        expect(heartbeats[0][0].proposalId).toBe("ap-live-1");
        expect(heartbeats[1]).toEqual([]);
    });

    test("预算包与审批决策 API 携带 UI Session 调用对应后端端点", async () => {
        await ensureAgentUiSession();
        const calls: Array<{ method: string; url: string; body?: unknown }> = [];
        httpGetSpy.mockImplementation((async (url: string) => {
            calls.push({ method: "GET", url });
            return { mandates: [], activeMandate: null };
        }) as never);
        httpPostSpy.mockImplementation((async (url: string, body: unknown) => {
            calls.push({ method: "POST", url, body });
            if (url.includes("/decide")) return { approval: { proposalId: "ap-1" }, signaled: false };
            return { ok: true };
        }) as never);

        await listAssistantMandates("c1", "durable:s1");
        await createAssistantMandate({ canvasId: "c1", maxAmountCny: 50, maxUnquotedCount: 0, expiresInMinutes: 120 });
        await revokeAssistantMandate("pm-1");
        const decided = await decideAssistantApproval("ap-1", { decision: "reject", reason: "超出预算" });
        await confirmAssistantProduction("c1", "t1", {
            proposalId: "gp-1",
            kind: "image",
            nodeIds: ["n1"],
            model: "m1",
            modelKey: "beeftv::m1",
        }, true, { maxAmountCny: 50, maxUnquotedCount: 0 });

        expect(calls[0]).toEqual({ method: "GET", url: "/assistant/mandates?canvasId=c1&sessionId=durable%3As1" });
        expect(calls[1]).toMatchObject({ method: "POST", url: "/assistant/mandates", body: { canvasId: "c1", maxAmountCny: 50, maxUnquotedCount: 0, expiresInMinutes: 120 } });
        expect(calls[2]).toMatchObject({ method: "POST", url: "/assistant/mandates/pm-1/revoke" });
        expect(calls[3]).toMatchObject({ method: "POST", url: "/assistant/approvals/ap-1/decide", body: { decision: "reject", reason: "超出预算" } });
        expect(decided.signaled).toBe(false);
        expect(calls[4]).toMatchObject({ method: "POST", url: "/assistant/turns/t1/proposals/gp-1/production", body: { createMandate: { maxAmountCny: 50, maxUnquotedCount: 0 } } });
    });
});
