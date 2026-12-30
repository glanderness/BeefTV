import { isEnglishLocale } from "@/i18n/store";
import { channelForId } from "@/lib/channel-identity";
import {
    DEFAULT_GENERATION_ERROR_MESSAGE,
} from "@/lib/generation-error-classifiers";
import { DEFAULT_GENERATION_ERROR_MESSAGE_EN } from "@/lib/generation-error-copy-en";
import {
    INPUT_REJECTED_ERROR_CATEGORIES,
    type GenerationErrorCategory,
    type GenerationFailureExplanation,
} from "@/lib/generation-error";
import { isRegenerateBlocked, taskOutcomeCopy, taskRequiresRegenerateConfirmation, type TaskOutcome } from "@/lib/task-outcome";
import { decodeChannelModel, type AiConfig } from "@/stores/use-config-store";

export type FailureBillingBadge = {
    label: string;
    tone: "safe";
};

export type FailureReferenceTarget = {
    nodeId: string;
    kind: "image" | "video" | "audio";
    badgeLabel: string;
    title: string;
    previewUrl?: string;
    storageKey?: string;
    exact?: boolean;
};

type BillingBadgeInput = {
    explanation: GenerationFailureExplanation;
    outcome?: TaskOutcome;
    taskId?: string;
    isLocalTool?: boolean;
};

const CONFIRM_UNCHANGED_MODERATION_CATEGORIES: ReadonlySet<GenerationErrorCategory> = new Set([
    "moderation_input",
    "moderation_reference",
]);

const LOCAL_UNSENT_CATEGORIES: ReadonlySet<GenerationErrorCategory> = new Set([
    "request_not_sent",
    "local_storage",
    "local_disk_full",
    "local_credential",
    "reference_upload_failed",
]);

export function isCreativeInputFailureCategory(category: GenerationErrorCategory): boolean {
    return INPUT_REJECTED_ERROR_CATEGORIES.has(category);
}

export function shouldConfirmUnchangedModerationRetry(category: GenerationErrorCategory): boolean {
    return CONFIRM_UNCHANGED_MODERATION_CATEGORIES.has(category);
}

type UnchangedModerationConfirmOptions = {
    onEditInput?: () => void;
    costWarning?: string;
};

export function buildUnchangedModerationConfirmDialog({
    onEditInput,
    costWarning,
}: UnchangedModerationConfirmOptions = {}) {
    if (isEnglishLocale()) {
        const baseContent =
            "The last attempt was blocked by content safety review. Retrying without changing the prompt or reference assets will likely fail again.";
        const extraWarning = costWarning?.trim();
        return {
            title: "Retry without editing input?",
            content: extraWarning ? `${baseContent}\n\n${extraWarning}` : baseContent,
            okText: "Retry anyway",
            cancelText: onEditInput ? "Edit input" : "Cancel",
            centered: true,
        };
    }
    const baseContent =
        "上次因提示词或参考素材未通过审核被拦截，未修改直接重试大概率仍会失败。建议先修改提示词或更换问题素材。";
    const extraWarning = costWarning?.trim();
    return {
        title: "输入尚未修改，确认直接重试？",
        content: extraWarning ? `${baseContent}\n\n${extraWarning}` : baseContent,
        okText: "仍要重试",
        cancelText: onEditInput ? "去修改输入" : "取消",
        centered: true,
    };
}

type ConfirmCreationRetryOptions = {
    category: GenerationErrorCategory;
    outcome?: TaskOutcome;
    providerCancelStatus?: string;
    modalConfirm?: (config: {
        title?: string;
        content?: string;
        okText?: string;
        cancelText?: string;
        centered?: boolean;
        onOk?: () => void;
        onCancel?: () => void;
        afterClose?: () => void;
    }) => unknown;
    onEditDraft?: () => void;
};

