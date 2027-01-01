import { apiBaseURL, http, type HttpRequestConfig } from "@/services/api/request";
import type { RemoteResource } from "@/services/api/resources";
import type { AiConfig } from "@/stores/use-config-store";
import type { WebSpaceSummary } from "@/stores/use-user-store";

export type CloudMediaPricing = {
    compose_standard_cny_per_min: number;
    compose_top_speed_cny_per_min: number;
    edit_cny_per_min: number;
    transcribe_cny_per_min: number;
};

export type CloudMediaQuota = {
    eligible: boolean;
    plan_code: string;
    plan_name: string;
    plan_status: string;
    space_type: string;
    team_id?: string;
    usage_month: string;
    included_minutes_limit: number;
    included_minutes_used: number;
    included_minutes_remaining: number;
    overage_minutes_used: number;
    pricing: CloudMediaPricing;
};

export type WebAuthSessionView = {
    userId: string;
    beeftvUserId: number;
    username: string;
    displayName: string;
    accountEmail?: string;
    planCode: string;
    planName: string;
    planStatus: string;
    webAccessEnabled: boolean;
    monthlyExportMinutes: number;
    activeTeamId: string;
    spaces: WebSpaceSummary[];
    expiresAt: number;
};

export type WebAuthMeResponse = {
    authenticated: boolean;
    session?: WebAuthSessionView;
};

export type WebSafeWorkspacePreferences = {
    theme?: string;
    taskCompletionSound?: boolean;
    taskCompletionSoundPreset?: string;
    taskCompletionSoundVolume?: number;
    videoDefaultAudio?: string;
    showHomeShowcase?: boolean;
    canvasMinimap?: boolean;
    canvasSnapToGrid?: boolean;
    canvasShowConnections?: boolean;
    canvasWheelBehavior?: string;
    canvasAgentFollow?: boolean;
    locale?: string;
};

export type WebSafeDefaultModels = {
    textModel?: string;
    imageModel?: string;
    videoModel?: string;
    audioModel?: string;
    assistantModel?: string;
    mediaReviewModel?: string;
};

export type WebSafeModelPreferences = {
    defaultModels?: WebSafeDefaultModels;
    pinnedModels?: string[];
    hiddenModels?: string[];
};

export type WebSafePreferencesPayload = {
    schemaVersion: number;
    workspace: WebSafeWorkspacePreferences;
    assistant?: {
        instructions?: string;
        prompts?: Array<{ name: string; description: string; content: string }>;
    };
    models?: WebSafeModelPreferences;
};

export type WebPreferencesView = {
    exists: boolean;
    revision: number;
    contentHash: string;
    preferences: WebSafePreferencesPayload;
    lastDeviceName?: string;
};

export type WebCloudSpaceStatus = {
    connected: boolean;
    space_type?: string;
    team_id?: string;
    quota_bytes?: number;
    used_bytes?: number;
    monthly_download_limit_bytes?: number;
    monthly_download_used_bytes?: number;
    trash_canvas_count?: number;
    trash_retention_hours?: number;
    can_purge_trash?: boolean;
};

export type WebTrashPurgeResult = {
    purged_canvases: number;
    freed_blobs: number;
    freed_bytes: number;
};

export type WebFeedbackCategory = "bug" | "generation" | "billing" | "feature" | "other";

export type WebFeedbackRequest = {
    category: WebFeedbackCategory;
    message: string;
    pagePath?: string;
    canvasId?: string;
    locale?: string;
    appVersion?: string;
    diagnostics?: Record<string, unknown> | null;
};

export type WebFeedbackResponse = {
    feedbackId: string;
    receivedAt: string;
};

export type BrowserCloudPresignRequest = {
    sha256: string;
    sizeBytes: number;
    mimeType: string;
    kind: "image" | "video" | "audio" | "file" | string;
    fileName?: string;
    width?: number;
    height?: number;
    durationMs?: number;
    uploadKey?: string;
};

export type BrowserCloudPresignResponse = {
    resource: RemoteResource;
    exists: boolean;
    objectKey?: string;
    uploadUrl?: string;
    method?: string;
    headers?: Record<string, string>;
    expiresInSeconds?: number;
};

export type WebLoginMethods = {
    passwordEnabled: boolean;
    wechatEnabled: boolean;
    wechatQrcode?: string;
    phoneSmsEnabled: boolean;
};

export type WebDirectLoginRequest = {
    method: "password" | "wechat" | "phone";
    username?: string;
    password?: string;
    wechatCode?: string;
};

export type WebDirectLoginResult = {
    authenticated: boolean;
    session: WebAuthSessionView;
};

export function webAuthLoginUrl(returnTo?: string): string {
    const base = String(apiBaseURL || "/api").replace(/\/+$/u, "");
    const target = returnTo?.trim() || (typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/");
    return `${base}/web-auth/login?returnTo=${encodeURIComponent(target)}`;
}

export function getWebLoginMethods(signal?: AbortSignal) {
    return http.get<WebLoginMethods>("/web-auth/methods", { signal });
}

export function directLoginWebAuth(payload: WebDirectLoginRequest, signal?: AbortSignal) {
    return http.post<WebDirectLoginResult>("/web-auth/direct-login", payload, { signal });
}

export function getWebAuthMe(options?: { refresh?: boolean; signal?: AbortSignal }) {
    const query = options?.refresh ? "?refresh=1" : "";
    return http.get<WebAuthMeResponse>(`/web-auth/me${query}`, { signal: options?.signal });
}

export function logoutWebAuth(signal?: AbortSignal) {
    return http.post<{ loggedOut: boolean }>("/web-auth/logout", {}, { signal });
}

export function setWebActiveSpace(teamId: string, signal?: AbortSignal) {
    return http.put<{ session: WebAuthSessionView }>("/web-auth/active-space", { teamId }, { signal });
}

export function getWebModelConfig(config?: HttpRequestConfig) {
    return http.get<{ config: AiConfig; revision: number; health: string; source: string }>("/web/model-config", {
        timeout: 15_000,
        ...config,
    });
}

export function getWebPreferences(signal?: AbortSignal) {
    return http.get<WebPreferencesView>("/web/preferences", { signal });
}

export function putWebPreferences(payload: {
    baseRevision: number;
    force?: boolean;
    preferences: WebSafePreferencesPayload;
}, signal?: AbortSignal) {
    return http.put<WebPreferencesView>("/web/preferences", payload, { signal });
}

export function getWebCloudSpaceStatus(signal?: AbortSignal) {
    return http.get<{ status: WebCloudSpaceStatus }>("/cloud-space/status", { signal });
}

export function purgeWebCloudTrash(signal?: AbortSignal) {
    return http.post<{ result: WebTrashPurgeResult }>("/cloud-space/trash/purge", {}, { signal });
}

export function submitWebFeedback(payload: WebFeedbackRequest, signal?: AbortSignal) {
    return http.post<WebFeedbackResponse>("/web/feedback", payload, { signal, timeout: 15_000 });
}

export function getWebMediaQuota(signal?: AbortSignal) {
    return http.get<{ quota: CloudMediaQuota }>("/web/media/quota", { signal });
}

export function presignCloudResourceUpload(payload: BrowserCloudPresignRequest, signal?: AbortSignal) {
    return http.post<BrowserCloudPresignResponse>("/resources/cloud/presign-upload", payload, { signal });
}

export function confirmCloudResourceUpload(resourceId: string, signal?: AbortSignal) {
    return http.post<{ resource: RemoteResource }>("/resources/cloud/confirm", { resourceId }, { signal });
}
