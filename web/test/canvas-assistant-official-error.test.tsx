import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { agentAssistantFailureText, agentAssistantTurnErrorText, type AssistantTurn } from "@/services/api/agent-assistant";
import { assistantTurnCanContinue, assistantUnresolvedFailures, ASSISTANT_CONTINUE_PROMPT, getAssistantContinuePrompt } from "@/pages/canvas/canvas-assistant-copy";
import { useLocaleStore } from "@/i18n/store";
import { CanvasAssistantTurnView } from "@/pages/canvas/canvas-assistant-turn";
import { CanvasNodeType } from "@/types/canvas";
const startedNodes = [{ id: "saved-node", type: CanvasNodeType.Video, title: "镜头", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { taskClientOperationId: "proposal:confirmed-proposal:saved-node", taskStatus: "running", status: "loading" } }];
const makeTurn = (reason: string): AssistantTurn => ({
    turnId: "current-turn",
    userText: "检查视频结果",
    reply: "",
    createdAt: "2026-10-08",
    error: "Request timed out.",
    errorReason: reason,
    cancelled: false,
    selectedNodeIds: [],
    toolCalls: [{ tool: "canvas.node.update", args: { nodeId: "saved-node" } }],
    change: { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["saved-node"], updatedNodeIds: [], createdEdgeIds: [] },
    proposals: [{ proposalId: "confirmed-proposal", kind: "video", model: "test-video-model", modelKey: "test-video-model", nodeIds: ["saved-node"] }],
});
for (const reason of ["model_error", "provider_error"])
    test(reason + " is incomplete/continuable while committed changes and started proposal stay visible", () => {
        const turn = makeTurn(reason);
        const before = JSON.stringify(turn);
        let actions = 0;
        const html = renderToStaticMarkup(
            <CanvasAssistantTurnView turn={turn} nodes={startedNodes} dismissedScriptProposals={new Set()} onLocate={() => actions++} onDismissScriptProposal={() => actions++} onContinue={() => actions++} />,
        );
        expect(html).not.toContain("尚未完成");
        expect(html).toContain("回复中途中断");
        expect(html).toContain(">继续<");
        expect(html).toContain("新建 1 个节点");
        expect(html).toContain("生成中");
        expect(html).not.toContain("这一步没有完成");
        expect(actions).toBe(0);
        expect(JSON.stringify(turn)).toBe(before);
        expect(turn.error).toBeTruthy();
    });
test("continuation stays manual and does not expose an action after undo or without a handler", () => {
    const props = { turn: makeTurn("model_error"), nodes: startedNodes, dismissedScriptProposals: new Set<string>(), onLocate: () => {}, onDismissScriptProposal: () => {} };
    expect(renderToStaticMarkup(<CanvasAssistantTurnView {...props} />)).not.toContain(">继续<");
    expect(
        renderToStaticMarkup(
            <CanvasAssistantTurnView
                {...props}
                status={{ undone: true }}
                onContinue={() => {
                    throw Error("must not submit");
                }}
            />,
        ),
    ).not.toContain(">继续<");
    expect(ASSISTANT_CONTINUE_PROMPT).toContain("保留画布已有结果，勿重复创建");
});
test("unknown and fatal policy failures retain existing conservative action eligibility", () => {
    for (const reason of ["forbidden", "native_history_unavailable", "request_budget_storage_unavailable", "unrecognized_reason"]) expect(assistantTurnCanContinue(reason)).toBe(false);
    expect(agentAssistantFailureText("unrecognized_reason", "fallback")).toBe("fallback");
    expect(assistantTurnCanContinue("turn_timeout")).toBe(true);
    expect(assistantTurnCanContinue("model_network_error")).toBe(true);
    const networkHtml = renderToStaticMarkup(
        <CanvasAssistantTurnView
            turn={makeTurn("model_network_error")}
            dismissedScriptProposals={new Set()}
            onLocate={() => {}}
            onDismissScriptProposal={() => {}}
            onContinue={() => {}}
        />,
    );
    expect(networkHtml).toContain(">继续<");
    expect(networkHtml).toContain("网络代理");
});

