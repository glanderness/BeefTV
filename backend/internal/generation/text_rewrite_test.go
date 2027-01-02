package generation

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/assistant"
)

func TestRewriteTextPromptChatAndResponses(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/chat/completions":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []any{
					map[string]any{
						"finish_reason": "stop",
						"message":       map[string]any{"content": "rewritten chat prompt"},
					},
				},
			})
		case "/v1/responses":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": "completed",
				"output": []any{
					map[string]any{
						"type":    "message",
						"content": []any{map[string]any{"type": "output_text", "text": "rewritten responses prompt"}},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	chatGot, err := RewriteTextPrompt(context.Background(), assistant.Provider{
		BaseURL:  srv.URL + "/v1",
		APIKey:   "sk-test",
		Model:    "deepseek-v4.1-flash",
		Protocol: "chat-completion",
	}, "sys", "user")
	if err != nil || chatGot != "rewritten chat prompt" {
		t.Fatalf("chat rewrite = (%q, %v)", chatGot, err)
	}

	respGot, err := RewriteTextPrompt(context.Background(), assistant.Provider{
		BaseURL:  srv.URL + "/v1",
		APIKey:   "sk-test",
		Model:    "coze-2-2-turbo-261215",
		Protocol: "openai-response",
	}, "sys", "user")
	if err != nil || respGot != "rewritten responses prompt" {
		t.Fatalf("responses rewrite = (%q, %v)", respGot, err)
	}
}