export function confirmCreationRetryIfNeeded({
    category,
    outcome,
    providerCancelStatus,
    modalConfirm,
    onEditDraft,
}: ConfirmCreationRetryOptions): Promise<boolean> {
    if (isRegenerateBlocked(outcome)) return Promise.resolve(false);
    const unchangedModeration = shouldConfirmUnchangedModerationRetry(category);
    const needsOutcomeConfirm = taskRequiresRegenerateConfirmation({ outcome, providerCancelStatus }, outcome);
    if ((!unchangedModeration && !needsOutcomeConfirm) || !modalConfirm) {
        return Promise.resolve(true);
    }
    const copy = taskOutcomeCopy(outcome, undefined, { providerCancelStatus });
    const costWarning = needsOutcomeConfirm ? copy.confirmContent || copy.message : undefined;
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (accepted: boolean) => {
            if (settled) return;
            settled = true;
            resolve(accepted);
        };
        const isEn = isEnglishLocale();
        const dialogConfig = unchangedModeration
            ? buildUnchangedModerationConfirmDialog({ onEditInput: onEditDraft, costWarning })
            : {
                  title: copy.confirmTitle || (isEn ? "Regenerate?" : "确认重新生成？"),
                  content: copy.confirmContent || copy.message,
                  okText: isEn ? "Regenerate" : "确认重新生成",
                  cancelText: isEn ? "Cancel" : "取消",
                  centered: true,
              };
        modalConfirm({
            ...dialogConfig,
            onOk: () => finish(true),
            onCancel: () => {
                if (!settled && unchangedModeration) onEditDraft?.();
                finish(false);
            },
            afterClose: () => finish(false),
        });
    });
}

export function resolveFailureBillingBadge({
    explanation,
    outcome,
    taskId,
    isLocalTool = false,
}: BillingBadgeInput): FailureBillingBadge | undefined {
    if (isLocalTool) return undefined;
    const hasTask = Boolean(taskId?.trim() || explanation.taskId?.trim());
    const isEn = isEnglishLocale();
    if (outcome) {
        if (outcome.phase !== "failed" || outcome.regenerate !== "allowed") return undefined;
        if (
            outcome.reason === "request_not_sent" ||
            outcome.reason === "not_charged" ||
            explanation.category === "request_not_sent" ||
            !hasTask
        ) {
            return { label: isEn ? "Not charged" : "本次未扣费", tone: "safe" };
        }
        return { label: isEn ? "No charge · Refunded" : "未扣费 · 已自动退回", tone: "safe" };
    }
    if (!hasTask && LOCAL_UNSENT_CATEGORIES.has(explanation.category)) {
        return { label: isEn ? "Not charged" : "本次未扣费", tone: "safe" };
    }
    return undefined;
}

export function resolveModerationStageHint(explanation: GenerationFailureExplanation): string | undefined {
    if (explanation.category === "moderation_output") {
        return isEnglishLocale()
            ? "Your prompt was accepted, but the generated result triggered content safety review. Try adjusting your prompt or reference assets, or regenerate."
            : "已通过前置检查，仅成片画面触发审核；微调描述或直接重试即可";
    }
    return undefined;
}

const GENERIC_OUTCOME_RETRY_RE =
    /^(?:上次(?:请求|生成)(?:未扣费|未完成)(?:，费用已退回)?，可以直接重新生成|生成失败。请查看详情后再决定是否重试。)$/;
const GENERIC_OUTCOME_RETRY_EN_RE =
    /^(?:Last (?:request|generation) (?:was not charged|did not finish)(?: and was refunded)?\. You can regenerate directly\.?|Generation failed\. Please check the details before trying again\.)$/i;

const INTERNAL_PROVIDER_SENTINELS: ReadonlySet<string> = new Set([
    "default",
    "managed",
    "local",
    "beeftv_cloud",
    "depthcapture",
]);

export function isThirdPartyChannelProvider(providerId?: string): boolean {
    const id = providerId?.trim().toLowerCase() || "";
    return Boolean(id && id !== "beeftv" && !INTERNAL_PROVIDER_SENTINELS.has(id));
}