test("stream interruption, truncation, content filter and transport reasons render plain Chinese copy and safe continue actions", () => {
    const partialTurn: AssistantTurn = { ...makeTurn("partial_output_stream_interrupted"), reply: "已生成的半截分镜内容", rawStopReason: "error" };
    const partialHtml = renderToStaticMarkup(
        <CanvasAssistantTurnView turn={partialTurn} dismissedScriptProposals={new Set()} onLocate={() => {}} onDismissScriptProposal={() => {}} onContinue={() => {}} />,
    );
    expect(partialHtml).toContain("已生成的半截分镜内容");
    expect(partialHtml).toContain("回复中途断开");
    expect(partialHtml).toContain(">继续<");
    expect(assistantTurnCanContinue("partial_output_stream_interrupted")).toBe(true);

    const truncatedTurn: AssistantTurn = { ...makeTurn("model_output_truncated"), reply: "达到长度上限前的现有内容", rawStopReason: "length" };
    const truncatedHtml = renderToStaticMarkup(
        <CanvasAssistantTurnView turn={truncatedTurn} dismissedScriptProposals={new Set()} onLocate={() => {}} onDismissScriptProposal={() => {}} onContinue={() => {}} />,
    );
    expect(truncatedHtml).toContain("达到长度上限前的现有内容");
    expect(truncatedHtml).toContain("回复达到长度上限");
    expect(truncatedHtml).toContain(">继续<");
    expect(assistantTurnCanContinue("model_output_truncated")).toBe(true);

    const filteredTurn: AssistantTurn = { ...makeTurn("model_content_filtered"), rawStopReason: "content_filter" };
    const filteredHtml = renderToStaticMarkup(
        <CanvasAssistantTurnView turn={filteredTurn} dismissedScriptProposals={new Set()} onLocate={() => {}} onDismissScriptProposal={() => {}} onContinue={() => {}} />,
    );
    expect(filteredHtml).toContain("上游模型触发了安全审核拦截，请调整措辞后重试。");
    expect(filteredHtml).not.toContain(">继续<");
    expect(assistantTurnCanContinue("model_content_filtered")).toBe(false);

    const quotaTurn: AssistantTurn = { ...makeTurn("provider_quota_exhausted"), rawStopReason: "error" };
    const quotaHtml = renderToStaticMarkup(
        <CanvasAssistantTurnView turn={quotaTurn} dismissedScriptProposals={new Set()} onLocate={() => {}} onDismissScriptProposal={() => {}} onContinue={() => {}} />,
    );
    expect(quotaHtml).toContain("模型服务额度或余额不足，请检查账户余额后再试。");
    expect(quotaHtml).not.toContain(">继续<");
    expect(assistantTurnCanContinue("provider_quota_exhausted")).toBe(false);

    for (const [reason, expected] of [
        ["stream_ended_without_finish_reason", "回复意外中断"],
        ["upstream_eof_before_first_byte", "模型服务连接中断"],
        ["stream_idle_timeout", "长时间未响应"],
        ["turn_timeout", "响应超时"],
        ["provider_rate_limited", "限流"],
        ["provider_unavailable", "暂时繁忙"],
    ] as const) {
        expect(agentAssistantFailureText(reason)).toContain(expected);
        expect(assistantTurnCanContinue(reason)).toBe(true);
    }
});

test("repeated_tool_denied surfaces the readable denial reason instead of generic interruption copy and unresolved failures include regenerate/bind_asset", () => {
    const deniedTurn: AssistantTurn = {
        ...makeTurn("repeated_tool_denied"),
        error: "上游参考节点「角色卡」的素材尚未就绪",
    };
    const html = renderToStaticMarkup(
        <CanvasAssistantTurnView
            turn={deniedTurn}
            dismissedScriptProposals={new Set()}
            onLocate={() => {}}
            onDismissScriptProposal={() => {}}
            onContinue={() => {}}
        />,
    );
    expect(html).toContain("上游参考节点「角色卡」的素材尚未就绪");
    expect(html).not.toContain("回复中途中断");
    expect(html).not.toContain(">继续<");
    expect(assistantTurnCanContinue("repeated_tool_denied")).toBe(false);
    expect(agentAssistantTurnErrorText("repeated_tool_denied", "tool_denied")).toContain("同一步操作连续没通过检查");
    expect(agentAssistantTurnErrorText("repeated_tool_denied", "http_500: <html>内部错误</html>")).toContain("同一步操作连续没通过检查");
    expect(agentAssistantTurnErrorText("repeated_tool_denied", "scope_denied: 画布参数与当前会话不一致（a ≠ b）")).toContain("同一步操作连续没通过检查");
    expect(agentAssistantTurnErrorText("repeated_tool_denied", "{\"error\":\"原始异常\"}")).toContain("同一步操作连续没通过检查");
    expect(agentAssistantTurnErrorText("model_error", "upstream secret raw body")).toBe("回复中途中断");

    const failures = assistantUnresolvedFailures([
        { tool: "canvas_generation_regenerate", args: { nodeIds: ["n1"] }, isError: true, error: "blocked" },
        { tool: "canvas_generation_regenerate", args: { nodeIds: ["n1"] }, isError: true, error: "blocked" },
        { tool: "canvas.node.bind_asset", args: { nodeId: "n2", assetId: "a1" }, isError: true, error: "node_kind_mismatch" },
    ]);
    expect(failures).toEqual(["重新生成素材没有成功（2 次）", "关联素材没有成功"]);
});

test("getAssistantContinuePrompt follows active locale", () => {
    const initial = useLocaleStore.getState();
    try {
        useLocaleStore.setState({ locale: "en", preference: "en" });
        expect(getAssistantContinuePrompt()).toBe("Continue from the previous step (keep existing canvas results; do not recreate them).");
        useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
        expect(getAssistantContinuePrompt()).toBe(ASSISTANT_CONTINUE_PROMPT);
    } finally {
        useLocaleStore.setState({ locale: initial.locale, preference: initial.preference });
    }
});
