package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"infinite-canvas/backend/internal/kernel"
)

type RealtimeVoiceStatus struct {
	Enabled    bool   `json:"enabled"`
	Allowed    bool   `json:"allowed"`
	Model      string `json:"model,omitempty"`
	TTLSeconds int    `json:"ttl_seconds,omitempty"`
}

type RealtimeVoiceToken struct {
	Token            string `json:"token"`
	ExpiresAt        int64  `json:"expires_at"`
	ExpiresInSeconds int    `json:"expires_in_seconds"`
	Model            string `json:"model"`
	WSURL            string `json:"ws_url"`
}

func (s *Service) RealtimeVoiceStatus(ctx context.Context) (RealtimeVoiceStatus, error) {
	status, raw, err := s.authedJSONRequest(ctx, 8*time.Second, http.MethodGet, "/beeftv/realtime/voice/status", nil)
	if err != nil {
		return RealtimeVoiceStatus{}, err
	}
	if status != http.StatusOK {
		return RealtimeVoiceStatus{}, s.mapUpstreamStatusError(status, raw, "读取实时语音导演状态失败")
	}
	var envelope struct {
		Success bool                `json:"success"`
		Message string              `json:"message"`
		Data    RealtimeVoiceStatus `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return RealtimeVoiceStatus{}, kernel.WrapAppError(http.StatusBadGateway, "实时语音状态响应格式异常", err)
	}
	if !envelope.Success {
		return RealtimeVoiceStatus{}, s.mapUpstreamEnvelopeError(raw, firstNonEmpty(envelope.Message, "读取实时语音导演状态失败"))
	}
	return envelope.Data, nil
}

func (s *Service) CreateRealtimeVoiceToken(ctx context.Context) (RealtimeVoiceToken, error) {
	status, raw, err := s.authedJSONRequest(ctx, 10*time.Second, http.MethodPost, "/beeftv/realtime/voice/token", nil)
	if err != nil {
		return RealtimeVoiceToken{}, err
	}
	if status != http.StatusOK {
		return RealtimeVoiceToken{}, s.mapUpstreamStatusError(status, raw, "获取实时语音会话凭证失败")
	}
	var envelope struct {
		Success bool               `json:"success"`
		Message string             `json:"message"`
		Data    RealtimeVoiceToken `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return RealtimeVoiceToken{}, kernel.WrapAppError(http.StatusBadGateway, "实时语音凭证响应格式异常", err)
	}
	if !envelope.Success {
		return RealtimeVoiceToken{}, s.mapUpstreamEnvelopeError(raw, firstNonEmpty(envelope.Message, "获取实时语音会话凭证失败"))
	}
	return envelope.Data, nil
}
