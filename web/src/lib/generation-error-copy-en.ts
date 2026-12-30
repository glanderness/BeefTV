import type { AppLocale } from "@/i18n/types";
import type { CategoryCopy, GenerationErrorCategory } from "./generation-error-classifiers";

export const LOCAL_TASK_ADMISSION_FAILURE_EN: CategoryCopy = {
    reason: "Failed to save the task locally before submission",
    action: "Please restart the app and try again. If the issue persists, share the diagnostic details with support",
};

export const DEFAULT_GENERATION_ERROR_MESSAGE_EN = "Generation failed. Please check the details before trying again.";
export const CONTENT_MODERATION_MESSAGE_EN = "The prompt did not pass content safety review. Please revise your prompt or reference image and try again.";

export const CATEGORY_COPY_EN: Record<GenerationErrorCategory, CategoryCopy> = {
    auth: { reason: "Authentication failed for the model service", action: "Please check your API key and try again" },
    permission: { reason: "This channel does not have permission to use this model", action: "Please switch models or check channel permissions" },
    quota_user: { reason: "Insufficient account balance", action: "Please check your balance, top up, or adjust your token or plan limit before trying again" },
    quota_upstream: { reason: "The model provider rejected this request due to billing or quota", action: "Please check your billing and balance with the provider before retrying" },
    quota_unknown: { reason: "The model service rejected this request due to billing or quota", action: "Please check billing and balance for this channel or provider before retrying" },
    quota_limit: { reason: "Usage limit reached for this model", action: "Please review your channel usage or budget limit and try again" },
    moderation_input: { reason: "The prompt or reference assets did not pass content safety review", action: "Please revise the prompt or replace the reference assets and try again" },
    moderation_reference: { reason: "Reference assets did not pass content safety review", action: "Please check and replace the reference assets before trying again" },
    moderation_output: { reason: "The generated result did not pass content safety review", action: "Please adjust your prompt or reference assets and try again" },
    invalid_params: { reason: "The model rejected the current parameters", action: "Please check the model, dimensions, duration, format, or output count and try again" },
    local_storage: { reason: "Unable to read or write the local database", action: "Please restart the app. If it still fails, share the diagnostics with support instead of regenerating" },
    local_disk_full: { reason: "Insufficient local disk space to save data", action: "Please free up disk space where BeefTV stores data and retrieve existing results instead of regenerating" },
    local_credential: { reason: "Failed to read local compute credentials", action: "Please check your workspace data directory and reconnect your account without deleting workspace keys" },
    canvas_conflict: { reason: "The result was saved, but the canvas has not updated yet", action: "Click 'Continue retrieving' instead of regenerating" },
    result_apply_failed: { reason: "The result was saved, but could not be placed on the canvas yet", action: "Click 'Continue retrieving' instead of regenerating" },
    result_target_unavailable: { reason: "The result was saved, but the original node is unavailable", action: "Open Generation History to retrieve it without regenerating" },
    context_too_long: { reason: "Input exceeds the model length limit", action: "Please shorten the prompt or reduce reference content and try again" },
    input_inaccessible: { reason: "Reference asset could not be loaded", action: "Please check the asset and try again" },
    input_too_large: { reason: "Reference asset is too large", action: "Please compress or replace the asset and try again" },
    model_missing: { reason: "This model or endpoint is unavailable", action: "Please check the node or Settings -> Default Models channel, and verify the model name and API format" },
    throttled: { reason: "Too many requests", action: "Please wait a moment and try again" },
    concurrency: { reason: "Concurrency limit reached", action: "Please wait for running tasks to finish and try again" },
    provider_unavailable: { reason: "The model service is temporarily unavailable", action: "Please try again shortly" },
    reference_upload_failed: { reason: "Reference asset upload failed before generation started", action: "Please check object storage settings and public read permissions, then try again" },
    network: { reason: "Network connection failed", action: "Please check your connection and verify the original task status before retrying" },
    request_not_sent: { reason: "Could not reach the server; this request was not sent", action: "Please check your network or proxy settings and try again" },
    timeout: { reason: "The model service timed out", action: "Please check the original task later before submitting again" },
    submission_uncertain: { reason: "Submission status is unconfirmed; the upstream task may still be running", action: "Open task details to check the original task before submitting again" },
    async_failed: { reason: "The generation task did not finish", action: "Please check the details before deciding whether to retry" },
    cancelled: { reason: "Task cancelled", action: "Please check the original task status and billing before retrying" },
    partial_success: { reason: "Some results succeeded while others failed", action: "Please review the available outputs before retrying the rest" },
    download_failed: { reason: "The result has not finished downloading yet", action: "Click 'Continue retrieving' to download the existing result without regenerating" },
    delivery_failed: { reason: "The video finished generating, but is temporarily unavailable to download", action: "Please contact support to recover the file, then click 'Retrieve result' without paying again" },
    results_missing: { reason: "The task finished with no usable output", action: "Please check the details before deciding whether to retry" },
    malformed_response: { reason: "The model service returned an unreadable response", action: "Please check the details and original task status before retrying" },
    unknown: { reason: "Generation failed", action: "Please check the details before deciding whether to retry" },
};

export function hasHanCharacters(value: string): boolean {
    return /[\u4e00-\u9fff]/.test(value);
}

export function englishCopyForCategory(category: GenerationErrorCategory): CategoryCopy {
    return CATEGORY_COPY_EN[category] || CATEGORY_COPY_EN.unknown;
}

export function resolveEnglishDisplayCopy(
    locale: AppLocale,
    category: GenerationErrorCategory,
    rawCopy: CategoryCopy,
): CategoryCopy {
    if (locale !== "en") return rawCopy;
    if (!hasHanCharacters(rawCopy.reason) && !hasHanCharacters(rawCopy.action)) {
        return rawCopy;
    }
    return englishCopyForCategory(category);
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
    serverRequestId: "Server correlation ID",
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
