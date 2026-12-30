import copy from "copy-to-clipboard";
import { Check, Copy, Crosshair, GitBranch } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { splitMentionText } from "@/components/canvas/canvas-mention-editable-dom";
import { assistantAttachmentMentionReferences, isAssistantVisualAttachment } from "@/services/assistant-attachments";
import { ASSISTANT_PROPOSAL_INVALIDATED_TEXT, ASSISTANT_PROPOSAL_UNDONE_TEXT, agentAssistantTurnErrorText, type AgentToolCall, type AssistantAttachment, type AssistantPlan, type AssistantScriptProposal, type AssistantTurn } from "@/services/api/agent-assistant";
import { CanvasAssistantReply } from "./canvas-assistant-reply";
import { ASSISTANT_UNDONE_INCOMPLETE_TEXT, assistantArchivedProposalSummary, assistantChangeSummary, assistantChangedNodeIds, assistantProposalProgress, assistantScriptProposalLines, assistantScriptResultStatusText, assistantTurnCanContinue, assistantUnresolvedFailures, assistantVisibleReply, formatAssistantMentionText } from "./canvas-assistant-copy";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasNodeData } from "@/types/canvas";
import { useAssetStore, type Asset } from "@/stores/use-asset-store";
import type { AssistantTurnStatus } from "./use-canvas-assistant";
import { modelOptionName, resolveModelChannel, useEffectiveConfig } from "@/stores/use-config-store";
import { CanvasAssistantAttachments, CanvasAssistantAttachmentThumbnails } from "./canvas-assistant-attachments";
import { AssistantFileDeliverableCard, CanvasAssistantFileOutputs, CanvasAssistantVideoOutputs, downloadAssistantProject } from "./canvas-assistant-outputs";
import { CanvasAssistantPlan } from "./canvas-assistant-plan";
import { CanvasAssistantTurnMenu, type AssistantTurnMenuItems } from "./canvas-assistant-turn-menu";
import { CanvasAssistantMediaFacts } from "./canvas-assistant-media-facts";
import { CanvasAssistantMcpVisuals } from "./canvas-assistant-mcp-visuals";
import { AssistantReasoning } from "@/components/ai/message-reasoning";
import { parseShowcaseUserMessageDisplay } from "@/pages/create/create-showcase-cases";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { formatAssistantDiagnostics } from "@/services/diagnostics/assistant-diagnostics";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Button } from "@/components/ui/base/buttons";
import { useI18n } from "@/i18n";
import { useFeedback } from "@/components/ui/product/feedback";

type Props = {
    canvasId?: string;
    sessionId?: string | null;
    turn: AssistantTurn;
    status?: AssistantTurnStatus;
    dismissedScriptProposals: Set<string>;
    generationDisabled?: boolean;
    onLocate: (nodeIds: string[]) => void;
    onFork?: (turnId: string) => void;
    onRunScriptProposal?: (proposal: AssistantScriptProposal, turnId: string, alwaysAllowSession: boolean) => void;
    runningScriptProposalIds?: ReadonlySet<string>;
    scriptProposalFeedback?: Record<string, string>;
    onDismissScriptProposal: (proposalId: string) => void;
    onContinue?: () => void;
    plan?: AssistantPlan | null;
    beforeFilm?: ReactNode;
    nodes?: CanvasNodeData[];
    references?: readonly CanvasResourceReference[];
    onCheckResults?: (nodeIds: string[]) => void;
    /** 思考区域是否展开；展开状态由调用方按回合持有，这里只负责显示。 */
    reasoningOpen?: boolean;
    onReasoningOpenChange?: (open: boolean) => void;
};

