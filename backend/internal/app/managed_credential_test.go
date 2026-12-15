package app

import (
	"context"
	"errors"
	"os"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/protocol"
)

func (s *Service) resolveManagedBeefTVSecrets(input map[string]any) (map[string]any, error) {
	return generation.ResolveManagedBeefTVSecretsContext(context.Background(), "", input, s.beefTV, s.ReadLocalModelConfig)
}

func TestManagedGeminiCatalogCredentialProviderChain(t *testing.T) {
	s, _, _, _ := creationTestService(t)
	if err := s.SaveLocalModelConfig([]byte(`{"channels":[{"id":"beeftv","baseUrl":"https://beeftv.app","apiKey":"test-only-key"}]}`)); err != nil {
		t.Fatal(err)
	}
	manifest, err := os.ReadFile("../../../plugin-packages/google-gemini-generate-content/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	adapters, err := protocol.LoadInstalledProviders(manifest)
	if err != nil {
		t.Fatal(err)
	}
	registry, err := protocol.NewRegistry(adapters...)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"gemini-generate-content", "google-gemini-generate-content"} {
		resolved, err := s.resolveManagedBeefTVSecrets(map[string]any{"config": map[string]any{"channelId": "beeftv", "credentialRef": beeftv.CredentialRef, "interfaceType": id}})
		if err != nil {
			t.Fatal(err)
		}
		config := resolved["config"].(map[string]any)
		if config["apiKey"] != "test-only-key" || config["baseUrl"] != "https://beeftv.app" {
			t.Fatal("managed credential did not resolve")
		}
		adapter, ok := registry.Resolve(config["interfaceType"].(string))
		if !ok || adapter.Metadata().ID != "gemini-generate-content" {
			t.Fatalf("provider %q did not resolve", id)
		}
		agent, ok := adapter.(protocol.AgentAdapter)
		if !ok {
			t.Fatal("Gemini text adapter unavailable")
		}
		spec, err := agent.BuildAgent(context.Background(), protocol.AgentRequestContext{Model: "gemini-test"})
		if err != nil {
			t.Fatal(err)
		}
		if spec.Path != "/v1beta/models/gemini-test:generateContent" {
			t.Fatalf("unexpected native path %q", spec.Path)
		}
	}
}

func TestCustomRelayOnlyInjectsBeefTVKeyForExactConfiguredOrigin(t *testing.T) {
	s, _, _, _ := creationTestService(t)
	if err := s.SaveLocalModelConfig([]byte(`{"channels":[{"id":"beeftv","baseUrl":"https://beeftv.app","apiKey":"disk-secret"}]}`)); err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{
		"http://beeftv.app/v1/chat/completions",
		"https://beeftv.app:8443/v1/chat/completions",
		"https://127.0.0.1.attacker.example/v1/chat/completions",
		"http://127.0.0.1:9999/v1/chat/completions",
		"http://localhost:9999/v1/chat/completions",
		"https://beeftv.app.attacker.example/v1/chat/completions",
		"https://user@beeftv.app/v1/chat/completions",
		"https://legacy-enterprise.example.com/v1/chat/completions",
	} {
		t.Run(target, func(t *testing.T) {
			got, err := s.ResolveCustomRelayAPIKey(target, "other-channel-key")
			if err != nil || got != "other-channel-key" {
				t.Fatalf("unrelated origin credential was replaced: error=%v", err)
			}
		})
	}
	got, err := s.ResolveCustomRelayAPIKey("https://beeftv.app/v1/chat/completions", "")
	if err != nil || got != "disk-secret" {
		t.Fatalf("configured origin did not resolve its credential: error=%v", err)
	}
	byokGot, err := s.ResolveCustomRelayAPIKey("https://beeftv.app/v1/chat/completions", "custom-byok")
	if err != nil || byokGot != "custom-byok" {
		t.Fatalf("same-origin BYOK key was replaced by managed credential: got=%q error=%v", byokGot, err)
	}
}

