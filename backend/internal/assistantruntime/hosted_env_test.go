package assistantruntime

import (
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistant"
	"infinite-canvas/backend/internal/outbound"
)

func TestBuildEnvWithProxyFingerprintStripsHostedSecretsAndDatabaseURL(t *testing.T) {
	host := New(Options{
		DataDir: t.TempDir(),
		Environ: func() []string {
			return []string{
				"PATH=/usr/bin:/bin",
				"CANVAS_HOSTED_GATEWAY_SECRET=super-secret-gateway-0123456789abcdef",
				"CANVAS_HOSTED_API_KEY=sk-hosted-secret",
				"CANVAS_HOSTED_CUSTOM_TOKEN=extra-hosted-token",
				"DATABASE_URL=postgres://user:pass@10.0.0.2:5432/beeftv",
				"CANVAS_ALLOW_PRIVATE_UPSTREAMS=false",
				"BEEFTV_HOSTED_MODE=1",
			}
		},
	})

	env, _ := host.buildEnvWithProxyFingerprint(assistant.Provider{
		ChannelID: "beeftv",
		Model:     "MiniMax-M3",
		Protocol:  "chat-completion",
		BaseURL:   "https://beeftv.app/v1",
		APIKey:    "sk-provider-key",
	}, childPin{
		Port:   19090,
		Nonce:  "nonce-1",
		OpsURL: "http://127.0.0.1:8080/api",
	})

	joined := strings.Join(env, "\n")
	for _, forbidden := range []string{
		"CANVAS_HOSTED_GATEWAY_SECRET",
		"CANVAS_HOSTED_API_KEY",
		"CANVAS_HOSTED_CUSTOM_TOKEN",
		"DATABASE_URL=",
		"super-secret-gateway",
		"postgres://user:pass",
	} {
		if strings.Contains(joined, forbidden) {
			t.Fatalf("final child env leaked %q:\n%s", forbidden, joined)
		}
	}
	for _, required := range []string{
		"CANVAS_ALLOW_PRIVATE_UPSTREAMS=false",
		"BEEFTV_HOSTED_MODE=1",
	} {
		if !strings.Contains(joined, required) {
			t.Fatalf("final child env missing %q:\n%s", required, joined)
		}
	}
}

func TestResolveProviderAndStartRejectPrivateBaseURLWhenPrivateUpstreamsDisabled(t *testing.T) {
	deny := false
	outbound.SetAllowPrivateUpstreams(&deny)
	t.Cleanup(func() { outbound.SetAllowPrivateUpstreams(nil) })

	for _, badURL := range []string{
		"http://169.254.169.254/latest/meta-data",
		"http://127.0.0.1:11434/v1",
		"https://10.0.0.5/v1",
		"http://localhost:8080/v1",
	} {
		_, reason := ResolveProvider(func() (assistant.Provider, error) {
			return assistant.Provider{
				ChannelID: "custom",
				Model:     "test-model",
				Protocol:  "chat-completion",
				BaseURL:   badURL,
				APIKey:    "sk-test",
			}, nil
		})
		if reason != assistant.ReasonProviderURLBlocked {
			t.Fatalf("ResolveProvider(%q) reason = %q, want %q", badURL, reason, assistant.ReasonProviderURLBlocked)
		}

		host := New(Options{DataDir: t.TempDir()})
		if err := host.WriteConfig(HostConfig{HostCommand: "/bin/echo"}); err != nil {
			t.Fatal(err)
		}
		err := host.Launch(assistant.Provider{
			ChannelID: "custom",
			Model:     "test-model",
			Protocol:  "chat-completion",
			BaseURL:   badURL,
			APIKey:    "sk-test",
		}, "http://127.0.0.1:8080/api", "")
		if err == nil || !strings.Contains(err.Error(), "不允许") && !strings.Contains(err.Error(), "HTTP") {
			t.Fatalf("Host.Launch(%q) = %v, want SSRF rejection error", badURL, err)
		}
	}
}
