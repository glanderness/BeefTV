import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";

import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import { CanvasAgentFollowHud } from "@/pages/canvas/canvas-agent-follow-hud";
import type { CanvasAssistantController } from "@/pages/canvas/use-canvas-assistant";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AgentHostStatus, AssistantReasoningSegment, AssistantTurn } from "@/services/api/agent-assistant";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType } from "@/types/canvas";

/**
 * DEV 实验室：只为验收助手停靠栏的视觉与状态分支。
 *
 * 不连后端、不调模型：所有数据都是本页写死的样例，用查询参数切换场景
 * （?state=ready|unavailable|starting|no-model|streaming|thinking|interrupted&narrow=1&dark=1&readonly=1）。生产构建不含此路由。
 */
const REFERENCES: CanvasResourceReference[] = [
    { id: "n1", nodeId: "n1", kind: "text", label: "镜头1", title: "镜头1-开场", active: true, sourceType: CanvasNodeType.Text, mentionToken: "@[node:n1]" },
    { id: "n2", nodeId: "n2", kind: "image", label: "镜头2", title: "镜头2-冲突", active: true, sourceType: CanvasNodeType.Image, mentionToken: "@[node:n2]" },
];

const TURNS: AssistantTurn[] = [
    {
        turnId: "turn-1",
        userText: "把剧本拆成三个镜头，并按顺序连起来",
        selectedNodeIds: ["n1", "n2"],
        reply: "已经按开场、冲突、收尾拆成三个镜头，并按这个顺序连好。\n\n- **镜头1 开场**：雨夜巷口，远景压住情绪\n- **镜头2 冲突**：近景对峙，光只打半张脸\n- **镜头3 收尾**：中景离场，留一句没说完的台词",
        toolCalls: [
            { toolCallId: "t1", tool: "canvas.nodes.create" },
            { toolCallId: "t2", tool: "canvas.edge.create" },
            { toolCallId: "t3", tool: "canvas.node.update", isError: true, error: "conflict" },
        ],
        reasoning: [
            { id: "12:0", text: "先确认三个镜头要覆盖的剧情节点：开场、冲突、收尾。\n用户已经给了两张参考图，可以直接沿用它们的构图和光线。", status: "done" },
            { id: "12:1", text: "连接顺序按时间线排，不新增多余节点。", status: "done" },
        ],
        change: { revisionBefore: 12, revisionAfter: 13, createdNodeIds: ["n3", "n4", "n5"], updatedNodeIds: [], createdEdgeIds: ["e1", "e2"] },
        proposals: [{ proposalId: "p1", kind: "image", nodeIds: ["n3", "n4", "n5"], model: "seedream-4", modelKey: "beeftv::seedream-4" }],
        error: null,
        cancelled: false,
        createdAt: new Date("2026-09-29T10:00:00Z").toISOString(),
    },
];

/** 正在生成的那一轮的思考片段：只在 ?state=thinking 下挂到面板上。 */
const LIVE_REASONING: AssistantReasoningSegment[] = [
    { id: "live-1:0", text: "先确认这段参考视频的时长和声道，再定位中间黑屏的位置。", status: "streaming" },
];