func TestResolveManagedBeefTVSecretsUsesStoredKeyAndDropsClientSentinel(t *testing.T) {
	s, _, _, _ := creationTestService(t)
	if err := s.SaveLocalModelConfig([]byte(`{"channels":[{"id":"beeftv","baseUrl":"https://beeftv.app","apiKey":"disk-secret","enabled":true,"models":["text-local"]}]}`)); err != nil {
		t.Fatal(err)
	}
	input := map[string]any{"config": map[string]any{"channelId": "beeftv", "credentialRef": beeftv.CredentialRef, "apiKey": "from-webview", "baseUrl": "https://beeftv.app", "model": "text-local"}}
	resolved, err := s.resolveManagedBeefTVSecrets(input)
	if err != nil {
		t.Fatal(err)
	}
	config := resolved["config"].(map[string]any)
	if config["apiKey"] != "disk-secret" {
		t.Fatalf("apiKey = %#v", config["apiKey"])
	}
	if _, exists := config["channelId"]; exists {
		t.Fatalf("system channel id leaked: %#v", config)
	}
	if config["credentialRef"] != beeftv.CredentialRef {
		t.Fatalf("credentialRef = %#v", config["credentialRef"])
	}
	unmanaged := map[string]any{"config": map[string]any{"apiKey": "custom-byok", "baseUrl": "https://beeftv.app", "model": "text-local"}}
	unmanagedResolved, err := s.resolveManagedBeefTVSecrets(unmanaged)
	if err != nil {
		t.Fatal(err)
	}
	unmanagedConfig := unmanagedResolved["config"].(map[string]any)
	if unmanagedConfig["apiKey"] != "custom-byok" || unmanagedConfig["credentialRef"] != nil {
		t.Fatalf("same-origin BYOK config was rewritten to managed credential: %#v", unmanagedConfig)
	}
}

func TestChannelCatalogManagedCredentialPinsOrigin(t *testing.T) {
	s, _, _, _ := creationTestService(t)
	if err := s.SaveLocalModelConfig([]byte(`{"channels":[{"id":"beeftv","baseUrl":"https://beeftv.app","apiKey":"test-only-key"}]}`)); err != nil {
		t.Fatal(err)
	}
	for _, input := range []ChannelModelsRequest{
		{CredentialRef: beeftv.CredentialRef, ChannelID: "other", BaseURL: "https://attacker.example/v1"},
		{ChannelID: beeftv.ChannelID, BaseURL: "https://attacker.example/v1"},
	} {
		if err := s.resolveChannelModelsRequest(&input); err != nil {
			t.Fatal(err)
		}
		if input.BaseURL != "https://beeftv.app" || input.APIKey != "test-only-key" {
			t.Fatal("stored credential not bound to configured origin")
		}
	}
	for _, input := range []ChannelModelsRequest{
		{BaseURL: "https://beeftv.app/v1", APIKey: "custom-key"},
		{ChannelID: "other", BaseURL: "https://custom.example/v1", APIKey: "custom-key"},
	} {
		wantBase, wantKey := input.BaseURL, input.APIKey
		if err := s.resolveChannelModelsRequest(&input); err != nil {
			t.Fatal(err)
		}
		if input.BaseURL != wantBase || input.APIKey != wantKey {
			t.Fatal("unrelated custom channel changed")
		}
	}
}

