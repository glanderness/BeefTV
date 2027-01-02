package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestWebLocalModelConfigIncludesDefaultModels(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []any{
				map[string]any{
					"id":                       "deepseek-v4.1-flash",
					"supported_endpoint_types": []string{"openai"},
				},
				map[string]any{
					"id":                       "qwen3.8-omni-flash",
					"supported_endpoint_types": []string{"openai"},
					"input_modalities":         []string{"text", "image", "audio", "video"},
					"supports_media_review":    true,
				},
				map[string]any{
					"id":                       "happywan",
					"supported_endpoint_types": []string{"video"},
				},
			},
		})
	}))
	defer srv.Close()

	svc := &Service{
		webMode:    true,
		origin:     srv.URL,
		now:        time.Now,
		httpClient: srv.Client(),
		lifecycle:  context.Background(),
	}
	ctx := WithRequestCredential(context.Background(), Credential{
		AccountID: "6922",
		TokenID:   "tok-1",
		APIKey:    "sk-test",
		BaseURL:   srv.URL,
	})

	snap, err := svc.WebAssistantConfigSnapshot(ctx, "beeftv:6922", "")
	if err != nil {
		t.Fatalf("WebAssistantConfigSnapshot failed: %v", err)
	}
	if snap.AssistantModel != ChannelID+"::deepseek-v4.1-flash" {
		t.Fatalf("AssistantModel = %q, want %q", snap.AssistantModel, ChannelID+"::deepseek-v4.1-flash")
	}
	if snap.MediaReviewModel != ChannelID+"::qwen3.8-omni-flash" {
		t.Fatalf("MediaReviewModel = %q, want %q", snap.MediaReviewModel, ChannelID+"::qwen3.8-omni-flash")
	}
}

func TestWebLocalModelConfigPrefersCozeResponsesMediaReviewDefault(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []any{
				map[string]any{
					"id":                       "deepseek-v4.1-flash",
					"supported_endpoint_types": []string{"openai"},
				},
				map[string]any{
					"id":                       "coze-2-2-turbo-261215",
					"supported_endpoint_types": []string{"openai-response", "openai"},
					"input_modalities":         []string{"text", "image", "audio", "video"},
				},
				map[string]any{
					"id":                       "qwen3.8-omni-flash",
					"supported_endpoint_types": []string{"openai"},
					"input_modalities":         []string{"text", "image", "audio", "video"},
				},
			},
		})
	}))
	defer srv.Close()

	svc := &Service{
		webMode:    true,
		origin:     srv.URL,
		now:        time.Now,
		httpClient: srv.Client(),
		lifecycle:  context.Background(),
	}
	ctx := WithRequestCredential(context.Background(), Credential{
		AccountID: "6922",
		TokenID:   "tok-1",
		APIKey:    "sk-test",
		BaseURL:   srv.URL,
	})
	snap, err := svc.WebAssistantConfigSnapshot(ctx, "beeftv:6922", "")
	if err != nil {
		t.Fatalf("WebAssistantConfigSnapshot failed: %v", err)
	}
	if snap.MediaReviewModel != ChannelID+"::coze-2-2-turbo-261215" {
		t.Fatalf("MediaReviewModel = %q, want %q", snap.MediaReviewModel, ChannelID+"::coze-2-2-turbo-261215")
	}
}