function stubController(open: boolean, setOpen: (next: boolean) => void, width: number, setWidth: (next: number) => void, status: AgentHostStatus | null): CanvasAssistantController {
    const noop = () => {};
    const asyncNoop = async () => {};
    return {
        plan: null,
        canvasId: "lab",
        open,
        setOpen,
        width,
        setWidth,
        status,
        statusBusy: false,
        modelBusy: false,
        sessions: [
            { sessionId: "s1", title: "把剧本拆成三个镜头，并按顺序连起来", updatedAt: new Date().toISOString(), turnCount: 1 },
            { sessionId: "s2", title: "检查哪些镜头还缺参考图", updatedAt: new Date().toISOString(), turnCount: 3 },
        ],
        sessionId: "s1",
        turns: status?.available ? TURNS : [],
        activeMandate: null,
        hasPriorMandate: false,
        mandateLoaded: true,
        pendingApprovals: [],
        pendingDecisionCards: [],
        submittingDecisionCardIds: new Set<string>(),
        decisionCardFeedback: {},
        submitDecisionCard: async () => true,
        pendingTakeover: null,
        takeoverHandbacks: [],
        takeoverBusy: false,
        takeoverFeedback: null,
        requestTakeover: async () => null,
        handbackTakeover: async () => null,
        liveToolPreviews: [],
        decidingApprovalIds: new Set<string>(),
        approvalFeedback: {},
        mandateBusy: false,
        applyActiveMandate: noop,
        refreshMandate: asyncNoop,
        createMandate: async () => null,
        revokeActiveMandate: asyncNoop,
        optOutDefaultMandate: asyncNoop,
        approvePendingTool: asyncNoop,
        rejectPendingTool: asyncNoop,
        historyLoaded: true,
        historyLoading: false,
        historyError: null,
        sessionBusy: false,
        reloadHistory: async () => true,
        pendingUserText: null,
        pendingContinuationId: null,
        pendingSelectedNodeIds: [],
        pendingAttachments: [],
        permissionMode: "canvas",
        permissionLocked: false,
        setPermissionMode: noop,
        thinkingLevel: "low",
        setThinkingLevel: asyncNoop,
        contextUsage: status?.available
            ? { estimatedTokens: 24600, contextWindow: 200000, percent: 12, totalInput: 28000, totalOutput: 2100, cacheRead: 18400, cacheWrite: 900 }
            : null,
        compacting: false,
        compactNotice: null,
        compactContext: asyncNoop,
        streamed: "",
        reasoning: [],
        reasoningOpen: {},
        setReasoningOpen: noop,
        streaming: false,
        awaitingReceipt: false,
        supplements: [],
        supplementBusy: false,
        canSupplement: false,
		lifecycleNotice: null,
        error: null,
        canRetry: false,
        turnStatus: {},
        dismissedScriptProposals: new Set<string>(),
        dismissScriptProposal: noop,
        runScriptProposal: asyncNoop,
        runningScriptProposalIds: new Set<string>(),
        scriptProposalFeedback: {},
        send: asyncNoop,
        stop: asyncNoop,
        retryLast: noop,
        dismissError: noop,
        startNewSession: asyncNoop,
        activateSession: asyncNoop,
        forkSession: async () => false,
        deleteSession: async () => true,
        handleDeleteSession: async () => true,
        restartHost: asyncNoop,
    };
}

