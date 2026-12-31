import { useState } from "react";

import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { resolveModelDisplayNameById, useConfigStore } from "@/stores/use-config-store";
import { useI18n } from "@/i18n";
import type {
    AssistantPendingApproval,
    CreateAssistantMandateInput,
} from "@/services/api/agent-assistant";
import {
    formatBeefTVBudgetAmount,
    isBeefTVCreditsMode,
    type BeefTVConnectionSummary,
} from "@/services/api/beeftv-connection";
import { Button } from "@/components/ui/base/buttons";
import { isWebWorkspaceMode } from "@/services/workspace-mode";

const KIND_LABELS: Record<string, [string, string]> = {
    image: ["图片生成", "Image generation"],
    video: ["视频生成", "Video generation"],
    audio: ["配音/音频", "Audio / Voice"],
    media_review: ["媒体审片", "Media review"],
    media_transcribe: ["云端转写", "Cloud transcription"],
    media_upscale: ["画质超分", "Upscaling"],
    media_erase: ["视频智能擦除", "Smart erase"],
    cloud_media: ["云端媒体处理", "Cloud media"],
    workspace_config: ["工作区配置", "Workspace config"],
    plugin_install: ["安装插件", "Install plugin"],
    skill_install: ["安装技能", "Install skill"],
    external_mcp: ["外部工具调用", "External tool"],
};

function localizeApprovalSummary(raw: string, localize: (zh: string, en: string) => string): string {
    const text = raw.trim();
    if (!text) return "";
    if (text === "调用网页版云端媒体处理服务") return localize(text, "Run cloud media processing");
    if (text === "云端提取视频音轨") return localize(text, "Extract video audio in cloud");
    if (text === "云端添加视频标识") return localize(text, "Add video label in cloud");
    if (text === "云端切分视频镜头") return localize(text, "Split video shots in cloud");
    if (text === "云端渲染时间线成片") return localize(text, "Render final cut in cloud");
    if (text === "云端渲染临时时间线") return localize(text, "Render preview timeline in cloud");
    if (text === "云端渲染并打包交付") return localize(text, "Render and package delivery in cloud");
    if (text === "调用云端语音转写服务") return localize(text, "Run cloud transcription");
    const genBatch = text.match(/^生成\s*(\d+)\s*个素材节点（(.+)）$/);
    if (genBatch) {
        const count = Number(genBatch[1]);
        return localize(text, `Generate ${count} media node${count === 1 ? "" : "s"} (${genBatch[2].replace(/ 等$/, ", etc.")})`);
    }
    const redoSingle = text.match(/^重做「(.+?)」（(.+)）$/);
    if (redoSingle) return localize(text, `Regenerate "${redoSingle[1]}" (${redoSingle[2]})`);
    const redoPlain = text.match(/^重做「(.+?)」$/);
    if (redoPlain) return localize(text, `Regenerate "${redoPlain[1]}"`);
    return text;
}

const SINGLE_CALL_APPROVAL_KINDS = new Set([
    "workspace_config",
    "plugin_install",
    "skill_install",
    "external_mcp",
]);

const CLOUD_MEDIA_APPROVAL_KINDS = new Set(["cloud_media"]);
const CLOUD_MEDIA_OP_NAMES = new Set([
    "canvas.video.separate_audio",
    "canvas.video.add_label",
    "canvas.video.split_shots",
    "canvas.timeline.render",
    "canvas.timeline.render_adhoc",
    "canvas.timeline.deliver",
]);

