import type { ReactNode } from "react";

import { useI18n } from "@/i18n";
import { AssistantReasoning } from "@/components/ai/message-reasoning";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { isBizEdition } from "@/services/api/beeftv-connection";
import { AssistantPublicationEntry } from "@/pages/skills/assistant-publication-entry";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasNodeData } from "@/types/canvas";
import { CanvasAssistantApprovalCard } from "./canvas-assistant-approval-card";
import { CanvasAssistantDecisionCard } from "./canvas-assistant-decision-card";
import { assistantVisibleReply } from "./canvas-assistant-copy";
import { CanvasAssistantMcpVisuals } from "./canvas-assistant-mcp-visuals";
import { CanvasAssistantSidebarEmptyState } from "./canvas-assistant-page-launchpad";
import { isAssistantProviderUnreadyReason, isAssistantTransientReason } from "./canvas-assistant-recovery";
import { CanvasAssistantReply } from "./canvas-assistant-reply";
import { CanvasAssistantQuickActions, deriveAssistantQuickActions } from "./canvas-assistant-quick-actions";
import { CanvasAssistantTurnView, CanvasAssistantUserMessage } from "./canvas-assistant-turn";
import { ASSISTANT_LIVE_TURN_KEY, type CanvasAssistantController } from "./use-canvas-assistant";
import { Button } from "@/components/ui/base/buttons";

type Props = {
    assistant: CanvasAssistantController;
    isPage: boolean;
    readOnly: boolean;
    inputReady: boolean;
    composerDisabled: boolean;
    slowStreamingHint: boolean;
    optimisticHandoffText?: string;
    nodes?: CanvasNodeData[];
    references?: readonly CanvasResourceReference[];
    errorElement: ReactNode;
    onLocateNodes: (nodeIds: string[]) => void;
    onPickEmptyDraft: (prompt: string) => void;
    onCheckResults?: (nodeIds: string[], prompt?: string) => void;
    onContinueTurn?: () => void;
    onQuickAttachFiles?: (files: File[]) => void;
    onQuickOpenAssets?: () => void;
    onQuickReply?: (text: string) => void;
};