export default function AssistantPanelLab() {
    const [params] = useSearchParams();
    const state = params.get("state") || "ready";
    const narrow = params.get("narrow") === "1";
    const dark = params.get("dark") === "1";
    const [open, setOpen] = useState(true);
    const [width, setWidth] = useState(380);
    const [reasoningOpen, setReasoningOpenState] = useState<Record<string, boolean>>({});

    // CSS 变量和 antd 主题必须同时切：只切一边会让按钮文字和底色撞在一起。
    useEffect(() => {
        document.documentElement.classList.toggle("dark", dark);
        useThemeStore.getState().setTheme(dark ? "dark" : "light");
    }, [dark]);

    const status: AgentHostStatus | null =
        state === "unavailable"
            ? { available: false, reason: "credential_missing" }
            : state === "starting"
              ? { available: false, reason: "host_starting" }
              : state === "no-model"
                ? { available: false, reason: "model_not_configured" }
                : { available: true, model: { id: "deepseek-v3", channelId: "beeftv", channelName: "BeefTV" } };

    const assistant = stubController(open, setOpen, width, setWidth, status);
    // 实验室里让思考抽屉真的能点开，才能验收展开后的样子。
    assistant.reasoningOpen = reasoningOpen;
    assistant.setReasoningOpen = (key, next) => setReasoningOpenState((current) => ({ ...current, [key]: next }));
    if (state === "thinking") {
        assistant.streaming = true;
        assistant.canSupplement = true;
        assistant.pendingUserText = "检查参考视频的声音，去掉中间黑屏，保留咖啡和蛋糕的结尾";
        assistant.reasoning = LIVE_REASONING;
        assistant.lifecycleNotice = "正在检查媒体";
    }
    if (state === "interrupted") {
        assistant.turns = [{ ...TURNS[0], proposals: [], error: "本轮达到等待上限", errorReason: "turn_timeout", change: { ...TURNS[0].change!, timelineUpdated: true } }];
    }
    if (state === "streaming") {
        assistant.streaming = true;
        assistant.canSupplement = true;
        assistant.pendingUserText = "检查参考视频的声音，去掉中间黑屏，保留咖啡和蛋糕的结尾";
        assistant.streamed = "已找到中间的黑屏，正在检查这段声音。";
        assistant.supplements = [{ text: "不要删除片尾的两秒停顿", status: "accepted" }];
        assistant.lifecycleNotice = "正在检查媒体";
    }
    if (state === "takeover") {
        assistant.streaming = true;
        assistant.canSupplement = true;
        assistant.pendingUserText = "按雨夜风格帮我调整镜 2 到镜 4 的首帧提示词并连线";
        assistant.streamed = "已更新镜 1 与镜 2 的首帧草稿，接下来准备处理镜 3。";
        assistant.takeoverHandbacks = [
            {
                takeoverId: "to_prev",
                action: "resume",
                canvasChanged: true,
                revisionBefore: 8,
                revisionAfter: 10,
                diffSummary: "修改了 1 个节点：「镜1首帧」（提示词）",
                userNote: "雨滴反光再克制一点",
                at: new Date().toISOString(),
            },
        ];
        assistant.pendingTakeover = {
            takeoverId: "to_live",
            canvasId: "lab",
            sessionId: "s1",
            turnId: "t_live",
            trigger: "auto_edit",
            triggerNodeId: "n2",
            triggerNodeTitle: "镜2首帧",
            requestedAt: new Date().toISOString(),
            revisionBefore: 10,
            parked: true,
            toolCallId: "call_2",
            toolName: "canvas_node_update",
        };
        assistant.lifecycleNotice = "检测到你正在修改「镜2首帧」，助手已暂停等待。";
    }
    if (state === "decision-cards") {
        assistant.streaming = true;
        assistant.pendingUserText = "帮我拍一条 15 秒的咖啡品牌短视频，先定方向和选角";
        assistant.lifecycleNotice = "等待你确认选择…";
        assistant.pendingDecisionCards = [
            {
                cardId: "dc_q1",
                cardType: "question",
                title: "开拍前先定 2 个核心方向",
                summary: "选完后我立刻按你的偏好出分镜和角色定妆。",
                questions: [
                    {
                        id: "ratio",
                        prompt: "画幅比例",
                        options: [
                            { id: "9_16", label: "9:16 竖屏", description: "适合抖音 / 小红书 / Reels", recommended: true },
                            { id: "16_9", label: "16:9 横屏", description: "适合 B 站 / YouTube 电影感" },
                        ],
                    },
                    {
                        id: "audio",
                        prompt: "声音路线",
                        options: [
                            { id: "native", label: "原生音画同出", description: "咖啡倾倒拟音 + 轻快爵士", recommended: true },
                            { id: "cn_vo", label: "中文旁白配音", description: "温和女声口播 + 氛围底噪" },
                        ],
                    },
                ],
            },
            {
                cardId: "dc_plan1",
                cardType: "plan_choice",
                title: "选择生成档位",
                options: [
                    { id: "draft", title: "480p 快速试样", description: "先出 3 版 5 秒钩子挑最抓人的，再升 1080p", estimateText: "参考 ¥2–3", recommended: true },
                    { id: "hd", title: "1080p 一步直出", description: "直接按全高清出正片，省去试样步骤", estimateText: "参考 ¥12" },
                ],
            },
        ];
    }

    return (
        <div className="flex h-screen min-h-0" style={{ background: "var(--background)", color: "var(--foreground)" }}>
            <div className="relative flex min-w-0 flex-1 items-center justify-center" style={{ background: "var(--muted)" }}>
                {(state === "streaming" || state === "takeover") ? (
                    <CanvasAgentFollowHud
                        visible
                        working
                        followEnabled
                        pausedByUser={state === "takeover"}
                        statusText="创作助手 · 正在配置「镜2首帧」"
                        hasTargetNodes
                        canTakeover
                        pendingTakeover={assistant.pendingTakeover}
                        takeoverBusy={false}
                        takeoverFeedback={null}
                        onJumpToActive={() => {}}
                        onToggleFollow={() => {}}
                        onRequestTakeover={() => {}}
                        onHandbackTakeover={() => {}}
                    />
                ) : null}
                <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>画布区域（实验室占位）</p>
            </div>
            <CanvasAssistantSidebar
                assistant={assistant}
                canvasTitle="雨夜巷口"
                dockable={!narrow}
                readOnly={params.get("readonly") === "1"}
                selectedNodeIds={["n1", "n2"]}
                references={REFERENCES}
                onLocateNodes={() => {}}
                onOpenModelSettings={() => {}}
            />
        </div>
    );
}