export type ResolvedFailureDisplayCopy = {
    reason: string;
    action: string;
    detail: string;
    bareDetail: string;
    hasUpstreamReason: boolean;
    suggestSwitchChannel: boolean;
    isReassuringOnly: boolean;
};

/** 仅按精确 channelId（含 legacyIds）匹配渠道显示名；内部哨兵值让位于 model 中的渠道前缀，避免误标或覆盖。 */
export function resolveFailureChannelLabel(
    config: Pick<AiConfig, "channels"> | undefined,
    modelValue?: string,
    providerId?: string,
): string {
    const trimmedModel = modelValue?.trim() || "";
    const decoded = trimmedModel ? decodeChannelModel(trimmedModel) : null;
    const rawProvider = providerId?.trim() || "";
    const modelChannelId = decoded?.channelId?.trim() || "";
    const providerIsSentinel = rawProvider ? INTERNAL_PROVIDER_SENTINELS.has(rawProvider.toLowerCase()) : false;
    const targetId = (providerIsSentinel || !rawProvider ? modelChannelId : rawProvider) || modelChannelId;
    if (!targetId) return "";
    const channels = config?.channels ?? [];
    const matched =
        channelForId(channels, targetId) ||
        (modelChannelId && modelChannelId !== targetId ? channelForId(channels, modelChannelId) : undefined);
    const label = matched?.name?.trim() || targetId;
    return label.replace(/\s*·\s*(?:视频|图片|音频|文本|生图|配音|Video|Image|Audio|Text)\s*$/i, "").trim() || label;
}

/**
 * 统一画布卡片、节点信息弹窗与任务详情弹窗的失败主文案、操作建议与渠道原文展示。
 * 避免“未扣费/可直接重新生成”三连复读，也避免详情弹窗出现“请查看详情”套娃。
 * 仅对通用/兜底原因做渠道状态词映射，绝不覆盖审核/参数/权限/超时等具体错误。
 */