export function describeAssistantApproval(
    approval: AssistantPendingApproval,
    connection?: BeefTVConnectionSummary | null,
    localize: (zh: string, en: string) => string = (zh) => zh,
) {
    const hasQuotedAmount = typeof approval.estimatedCny === "number" && Number.isFinite(approval.estimatedCny) && approval.estimatedCny > 0;
    const unquotedCount = typeof approval.unquotedCount === "number" && approval.unquotedCount > 0 ? approval.unquotedCount : 0;
    const rawKinds = approval.kinds || (approval.kind ? [approval.kind] : []);
    const isCloudMediaApproval =
        (
            !hasQuotedAmount &&
            unquotedCount === 0 &&
            rawKinds.length > 0 &&
            rawKinds.every((k) => CLOUD_MEDIA_APPROVAL_KINDS.has(k))
        ) || (
            !hasQuotedAmount &&
            (rawKinds.length === 0 || rawKinds.every((k) => k === "cloud_media" || k === "video")) &&
            (CLOUD_MEDIA_OP_NAMES.has(approval.opName || "") || (approval.summary || "").trim() === "调用网页版云端媒体处理服务")
        );
    const badgeText = isCloudMediaApproval
        ? localize("云端额度/余额", "Cloud minutes / balance")
        : hasQuotedAmount
            ? localize(
                `约 ${formatMandateCny(approval.estimatedCny!, connection)}${unquotedCount > 0 ? ` + ${unquotedCount} 项无报价` : ""}`,
                `~${formatMandateCny(approval.estimatedCny!, connection)}${unquotedCount > 0 ? ` + ${unquotedCount} unestimated` : ""}`,
            )
            : unquotedCount > 0
                ? localize(`${unquotedCount} 项无报价`, `${unquotedCount} unestimated`)
                : null;
    const isSingleCallApproval =
        isCloudMediaApproval || (
            !hasQuotedAmount &&
            unquotedCount === 0 &&
            rawKinds.length > 0 &&
            rawKinds.every((k) => SINGLE_CALL_APPROVAL_KINDS.has(k))
        );
    const isExternalMcp =
        isSingleCallApproval && rawKinds.every((k) => k === "external_mcp");
    const supportsMandate = !isSingleCallApproval && approval.opName !== "canvas.generation.order";
    const kindLabels = isCloudMediaApproval
        ? [localize("云端媒体处理", "Cloud media")]
        : rawKinds
            .map((k) => {
                const pair = Object.hasOwn(KIND_LABELS, k) ? KIND_LABELS[k] : undefined;
                return pair ? localize(pair[0], pair[1]) : k;
            })
            .filter(Boolean);
    const statusHeading = isExternalMcp
        ? localize("外部工具调用", "External Tool")
        : isCloudMediaApproval
            ? localize("云端媒体处理", "Cloud Media")
            : isSingleCallApproval
                ? localize("工作区变更", "Workspace Change")
                : localize("付费操作", "Generation Cost");
    const summaryLine =
        localizeApprovalSummary(approval.summary || "", localize) ||
        localizeApprovalSummary(approval.message || "", localize) ||
        localizeApprovalSummary(approval.reason || "", localize) ||
        (isExternalMcp
            ? localize("助手请求调用外部工具，请确认是否继续。", "The agent wants to call an external tool. Approve to continue.")
            : isCloudMediaApproval
                ? localize("助手请求在云端处理或渲染媒体，将优先使用每月赠送的云端分钟数，超额按余额计费。", "The agent wants to process or render media in the cloud using your included monthly minutes first, then your balance for any overage.")
                : isSingleCallApproval
                    ? localize("助手请求执行一项工作区变更，请确认是否继续。", "The agent wants to modify your workspace. Approve to continue.")
                    : localize("助手请求执行一项付费操作，请确认是否放行。", "The agent wants to run a billable generation. Approve to continue."));
    return {
        hasQuotedAmount,
        unquotedCount,
        badgeText,
        kindLabels,
        isSingleCallApproval,
        isCloudMediaApproval,
        isExternalMcp,
        supportsMandate,
        statusHeading,
        summaryLine,
    };
}

export function formatMandateCny(amount: number, connection?: BeefTVConnectionSummary | null): string {
    return formatBeefTVBudgetAmount(amount, connection);
}

export function resolveSuggestedCap(suggestedCapCny?: number): number {
    if (typeof suggestedCapCny === "number" && Number.isFinite(suggestedCapCny) && suggestedCapCny > 0) {
        return Math.ceil(suggestedCapCny);
    }
    return 20;
}

export function buildCapOptions(suggested: number): number[] {
    const merged = new Set<number>(suggested <= 10 ? [suggested, 5, 20, 50, 100] : [suggested, 20, 50, 100]);
    return [...merged].filter((n) => n > 0).sort((a, b) => a - b).slice(0, 4);
}

type ApprovalCardProps = {
    approval: AssistantPendingApproval;
    busy?: boolean;
    disabled?: boolean;
    feedback?: string;
    onApproveOnce: (proposalId: string) => void;
    onApproveMandate: (proposalId: string, mandate: CreateAssistantMandateInput) => void;
    onReject: (proposalId: string) => void;
};