export function CanvasAssistantUserMessage({ text, selectedCount, continuationId, attachments = [], nodes, references, assets }: { text: string; selectedCount: number; continuationId?: string | null; attachments?: AssistantAttachment[]; nodes?: readonly CanvasNodeData[]; references?: readonly CanvasResourceReference[]; assets?: readonly Asset[] }) {
    const { l } = useI18n();
    const storeAssets = useAssetStore((state) => state.assets);
    const resolvedAssets = assets ?? (storeAssets.length ? storeAssets : useAssetStore.getState().assets);
    const hasBody = Boolean(text || selectedCount);
    const hasMedia = attachments.some(isAssistantVisualAttachment);
    if (!hasBody && !attachments.length) return null;
    const automatic = Boolean(continuationId);
    const parsedDisplay = automatic ? { visibleText: text } : parseShowcaseUserMessageDisplay(text);
    const displayText = automatic ? l("生成已结束，继续检查结果和制作。", "Generation finished — continuing review and production.") : parsedDisplay.visibleText;
    return <>
        {hasBody || hasMedia ? <div className="canvas-assistant-user-message">
            {hasMedia ? <CanvasAssistantAttachmentThumbnails attachments={attachments} /> : null}
            {hasBody ? <div className="canvas-assistant-user">
                {automatic ? <span className="canvas-assistant-chip">{l("自动继续", "Auto-continue")}</span> : null}
                {parsedDisplay.templateTitle ? (
                    <span className="canvas-assistant-chip" title={parsedDisplay.templateSlug ? l(`模板 · ${parsedDisplay.templateSlug}`, `Template · ${parsedDisplay.templateSlug}`) : undefined}>
                        {l(`案例 · ${parsedDisplay.templateTitle}`, `Case · ${parsedDisplay.templateTitle}`)}
                    </span>
                ) : null}
                <span style={{ whiteSpace: "pre-wrap" }}>{splitMentionText(displayText, assistantAttachmentMentionReferences(attachments)).map((part, index) =>
                    part.type === "text"
                        ? formatAssistantMentionText(part.text, { nodes, references, assets: resolvedAssets })
                        : <span key={index} className="canvas-resource-inline-mention" title={part.reference.text}>@{part.reference.label}</span>
                )}</span>
                {selectedCount > 0 ? <span className="canvas-assistant-meta">{automatic ? l(`关联了本次生成的 ${selectedCount} 个节点`, `Linked ${selectedCount} generated node${selectedCount === 1 ? "" : "s"}`) : l(`带上了已选的 ${selectedCount} 个节点`, `Attached ${selectedCount} selected node${selectedCount === 1 ? "" : "s"}`)}</span> : null}
            </div> : null}
        </div> : null}
        {attachments.length ? <CanvasAssistantAttachments attachments={attachments} /> : null}
    </>;
}

