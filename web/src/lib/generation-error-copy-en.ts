import type { AppLocale } from "@/i18n/types";
import type { CategoryCopy, GenerationErrorCategory } from "./generation-error-classifiers";

export const LOCAL_TASK_ADMISSION_FAILURE_EN: CategoryCopy = {
    reason: "Couldn't save your task before submitting",
    action: "Please refresh the page and try again. If this keeps happening, share the diagnostic details with support",
};

export const DEFAULT_GENERATION_ERROR_MESSAGE_EN = "Generation failed. Please check the details before trying again.";
export const CONTENT_MODERATION_MESSAGE_EN = "The prompt did not pass content safety review. Please revise your prompt or reference image and try again.";

export const CATEGORY_COPY_EN: Record<GenerationErrorCategory, CategoryCopy> = {
    auth: { reason: "Authentication failed for the model service", action: "Please sign in again, or check your API key in Settings, then try again" },
    permission: { reason: "This model is not enabled for your current plan or provider", action: "Please switch models or check your plan permissions" },
    quota_user: { reason: "Insufficient account balance", action: "Please check your balance, top up, or adjust your credits or spending limit before trying again" },
    quota_upstream: { reason: "This model couldn't run due to a billing or quota issue", action: "Please check your BeefTV balance, or try another model and contact support if this keeps happening" },
    quota_unknown: { reason: "This request was rejected due to billing or quota", action: "Please check your balance and spending limits, or try another model before retrying" },
    quota_limit: { reason: "Usage limit reached for this model", action: "Please review your usage or spending limit and try again" },
    moderation_input: { reason: "The prompt or reference assets did not pass content safety review", action: "Please revise the prompt or replace the reference assets and try again" },
    moderation_reference: { reason: "Reference assets did not pass content safety review", action: "Please check and replace the reference assets before trying again" },
    moderation_output: { reason: "The generated result did not pass content safety review", action: "Please adjust your prompt or reference assets and try again" },
    invalid_params: { reason: "The model rejected the current parameters", action: "Please check the model, dimensions, duration, format, or output count and try again" },
    local_storage: { reason: "Unable to save task data right now", action: "Please refresh the page or restart the app. If it still fails, share the diagnostics with support instead of regenerating" },
    local_disk_full: { reason: "Insufficient storage space to save data", action: "Please free up disk space and retrieve existing results instead of regenerating" },
    local_credential: { reason: "Unable to verify your saved account connection", action: "Please sign out and sign back in to reconnect your account" },
    canvas_conflict: { reason: "The result was saved, but the canvas has not updated yet", action: "Click 'Retrieve result' instead of regenerating" },
    result_apply_failed: { reason: "The result was saved, but could not be placed on the canvas yet", action: "Click 'Retrieve result' instead of regenerating" },
    result_target_unavailable: { reason: "The result was saved, but the original card is no longer available", action: "Open Generation History to retrieve it without regenerating" },
    context_too_long: { reason: "Input exceeds the model length limit", action: "Please shorten the prompt or reduce reference content and try again" },
    input_inaccessible: { reason: "Reference asset could not be loaded", action: "Please check the asset and try again" },
    input_too_large: { reason: "Reference asset is too large", action: "Please compress or replace the asset and try again" },
    model_missing: { reason: "This model or endpoint is unavailable", action: "Please check the selected model in Settings → Default Models, or switch to another model" },
    throttled: { reason: "Too many requests", action: "Please wait a moment and try again" },
    concurrency: { reason: "Concurrency limit reached", action: "Please wait for running tasks to finish and try again" },
    provider_unavailable: { reason: "The model service is temporarily unavailable", action: "Please try again shortly" },
    reference_upload_failed: { reason: "Couldn't upload your reference file before generation started", action: "Please check your connection, re-upload the file, and try again" },
    network: { reason: "Network connection failed", action: "Please check your connection and verify the original task status before retrying" },
    request_not_sent: { reason: "Could not reach the server; this request was not sent", action: "Please check your network connection and try again" },
    timeout: { reason: "The model service timed out", action: "Please check the original task later before submitting again" },
    submission_uncertain: { reason: "Your request may still be processing", action: "Open task details to check its status before submitting again" },
    async_failed: { reason: "The generation task did not finish", action: "Please check the details before deciding whether to retry" },
    cancelled: { reason: "Task cancelled", action: "Check task history to confirm billing status before retrying" },
    partial_success: { reason: "Some results succeeded while others failed", action: "Please review the available outputs before retrying the rest" },
    download_failed: { reason: "The result has not finished downloading yet", action: "Click 'Retrieve result' to download the existing result without regenerating" },
    delivery_failed: { reason: "The video finished generating, but is temporarily unavailable to download", action: "Please contact support with the diagnostic ID to recover the file, then click 'Retrieve result' without paying again" },
    results_missing: { reason: "The task finished with no usable output", action: "Please check the details before deciding whether to retry" },
    malformed_response: { reason: "The model service returned an unexpected response", action: "Please check the details and original task status before retrying" },
    unknown: { reason: "Generation failed", action: "Please check the details before deciding whether to retry" },
};

export function hasHanCharacters(value: string): boolean {
    return /[\u4e00-\u9fff]/.test(value);
}

export function hasEnglishProse(value: string): boolean {
    return /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(value);
}

export function englishCopyForCategory(category: GenerationErrorCategory): CategoryCopy {
    return CATEGORY_COPY_EN[category] || CATEGORY_COPY_EN.unknown;
}

export function resolveEnglishDisplayCopy(
    locale: AppLocale,
    category: GenerationErrorCategory,
    rawCopy: CategoryCopy,
    chineseFallback?: CategoryCopy,
): CategoryCopy {
    if (locale === "en") {
        if (!hasHanCharacters(rawCopy.reason) && !hasHanCharacters(rawCopy.action)) {
            return rawCopy;
        }
        return englishCopyForCategory(category);
    }
    if (
        chineseFallback &&
        !hasHanCharacters(rawCopy.reason) &&
        !hasHanCharacters(rawCopy.action) &&
        (hasEnglishProse(rawCopy.reason) || hasEnglishProse(rawCopy.action))
    ) {
        return chineseFallback;
    }
    return rawCopy;
}

export const DIAGNOSTIC_LABELS_EN = {
    version: "Diagnostics version: 3",
    reason: "Reason",
    nextStep: "Next step",
    category: "Category",
    source: "Error source",
    summary: "Summary",
    upstreamCode: "Upstream code",
    storageCode: "Storage code",
    httpStatus: "HTTP status",
    param: "Parameter",
    stage: "Stage",
    taskId: "Task ID",
    requestId: "Request ID",
    providerTaskId: "Upstream task ID",
    serverRequestId: "Support reference ID",
    model: "Model",
    runtimeVersion: "Runtime version",
    executionResult: "Execution result",
    createdAt: "Created at",
    capturedAt: "Error captured at",
    completedAt: "Completed at",
    updatedAt: "Updated at",
    unrecorded: "Not recorded",
    unknown: "Unknown",
    upstreamPrefix: "Upstream response",
    debugIdPrefix: "Diagnostic ID",
    taskPrefix: "Task",
    requestPrefix: "Request",
} as const;
