package generation

import (
	"context"
	"errors"
	"log"
	"strings"
	"time"

	"infinite-canvas/backend/internal/assistant"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/modelcatalog"
)

const (
	textPromptRewriteTimeout  = 35 * time.Second
	textPromptRewriteMaxBytes = 24000
	textPromptRewriteMaxTok   = 8192
)

var (
	ErrTextRewriteUnavailable = errors.New("text_rewrite_unavailable")
	ErrTextRewriteFailed      = errors.New("text_rewrite_failed")
	ErrTextRewriteIncomplete  = errors.New("text_rewrite_incomplete")
)

// RewriteFactPromptForSnapshot resolves a lightweight text provider from the
// workspace config snapshot, attaches team headers if needed, and runs a bounded
// contract rewrite request.
func RewriteFactPromptForSnapshot(
	ctx context.Context,
	snapshot modelcatalog.AssistantConfigSnapshot,
	lookup modelcatalog.ManagedCredentialLookup,
	teamID, systemPrompt, userPrompt string,
) (string, string, error) {
	provider, reason := modelcatalog.ResolveFactRewriteProvider(snapshot, lookup)
	if reason != "" {
		return "", "", ErrTextRewriteUnavailable
	}
	provider.Headers = beeftv.WithTeamHeader(provider.Headers, provider.ChannelID, provider.BaseURL, teamID)
	text, err := RewriteTextPrompt(ctx, provider, systemPrompt, userPrompt)
	return provider.Model, text, err
}

// RewriteTextPrompt executes a single bounded non-streaming text completion
// (chat/completions or responses) for lightweight prompt adaptation such as
// compiling MediaFactIR into target video model native prompt contracts.
func RewriteTextPrompt(ctx context.Context, provider assistant.Provider, systemPrompt, userPrompt string) (string, error) {
	if strings.TrimSpace(provider.Model) == "" || strings.TrimSpace(provider.BaseURL) == "" {
		return "", ErrTextRewriteFailed
	}
	reqCtx, cancel := context.WithTimeout(ctx, textPromptRewriteTimeout)
	defer cancel()
	cfg := Config{
		BaseURL: provider.BaseURL,
		APIKey:  provider.APIKey,
		Model:   provider.Model,
		Headers: provider.Headers,
	}
	protocol := strings.ToLower(strings.TrimSpace(provider.Protocol))
	if protocol == "responses" || protocol == "openai-response" {
		body := map[string]any{
			"model":             provider.Model,
			"instructions":      systemPrompt,
			"reasoning":         map[string]any{"effort": "minimal"},
			"max_output_tokens": textPromptRewriteMaxTok,
			"input": []any{
				map[string]any{
					"role": "user",
					"content": []any{
						map[string]any{"type": "input_text", "text": userPrompt},
					},
				},
			},
		}
		var response struct {
			Status     string `json:"status"`
			OutputText string `json:"output_text"`
			Output     []struct {
				Type    string `json:"type"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"output"`
		}
		if err := PostJSON(reqCtx, cfg, ResponsesPath, body, &response); err != nil {
			log.Printf("text_rewrite: endpoint=%s model=%s category=%s", ResponsesPath, provider.Model, ClassifyError(err).Category)
			return "", ErrTextRewriteFailed
		}
		var sb strings.Builder
		for _, item := range response.Output {
			if item.Type != "" && item.Type != "message" {
				continue
			}
			for _, part := range item.Content {
				if part.Type == "output_text" || part.Type == "text" {
					sb.WriteString(part.Text)
				}
			}
		}
		text := strings.TrimSpace(sb.String())
		if text == "" {
			text = strings.TrimSpace(response.OutputText)
		}
		if response.Status != "completed" || text == "" || len(text) > textPromptRewriteMaxBytes {
			log.Printf("text_rewrite: endpoint=%s model=%s status=%q len=%d", ResponsesPath, provider.Model, response.Status, len(text))
			return "", ErrTextRewriteIncomplete
		}
		return text, nil
	}

	body := map[string]any{
		"model":       provider.Model,
		"stream":      false,
		"temperature": 0.25,
		"max_tokens":  textPromptRewriteMaxTok,
		"messages": []any{
			map[string]any{"role": "system", "content": systemPrompt},
			map[string]any{"role": "user", "content": userPrompt},
		},
	}
	var response struct {
		Choices []struct {
			Message      struct{ Content string `json:"content"` } `json:"message"`
			FinishReason string                                     `json:"finish_reason"`
		} `json:"choices"`
	}
	if err := PostJSON(reqCtx, cfg, ChatCompletionsPath, body, &response); err != nil {
		log.Printf("text_rewrite: endpoint=%s model=%s category=%s", ChatCompletionsPath, provider.Model, ClassifyError(err).Category)
		return "", ErrTextRewriteFailed
	}
	if len(response.Choices) != 1 {
		log.Printf("text_rewrite: endpoint=%s model=%s choices=%d", ChatCompletionsPath, provider.Model, len(response.Choices))
		return "", ErrTextRewriteIncomplete
	}
	text := strings.TrimSpace(response.Choices[0].Message.Content)
	if text == "" || (response.Choices[0].FinishReason != "" && response.Choices[0].FinishReason != "stop") || len(text) > textPromptRewriteMaxBytes {
		log.Printf("text_rewrite: endpoint=%s model=%s finish_reason=%q len=%d", ChatCompletionsPath, provider.Model, response.Choices[0].FinishReason, len(text))
		return "", ErrTextRewriteIncomplete
	}
	return text, nil
}