func TestWebModeRejectsBYOKAndEnforcesManagedOfficialCompute(t *testing.T) {
	s, _, _, _ := creationTestService(t)
	webBeef, err := beeftv.NewWebService(beeftv.WebOptions{
		Origin: "http://127.0.0.1:18300",
		ResolveUserCredential: func(context.Context, string, string) (beeftv.Credential, error) {
			return beeftv.Credential{
				APIKey:    "sk-web-session",
				BaseURL:   "http://127.0.0.1:18300",
				AccountID: "acct-web-1",
				TokenID:   "tok-web-1",
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewWebService: %v", err)
	}
	s.beefTV = webBeef

	enabled, err := s.FeatureEnabled(FeatureCustomChannels)
	if err != nil || enabled {
		t.Fatalf("FeatureEnabled(FeatureCustomChannels) = (%v, %v), want (false, nil)", enabled, err)
	}
	avail, err := s.FeatureAvailability()
	if err != nil || avail.CustomChannelsEnabled {
		t.Fatalf("FeatureAvailability() = (%+v, %v), want CustomChannelsEnabled=false", avail, err)
	}
	if err := s.RequireFeature(FeatureCustomChannels); err == nil {
		t.Fatal("expected RequireFeature(FeatureCustomChannels) to fail in Web mode")
	} else {
		var appErr *kernel.AppError
		if !errors.As(err, &appErr) || appErr.Status != 403 || appErr.Reason != "web_mode_disabled" {
			t.Fatalf("unexpected RequireFeature err: %#v", err)
		}
	}

	attackInputs := []map[string]any{
		{"config": map[string]any{"apiKey": "sk-user-byok", "model": "flux"}},
		{"config": map[string]any{"secretKey": "sec-user", "model": "flux"}},
		{"config": map[string]any{"accessKey": "ak-user", "model": "flux"}},
		{"config": map[string]any{"accessKeySecret": "aks-user", "model": "flux"}},
		{"config": map[string]any{"headers": []any{map[string]any{"name": "Authorization", "value": "Bearer leak"}}, "model": "flux"}},
		{"config": map[string]any{"customHeaders": map[string]any{"X-Test": "1"}, "model": "flux"}},
		{"config": map[string]any{"channelId": "custom-openai", "model": "gpt-image-1"}},
		{"config": map[string]any{"credentialRef": "custom-ref", "model": "flux"}},
		{"config": map[string]any{"baseUrl": "https://api.openai.com/v1", "model": "flux"}},
		{"config": map[string]any{"baseUrl": "http://169.254.169.254/latest", "model": "flux"}},
	}
	for i, input := range attackInputs {
		_, err := generation.ResolveManagedBeefTVSecretsContext(context.Background(), "beeftv:42", input, s.beefTV, nil)
		var appErr *kernel.AppError
		if !errors.As(err, &appErr) || appErr.Status != 403 || appErr.Reason != "web_mode_disabled" {
			t.Fatalf("attack[%d] %v got (%#v, %v), want 403 web_mode_disabled", i, input, err, appErr)
		}
	}

	validInputs := []map[string]any{
		{"config": map[string]any{"credentialRef": "beeftv", "apiKey": "", "headers": []any{}, "model": "flux"}},
		{"config": map[string]any{"channelId": "beeftv", "credentialRef": "@beeftv/managed", "baseUrl": "http://127.0.0.1:18300/v1", "model": "flux"}},
		{"config": map[string]any{"credentialRef": "beeftv", "baseUrl": "https://beeftv.cn/v1", "model": "flux"}},
		{"config": map[string]any{"model": "flux"}},
	}
	for i, input := range validInputs {
		resolved, err := generation.ResolveManagedBeefTVSecretsContext(context.Background(), "beeftv:42", input, s.beefTV, nil)
		if err != nil {
			t.Fatalf("valid[%d] unexpected error: %v", i, err)
		}
		cfg := resolved["config"].(map[string]any)
		if cfg["apiKey"] != "sk-web-session" || cfg["baseUrl"] != "http://127.0.0.1:18300" || cfg["credentialRef"] != beeftv.CredentialRef {
			t.Fatalf("valid[%d] config = %#v", i, cfg)
		}
		if err := s.requireCustomChannelsForTaskInput(resolved); err != nil {
			t.Fatalf("valid[%d] requireCustomChannelsForTaskInput = %v", i, err)
		}
	}
}
