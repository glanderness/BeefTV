import { getActiveLocale } from "@/i18n/store";
import type { AppLocale } from "@/i18n/types";
import { LocalImageUnavailableError } from "@/lib/local-image-unavailable";
import {
    allowlistedString,
    CATEGORY_COPY,
    CATEGORY_COPY_EN,
    categoryFromHttpStatus,
    categoryFromProviderCode,
    categoryFromProviderMessage,
    containsInfrastructureDetails,
    CONTENT_MODERATION_ERROR_CODE,
    CONTENT_MODERATION_MESSAGE,
    debugIdLine,
    DEFAULT_GENERATION_ERROR_MESSAGE,
    DEFAULT_GENERATION_ERROR_MESSAGE_EN,
    EMBEDDED_REQUEST_ID,
    emptyFields,
    explanationCopy,
    extractExplicitHttpStatus,
    extractProviderFields,
    GENERATION_ERROR_CATEGORIES,
    HTML_BODY,
    isActionableParameterCopy,
    isCancelledText,
    isCanvasSaveConflictText,
    isDownloadText,
    isMalformedText,
    isModerationCategory,
    isNetworkText,
    isResultsMissingText,
    isWholeRequestTooLargeMessage,
    joinSentencesForLocale,
    LOCAL_DATABASE_ERROR,
    LOCAL_TASK_ADMISSION_FAILURE,
    moderationCategoryFromMessage,
    normalizeCode,
    numericStatus,
    providerPayloadMessage,
    referenceAudioCopy,
    referenceDurationCopy,
    referenceMediaConstraintCopy,
    resourceStorageFailureMessage,
    retryableCategory,
    sanitizeDebugId,
    sanitizeProviderCode,
    sanitizeProviderText,
    stringifyAllowlisted,
    trustProviderMessageStatus,
    UNSENT_PREPARATION_MARKER,
    userFacingChineseCopy,
    type Classified,
    type ExtractedFields,
    type GenerationErrorCategory,
} from "./generation-error-classifiers";
import { DIAGNOSTIC_LABELS_EN, resolveEnglishDisplayCopy } from "./generation-error-copy-en";
import { moderationErrorCopy } from "./moderation-error";
import { matchUpstreamProviderConstraint } from "./generation-error-provider-constraints";
import { supportDiagnosticIdentity, type SupportDiagnosticContext } from "./support-diagnostics";

export {
    CONTENT_MODERATION_ERROR_CODE,
    CONTENT_MODERATION_MESSAGE,
    GENERATION_ERROR_CATEGORIES,
    type GenerationErrorCategory,
};

export type GenerationFailureExplanation = {
    httpStatus?: number;
    summary?: string;
    category: GenerationErrorCategory;
    reason: string;
    action: string;
    message: string;
    errorCode: string;
    providerCode?: string;
    requestId?: string;
    taskId?: string;
    retryable: boolean;
    uncertain: boolean;
    blockAutomaticRetry: boolean;
    blockManualRetry: boolean;
    moderation: boolean;
};

export type GenerationFailureMetadata = {
    generationErrorSummary?: string;
    errorDetails: string;
    generationErrorCode?: string;
    generationProviderCode?: string;
    taskFailureDiagnostics?: GenerationFailureDiagnostics;
    failedPromptFingerprint?: string;
    failedInputFingerprint?: string;
};

export type GenerationFailureContext = SupportDiagnosticContext & {
    locale?: AppLocale;
    errorSummary?: string;
    providerCode?: string;
    failureDiagnostics?: GenerationFailureDiagnostics;
    completedAt?: string;
    updatedAt?: string;
    taskId?: string;
    providerRequestId?: string;
    model?: string;
    createdAt?: string;
    stage?: string;
};

export type GenerationFailureDiagnostics = {
    source: "local_validation" | "local_network" | "upstream_http" | "upstream_response" | "local_result" | "local_response" | "local_render" | "local_media" | "reference_upload" | "client_result" | "unknown";
    version?: string;
    platform?: string;
    executionResult?: string;
    omittedRequests?: number;
    requests?: { operation: string; method: string; dispatched: boolean; transportPhase?: string; transportRoute?: string; outcome: string; httpStatus?: number; requestId?: string; providerCode?: string; summary?: string; startedAt: string; durationMs: number; requestBytes?: number; receivedBytes?: number; declaredResponseBytes?: number; responseLimitBytes?: number }[];
    input?: { protocol?: string; model?: string; size?: string; quality?: string; count?: string; promptChars: number; imageCount: number; videoCount: number; audioCount: number; images?: { bytes: number; width: number; height: number }[]; imageLimitsRecorded?: boolean; maxImages?: number; maxImageBytes?: number };
    summary?: string;
    providerCode?: string;
    httpStatus?: number;
    requestId?: string;
    providerTaskId?: string;
    param?: string;
    stage?: string;
    capturedAt?: string;
};

