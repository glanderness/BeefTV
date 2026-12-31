package generation

import (
	"testing"

	"infinite-canvas/backend/internal/beeftv"
)

func TestManagedLocaleHeaderOnlySentToManagedChannels(t *testing.T) {
	managedReq, err := newJSONRequest(
		beeftv.WithLocaleContext(t.Context(), "en"),
		"POST",
		"https://beeftv.cn/v1/images/generations",
		Config{
			ChannelID:     beeftv.ChannelID,
			CredentialRef: beeftv.CredentialRef,
			BaseURL:       "https://beeftv.cn/v1",
			APIKey:        "sk-managed",
		},
		map[string]any{"prompt": "hi"},
	)
	if err != nil {
		t.Fatalf("newJSONRequest managed: %v", err)
	}
	if got := managedReq.Header.Get(beeftv.LocaleHeader); got != "en" {
		t.Fatalf("managed request %s = %q, want en", beeftv.LocaleHeader, got)
	}

	// Explicit config.ManagedLocale survives background workers without HTTP ctx.
	workerReq, err := newJSONRequest(
		t.Context(),
		"GET",
		"https://beeftv.ai/v1/media/tasks/ref-1",
		Config{
			ChannelID:     beeftv.ChannelID,
			CredentialRef: beeftv.CredentialRef,
			ManagedLocale: "zh-CN",
			BaseURL:       "https://beeftv.ai/v1",
			APIKey:        "sk-managed",
		},
		nil,
	)
	if err != nil {
		t.Fatalf("newJSONRequest worker: %v", err)
	}
	if got := workerReq.Header.Get(beeftv.LocaleHeader); got != "zh-CN" {
		t.Fatalf("worker request %s = %q, want zh-CN", beeftv.LocaleHeader, got)
	}

	// BYOK requests must never receive X-BeefTV-Locale.
	byokReq, err := newJSONRequest(
		beeftv.WithLocaleContext(t.Context(), "en"),
		"POST",
		"https://api.example.com/v1/images/generations",
		Config{
			ChannelID: "custom-byok",
			BaseURL:   "https://api.example.com/v1",
			APIKey:    "sk-byok",
		},
		map[string]any{"prompt": "hi"},
	)
	if err != nil {
		t.Fatalf("newJSONRequest byok: %v", err)
	}
	if got := byokReq.Header.Get(beeftv.LocaleHeader); got != "" {
		t.Fatalf("BYOK request leaked %s = %q", beeftv.LocaleHeader, got)
	}
}
