import { http } from "@/services/api/request";

export type RealtimeVoiceStatus = {
    enabled: boolean;
    allowed: boolean;
    model?: string;
    ttl_seconds?: number;
};

export type RealtimeVoiceToken = {
    token: string;
    expires_at: number;
    expires_in_seconds: number;
    model: string;
    ws_url: string;
};

export function fetchRealtimeVoiceStatus(signal?: AbortSignal): Promise<RealtimeVoiceStatus> {
    return http.get<RealtimeVoiceStatus>("/beeftv/realtime/voice/status", {
        signal,
        timeout: 8_000,
    });
}

export function createRealtimeVoiceToken(signal?: AbortSignal): Promise<RealtimeVoiceToken> {
    return http.post<RealtimeVoiceToken>("/beeftv/realtime/voice/token", undefined, {
        signal,
        timeout: 10_000,
    });
}