export function resolveFailureDisplayCopy(input: {
    reason: string;
    action?: string;
    upstreamDetail?: string;
    channelLabel?: string;
    inDetailsDialog?: boolean;
}): ResolvedFailureDisplayCopy {
    const isEn = isEnglishLocale();
    const rawReason = input.reason.trim();
    const rawAction = (input.action || "").trim();
    const bareDetail = (input.upstreamDetail || "")
        .replace(/^(?:上游返回|渠道返回|Upstream response|Provider response)[：:]\s*/i, "")
        .trim();
    const channelLabel = input.channelLabel?.trim() || "";
    const isGenericReason =
        GENERIC_OUTCOME_RETRY_RE.test(rawReason) ||
        GENERIC_OUTCOME_RETRY_EN_RE.test(rawReason) ||
        rawReason === DEFAULT_GENERATION_ERROR_MESSAGE ||
        rawReason === DEFAULT_GENERATION_ERROR_MESSAGE_EN ||
        rawReason === "模型服务暂时不可用" ||
        rawReason === "The model service is temporarily unavailable";
    const isReassuringCopy =
        /^上次(?:请求|生成)(?:未扣费|未完成)(?:，费用已退回)?，可以直接重新生成$/.test(rawReason) ||
        /^Last (?:request|generation) (?:was not charged|did not finish)(?: and was refunded)?\. You can regenerate directly\.?$/i.test(rawReason);

    if (bareDetail) {
        const detail = isEn ? `Provider response: ${bareDetail}` : `渠道返回：${bareDetail}`;
        if (isGenericReason) {
            const lower = bareDetail.toLowerCase();
            if (isEn) {
                const prefix = channelLabel || "The model provider";
                const matchedEn: Array<[RegExp, string, string]> = [
                    [
                        /\b(?:provider_unavailable|model_unavailable|config_unavailable)\b/,
                        `${prefix} is temporarily unavailable`,
                        "Please try again later, or switch to another model or provider.",
                    ],
                    [
                        /\bmodel_on_hold\b/,
                        `${prefix} is temporarily paused`,
                        "Please try again later, or switch to another model or provider.",
                    ],
                    [
                        /\binsufficient_points\b/,
                        `${prefix} has insufficient balance or credits`,
                        "Please top up this provider account, or switch to another model or provider.",
                    ],
                    [
                        /\bpricing_revision_stale\b/,
                        `${prefix} pricing has been updated`,
                        "Please refresh the model catalog and try again, or switch to another model or provider.",
                    ],
                ];
                for (const [pattern, mappedReason, mappedAction] of matchedEn) {
                    if (pattern.test(lower)) {
                        return {
                            reason: mappedReason,
                            action: mappedAction,
                            detail,
                            bareDetail,
                            hasUpstreamReason: true,
                            suggestSwitchChannel: true,
                            isReassuringOnly: false,
                        };
                    }
                }
                return {
                    reason: `${prefix} returned an error`,
                    action: "Check the details below, or switch to another model or provider and try again.",
                    detail,
                    bareDetail,
                    hasUpstreamReason: true,
                    suggestSwitchChannel: false,
                    isReassuringOnly: false,
                };
            }
            const rawPrefix = channelLabel || "当前模型渠道";
            const prefix = /[A-Za-z0-9]$/.test(rawPrefix) ? `${rawPrefix} ` : rawPrefix;
            const matched: Array<[RegExp, string, string]> = [
                [/\b(?:provider_unavailable|model_unavailable|config_unavailable)\b/, `${prefix}暂不可用`, "请稍后重试，或切换其他渠道后再生成"],
                [/\bmodel_on_hold\b/, `${prefix}暂停服务`, "请稍后重试，或切换其他渠道/模型后再生成"],
                [/\binsufficient_points\b/, `${prefix}额度或积分不足`, "请前往对应渠道充值，或切换其他渠道"],
                [/\bpricing_revision_stale\b/, `${prefix}计费配置已更新`, "请刷新渠道模型目录后重试，或切换其他渠道"],
            ];
            for (const [pattern, mappedReason, mappedAction] of matched) {
                if (pattern.test(lower)) {
                    return {
                        reason: mappedReason,
                        action: mappedAction,
                        detail,
                        bareDetail,
                        hasUpstreamReason: true,
                        suggestSwitchChannel: true,
                        isReassuringOnly: false,
                    };
                }
            }
            const fallbackPrefix = channelLabel
                ? /[A-Za-z0-9]$/.test(channelLabel)
                    ? `${channelLabel} `
                    : channelLabel
                : "渠道";
            return {
                reason: `${fallbackPrefix}返回失败`,
                action: "请核对下方原因，或切换其他渠道后重试",
                detail,
                bareDetail,
                hasUpstreamReason: true,
                suggestSwitchChannel: false,
                isReassuringOnly: false,
            };
        }
        return {
            reason: rawReason,
            action: rawAction && !rawReason.includes(rawAction) ? rawAction : "",
            detail,
            bareDetail,
            hasUpstreamReason: true,
            suggestSwitchChannel: false,
            isReassuringOnly: false,
        };
    }

    const dedupedAction = rawAction && !rawReason.includes(rawAction) ? rawAction : "";
    const reason =
        input.inDetailsDialog && (rawReason === DEFAULT_GENERATION_ERROR_MESSAGE || rawReason === DEFAULT_GENERATION_ERROR_MESSAGE_EN)
            ? (isEn ? "This generation did not finish" : "本次生成未完成")
            : rawReason;
    return {
        reason,
        action: dedupedAction,
        detail: "",
        bareDetail: "",
        hasUpstreamReason: false,
        suggestSwitchChannel: false,
        isReassuringOnly: isReassuringCopy,
    };
}