const normalizedFailures = new WeakMap<Error, GenerationFailureExplanation>();
const UNSAFE_SLASH_PATH_PATTERN = /(?:^|[^A-Za-z0-9._-])\/+(?!v\d+\/)[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+/;

export function preserveGenerationFailure(error: Error, explanation: GenerationFailureExplanation) {
    normalizedFailures.set(error, explanation);
}

export function localizeGenerationFailure(
    saved: GenerationFailureExplanation,
    context: Pick<GenerationFailureContext, "locale" | "taskId" | "providerRequestId"> = {},
): GenerationFailureExplanation {
    const locale = context.locale ?? getActiveLocale();
    const fallbackMessage = locale === "en" ? DEFAULT_GENERATION_ERROR_MESSAGE_EN : DEFAULT_GENERATION_ERROR_MESSAGE;
    const taskId = saved.taskId || context.taskId;
    const requestId = saved.requestId || context.providerRequestId;
    const localized = resolveEnglishDisplayCopy(
        locale,
        saved.category,
        { reason: saved.reason, action: saved.action },
        CATEGORY_COPY[saved.category] || CATEGORY_COPY.unknown,
    );
    const reasonChanged = localized.reason !== saved.reason;
    const actionChanged = localized.action !== saved.action;
    if (!reasonChanged && !actionChanged && taskId === saved.taskId && requestId === saved.requestId) {
        return saved;
    }
    const localizedSummary = reasonChanged && saved.summary === saved.reason ? localized.reason : saved.summary;
    return {
        ...saved,
        summary: localizedSummary,
        reason: localized.reason,
        action: localized.action,
        taskId,
        requestId,
        message: joinSentencesForLocale(locale, localized.reason, localized.action, debugIdLine(taskId, requestId, locale)) || fallbackMessage,
    };
}

export function explainGenerationError(error: unknown, context: GenerationFailureContext = {}): GenerationFailureExplanation {
    const locale = context.locale ?? getActiveLocale();
    const fallbackMessage = locale === "en" ? DEFAULT_GENERATION_ERROR_MESSAGE_EN : DEFAULT_GENERATION_ERROR_MESSAGE;
    const saved = error instanceof Error ? normalizedFailures.get(error) : undefined;
    if (saved) {
        return localizeGenerationFailure(saved, {
            locale,
            taskId: context.taskId,
            providerRequestId: context.providerRequestId,
        });
    }
    const classified = classifyUnknown(error, context);
    const copy = explanationCopy(classified, locale);
    const message = joinSentencesForLocale(locale, copy.reason, copy.action, debugIdLine(classified.taskId || context.taskId, classified.requestId || context.providerRequestId, locale));
    const moderation = isModerationCategory(classified.category);
    const uncertain = classified.uncertain || classified.category === "submission_uncertain" || classified.category === "download_failed" || (classified.category === "timeout" && classified.status === 524);
    const preparation = !uncertain && classified.category === "reference_upload_failed";
    const blockAutomaticRetry = uncertain || moderation || preparation || !["throttled", "concurrency", "provider_unavailable", "cancelled", "request_not_sent"].includes(classified.category);
    const rawSummary = providerPayloadMessage(error instanceof Error ? error.message : error);
    const sanitizedSummary = sanitizeProviderText(rawSummary);
    return {
        category: classified.category,
        httpStatus: classified.status,
        summary: ["local_storage", "local_disk_full", "reference_upload_failed"].includes(classified.category) || Boolean(resourceStorageFailureMessage(rawSummary)) ? copy.reason : sanitizedSummary.includes("[已隐藏]") || sanitizedSummary.includes("[路径已隐藏]") || /[{}]/.test(sanitizedSummary) || UNSAFE_SLASH_PATH_PATTERN.test(sanitizedSummary) ? "" : sanitizedSummary,
        reason: copy.reason,
        action: copy.action,
        message: message || fallbackMessage,
        errorCode: classified.category,
        providerCode: classified.providerCode || undefined,
        requestId: sanitizeDebugId(classified.requestId || (error && typeof error === "object" && "requestId" in error && typeof error.requestId === "string" ? error.requestId : "") || context.providerRequestId) || undefined,
        taskId: sanitizeDebugId(classified.taskId || context.taskId) || undefined,
        retryable: Boolean(classified.retryable) && !uncertain && !moderation && !preparation,
        uncertain,
        blockAutomaticRetry,
        blockManualRetry: blockAutomaticRetry && !preparation,
        moderation,
    };
}

export function generationErrorMessage(error: unknown) {
    if (error instanceof LocalImageUnavailableError) return error.message;
    return explainGenerationError(error).message;
}

export function generationErrorCode(error: unknown) {
    if (error && typeof error === "object" && "code" in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string" && isGenerationErrorCode(code)) return code;
    }
    const explained = explainGenerationError(error);
    return explained.category === "unknown" ? undefined : explained.errorCode;
}

export const INPUT_REJECTED_ERROR_CATEGORIES: ReadonlySet<GenerationErrorCategory> = new Set([
    "moderation_input", "moderation_reference", "moderation_output",
    "invalid_params", "context_too_long", "input_inaccessible", "input_too_large",
]);

export function generationFailureMetadata(error: unknown, prompt: string, references: Array<string | { id?: string; storageKey?: string; url?: string }> = []): GenerationFailureMetadata {
    const explained = explainGenerationError(error);
    const taskFailureDiagnostics = error && typeof error === "object" && "failureDiagnostics" in error && error.failureDiagnostics && typeof error.failureDiagnostics === "object" ? (error.failureDiagnostics as GenerationFailureDiagnostics) : undefined;
    const trackInput = explained.moderation || INPUT_REJECTED_ERROR_CATEGORIES.has(explained.category);
    return {
        errorDetails: explained.message,
        generationErrorSummary: explained.moderation ? undefined : explained.summary,
        generationErrorCode: explained.moderation || explained.category !== "unknown" ? explained.errorCode : undefined,
        generationProviderCode: explained.providerCode,
        taskFailureDiagnostics,
        ...(trackInput ? { failedPromptFingerprint: generationPromptFingerprint(prompt), failedInputFingerprint: generationInputFingerprint(prompt, references) } : {}),
    };
}

export function isContentModerationError(value: unknown) {
    if (!value) return false;
    if (typeof value === "object" && value) {
        const record = value as { code?: unknown; category?: unknown };
        if (typeof record.code === "string" && record.code.trim()) {
            const code = record.code.trim();
            if (isModerationCategory(code)) return true;
            if (BACKEND_FAILURE_CATEGORIES.has(code)) return false;
        }
        if (typeof record.category === "string" && record.category.trim()) {
            const category = record.category.trim();
            if (isModerationCategory(category)) return true;
            if (BACKEND_FAILURE_CATEGORIES.has(category)) return false;
        }
    }
    return explainGenerationError(value).moderation;
}

export function shouldBlockAutomaticRetry(error: unknown, stage?: string) {
    if (stage === "submission_unknown") return true;
    return explainGenerationError(error, { stage }).blockAutomaticRetry;
}

export function unchangedModeratedPrompt(
    metadata: { errorDetails?: string; generationErrorCode?: string; failedPromptFingerprint?: string; failedInputFingerprint?: string } | undefined,
    prompt: string,
    references: Array<string | { id?: string; storageKey?: string; url?: string }> = [],
) {
    const moderationFailure =
        isModerationCategory(metadata?.generationErrorCode || "") ||
        isContentModerationError(metadata?.generationErrorCode ? { code: metadata.generationErrorCode, message: metadata.errorDetails } : metadata?.errorDetails);
    if (!moderationFailure) return false;
    if (metadata?.failedInputFingerprint) return metadata.failedInputFingerprint === generationInputFingerprint(prompt, references);
    if (references.length) return false;
    if (!metadata?.failedPromptFingerprint) return false;
    return metadata.failedPromptFingerprint === generationPromptFingerprint(prompt);
}

export function generationPromptFingerprint(value: string) {
    const normalized = value.trim().replace(/\s+/g, " ");
    let hash = 2166136261;
    for (let index = 0; index < normalized.length; index += 1) {
        hash ^= normalized.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `${normalized.length}:${(hash >>> 0).toString(36)}`;
}

export function generationInputFingerprint(prompt: string, references: Array<string | { id?: string; storageKey?: string; url?: string; dataUrl?: string }> = []) {
    const referenceKeys = references
        .map((item) => {
            if (typeof item === "string") return item;
            if (item.storageKey) return item.storageKey;
            if (item.url || item.dataUrl) return item.url || item.dataUrl || "";
            return item.id || "";
        })
        .map((item) => item.trim())
        .filter(Boolean);
    return generationPromptFingerprint(`${prompt.trim()}\n${referenceKeys.join("\n")}`);
}

const LOCAL_ONLY_FAILURE_CATEGORIES: ReadonlySet<GenerationErrorCategory> = new Set([
    "local_storage",
    "local_disk_full",
    "local_credential",
    "reference_upload_failed",
    "canvas_conflict",
    "result_apply_failed",
    "result_target_unavailable",
    "request_not_sent",
    "cancelled",
]);

const LOCAL_DIAGNOSTIC_SOURCES: ReadonlySet<string> = new Set(["local_validation", "local_network", "local_result", "local_response", "local_render", "local_media", "reference_upload", "client_result"]);

function normalizeComparableText(value: string) {
    return value.replace(/[\s,，。.;；:：!！?？、·"'“”‘’「」『』（）()[\]【】]+/gu, "").toLowerCase();
}

function cleanUpstreamCandidate(raw: string | undefined, explanation: GenerationFailureExplanation): string {
    if (!raw || resourceStorageFailureMessage(raw) || /<\/?[a-z!][^>]*>/i.test(raw)) return "";
    const sanitized = sanitizeProviderText(providerPayloadMessage(raw));
    if (sanitized.includes("[已隐藏]") || sanitized.includes("[路径已隐藏]") || /[{}]/.test(sanitized) || UNSAFE_SLASH_PATH_PATTERN.test(sanitized)) return "";
    const cleaned = sanitized
        .replace(/\{\s*\[已隐藏\]/g, "")
        .replace(/\[已隐藏\]/g, "")
        .replace(/\s*\(request\s*id:\s*[A-Za-z0-9._:-]{6,127}\)\s*$/i, "")
        .replace(/(?:[。.\s]*(?:排查编号：[^。]+|(?:Diagnostic ID|Support reference ID):\s*[^.]+))[。.]?$/iu, "")
        .replace(/[:：,，\s[[{}]+$/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!cleaned || /[{}]/.test(cleaned)) return "";
    if (/^(?:opaque(?:\s+(?:provider\s+)?(?:message|failure|error))?|bad\s+request|failure|任务失败|已停止)$/i.test(cleaned)) return "";
    if (/^(?:模型服务|接口)?请求失败(?:[（(]\s*HTTP\s*\d{3}\s*[)）])?$/i.test(cleaned)) return "";
    if (BACKEND_FAILURE_CATEGORIES.has(cleaned.toLowerCase())) return "";
    if (isNetworkText(cleaned) || isMalformedText(cleaned) || isCancelledText(cleaned) || isDownloadText(cleaned) || isResultsMissingText(cleaned) || containsInfrastructureDetails(cleaned)) return "";
    const normalized = normalizeComparableText(cleaned);
    if (!normalized) return "";
    const reason = normalizeComparableText(explanation.reason);
    const action = normalizeComparableText(explanation.action);
    const combined = normalizeComparableText(`${explanation.reason}${explanation.action}`);
    if (normalized === reason || normalized === action || normalized === combined) return "";
    if (reason && normalized.startsWith(reason) && (!action || normalized.includes(action))) return "";
    for (const copy of [LOCAL_TASK_ADMISSION_FAILURE, ...Object.values(CATEGORY_COPY), ...Object.values(CATEGORY_COPY_EN)]) {
        if (normalized === normalizeComparableText(copy.reason) || normalized === normalizeComparableText(`${copy.reason}${copy.action}`)) return "";
    }
    return cleaned;
}

export function formatUpstreamFailureDetail(explanation: GenerationFailureExplanation, context: GenerationFailureContext = {}): string {
    if (LOCAL_ONLY_FAILURE_CATEGORIES.has(explanation.category)) return "";
    const evidence = context.failureDiagnostics;
    if (evidence?.source && LOCAL_DIAGNOSTIC_SOURCES.has(evidence.source)) return "";
    const lastGenerationRequest =
        evidence?.source === "unknown" && evidence.executionResult !== "completed"
            ? [...(evidence.requests ?? [])].reverse().find((request) => !request.operation?.startsWith("reference_"))
            : undefined;
    const upstreamEvidence = Boolean(
        evidence &&
            (["upstream_http", "upstream_response"].includes(evidence.source) ||
                (lastGenerationRequest?.dispatched === true &&
                    (lastGenerationRequest.outcome === "response_received" || lastGenerationRequest.outcome === "business_error"))),
    );
    if (!upstreamEvidence && explanation.category === "unknown" && !explanation.httpStatus && !explanation.providerCode && !context.providerCode) return "";
    const detail = [upstreamEvidence ? evidence?.summary : "", context.errorSummary, explanation.summary]
        .map((candidate) => cleanUpstreamCandidate(candidate, explanation))
        .find(Boolean);
    if (!detail) return "";
    const rawCode = sanitizeProviderCode((upstreamEvidence ? evidence?.providerCode : "") || explanation.providerCode || context.providerCode || "");
    const showCode = Boolean(
        rawCode &&
            !/^\d+$/.test(rawCode) &&
            !BACKEND_FAILURE_CATEGORIES.has(rawCode.toLowerCase()) &&
            !isGenericProviderCode(rawCode) &&
            !detail.toLowerCase().includes(rawCode.toLowerCase()),
    );
    const locale = context.locale ?? getActiveLocale();
    if (locale === "en" && /[\u4e00-\u9fff]/.test(detail)) return "";
    return `${locale === "en" ? DIAGNOSTIC_LABELS_EN.upstreamPrefix + ": " : "上游返回："}${detail}${showCode ? ` (${rawCode})` : ""}`;
}

export function formatGenerationDiagnostics(explanation: GenerationFailureExplanation, context: GenerationFailureContext = {}) {
    const locale = context.locale ?? getActiveLocale();
    const isEn = locale === "en";
    const evidence = context.failureDiagnostics;
    const taskId = sanitizeDebugId(context.taskId) || sanitizeDebugId(explanation.taskId);
    const requestId = sanitizeDebugId(evidence?.requestId) || sanitizeDebugId(explanation.requestId);
    const model = sanitizeProviderCode(evidence?.input?.model || context.model || "");
    const createdAt = context.createdAt && /^\d{4}-\d{2}-\d{2}[T ][\d:.+Z-]{5,35}$/.test(context.createdAt) ? context.createdAt : "";
    const unrecorded = isEn ? DIAGNOSTIC_LABELS_EN.unrecorded : "未记录";
    const sep = isEn ? ": " : "：";
    const sourceMapZh: Record<string, string> = {
        local_validation: "本地参数校验",
        local_network: "本地网络",
        upstream_http: "上游 HTTP 响应",
        upstream_response: "上游业务响应",
        local_result: "本地结果处理",
        local_response: "本地响应大小限制",
        local_render: "本地剪辑渲染",
        local_media: "本地媒体处理",
        reference_upload: "参考素材上传",
        client_result: "画布应用结果",
        unknown: "未记录",
    };
    const sourceMapEn: Record<string, string> = {
        local_validation: "Local parameter validation",
        local_network: "Local network",
        upstream_http: "Upstream HTTP response",
        upstream_response: "Upstream business response",
        local_result: "Local result processing",
        local_response: "Local response size limit",
        local_render: "Local timeline render",
        local_media: "Local media processing",
        reference_upload: "Reference asset upload",
        client_result: "Canvas apply result",
        unknown: DIAGNOSTIC_LABELS_EN.unrecorded,
    };
    const errorSource =
        explanation.category === "local_credential"
            ? (isEn ? "Account connection" : "本地算力连接")
            : explanation.category === "local_disk_full"
              ? (isEn ? "Local disk write" : "本地磁盘写入")
              : explanation.category === "local_storage"
                ? (isEn ? "Task storage" : "本地任务存储")
                : explanation.category === "reference_upload_failed" && (!evidence?.source || evidence.source === "unknown")
                  ? (isEn ? "Reference asset upload" : "参考素材上传")
                  : (isEn ? sourceMapEn : sourceMapZh)[evidence?.source || "unknown"] || unrecorded;
    const executionLabel = evidence?.executionResult
        ? evidence.executionResult === "completed"
            ? (isEn ? "Completed" : "完成")
            : evidence.executionResult === "pending"
              ? (isEn ? "Pending status check" : "等待回查")
              : evidence.executionResult === "failed"
                ? (isEn ? "Did not finish" : "未完成")
                : (isEn ? DIAGNOSTIC_LABELS_EN.unknown : "未知")
        : "";
    const timestampEntries: Array<[string, string | undefined]> = isEn
        ? [
              [DIAGNOSTIC_LABELS_EN.capturedAt, evidence?.capturedAt],
              [DIAGNOSTIC_LABELS_EN.completedAt, context.completedAt],
              [DIAGNOSTIC_LABELS_EN.updatedAt, context.updatedAt],
          ]
        : [
              ["错误记录时间", evidence?.capturedAt],
              ["任务结束时间", context.completedAt],
              ["任务更新时间", context.updatedAt],
          ];
    const lines = [
        isEn ? DIAGNOSTIC_LABELS_EN.version : "排查信息版本：3",
        ...supportDiagnosticIdentity(context, { appVersion: import.meta.env.VITE_APP_VERSION, buildCommit: import.meta.env.VITE_BUILD_COMMIT, locale }),
        `${isEn ? DIAGNOSTIC_LABELS_EN.reason : "原因"}${sep}${sanitizeProviderText(explanation.reason)}`,
        explanation.action ? `${isEn ? DIAGNOSTIC_LABELS_EN.nextStep : "下一步"}${sep}${sanitizeProviderText(explanation.action)}` : "",
        `${isEn ? DIAGNOSTIC_LABELS_EN.category : "类别"}${sep}${explanation.category}`,
        explanation.category === "local_credential"
            ? isEn
                ? `${DIAGNOSTIC_LABELS_EN.stage}: Verify saved account connection${explanation.summary?.includes("尚未提交生成") ? " (not submitted)" : ""}`
                : `失败阶段：读取本地算力凭据${explanation.summary?.includes("尚未提交生成") ? "（尚未提交生成）" : ""}`
            : "",
        `${isEn ? DIAGNOSTIC_LABELS_EN.source : "错误来源"}${sep}${errorSource}`,
        `${isEn ? DIAGNOSTIC_LABELS_EN.summary : "错误摘要"}${sep}${sanitizeProviderText(evidence?.summary || context.errorSummary || explanation.summary || "") || unrecorded}`,
        evidence && ["upstream_http", "upstream_response", "reference_upload"].includes(evidence.source) && sanitizeProviderCode(evidence.providerCode || "")
            ? `${evidence.source === "reference_upload" ? (isEn ? DIAGNOSTIC_LABELS_EN.storageCode : "存储返回代码") : (isEn ? DIAGNOSTIC_LABELS_EN.upstreamCode : "上游代码")}${sep}${sanitizeProviderCode(evidence.providerCode || "")}`
            : "",
        evidence?.httpStatus && Number.isInteger(evidence.httpStatus) && evidence.httpStatus >= 100 && evidence.httpStatus <= 599
            ? `${isEn ? DIAGNOSTIC_LABELS_EN.httpStatus : "HTTP 状态"}${sep}${evidence.httpStatus}`
            : "",
        !evidence?.httpStatus && explanation.httpStatus ? `${isEn ? DIAGNOSTIC_LABELS_EN.httpStatus : "HTTP 状态"}${sep}${explanation.httpStatus}` : "",
        sanitizeProviderCode(evidence?.param || "") ? `${isEn ? DIAGNOSTIC_LABELS_EN.param : "参数"}${sep}${sanitizeProviderCode(evidence?.param || "")}` : "",
        sanitizeProviderText(evidence?.stage || context.stage || "") ? `${isEn ? DIAGNOSTIC_LABELS_EN.stage : "失败阶段"}${sep}${sanitizeProviderText(evidence?.stage || context.stage || "")}` : "",
        taskId ? `${isEn ? DIAGNOSTIC_LABELS_EN.taskId : "任务 ID"}${sep}${taskId}` : "",
        `${isEn ? DIAGNOSTIC_LABELS_EN.requestId : "请求 ID"}${sep}${requestId || unrecorded}`,
        sanitizeDebugId(evidence?.providerTaskId) ? `${isEn ? DIAGNOSTIC_LABELS_EN.providerTaskId : "上游任务 ID"}${sep}${sanitizeDebugId(evidence?.providerTaskId)}` : "",
        sanitizeDebugId(context.providerRequestId) ? `${isEn ? DIAGNOSTIC_LABELS_EN.serverRequestId : "服务端关联 ID"}${sep}${sanitizeDebugId(context.providerRequestId)}` : "",
        model ? `${isEn ? DIAGNOSTIC_LABELS_EN.model : "模型"}${sep}${model}` : "",
        evidence?.version ? `${isEn ? DIAGNOSTIC_LABELS_EN.runtimeVersion : "运行版本"}${sep}${diagnosticToken(evidence.version, locale)} (${diagnosticToken(evidence.platform || "", locale)})` : "",
        executionLabel ? `${isEn ? DIAGNOSTIC_LABELS_EN.executionResult : "生成执行"}${sep}${executionLabel}` : "",
        ...formatExecutionEvidence(evidence, locale),
        createdAt ? `${isEn ? DIAGNOSTIC_LABELS_EN.createdAt : "任务创建时间"}${sep}${createdAt}` : "",
        ...timestampEntries.flatMap(([label, value]) => (value && /^\d{4}-\d{2}-\d{2}[T ][\d:.+Z-]{5,35}$/.test(value) ? [`${label}${sep}${value}`] : [])),
    ].filter(Boolean);
    return lines.join("\n");
}

function formatExecutionEvidence(evidence?: GenerationFailureDiagnostics, locale: AppLocale = getActiveLocale()): string[] {
    const isEn = locale === "en";
    const lines: string[] = [];
    const unknownText = isEn ? DIAGNOSTIC_LABELS_EN.unknown : "未知";
    const unrecorded = isEn ? DIAGNOSTIC_LABELS_EN.unrecorded : "未记录";
    const number = (n: number | undefined) => (Number.isSafeInteger(n) && n! >= 0 ? String(n) : unknownText);
    const input = evidence?.input;
    if (input) {
        if (isEn) {
            lines.push(`Task config (protocol may convert or omit): protocol=${diagnosticToken(input.protocol, locale)}, model=${diagnosticToken(input.model, locale)}, size=${diagnosticToken(input.size, locale)}, quality=${diagnosticToken(input.quality, locale)}, count=${diagnosticToken(input.count, locale)}`);
            lines.push(`Input stats: prompt ${number(input.promptChars)} chars; images/videos/audio ${number(input.imageCount)}/${number(input.videoCount)}/${number(input.audioCount)}`);
            if (input.imageLimitsRecorded) lines.push(`Local reference image limits: max ${number(input.maxImages)}, max bytes per image=${number(input.maxImageBytes)} (0 means unset)`);
            input.images?.slice(0, 16).forEach((media, i) => lines.push(`Reference image ${i + 1}: ${number(media.width)}×${number(media.height)}, ${number(media.bytes)} bytes`));
        } else {
            lines.push(`任务配置（协议可能转换或省略）：协议=${diagnosticToken(input.protocol, locale)}，模型=${diagnosticToken(input.model, locale)}，尺寸=${diagnosticToken(input.size, locale)}，质量=${diagnosticToken(input.quality, locale)}，数量=${diagnosticToken(input.count, locale)}`);
            lines.push(`输入统计：提示词 ${number(input.promptChars)} 字；图片/视频/音频 ${number(input.imageCount)}/${number(input.videoCount)}/${number(input.audioCount)}`);
            if (input.imageLimitsRecorded) lines.push(`本地参考图限制：最多 ${number(input.maxImages)} 张，单图字节上限=${number(input.maxImageBytes)}（字节上限为 0 表示未设置大小限制）`);
            input.images?.slice(0, 16).forEach((media, i) => lines.push(`参考图 ${i + 1}：${number(media.width)}×${number(media.height)}，${number(media.bytes)} 字节`));
        }
    }
    const outcomes: Record<string, string> = isEn
        ? { response_received: "Response received", transport_error: "Transport or read error", not_dispatched: "Not sent", http_error: "HTTP error", cancelled: "Cancelled", timeout: "Timed out", business_error: "Business error", response_limit: "Response size limit" }
        : { response_received: "收到响应（业务结果另判）", transport_error: "传输或读取失败", not_dispatched: "请求未发送", http_error: "HTTP 错误", cancelled: "取消", timeout: "超时", business_error: "业务错误", response_limit: "本地响应大小限制" };
    const phases: Record<string, string> = isEn
        ? { dns: "DNS lookup", connect: "Connect", tls: "TLS handshake", request: "Send request", response_wait: "Wait for response", response: "Read response" }
        : { dns: "DNS 解析", connect: "建立连接", tls: "TLS 握手", request: "发送请求", response_wait: "等待响应", response: "读取响应" };
    const routes: Record<string, string> = isEn ? { direct: "Direct", proxy: "Proxy" } : { direct: "直连", proxy: "代理" };
    const preparationOperations: Record<string, string> = isEn
        ? { reference_create: "Create asset upload", reference_put: "Upload asset file", reference_complete: "Finalize asset upload" }
        : { reference_create: "申请素材上传", reference_put: "上传素材文件", reference_complete: "确认素材上传" };
    evidence?.requests?.slice(0, 8).forEach((request, i) => {
        if (isEn) {
            lines.push(`Request ${i + 1}: ${preparationOperations[request.operation] || sanitizeProviderCode(request.operation)}; ${outcomes[request.outcome] || unknownText}; dispatched=${request.dispatched === true ? "yes" : "no"}; HTTP=${number(request.httpStatus)}; ID=${sanitizeDebugId(request.requestId) || unrecorded}; duration=${number(request.durationMs)}ms`);
            lines.push(`Request ${i + 1} bytes: body=${number(request.requestBytes)} (does not imply sent); declaredResponse=${number(request.declaredResponseBytes)}; received=${number(request.receivedBytes)}; limit=${number(request.responseLimitBytes)}`);
            if (phases[request.transportPhase || ""]) lines.push(`Request ${i + 1} connection: ${routes[request.transportRoute || ""] || unrecorded}; phase=${phases[request.transportPhase!]}`);
            if (/^\d{4}-\d{2}-\d{2}[T ][\d:.+Z-]{5,35}$/.test(request.startedAt)) lines.push(`Request ${i + 1} time: ${request.startedAt}`);
            if (sanitizeProviderCode(request.providerCode || "")) lines.push(`Request ${i + 1} upstream code: ${sanitizeProviderCode(request.providerCode || "")}`);
            if (request.summary) lines.push(`Request ${i + 1} summary: ${sanitizeProviderText(request.summary)}`);
        } else {
            lines.push(`请求 ${i + 1}：${preparationOperations[request.operation] || sanitizeProviderCode(request.operation)}；${outcomes[request.outcome] || "未知"}；已发起=${request.dispatched === true ? "是" : "否"}；HTTP=${number(request.httpStatus)}；ID=${sanitizeDebugId(request.requestId) || "未记录"}；耗时=${number(request.durationMs)}ms`);
            lines.push(`请求 ${i + 1} 字节：请求体大小=${number(request.requestBytes)}（不代表已发送）；响应声明=${number(request.declaredResponseBytes)}；已读=${number(request.receivedBytes)}；响应上限=${number(request.responseLimitBytes)}`);
            if (phases[request.transportPhase || ""]) lines.push(`请求 ${i + 1} 连接：${routes[request.transportRoute || ""] || "未记录"}；阶段=${phases[request.transportPhase!]}`);
            if (/^\d{4}-\d{2}-\d{2}[T ][\d:.+Z-]{5,35}$/.test(request.startedAt)) lines.push(`请求 ${i + 1} 时间：${request.startedAt}`);
            if (sanitizeProviderCode(request.providerCode || "")) lines.push(`请求 ${i + 1} 上游代码：${sanitizeProviderCode(request.providerCode || "")}`);
            if (request.summary) lines.push(`请求 ${i + 1} 摘要：${sanitizeProviderText(request.summary)}`);
        }
    });
    if (evidence?.omittedRequests) lines.push(isEn ? `Omitted intermediate requests: ${number(evidence.omittedRequests)}` : `中间请求省略：${number(evidence.omittedRequests)}`);
    return lines;
}

function diagnosticToken(value?: string, locale: AppLocale = getActiveLocale()): string {
    return value && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(value) && !value.includes("://") && !/(?:bearer|api[_-]?key|secret|token|sk-|^[a-z]:[\\/]|\/+(?:Users|home|private|tmp|var|Volumes|mnt|media|run|root|opt|srv|etc|data|app|workspace|usr|proc|sys|dev|lib|bin|sbin)\/)/i.test(value) ? value : (locale === "en" ? DIAGNOSTIC_LABELS_EN.unrecorded : "未记录");
}

export function isGenerationErrorCode(code: string) {
    return (GENERATION_ERROR_CATEGORIES as readonly string[]).includes(code) || /^(?:model|provider|origin)_[a-z0-9_]{2,80}$/.test(code) || code === CONTENT_MODERATION_ERROR_CODE;
}

function classifyUnknown(error: unknown, context: GenerationFailureContext): Classified {
    const locale = context.locale ?? getActiveLocale();
    if (context.stage === "submission_unknown") {
        const classified = classifyUnknown(error, { ...context, stage: undefined });
        if (classified.fromCode && classified.uncertain) return classified;
        return { category: "submission_uncertain", uncertain: true, retryable: false };
    }
    if (!error) return { category: "unknown", retryable: false };
    if (typeof error === "object" && error) {
        const record = error as Record<string, unknown>;
        // The custom relay backend classifies upstream bodies itself; use that
        // category instead of re-reading provider text with local rules.
        if (record.name === "ChannelResponseError" && typeof record.category === "string") {
            const category = record.category.trim();
            if ((GENERATION_ERROR_CATEGORIES as readonly string[]).includes(category)) {
                return { category: category as GenerationErrorCategory, status: numericStatus(record.status), fromCode: true, retryable: retryableCategory(category as GenerationErrorCategory) };
            }
        }
        if (record.reason === "local_credential_failed") return { category: "local_credential", status: numericStatus(record.status), fromCode: true, retryable: false };
        if (record.reason === "local_disk_full") return { category: "local_disk_full", status: numericStatus(record.status), fromCode: true, retryable: false };
        if (record.reason === "local_storage_failed") return { category: "local_storage", ...LOCAL_TASK_ADMISSION_FAILURE, fromCode: true, retryable: false };
        if (record.reason === "local_resource_write_failed") {
            return { category: "input_inaccessible", reason: "本地参考素材保存失败，请检查本地资源目录后重试", action: "", status: numericStatus(record.status), fromCode: true, retryable: false };
        }
        if (record.reason === "reference_upload_forbidden") {
            const st = numericStatus(record.status) || 403;
            return { category: "input_inaccessible", reason: `参考素材上传被拒绝（HTTP ${st}），请检查对象存储密钥和存储桶权限后重试`, action: "", status: st, fromCode: true, retryable: false };
        }
        if (record.reason === "reference_public_read_failed") {
            return { category: "input_inaccessible", reason: "参考素材已上传，但公网地址无法读取，请检查对象存储公开读取权限后重试", action: "", status: numericStatus(record.status), fromCode: true, retryable: false };
        }
        if (record.name === "ApiError" && record.reason === "quota_exceeded") {
            return { category: "quota_limit", reason: sanitizeProviderText(String(record.message || "工作区用量已达到上限")), action: "请清理不需要的任务记录或素材后重试", fromCode: true, retryable: false };
        }
        if (record.reason === "stale_revision" || record.code === "canvas_conflict") {
            return { category: "canvas_conflict", fromCode: true, retryable: false };
        }
        if (["node_task_mismatch", "node_mismatch", "canvas_mismatch", "node_deleted"].includes(String(record.reason || ""))) {
            return { category: "result_target_unavailable", status: numericStatus(record.status), fromCode: true, retryable: false };
        }
        const backendFailure = backendTaskFailure(record, locale);
        if (backendFailure) return backendFailure;
        if (record.code === "download_failed" || record.code === "result_apply_failed" || record.code === "result_target_unavailable") {
            return { category: record.code, fromCode: true, retryable: false };
        }
        if (typeof record.message === "string" && isCanvasSaveConflictText(record.message) && (record.reason === "conflict" || record.status === 409 || record.status === 428)) {
            return { category: "canvas_conflict", fromCode: true, retryable: false };
        }
        const response = record.response && typeof record.response === "object" ? (record.response as Record<string, unknown>) : undefined;
        const status = numericStatus(record.status) ?? numericStatus(record.statusCode) ?? numericStatus(response?.status);
        const data = record.data ?? record.body ?? response?.data ?? record.response;
        if (status || data) {
            const classified = classifyHttp(status, data ?? record, locale);
            if (!classified.fromCode && typeof record.reason === "string" && record.reason.trim() && !isNonAuthoritativeInvalidParamsCode(record.reason)) {
                const fromReasonCode = categoryFromProviderCode(record.reason);
                if (fromReasonCode) {
                    return {
                        ...classified,
                        category: fromReasonCode,
                        providerCode: sanitizeProviderCode(record.reason),
                        fromCode: true,
                        reason: undefined,
                        action: undefined,
                        retryable: retryableCategory(fromReasonCode) && !classified.uncertain,
                    };
                }
            }
            if (classified.category !== "unknown" || status) return classified;
        }
        const structured = classifyText(stringifyAllowlisted(record), locale);
        if (structured.fromCode || structured.category !== "unknown") return structured;
        if (typeof record.reason === "string" && record.reason) {
            const fromReason = classifyText(record.reason, locale);
            if (fromReason.category !== "unknown") return fromReason;
        }
        if (typeof record.message === "string" && record.message) return classifyText(record.message, locale);
    }
    if (error instanceof Error) return classifyText(error.message, locale);
    if (typeof error === "string") return classifyText(error, locale);
    return classifyText(providerPayloadMessage(error), locale);
}

// 后端任务失败：code 是后端给出的失败类别（task.errorCode / 节点 taskErrorCode），
// message 是后端按「原因。下一步。排查编号：…」拼好的文案。类别直接取 code，
// 文案只按这个固定格式拆开，不再用文字猜类别。
const BACKEND_FAILURE_CATEGORIES: ReadonlySet<string> = new Set(
    GENERATION_ERROR_CATEGORIES.filter((category) => !["unknown", "canvas_conflict", "result_apply_failed", "result_target_unavailable"].includes(category)),
);

// 后端把这几类标为「结果未确认」；任务接口没有单独的字段，按类别判断。
const BACKEND_UNCERTAIN_CATEGORIES: ReadonlySet<string> = new Set(["submission_uncertain", "download_failed", "timeout", "partial_success", "results_missing"]);

function matchInstrumentalLyricsCopy(message: string, locale: AppLocale): { reason: string; action: string } | undefined {
    const zhMatch =
        /(?:纯音乐|无人声).{0,8}(?:不支持|不能|禁止|无法|无需|不可)(?:填写|添加|传入|使用|包含)?歌词|(?:不支持|不能|禁止|无法)(?:在)?纯音乐(?:模式)?(?:下)?(?:填写|添加|传入)?歌词/.test(message);
    const enMatch =
        /\binstrumental\b(?:\s+mode)?\s+(?:does\s+not|doesn't|can(?:not|'t)|will\s+not|won't)\s+(?:support|accept|allow|take|use)\s+lyrics\b|\blyrics\s+(?:are|is)\s+(?:not\s+(?:allowed|supported|accepted)|forbidden|disallowed)\s+(?:in|for|with)\s+(?:an?\s+)?instrumental\b/i.test(message);
    if (!zhMatch && !enMatch) return undefined;
    return {
        reason: locale === "en" ? "Instrumental mode does not accept lyrics" : "纯音乐模式不支持填写歌词",
        action: locale === "en" ? "Clear the lyrics or switch to vocal mode and try again" : "请清空歌词或切换为歌词写歌模式后重试",
    };
}

function backendTaskFailure(record: Record<string, unknown>, locale: AppLocale = getActiveLocale()): Classified | undefined {
    const category = record.code;
    if (typeof category !== "string" || !BACKEND_FAILURE_CATEGORIES.has(category) || typeof record.message !== "string") return undefined;
    if (record.status !== undefined || record.statusCode !== undefined || record.response !== undefined || record.data !== undefined || record.body !== undefined) {
        return undefined;
    }
    const text = record.message.trim();
    if (!text) return undefined;
    // 回传给后端的排查编号会被 explainGenerationError 重新拼上，这里先拆下来（中英文格式都兼容，且保留 ID 内的点号）。
    const debugMatch = text.match(/(?:。排查编号：([^。]+)。?|\.\s*(?:Diagnostic ID|Support reference ID):\s*([^\n]+?)\.?)$/);
    const debug = debugMatch?.[1] || debugMatch?.[2] || "";
    const body = debugMatch ? text.slice(0, debugMatch.index) : text;
    let [reason = "", ...actionParts] = body.split("。").map((part) => part.trim()).filter(Boolean);
    if (actionParts.length === 0 && reason) {
        const commaSplit = reason.match(/^(.+?)[，,]\s*((?:本次未扣费[，,]\s*)?请(?!求)[^。]+)$/u);
        if (commaSplit) {
            reason = commaSplit[1].trim();
            actionParts = [commaSplit[2].trim()];
        }
    }
    const instrumentalCopy = category === "invalid_params" ? matchInstrumentalLyricsCopy(body, locale) : undefined;
    return {
        category: category as GenerationErrorCategory,
        reason: instrumentalCopy?.reason || sanitizeProviderText(reason) || undefined,
        action: instrumentalCopy?.action || sanitizeProviderText(actionParts.join("。")) || undefined,
        requestId: sanitizeDebugId(allowlistedString(record.request_id) || allowlistedString(record.requestId))
            || sanitizeDebugId(debug.match(/(?:^| · )(?:请求|Request) ([A-Za-z0-9._:-]{6,127})$/)?.[1]),
        taskId: sanitizeDebugId(allowlistedString(record.task_id) || allowlistedString(record.taskId))
            || sanitizeDebugId(debug.match(/^(?:任务|Task) ([A-Za-z0-9._:-]{6,127})(?: · |$)/)?.[1]),
        fromCode: true,
        uncertain: BACKEND_UNCERTAIN_CATEGORIES.has(category),
        retryable: retryableCategory(category as GenerationErrorCategory) && !BACKEND_UNCERTAIN_CATEGORIES.has(category),
    };
}

function classifyHttp(status: number | undefined, body: unknown, locale: AppLocale = getActiveLocale()): Classified {
    const text = typeof body === "string" ? body : providerPayloadMessage(body) || (body && typeof body === "object" ? JSON.stringify(body) : "");
    if (text.includes(UNSENT_PREPARATION_MARKER)) return { category: "submission_uncertain", status, uncertain: true, retryable: false };
    let classified = classifyText(text || (body && typeof body === "object" ? stringifyAllowlisted(body) : ""), locale);
    if (body && typeof body === "object") {
        const fromObject = classifyText(stringifyAllowlisted(body), locale);
        if (fromObject.fromCode || fromObject.preserveOverHttpStatus || (fromObject.category !== "unknown" && classified.category === "unknown")) {
            classified = fromObject;
        } else {
            classified.providerCode ||= fromObject.providerCode;
            classified.requestId ||= fromObject.requestId;
            classified.taskId ||= fromObject.taskId;
        }
    }
    const fields = extractProviderFields(typeof body === "string" ? body : body && typeof body === "object" ? stringifyAllowlisted(body) : "");
    // Local API reasons are handled before this provider-response fallback.
    if (classified.category === "local_disk_full" || classified.category === "local_credential") classified = { category: "unknown", retryable: false };
    if (status === 402 && fields.code === "video_reservation_failed" && fields.message.startsWith("insufficient balance for this video request")) {
        classified = { ...classified, category: "quota_user", fromCode: true, reason: undefined, action: undefined };
    }
    if (classified.category !== "unknown" && !classified.fromCode && !classified.preserveOverHttpStatus && !trustProviderMessageStatus(status)) {
        classified = { ...classified, category: "unknown", reason: undefined, action: undefined, retryable: false };
    }
    if (!classified.fromCode && !classified.preserveOverHttpStatus && (classified.category === "unknown" || classified.category === "malformed_response" || (classified.category === "invalid_params" && status && status !== 400 && status !== 422 && status !== 409)) && status) {
        classified = { ...classified, category: categoryFromHttpStatus(status), reason: undefined, action: undefined, status, retryable: false };
        if (status === 524) {
            classified.category = "timeout";
            classified.uncertain = true;
            classified.reason = "上游网关响应超时（HTTP 524），请求可能仍在服务端执行";
            classified.action = "请先到供应商或中转后台核对状态，不要立即重新提交；若频繁超时，请检查中转网关超时或连接保活（keep-alive）配置，确认未出图后再重新生成";
        }
    }
    if (status === 524 && (classified.category === "unknown" || classified.category === "timeout" || classified.category === "provider_unavailable" || classified.category === "malformed_response")) {
        classified.category = "timeout";
        classified.uncertain = true;
        classified.reason = "上游网关响应超时（HTTP 524），请求可能仍在服务端执行";
        classified.action = "请先到供应商或中转后台核对状态，不要立即重新提交；若频繁超时，请检查中转网关超时或连接保活（keep-alive）配置，确认未出图后再重新生成";
    }
    if (status === 413 && classified.category === "input_too_large" && !classified.reason) {
        classified.reason = "整次请求的数据量超过接口上限";
        classified.action = "请减少参考素材，或改用可公开访问的素材链接后再提交";
    }
    classified.status = status;
    classified.retryable = retryableCategory(classified.category) && !classified.uncertain;
    return classified;
}

function classifyText(raw: string, locale: AppLocale = getActiveLocale()): Classified {
    const text = raw.trim();
    if (!text) return { category: "unknown", retryable: false };
    if (text === LOCAL_TASK_ADMISSION_FAILURE.reason || text.startsWith(`${LOCAL_TASK_ADMISSION_FAILURE.reason}。`)) {
        return { category: "local_storage", ...LOCAL_TASK_ADMISSION_FAILURE, fromCode: true, retryable: false };
    }
    if (isCanvasSaveConflictText(text)) {
        return { category: "canvas_conflict", fromCode: true, retryable: false };
    }
    const durationCopy = referenceDurationCopy(text);
    if (durationCopy) {
        const debug = text.match(/。排查编号：([^。]+)。?$/)?.[1] || "";
        return {
            category: "invalid_params",
            ...durationCopy,
            fromCode: true,
            requestId: sanitizeDebugId(debug.match(/(?:^| · )请求 ([A-Za-z0-9._:-]{6,127})$/)?.[1]),
            taskId: sanitizeDebugId(debug.match(/^任务 ([A-Za-z0-9._:-]{6,127})(?: · |$)/)?.[1]),
            retryable: false,
        };
    }
    const mediaCopy = referenceMediaConstraintCopy(text);
    if (mediaCopy) {
        const debug = text.match(/。排查编号：([^。]+)。?$/)?.[1] || "";
        return {
            category: mediaCopy.reason.includes("过大") ? "input_too_large" : "invalid_params",
            ...mediaCopy,
            fromCode: true,
            requestId: sanitizeDebugId(debug.match(/(?:^| · )请求 ([A-Za-z0-9._:-]{6,127})$/)?.[1]),
            taskId: sanitizeDebugId(debug.match(/^任务 ([A-Za-z0-9._:-]{6,127})(?: · |$)/)?.[1]),
            retryable: false,
        };
    }
    if (HTML_BODY.test(text)) {
        const status = extractExplicitHttpStatus(text);
        if (status) return classifyHttp(status, "");
        return { category: "malformed_response", retryable: false };
    }
    const storage = resourceStorageFailureMessage(text);
    if (storage) {
        const debug = text.match(/。排查编号：([^。]+)。?$/)?.[1] || "";
        return {
            category: "input_inaccessible",
            reason: storage.replace(/。$/, ""),
            action: "",
            preserveOverHttpStatus: true,
            requestId: sanitizeDebugId(debug.match(/(?:^| · )请求 ([A-Za-z0-9._:-]{6,127})$/)?.[1]),
            taskId: sanitizeDebugId(debug.match(/^任务 ([A-Za-z0-9._:-]{6,127})$/)?.[1]),
            retryable: false,
        };
    }
    const fields = extractProviderFields(text);
    // Inspect only the error message, never JSON request echoes or debug fields.
    const databaseMessage = fields.code || fields.type || fields.message || fields.status || /^[{[]/.test(text) ? fields.message : text;
    if (/(write local resource|生成内容写入资源存储失败|database or disk is full|本地磁盘空间不足)/i.test(databaseMessage) && /(no space left on device|not enough space on the disk|disk full|database or disk is full|本地磁盘空间不足)/i.test(databaseMessage)) return { category: "local_disk_full", fromCode: true, retryable: false };
    if (LOCAL_DATABASE_ERROR.test(databaseMessage)) return { category: "local_storage", fromCode: true, requestId: sanitizeDebugId(fields.requestId), taskId: sanitizeDebugId(fields.taskId), retryable: false };
    if (fields.code || fields.type || fields.message || fields.status) {
        const fromCode = categoryFromProviderCode(fields.code, fields.type, fields.status);
        const codeOrStatusAuthoritative =
            (Boolean(categoryFromProviderCode(fields.code)) && !isNonAuthoritativeInvalidParamsCode(fields.code)) ||
            (Boolean(categoryFromProviderCode(fields.status)) && !isNonAuthoritativeInvalidParamsCode(fields.status));
        if (fromCode) {
            const specialized = specialize(
                {
                    category: fromCode,
                    fromCode: codeOrStatusAuthoritative || !isGenericProviderCode(fields.type),
                    providerCode: sanitizeProviderCode(fields.code),
                    requestId: sanitizeDebugId(fields.requestId),
                    taskId: sanitizeDebugId(fields.taskId),
                },
                fields,
                locale,
            );
            if (specialized.category !== "invalid_params") specialized.fromCode = true;
            if (!specialized.fromCode && specialized.category === "invalid_params" && !specialized.reason) {
                const terminal = terminalMessageClassified(fields);
                if (terminal) return terminal;
            }
            return specialized;
        }
        const fromMessage = categoryFromProviderMessage(`${fields.message} ${fields.type} ${fields.status}`);
        if (fromMessage) return specialize({ category: fromMessage, providerCode: sanitizeProviderCode(fields.code), requestId: sanitizeDebugId(fields.requestId), taskId: sanitizeDebugId(fields.taskId) }, fields, locale);
        const terminal = terminalMessageClassified(fields);
        if (terminal) return terminal;
        const chineseCopy = userFacingChineseCopy(fields.message);
        if (chineseCopy && isActionableParameterCopy(chineseCopy)) {
            return {
                category: "invalid_params",
                ...chineseCopy,
                providerCode: sanitizeProviderCode(fields.code),
                requestId: sanitizeDebugId(fields.requestId) || sanitizeDebugId(fields.message.match(EMBEDDED_REQUEST_ID)?.[1]),
                taskId: sanitizeDebugId(fields.taskId),
                retryable: false,
            };
        }
    }
    if (/^[{[]/.test(text)) return { category: "unknown", providerCode: sanitizeProviderCode(fields.code), requestId: sanitizeDebugId(fields.requestId), taskId: sanitizeDebugId(fields.taskId), retryable: false };
    if (isMalformedText(text)) return { category: "malformed_response", retryable: false };
    const fromFull = categoryFromProviderMessage(text);
    if (fromFull) return specialize({ category: fromFull }, { ...emptyFields(), message: text }, locale);
    if (isNetworkText(text)) return { category: "network", retryable: true };
    if (isDownloadText(text)) return { category: "download_failed", uncertain: true, retryable: false };
    if (isCancelledText(text)) return { category: "cancelled", retryable: false };
    if (isResultsMissingText(text)) return { category: "results_missing", retryable: false };
    const status = extractExplicitHttpStatus(text);
    if (status) return classifyHttp(status, "");
    if (/[\u4e00-\u9fff]/.test(text) && !containsInfrastructureDetails(text)) {
        const debugMatch = text.match(/。排查编号：([^。]+)。?$/);
        const debug = debugMatch?.[1] || "";
        const bodyWithoutDebug = debugMatch ? text.slice(0, debugMatch.index) : text;
        const isReferenceItem = /^参考(?:图片|图|视频|音频|素材) \d+：/.test(bodyWithoutDebug);
        const chineseCopy = userFacingChineseCopy(bodyWithoutDebug);
        return {
            category: isReferenceItem || (chineseCopy && isActionableParameterCopy(chineseCopy)) ? "invalid_params" : "unknown",
            fromCode: isReferenceItem || undefined,
            reason: chineseCopy?.reason || sanitizeProviderText(bodyWithoutDebug),
            action: chineseCopy?.action || "",
            requestId: sanitizeDebugId(debug.match(/(?:^| · )请求 ([A-Za-z0-9._:-]{6,127})$/)?.[1]),
            taskId: sanitizeDebugId(debug.match(/^任务 ([A-Za-z0-9._:-]{6,127})(?: · |$)/)?.[1]),
            retryable: false,
        };
    }
    return { category: "unknown", retryable: false };
}

function isGenericProviderCode(code: string) {
    return (
        ["", "unknown", "failed", "badrequest", "api_error", "upstream_error", "upstream_rejected", "invalid_request", "invalid_request_error", "invalid_parameter", "invalidparameter", "invalid_argument"].includes(normalizeCode(code)) ||
        /^\d{3}$/.test(code.trim())
    );
}

function isNonAuthoritativeInvalidParamsCode(code: string) {
    return ["", "badrequest", "invalid_request_error", "invalid_parameter", "invalidparameter", "invalid_argument"].includes(normalizeCode(code)) || /^\d{3}$/.test(code.trim());
}

function terminalMessageClassified(fields: ExtractedFields): Classified | undefined {
    const ids = { providerCode: sanitizeProviderCode(fields.code), requestId: sanitizeDebugId(fields.requestId), taskId: sanitizeDebugId(fields.taskId) };
    if (isNetworkText(fields.message)) return { category: "network", ...ids, retryable: true };
    if (isDownloadText(fields.message)) return { category: "download_failed", uncertain: true, ...ids, retryable: false };
    if (isCancelledText(fields.message)) return { category: "cancelled", ...ids, retryable: false };
    if (isResultsMissingText(fields.message)) return { category: "results_missing", ...ids, retryable: false };
    return undefined;
}

function hasAuthoritativeProviderCode(fields: ExtractedFields) {
    return (
        (Boolean(categoryFromProviderCode(fields.code)) && !isGenericProviderCode(fields.code)) ||
        (Boolean(categoryFromProviderCode(fields.status)) && !isGenericProviderCode(fields.status)) ||
        (Boolean(categoryFromProviderCode(fields.type)) && !isGenericProviderCode(fields.type))
    );
}

function specialize(classified: Classified, fields: ExtractedFields, locale: AppLocale = getActiveLocale()): Classified {
    const rawMessage = fields.message;
    fields = { ...fields, message: sanitizeProviderText(fields.message) };
    classified.requestId ||= sanitizeDebugId(fields.message.match(EMBEDDED_REQUEST_ID)?.[1]);
    // Only broad wrappers (or unrecognized codes paired with a generic type) may be refined by a more specific provider message.
    const genericCode = !hasAuthoritativeProviderCode(fields);
    if (genericCode && ["unknown", "invalid_params"].includes(classified.category)) {
        const refined = categoryFromProviderMessage(fields.message);
        if (refined) {
            classified.category = refined;
            if (refined !== "invalid_params") classified.fromCode = true;
        }
    }
    if (isModerationCategory(classified.category) || (genericCode && ["unknown", "invalid_params"].includes(classified.category))) {
        const moderationCopy = moderationErrorCopy(fields.code, fields.message, locale);
        if (moderationCopy) return { ...classified, ...moderationCopy, fromCode: true, retryable: false };
    }
    const audioOrDuration = referenceAudioCopy(fields.message, normalizeCode(fields.code) === "invalid_reference_audio") || referenceDurationCopy(fields.message);
    if (audioOrDuration) return { ...classified, category: "invalid_params", ...audioOrDuration, fromCode: true, retryable: false };
    const mediaCopy = ["unknown", "invalid_params", "input_too_large", "input_inaccessible"].includes(classified.category) ? referenceMediaConstraintCopy(fields.message) : undefined;
    if (mediaCopy) return { ...classified, category: mediaCopy.reason.includes("过大") ? "input_too_large" : "invalid_params", ...mediaCopy, fromCode: true, retryable: false };
    const providerConstraint = ["unknown", "invalid_params", "input_too_large", "input_inaccessible"].includes(classified.category) ? matchUpstreamProviderConstraint(fields.message, locale) : undefined;
    if (providerConstraint) return { ...classified, ...providerConstraint, fromCode: true, retryable: false };
    if (classified.category === "invalid_params") {
        const refined = categoryFromProviderMessage(fields.message);
        if (refined === "context_too_long" || refined === "input_inaccessible" || refined === "input_too_large" || refined === "model_missing") classified.category = refined;
    }
    if (classified.category === "moderation_input") classified.category = moderationCategoryFromMessage(`${fields.message} ${fields.code}`.toLowerCase());
    const normalized = `${fields.message} ${fields.code}`.toLowerCase();
    if (classified.category === "invalid_params") {
        const duration = fields.message.match(/duration\s+(?:must|should)\s+be\s+between\s+(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)?\s+and\s+(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b/i);
        if (duration && Number(duration[1]) <= Number(duration[2])) {
            const reference = fields.message.includes("素材") || /reference|audio/i.test(fields.message);
            classified.reason = reference ? "参考素材时长不符合模型要求" : "视频时长不符合模型要求";
            classified.action = reference ? `请检查每段参考音频和视频，将不符合要求的素材调整为 ${duration[1]}–${duration[2]} 秒后重新提交` : `请将时长调整为 ${duration[1]}–${duration[2]} 秒后重试`;
        }
        const height = fields.message.match(/height\s+(?:must|should)\s+be\s+between\s+(\d+)\s*(?:px|pixels?)?\s+and\s+(\d+)\s*(?:px|pixels?)/i);
        if (height) {
            classified.reason = "参考素材高度不符合模型要求";
            classified.action = `请将高度调整为 ${height[1]}–${height[2]} 像素后重新提交`;
        }
        const width = fields.message.match(/width\s+(?:must|should)\s+be\s+between\s+(\d+)\s*(?:px|pixels?)?\s+and\s+(\d+)\s*(?:px|pixels?)/i);
        if (width && !height) {
            classified.reason = "参考素材宽度不符合模型要求";
            classified.action = `请将宽度调整为 ${width[1]}–${width[2]} 像素后重新提交`;
        }
        const aspect = fields.message.match(/aspect(?:\s*ratio)?\s+(?:must|should)\s+be\s+between\s+(\d+(?:\.\d+)?)\s+and\s+(\d+(?:\.\d+)?)/i);
        if (aspect) {
            classified.reason = "参考素材宽高比不符合模型要求";
            classified.action = `请将宽高比调整为 ${aspect[1]}–${aspect[2]} 后重新提交`;
        }
        const pixels = fields.message.match(/(?:pixel(?:s)?(?:\s+count)?|total\s+pixels)\s+(?:must|should)\s+be\s+between\s+(\d+)\s+and\s+(\d+)/i);
        if (pixels) {
            classified.reason = "参考素材像素总量不符合模型要求";
            classified.action = `请将参考素材的宽×高调整到 ${pixels[1]}–${pixels[2]} 像素；修改生成分辨率不会改变参考素材`;
        }
    }
    if (classified.category === "input_too_large") {
        if (
            normalizeCode(fields.code) === "video_request_body_too_large" ||
            isWholeRequestTooLargeMessage(fields.message)
        ) {
            classified.reason = "整次请求的数据量超过接口上限";
            classified.action = "请减少参考素材，或改用可公开访问的素材链接后再提交";
        } else if (/(?:file|image|video|audio)\s+too\s+large/i.test(fields.message)) {
            classified.reason = "单个参考文件过大";
            classified.action = "请压缩或更换该素材后再提交";
        }
    }
    if (((normalized.includes("thinking") || normalized.includes("reasoning")) && normalized.includes("tool_choice")) || (normalized.includes("tool_choice") && (normalized.includes("not support") || normalized.includes("unsupported")))) {
        classified.category = "invalid_params";
        classified.reason = "当前模型为思考或推理模式，不支持强制工具调用";
        classified.action = "请改用自动工具选择或更换非思考模式模型";
    }
    const instrumentalCopy = classified.category === "invalid_params" ? matchInstrumentalLyricsCopy(rawMessage, locale) : undefined;
    if (instrumentalCopy) {
        classified.reason = instrumentalCopy.reason;
        classified.action = instrumentalCopy.action;
    }
    if (classified.reason) classified.fromCode = true;
    if (classified.category === "invalid_params" && !classified.reason) {
        const chineseCopy = userFacingChineseCopy(rawMessage);
        if (chineseCopy) {
            classified.reason = chineseCopy.reason;
            classified.action = chineseCopy.action;
        }
    }
    classified.retryable = retryableCategory(classified.category);
    return classified;
}