export function CanvasAssistantTurnView({ turn, canvasId, sessionId, status, dismissedScriptProposals, generationDisabled, onLocate, onFork, onRunScriptProposal, runningScriptProposalIds, scriptProposalFeedback, onDismissScriptProposal, onContinue, nodes, references, onCheckResults, plan, beforeFilm, reasoningOpen, onReasoningOpenChange }: Props) {
    const { l } = useI18n();
    const { message } = useFeedback();
    const [copiedReply, setCopiedReply] = useState(false);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const detailsRef = useRef<HTMLElement>(null);
    const deliveryMenuTriggerRef = useRef<HTMLButtonElement>(null);
    const downloadingProjects = useRef(new Set<string>());
    const copyTimerRef = useRef<number | null>(null);
    useEffect(() => () => {
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    }, []);
    useEffect(() => {
        const panel = detailsRef.current;
        if (!detailsOpen || !panel) return;
        const frame = window.requestAnimationFrame(() => {
            panel.focus({ preventScroll: true });
            panel.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
        });
        return () => window.cancelAnimationFrame(frame);
    }, [detailsOpen]);
    const config = useEffectiveConfig();
    const toolCardEntries = usePluginSlot("assistant.toolCard");
    const summary = assistantChangeSummary(turn.change);
    const changedNodeIds = assistantChangedNodeIds(turn.change);
    const changedCanvasCount = new Set(turn.change?.canvasChanges?.map(item => item.canvasId) || []).size;
    const failedActions = assistantUnresolvedFailures(
        turn.toolCalls,
        { nodes, attachments: turn.attachments },
        { suppressMediaInspect: !turn.error && !turn.cancelled },
    );
    const undone = Boolean(status?.undone);
    const failureText = undone
        ? l(ASSISTANT_UNDONE_INCOMPLETE_TEXT, "Turn undone before completion")
        : agentAssistantTurnErrorText(turn.errorReason ?? undefined, turn.error, l("回复中途中断", "Reply interrupted"));
    const canContinue = Boolean(turn.error && assistantTurnCanContinue(turn.errorReason));
    // 停下前已经改了画布：保留改动，支持一键继续；不自动重发。
    const stoppedWithChanges = Boolean(turn.cancelled && !turn.error && summary && !undone);
    const visibleReplyText = useMemo(() => assistantVisibleReply(turn.reply || ""), [turn.reply]);
    const copyReply = async () => {
        if (!visibleReplyText) return;
        try {
            if (await copy(visibleReplyText)) {
                setCopiedReply(true);
                if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
                copyTimerRef.current = window.setTimeout(() => {
                    copyTimerRef.current = null;
                    setCopiedReply(false);
                }, 1600);
            } else {
                message.error(l("复制失败", "Copy failed"));
            }
        } catch {
            message.error(l("复制失败", "Copy failed"));
        }
    };
    const copyDiagnostics = async () => {
        try {
            const text = formatAssistantDiagnostics(turn, { canvasId, assistantSessionId: sessionId || undefined, traceId: turn.traceId });
            if (await copy(text)) message.success(l("排查信息已复制", "Diagnostics copied")); else message.error(l("复制失败，请导出诊断包", "Copy failed — please export the diagnostic bundle"));
        } catch { message.error(l("复制失败，请导出诊断包", "Copy failed — please export the diagnostic bundle")); }
    };

    const hasFilm = Boolean(turn.outputs?.some(output => output.kind === "video"));
    const compactDelivery = Boolean(turn.outputs?.length);
    const showCopyDiagnostics = Boolean(!compactDelivery && (turn.error || turn.cancelled || failedActions.length > 0));
    const hasMediaChecks = turn.toolCalls?.some(call => call.isError === false && (call.mediaFacts || call.mediaEvidence?.length));
    const proposalEntries = (turn.proposals || []).map((proposal) => {
        const prefix = `proposal:${proposal.proposalId}:`;
        const started = Boolean(nodes?.some((node) => (node.metadata?.taskClientOperationId || "").startsWith(prefix)));
        const progress = started && nodes ? assistantProposalProgress(proposal, nodes) : null;
        const progressPhase = started ? (progress?.phase ?? "pending") : null;
        const collapsedInCompact = compactDelivery && (!started || progressPhase === "done");
        return { proposal, started, progress, progressPhase, collapsedInCompact };
    });
    const visibleProposals = proposalEntries.filter((entry) => !entry.collapsedInCompact);
    const collapsedProposals = proposalEntries.filter((entry) => entry.collapsedInCompact);
    const hasDetailContent = Boolean(summary || hasMediaChecks || plan?.items.length);
    const hasDetails = hasDetailContent || collapsedProposals.length > 0;
    const deliveryActions: AssistantTurnMenuItems = [];
    if (compactDelivery) {
        if (hasFilm) {
            const projects = turn.outputs?.filter(output => output.kind === "project") ?? [];
            for (const output of projects) deliveryActions.push({
                key: `project:${output.resourceId}`,
                label: projects.length === 1 ? "下载工程" : `下载工程 · ${output.fileName}`,
                onClick: async () => {
                    if (downloadingProjects.current.has(output.resourceId)) return;
                    downloadingProjects.current.add(output.resourceId);
                    try {
                        if (await downloadAssistantProject(output) === "saved") message.success("工程已保存");
                    } catch {
                        message.error("工程下载未完成，请重试");
                    } finally {
                        downloadingProjects.current.delete(output.resourceId);
                    }
                },
            });
        }
        if (summary && !undone) {
            if (changedNodeIds.length) deliveryActions.push({ key: "locate", label: l("在画布上查看", "Locate on canvas"), onClick: () => onLocate(changedNodeIds) });
        }
        if (visibleReplyText) deliveryActions.push({ key: "copy", label: copiedReply ? l("已复制回复", "Reply copied") : l("复制回复", "Copy reply"), onClick: () => void copyReply() });
        if (onFork) deliveryActions.push({ key: "fork", label: l("新开分支", "Fork"), disabled: generationDisabled, onClick: () => onFork(turn.turnId) });
        if (turn.error || turn.cancelled || failedActions.length) deliveryActions.push({ key: "diagnostics", label: l("复制排查信息", "Copy diagnostics"), onClick: () => void copyDiagnostics() });
        if (hasDetails) deliveryActions.push({ key: "details", label: detailsOpen ? l("收起本轮详情", "Hide turn details") : l("本轮详情", "Turn details"), onClick: () => setDetailsOpen(open => !open) });
    }

    const renderProposalCard = ({
        proposal,
        started,
        progress,
        progressPhase,
    }: (typeof proposalEntries)[number]) => {
        const selectedModel = proposal.modelKey || proposal.model;
        const configuredModelLabel = resolveModelChannel(config, selectedModel).modelProfiles?.find((item) => item.model === modelOptionName(selectedModel))?.displayName?.trim();
        const legacyProposalNote = !visibleReplyText && proposal.note?.trim() ? proposal.note.trim() : "";
        const statusTone = progressPhase === "failed"
            ? "error"
            : progressPhase === "partial_failed" || progressPhase === "unverified"
                ? "pending"
                : progressPhase === "done"
                    ? "done"
                    : started
                        ? "active"
                        : "inactive";
        const statusHeading = progressPhase === "failed"
            ? (proposal.regenerate ? l("原地重做失败", "Regeneration failed") : l("生成失败", "Generation failed"))
            : progressPhase === "partial_failed"
                ? l("部分失败", "Partially failed")
                : progressPhase === "unverified"
                    ? (proposal.regenerate ? l("原地重做待确认", "Regeneration pending") : l("待确认", "Pending"))
                    : progressPhase === "done"
                        ? (proposal.regenerate ? l("原地重做完成", "Regeneration done") : l("已完成", "Completed"))
                        : started
                            ? (proposal.regenerate ? l("原地重做中", "Regenerating") : l("生成进行中", "Generating"))
                            : undone
                                ? l("已撤销", "Undone")
                                : l("已归档", "Archived");
        return (
            <div key={proposal.proposalId} className={`canvas-assistant-card${started ? "" : " canvas-assistant-card-inactive"}`}>
                <div className="canvas-assistant-proposal-head">
                    <span className="canvas-assistant-proposal-status-row">
                        <span className="canvas-assistant-status-dot" data-tone={statusTone} aria-hidden="true" />
                        <span>{statusHeading}</span>
                    </span>
                </div>
                {legacyProposalNote ? (
                    <div className="canvas-assistant-proposal-note">
                        {legacyProposalNote.split("\n").map((part, partIndex) => <div key={partIndex} className={part.length > 80 ? "canvas-assistant-pretty-line" : undefined}>{part}</div>)}
                    </div>
                ) : null}
                <div className="canvas-assistant-proposal-lines">
                    <div>{assistantArchivedProposalSummary(proposal, configuredModelLabel)}</div>
                </div>
                {started ? (
                    <>
                        <span className="canvas-assistant-meta" role="status">{progress?.text || l("已开始生成", "Generation started")}</span>
                        {progress && onCheckResults && !undone && !proposal.production ? <div className="canvas-assistant-card-actions">
                            <Button size="sm" disabled={!progress.ready} onClick={() => onCheckResults(progress.nodeIds)}>{l("检查结果", "Inspect results")}</Button>
                            <span className="canvas-assistant-meta">{l("填入检查要求后，由你发送。", "Prefills the review prompt for you to send.")}</span>
                        </div> : null}
                    </>
                ) : undone ? (
                    <span className="canvas-assistant-meta">{l(ASSISTANT_PROPOSAL_UNDONE_TEXT, "Proposal undone")}</span>
                ) : turn.proposalsInvalidated ? (
                    <span className="canvas-assistant-meta" role="status">{l(ASSISTANT_PROPOSAL_INVALIDATED_TEXT, "Proposal invalidated — please ask the assistant to regenerate.")}</span>
                ) : (
                    <span className="canvas-assistant-meta" role="status">{l("旧版生成方案已归档，不再提供确认按钮；如需生成请在对话中重新发起。", "This legacy generation proposal is archived. Ask the assistant in chat to start a new generation.")}</span>
                )}
            </div>
        );
    };

    return (
        <div className="canvas-assistant-turn">
            <CanvasAssistantUserMessage text={turn.userText} selectedCount={turn.selectedNodeIds?.length ?? 0} continuationId={turn.continuationId} attachments={turn.attachments} nodes={nodes} references={references} />
            {/* 思考过程默认折叠，与下面的正文分开；工具活动和改动卡片仍在正文之后。 */}
            <AssistantReasoning segments={turn.reasoning || []} open={Boolean(reasoningOpen)} onOpenChange={(open) => onReasoningOpenChange?.(open)} />
            <CanvasAssistantReply text={visibleReplyText} />
            {turn.supplementInputs?.length ? turn.supplementInputs.map((input, index) => <div key={`supplement:${index}`} className="canvas-assistant-supplement">
                <CanvasAssistantUserMessage text={input.message} selectedCount={0} attachments={input.attachments} nodes={nodes} references={references} />
            </div>) : (turn.supplements || []).map((text, index) => <div key={`supplement:${index}`} className="canvas-assistant-supplement"><CanvasAssistantUserMessage text={text} selectedCount={0} nodes={nodes} references={references} /></div>)}
            {!compactDelivery ? <CanvasAssistantMediaFacts calls={turn.toolCalls || []} nodes={nodes} /> : null}
            <CanvasAssistantMcpVisuals calls={turn.toolCalls || []} />
            {(turn.toolCalls || []).map((call: AgentToolCall, idx: number) => {
                const match = toolCardEntries.find((entry) => entry.payload.toolName === call.tool);
                if (!match) return null;
                const CardComp = match.payload.component as React.ComponentType<Record<string, unknown>>;
                return (
                    <div key={`${call.toolCallId || call.tool}:${idx}`} className="canvas-assistant-card">
                        <CardComp
                            toolName={call.tool}
                            status={call.isError ? "error" : "completed"}
                            isError={Boolean(call.isError)}
                            input={call.args}
                            args={call.args}
                            output={call.mediaFacts ?? call.mediaEvidence}
                            result={call.mediaFacts ?? call.mediaEvidence ?? (call.isError ? { error: call.error } : undefined)}
                            error={call.error}
                        />
                    </div>
                );
            })}
            {turn.outputs?.length ? <CanvasAssistantFileOutputs outputs={turn.outputs} includeProjects={!hasFilm} /> : null}
            {turn.cancelled && stoppedWithChanges ? (
                onContinue ? (
                    <div className="canvas-assistant-incomplete" role="status">
                        <span>{l("已停止", "Stopped")}</span>
                        <Button size="sm" onClick={onContinue}>{l("继续", "Continue")}</Button>
                    </div>
                ) : <p className="canvas-assistant-meta" role="status">{l("已停止", "Stopped")}</p>
            ) : turn.cancelled ? <p className="canvas-assistant-meta">{l("已停止", "Stopped")}</p> : null}
            {turn.error ? (
                canContinue && onContinue && !undone ? (
                    <div className="canvas-assistant-incomplete" role="status">
                        <span>{failureText}</span>
                        <Button size="sm" onClick={onContinue}>{l("继续", "Continue")}</Button>
                    </div>
                ) : canContinue ? (
                    <p className="canvas-assistant-meta" role="status">{failureText}</p>
                ) : (
                    <div className="canvas-assistant-feedback" role="status">
                        <span className="canvas-assistant-failed">{failureText}</span>
                    </div>
                )
            ) : null}

            {failedActions.length > 0 ? (
                <div className="canvas-assistant-feedback" role="status">
                    {failedActions.map((text) => (
                        <span key={text} className="canvas-assistant-failed">
                            {text}
                        </span>
                    ))}
                </div>
            ) : null}
            {summary && !compactDelivery ? (
                <div className="canvas-assistant-change">
                    <strong>{summary}</strong>
                    {undone ? (
                        <span className="canvas-assistant-meta">{changedCanvasCount > 1 ? l("已撤销这一轮全部画布改动", "Undid all canvas changes from this turn") : l("已撤销", "Undone")}</span>
                    ) : (
                        changedNodeIds.length > 0 ? (
                            <div className="canvas-assistant-card-actions">
                                <Button variant="text" size="sm" icon={<Crosshair className="size-3.5" />} onClick={() => onLocate(changedNodeIds)}>
                                    {l("在画布上查看", "Locate on canvas")}
                                </Button>
                            </div>
                        ) : null
                    )}
                </div>
            ) : null}

            {visibleProposals.map(renderProposalCard)}

            {(turn.resolvedDecisionCards || []).map((card) => (
                <div key={`resolved-dc:${card.cardId}`} className="canvas-assistant-card canvas-assistant-card-inactive" role="status">
                    <div className="canvas-assistant-proposal-head">
                        <span className="canvas-assistant-proposal-status-row">
                            <span className="canvas-assistant-status-dot" data-tone={card.action === "cancel" ? "inactive" : "done"} aria-hidden="true" />
                            <span>{card.title}</span>
                        </span>
                    </div>
                    <div className="canvas-assistant-proposal-lines">
                        <div className="canvas-assistant-meta">{card.summary}</div>
                    </div>
                </div>
            ))}

            {(turn.scriptProposals || []).map((proposal) => {
                const running = Boolean(runningScriptProposalIds?.has(proposal.proposalId)) || proposal.status === "running";
                const finished = proposal.status === "completed" || proposal.status === "failed" || proposal.status === "cancelled" || Boolean(proposal.result);
                const skipped = dismissedScriptProposals.has(proposal.proposalId) || proposal.status === "skipped";
                const awaitingConfirmation = !finished && !running && !skipped && !undone && !turn.proposalsInvalidated;
                const lines = assistantScriptProposalLines(proposal, awaitingConfirmation);
                const feedback = scriptProposalFeedback?.[proposal.proposalId];
                const hasOutput = Boolean(proposal.result && (proposal.result.stdout || proposal.result.stderr));
                return (
                    <div key={proposal.proposalId} className="canvas-assistant-card">
                        <div className="canvas-assistant-proposal-lines">
                            {lines.map((line, index) => (
                                <div key={index} className={line.length > 80 ? "canvas-assistant-pretty-line" : undefined}>{line}</div>
                            ))}
                        </div>
                        {feedback ? <span className="canvas-assistant-meta" role="status" style={{ overflowWrap: "anywhere" }}>{feedback}</span> : null}
                        {finished ? (
                            <>
                                <span className="canvas-assistant-meta" role="status">{assistantScriptResultStatusText(proposal)}</span>
                                {proposal.result?.outputFiles?.length ? (
                                    <div className="space-y-1.5">
                                        {proposal.result.outputFiles.map((file, idx) => (
                                            <AssistantFileDeliverableCard
                                                key={file.resourceId || `${file.path}:${idx}`}
                                                title="脚本产出文件"
                                                resourceId={file.resourceId}
                                                fileName={file.path.split("/").pop() || file.path}
                                                mimeType={file.mimeType}
                                                bytes={file.size}
                                            />
                                        ))}
                                    </div>
                                ) : null}
                                {hasOutput ? (
                                    <details className="canvas-assistant-proposal-details">
                                        <summary>{l("查看脚本输出", "View script output")}</summary>
                                        <div className="canvas-assistant-proposal-targets">
                                            {proposal.result?.stdout ? (
                                                <div className="canvas-assistant-proposal-target">
                                                    <div className="canvas-assistant-meta">{l("标准输出：", "stdout:")}</div>
                                                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>{proposal.result.stdout}</pre>
                                                </div>
                                            ) : null}
                                            {proposal.result?.stderr ? (
                                                <div className="canvas-assistant-proposal-target">
                                                    <div className="canvas-assistant-meta">{l("错误输出：", "stderr:")}</div>
                                                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>{proposal.result.stderr}</pre>
                                                </div>
                                            ) : null}
                                        </div>
                                    </details>
                                ) : null}
                            </>
                        ) : running ? (
                            <span className="canvas-assistant-meta" role="status">{l("正在运行脚本…", "Running script…")}</span>
                        ) : undone ? (
                            <span className="canvas-assistant-meta">{l("这一轮已撤销，不会运行脚本。", "Turn undone — script will not run.")}</span>
                        ) : skipped ? (
                            <span className="canvas-assistant-meta">{l("这次没有运行脚本", "Script skipped")}</span>
                        ) : turn.proposalsInvalidated ? (
                            <span className="canvas-assistant-meta" role="status">{l("已失效，请让助手重新提出脚本运行请求。", "Expired — ask the assistant to propose running the script again.")}</span>
                        ) : (
                            <div className="canvas-assistant-card-actions">
                                <Button size="sm" variant="primary" loading={running} disabled={generationDisabled} onClick={() => onRunScriptProposal?.(proposal, turn.turnId, false)}>
                                    {l("运行脚本", "Run script")}
                                </Button>
                                <Button size="sm" disabled={generationDisabled || running} onClick={() => onRunScriptProposal?.(proposal, turn.turnId, true)}>
                                    {l("本对话始终允许", "Always allow in chat")}
                                </Button>
                                <Button size="sm" disabled={running} onClick={() => onDismissScriptProposal(proposal.proposalId)}>
                                    {l("先不用", "Not now")}
                                </Button>
                            </div>
                        )}
                    </div>
                );
            })}

            {!compactDelivery && (visibleReplyText || onFork || showCopyDiagnostics) ? (
                <div className="canvas-assistant-turn-actions">
                    {visibleReplyText ? (
                        <Tooltip title={copiedReply ? l("已复制回复", "Reply copied") : l("复制回复", "Copy reply")}>
                            <button
                                type="button"
                                className="canvas-assistant-micro-btn"
                                aria-label={l("复制回复", "Copy reply")}
                                onClick={() => void copyReply()}
                            >
                                {copiedReply ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                                <span>{copiedReply ? l("已复制", "Copied") : l("复制", "Copy")}</span>
                            </button>
                        </Tooltip>
                    ) : null}
                    {showCopyDiagnostics ? (
                        <button
                            type="button"
                            className="canvas-assistant-micro-btn"
                            aria-label={l("复制排查信息", "Copy diagnostics")}
                            onClick={() => void copyDiagnostics()}
                        >
                            <Copy size={13} aria-hidden="true" />
                            <span>{l("复制排查信息", "Copy diagnostics")}</span>
                        </button>
                    ) : null}
                    {onFork ? (
                        <Tooltip title={l("从这一轮新开分支，保留当前对话不变", "Branch from this turn without changing the current chat")}>
                            <button
                                type="button"
                                className="canvas-assistant-micro-btn"
                                aria-label={l("从此处新开分支", "Fork from this turn")}
                                disabled={generationDisabled}
                                onClick={() => onFork(turn.turnId)}
                            >
                                <GitBranch size={13} aria-hidden="true" />
                                <span>{l("新开分支", "Fork")}</span>
                            </button>
                        </Tooltip>
                    ) : null}
                </div>
            ) : null}
            {beforeFilm}
            {compactDelivery && !hasFilm && deliveryActions.length > 0 ? <div className="canvas-assistant-film-actions"><CanvasAssistantTurnMenu items={deliveryActions} triggerRef={deliveryMenuTriggerRef} /></div> : null}
            {compactDelivery && detailsOpen && hasDetails ? (
                <section ref={detailsRef} tabIndex={-1} className="canvas-assistant-card canvas-assistant-delivery-details" aria-label={l("本轮详情", "Turn details")}>
                    <div className="canvas-assistant-film-heading">
                        <strong>{l("本轮详情", "Turn details")}</strong>
                        <Button variant="text" size="sm" onClick={() => {
                            deliveryMenuTriggerRef.current?.focus();
                            setDetailsOpen(false);
                        }}>{l("收起", "Collapse")}</Button>
                    </div>
                    {summary ? <p className="canvas-assistant-meta">{summary}{undone ? l(" · 已撤销", " · Undone") : ""}</p> : null}
                    <CanvasAssistantPlan plan={plan} />
                    <CanvasAssistantMediaFacts calls={turn.toolCalls || []} nodes={nodes} />
                    {collapsedProposals.map(renderProposalCard)}
                </section>
            ) : null}
            {hasFilm && turn.outputs ? <CanvasAssistantVideoOutputs outputs={turn.outputs} items={deliveryActions} menuTriggerRef={deliveryMenuTriggerRef} /> : null}
        </div>
    );
}