export function CanvasAssistantTranscriptLog({
    assistant,
    isPage,
    readOnly,
    inputReady,
    composerDisabled,
    slowStreamingHint,
    optimisticHandoffText,
    nodes,
    references,
    errorElement,
    onLocateNodes,
    onPickEmptyDraft,
    onCheckResults,
    onContinueTurn,
    onQuickAttachFiles,
    onQuickOpenAssets,
    onQuickReply,
}: Props) {
    const { l } = useI18n();
    const bizMode = isBizEdition(useOptionalBeefTVConnection()?.connection);
    const turnCount = assistant.turns.length;
    const generationDisabled = assistant.streaming || assistant.sessionBusy || assistant.compacting || assistant.awaitingReceipt || !assistant.historyLoaded || Boolean(assistant.historyError);
    const interactiveActionsEnabled = !readOnly && inputReady && !assistant.streaming && !assistant.sessionBusy && !assistant.compacting;
    const latestTurn = assistant.turns.at(-1);
    const hasPendingTurn = Boolean(assistant.pendingUserText || assistant.pendingAttachments.length);
    const latestTurnStatus = latestTurn ? assistant.turnStatus[latestTurn.turnId] : undefined;
    const quickActions = interactiveActionsEnabled && latestTurn && !hasPendingTurn && !assistant.pendingApprovals.length && !latestTurn.error && !latestTurn.cancelled && !latestTurnStatus?.undone
        ? deriveAssistantQuickActions({
            reply: assistantVisibleReply(latestTurn.reply || ""),
            plan: latestTurn.plan ?? assistant.plan,
        })
        : [];
    const showOptimisticHandoff = Boolean(optimisticHandoffText && !hasPendingTurn && turnCount === 0 && !assistant.historyError);
    const detailsBeforeFilm = !hasPendingTurn && latestTurn?.outputs?.some(output => output.kind === "video");
    const currentStep = assistant.plan?.items.find(item => item.status === "needs_user" || item.status === "blocked")
        ?? assistant.plan?.items.find(item => item.status === "doing")
        ?? assistant.plan?.items.find(item => item.status === "todo");
    const runDetails = (
        <>
            {assistant.canvasId ? <AssistantPublicationEntry canvasId={assistant.canvasId} turnCount={turnCount} running={assistant.streaming} /> : null}
            {currentStep ? (
                <p className="canvas-assistant-meta" role="status">
                    {currentStep.status === "blocked" ? l("需要处理", "Needs attention") : currentStep.status === "needs_user" ? l("待确认", "Needs input") : l("当前步骤", "Current step")} · {currentStep.title}
                    {currentStep.note ? <span> · {currentStep.note}</span> : null}
                </p>
            ) : null}
        </>
    );

    return (
        <>
            {assistant.historyError ? (
                <div className="canvas-assistant-notice" role="status">
                    <span>{assistant.historyError}</span>
                    <div className="canvas-assistant-card-actions">
                        <Button size="sm" loading={assistant.historyLoading} onClick={() => void assistant.reloadHistory()}>{l("重新读取", "Reload")}</Button>
                        <Button size="sm" loading={assistant.statusBusy} onClick={() => void assistant.restartHost()}>{l("重启助手", "Restart agent")}</Button>
                    </div>
                </div>
            ) : !assistant.historyLoaded && !showOptimisticHandoff && !hasPendingTurn && !assistant.streaming && !isAssistantProviderUnreadyReason(assistant.status?.reason) ? (
                assistant.status?.reason === "host_starting" ? (
                    <p className="canvas-assistant-meta" role="status">{l("正在启动助手，稍候读取对话…", "Starting agent, loading conversation…")}</p>
                ) : !assistant.status || assistant.status.available || isAssistantTransientReason(assistant.status.reason) || assistant.historyLoading ? (
                    <p className="canvas-assistant-meta" role="status">{l("正在读取对话…", "Loading conversation…")}</p>
                ) : null
            ) : null}

            {!isPage && assistant.historyLoaded && turnCount === 0 && !assistant.pendingUserText && !assistant.pendingAttachments.length && !showOptimisticHandoff ? (
                <CanvasAssistantSidebarEmptyState
                    disabled={composerDisabled || !inputReady}
                    onPickDraft={onPickEmptyDraft}
                />
            ) : null}

            {assistant.turns.map((turn) => (
                <CanvasAssistantTurnView
                    key={turn.turnId}
                    turn={turn}
                    canvasId={assistant.canvasId}
                    sessionId={assistant.sessionId}
                    status={assistant.turnStatus[turn.turnId]}
                    dismissedScriptProposals={assistant.dismissedScriptProposals}
                    generationDisabled={generationDisabled}
                    onLocate={onLocateNodes}
                    onFork={!readOnly && Boolean(assistant.sessionId?.startsWith("durable:")) ? (turnId) => void assistant.forkSession(turnId) : undefined}
                    onRunScriptProposal={(proposal, turnId, alwaysAllow) => void assistant.runScriptProposal(proposal, turnId, alwaysAllow)}
                    runningScriptProposalIds={assistant.runningScriptProposalIds}
                    scriptProposalFeedback={assistant.scriptProposalFeedback}
                    onDismissScriptProposal={assistant.dismissScriptProposal}
                    nodes={nodes}
                    references={references}
                    onCheckResults={interactiveActionsEnabled ? onCheckResults : undefined}
                    onContinue={interactiveActionsEnabled && turn === latestTurn ? onContinueTurn : undefined}
                    plan={turn.plan ?? (turn === latestTurn && !hasPendingTurn ? assistant.plan : undefined)}
                    beforeFilm={detailsBeforeFilm && turn === latestTurn ? runDetails : undefined}
                    reasoningOpen={assistant.reasoningOpen[turn.turnId]}
                    onReasoningOpenChange={(open) => assistant.setReasoningOpen(turn.turnId, open)}
                />
            ))}

            {!detailsBeforeFilm ? runDetails : null}

            {quickActions.length > 0 ? (
                <CanvasAssistantQuickActions
                    actions={quickActions}
                    disabled={!interactiveActionsEnabled || generationDisabled}
                    onAttachFiles={onQuickAttachFiles}
                    onOpenAssets={onQuickOpenAssets}
                    onReply={onQuickReply}
                />
            ) : null}

            {showOptimisticHandoff ? (
                <div className="canvas-assistant-turn">
                    <CanvasAssistantUserMessage text={optimisticHandoffText || ""} selectedCount={0} nodes={nodes} references={references} />
                    <p className="canvas-assistant-meta" role="status">{l("正在进入导演工作台…", "Opening director studio…")}</p>
                </div>
            ) : null}

            {hasPendingTurn ? (
                <div className="canvas-assistant-turn">
                    <CanvasAssistantUserMessage text={assistant.pendingUserText || ""} selectedCount={assistant.pendingSelectedNodeIds.length} continuationId={assistant.pendingContinuationId} nodes={nodes} references={references} attachments={assistant.pendingAttachments} />
                    {assistant.awaitingReceipt ? <p className="canvas-assistant-meta" role="status">{l("正在整理结果…", "Finishing up…")}</p> : null}
                    {/* 正在生成的思考与下面的正文分开显示，默认折叠。 */}
                    <AssistantReasoning segments={assistant.reasoning} open={assistant.reasoningOpen[ASSISTANT_LIVE_TURN_KEY] === true} onOpenChange={(open) => assistant.setReasoningOpen(ASSISTANT_LIVE_TURN_KEY, open)} />
                    {assistantVisibleReply(assistant.streamed || "") ? <CanvasAssistantReply text={assistant.streamed} /> : null}
                    {assistant.liveToolPreviews?.length ? <CanvasAssistantMcpVisuals liveItems={assistant.liveToolPreviews} /> : null}
                    {assistant.supplements.map((item, index) => <div key={index} className="canvas-assistant-supplement">
                        <CanvasAssistantUserMessage text={item.text} selectedCount={0} nodes={nodes} references={references} attachments={item.attachments} />
                        <p className="canvas-assistant-meta" role="status">{item.status === "accepted" ? l("助手已收到补充要求。", "Follow-up received.") : item.status === "sending" ? l("正在发送补充要求…", "Sending follow-up…") : l("补充内容可能未送达，可对照最新回复再发。", "Follow-up may not have been delivered. Check the latest reply before resending.")}</p>
                    </div>)}
                    {assistant.takeoverHandbacks.map((hb) => (
                        <div key={`handback:${hb.takeoverId}`} className="canvas-assistant-card" role="status">
                            <div className="canvas-assistant-proposal-head">
                                <span className="canvas-assistant-proposal-status-row">
                                    <span className="canvas-assistant-status-dot" data-tone="done" aria-hidden="true" />
                                    <span>{hb.action === "cancel" ? l("已结束接管", "Takeover ended") : l("已交还画布给助手", "Handed canvas back to agent")}</span>
                                </span>
                            </div>
                            <div className="canvas-assistant-proposal-lines">
                                <div>{hb.diffSummary || (hb.canvasChanged ? l("你在接管期间修改了画布，助手将基于最新状态继续。", "You updated the canvas during takeover. The agent will continue from the latest state.") : l("接管期间未改动画布，助手已继续原步骤。", "No canvas changes were made. The agent resumed its previous step."))}</div>
                                {hb.userNote ? <div className="canvas-assistant-meta">{l(`附言：${hb.userNote}`, `Note: ${hb.userNote}`)}</div> : null}
                            </div>
                        </div>
                    ))}
                    {assistant.pendingTakeover ? (
                        <div className="canvas-assistant-card" role="region" aria-label={l("画布接管中", "Canvas takeover active")}>
                            <div className="canvas-assistant-proposal-head">
                                <span className="canvas-assistant-proposal-status-row">
                                    <span className="canvas-assistant-status-dot" data-tone="pending" aria-hidden="true" />
                                    <span>
                                        {assistant.pendingTakeover.trigger === "auto_edit" && assistant.pendingTakeover.triggerNodeTitle
                                            ? l(`检测到你正在修改「${assistant.pendingTakeover.triggerNodeTitle}」，助手已自动暂停`, `Paused while you edit "${assistant.pendingTakeover.triggerNodeTitle}"`)
                                            : l("你已接管画布，助手已暂停等待", "You took over the canvas — agent paused")}
                                    </span>
                                </span>
                            </div>
                            <div className="canvas-assistant-proposal-lines">
                                <div className="canvas-assistant-meta">
                                    {l("你可以放心在画布中修改节点或提示词，助手不会覆盖你的改动；改完后点「交还助手」即可顺着你的调整继续。", "Feel free to edit nodes or prompts without the agent overwriting your changes. Click Hand back when ready to continue.")}
                                </div>
                            </div>
                            {assistant.takeoverFeedback ? (
                                <span className="canvas-assistant-meta canvas-assistant-failed" role="status">{assistant.takeoverFeedback}</span>
                            ) : null}
                            <div className="canvas-assistant-card-actions">
                                <Button
                                    size="sm"
                                    variant="primary"
                                    loading={assistant.takeoverBusy}
                                    disabled={readOnly}
                                    onClick={() => void assistant.handbackTakeover({ action: "resume" })}
                                >
                                    {l("交还助手", "Hand back")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="text"
                                    disabled={readOnly || assistant.takeoverBusy}
                                    onClick={() => void assistant.handbackTakeover({ action: "cancel" })}
                                >
                                    {l("结束本轮", "Stop turn")}
                                </Button>
                            </div>
                        </div>
                    ) : null}
                    {assistant.streaming ? (
                        <>
                            <div className="canvas-assistant-working" role="status" aria-live="polite">
                                <span className="canvas-assistant-working-dots" aria-hidden="true">
                                    <span />
                                    <span />
                                    <span />
                                </span>
                                <span className="canvas-assistant-working-text">
                                    {assistant.pendingTakeover
                                        ? l("等待你修改完成…", "Waiting for your edits…")
                                        : (assistant.lifecycleNotice || l("助手正在处理…", "Assistant is working…"))}
                                </span>
                            </div>
                            {slowStreamingHint && assistant.pendingApprovals.length === 0 ? (
                                <p className="canvas-assistant-meta" role="status">
                                    {bizMode
                                        ? l("当前处理较慢，可稍等或点击停止后重试。", "Taking longer than usual — wait a moment or stop and retry.")
                                        : l("处理较慢，可稍等、检查网络代理，或点击停止后重试。", "Taking longer than usual — wait a moment, check your proxy, or stop and retry.")}
                                </p>
                            ) : null}
                        </>
                    ) : null}
                </div>
            ) : null}

            {(assistant.pendingDecisionCards ?? []).map((card) => (
                <CanvasAssistantDecisionCard
                    key={card.cardId}
                    card={card}
                    nodes={nodes}
                    busy={assistant.submittingDecisionCardIds?.has(card.cardId) ?? false}
                    disabled={readOnly}
                    feedback={assistant.decisionCardFeedback?.[card.cardId]}
                    onLocateNodes={onLocateNodes}
                    onQuickAttachFiles={onQuickAttachFiles}
                    onQuickOpenAssets={onQuickOpenAssets}
                    onSubmit={(cardId, payload) => assistant.submitDecisionCard(cardId, payload)}
                />
            ))}

            {assistant.pendingApprovals.map((approval) => (
                <CanvasAssistantApprovalCard
                    key={approval.proposalId}
                    approval={approval}
                    busy={assistant.decidingApprovalIds.has(approval.proposalId)}
                    disabled={readOnly}
                    feedback={assistant.approvalFeedback[approval.proposalId]}
                    onApproveOnce={(proposalId) => void assistant.approvePendingTool(proposalId)}
                    onApproveMandate={(proposalId, createMandate) => void assistant.approvePendingTool(proposalId, { createMandate })}
                    onReject={(proposalId) => void assistant.rejectPendingTool(proposalId)}
                />
            ))}

            {!assistant.pendingUserText && !assistant.pendingAttachments.length ? assistant.supplements.filter(item => item.status !== "accepted").map((item, index) => (
                <div key={`unconfirmed:${index}`} className="canvas-assistant-supplement">
                    <CanvasAssistantUserMessage text={item.text} selectedCount={0} nodes={nodes} references={references} attachments={item.attachments} />
                    <p className="canvas-assistant-meta" role="status">{item.status === "sending" ? l("正在确认补充要求是否收到…", "Confirming follow-up delivery…") : l("补充内容可能未送达，可对照最新回复再发。", "Follow-up may not have been delivered. Check the latest reply before resending.")}</p>
                </div>
            )) : null}

            {errorElement}
        </>
    );
}