export function CanvasAssistantApprovalCard({
    approval,
    busy = false,
    disabled = false,
    feedback,
    onApproveOnce,
    onApproveMandate,
    onReject,
}: ApprovalCardProps) {
    const { l } = useI18n();
    const config = useConfigStore((state) => state.config);
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const creditsMode = isBeefTVCreditsMode(beefConnection);
    const initialCap = resolveSuggestedCap(approval.suggestedCapCny);
    const [selectedCap, setSelectedCap] = useState<number>(initialCap);
    const [allowUnquoted, setAllowUnquoted] = useState(false);
    const capOptions = buildCapOptions(initialCap);

    const {
        unquotedCount,
        badgeText,
        kindLabels,
        isSingleCallApproval,
        isCloudMediaApproval,
        isExternalMcp,
        supportsMandate,
        statusHeading: baseHeading,
        summaryLine,
    } = describeAssistantApproval(approval, beefConnection, l);
    const optedInUnquotedLimit = Math.max(4, unquotedCount);
    const regionLabel = isExternalMcp
        ? l("待批准外部工具调用", "Pending external tool call")
        : isCloudMediaApproval
            ? l("待批准云端媒体处理", "Pending cloud media action")
            : isSingleCallApproval
                ? l("待批准工作区变更", "Pending workspace change")
                : l("待批准付费操作", "Pending billable action");
    const statusHeading = `${l("待批准", "Approval")} · ${baseHeading}`;

    const handleApproveMandate = () => {
        onApproveMandate(approval.proposalId, {
            maxAmountCny: selectedCap,
            maxUnquotedCount: allowUnquoted ? optedInUnquotedLimit : 0,
        });
    };

    return (
        <div className="canvas-assistant-card" role="region" aria-label={regionLabel}>
            <div className="canvas-assistant-proposal-head">
                <span className="canvas-assistant-proposal-status-row">
                    <span className="canvas-assistant-status-dot" data-tone="pending" aria-hidden="true" />
                    <span>{statusHeading}</span>
                </span>
                {badgeText ? <span className="canvas-assistant-status-pill">{badgeText}</span> : null}
            </div>
            <div className="canvas-assistant-proposal-lines">
                <div>{summaryLine}</div>
                {kindLabels.length > 0 ? (
                    <div className="canvas-assistant-meta">{isSingleCallApproval ? l(`操作类型：${kindLabels.join(" · ")}`, `Action: ${kindLabels.join(" · ")}`) : l(`涉及能力：${kindLabels.join(" · ")}`, `Capabilities: ${kindLabels.join(" · ")}`)}</div>
                ) : null}
            </div>
            {Array.isArray(approval.targets) && approval.targets.length > 0 ? (
                <details className="canvas-assistant-proposal-details">
                    <summary>{l(`查看 ${approval.targets.length} 项生成明细`, `View ${approval.targets.length} items`)}</summary>
                    <div className="canvas-assistant-proposal-targets">
                        {approval.targets.map((target, index) => (
                            <div key={target.nodeId || index} className="canvas-assistant-proposal-target">
                                <div>{target.title || (target.kind && Object.hasOwn(KIND_LABELS, target.kind) ? l(KIND_LABELS[target.kind][0], KIND_LABELS[target.kind][1]) : l("素材节点", "Media Node"))}</div>
                                {target.model ? <div className="canvas-assistant-meta">{resolveModelDisplayNameById(config, target.model)}</div> : null}
                            </div>
                        ))}
                    </div>
                </details>
            ) : null}
            {supportsMandate ? (
                <>
                    <div className="canvas-assistant-mandate-caps" role="group" aria-label={l("预算包上限", "Session budget cap")}>
                        <span className="canvas-assistant-meta">{l("预算上限：", "Budget cap: ")}</span>
                        {capOptions.map((cap) => (
                            <button
                                key={cap}
                                type="button"
                                className="canvas-assistant-cap-chip"
                                data-active={selectedCap === cap ? "true" : undefined}
                                aria-pressed={selectedCap === cap}
                                disabled={busy || disabled}
                                onClick={() => setSelectedCap(cap)}
                            >
                                {formatMandateCny(cap, beefConnection)}
                            </button>
                        ))}
                    </div>
                    <label className="canvas-assistant-meta inline-flex items-center gap-1.5 cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={allowUnquoted}
                            disabled={busy || disabled}
                            onChange={(event) => setAllowUnquoted(event.target.checked)}
                        />
                        <span>{creditsMode || isWebWorkspaceMode() || beefConnection?.allowCustomChannels === false
                            ? l(`同时允许无报价调用（限 ${optedInUnquotedLimit} 次）`, `Also allow unestimated steps (up to ${optedInUnquotedLimit})`)
                            : l(`同时允许无报价/自带 Key 调用（限 ${optedInUnquotedLimit} 次）`, `Also allow unestimated / BYOK steps (up to ${optedInUnquotedLimit})`)}</span>
                    </label>
                </>
            ) : null}
            {feedback ? (
                <span className="canvas-assistant-meta canvas-assistant-failed" role="status">
                    {feedback}
                </span>
            ) : null}
            <div className="canvas-assistant-card-actions">
                <Button
                    size="sm"
                    variant="primary"

                    loading={busy}
                    disabled={disabled}
                    onClick={() => onApproveOnce(approval.proposalId)}
                >
                    {isSingleCallApproval ? l("确认执行", "Confirm") : l("批准本次", "Approve Once")}
                </Button>
                {supportsMandate ? (
                    <Button
                        size="sm"

                        loading={busy}
                        disabled={disabled || (unquotedCount > 0 && !allowUnquoted)}
                        onClick={handleApproveMandate}
                    >
                        {l(`预算内自动放行（上限 ${formatMandateCny(selectedCap, beefConnection)}）`, `Auto-approve up to ${formatMandateCny(selectedCap, beefConnection)}`)}
                    </Button>
                ) : null}
                <Button
                    size="sm"

                    disabled={busy || disabled}
                    onClick={() => onReject(approval.proposalId)}
                >
                    {l("拒绝", "Decline")}
                </Button>
            </div>
        </div>
    );
}
