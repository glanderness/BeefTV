package beeftv

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNormalizeLocaleAndContext(t *testing.T) {
	cases := map[string]string{
		"":       "",
		"  ":     "",
		"zh":     "zh-CN",
		"zh-CN":  "zh-CN",
		"zh-TW":  "zh-CN",
		"en":     "en",
		"en-US":  "en",
		"EN-GB":  "en",
		"fr-FR":  "",
		"custom": "",
	}
	for raw, want := range cases {
		if got := NormalizeLocale(raw); got != want {
			t.Errorf("NormalizeLocale(%q) = %q, want %q", raw, got, want)
		}
	}

	ctx := WithLocaleContext(context.Background(), "en-US")
	if got := LocaleFromContext(ctx); got != "en" {
		t.Fatalf("LocaleFromContext = %q, want en", got)
	}
	if got := LocaleFromContext(WithLocaleContext(context.Background(), "invalid")); got != "" {
		t.Fatalf("invalid locale should not be stored, got %q", got)
	}
	if got := ManagedTaskLocale(`{"config":{"managedLocale":"en-US"}}`); got != "en" {
		t.Fatalf("ManagedTaskLocale = %q, want en", got)
	}
	if got := ManagedTaskLocale(`{"config":{"managedLocale":"bogus"}}`); got != "" {
		t.Fatalf("ManagedTaskLocale invalid = %q, want empty", got)
	}
}

func TestMediaClientAttachesExplicitLocaleHeaderOnlyWhenConfigured(t *testing.T) {
	var seenMethod, seenLocale string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenMethod = r.Method
		seenLocale = r.Header.Get(LocaleHeader)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"task_ref":"ref-1","media_type":"image","status":"queued","outputs":[]}`))
	}))
	defer srv.Close()

	// 1. Explicit client.Locale overrides stale header on GET /v1/media/tasks/:ref.
	client := &MediaClient{
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		Locale:        "en",
		Headers:       http.Header{LocaleHeader: {"zh-CN"}},
		AllowHTTPTest: true,
	}
	if _, err := client.Query(context.Background(), "ref-1", "image"); err != nil {
		t.Fatalf("Query failed: %v", err)
	}
	if seenMethod != http.MethodGet || seenLocale != "en" {
		t.Fatalf("GET Query got method=%q locale=%q, want GET en", seenMethod, seenLocale)
	}

	// 2. Custom/BYOK MediaClient (Locale == "") must NEVER leak LocaleFromContext(ctx).
	customClient := &MediaClient{
		BaseURL:       srv.URL,
		APIKey:        "sk-byok",
		AllowHTTPTest: true,
	}
	if _, err := customClient.Query(WithLocaleContext(context.Background(), "en"), "ref-1", "image"); err != nil {
		t.Fatalf("Query custom client failed: %v", err)
	}
	if seenLocale != "" {
		t.Fatalf("custom/BYOK MediaClient leaked %s=%q from ctx", LocaleHeader, seenLocale)
	}

	// 3. Invalid client.Locale does not emit any header.
	clientInvalid := &MediaClient{
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		Locale:        "bogus",
		AllowHTTPTest: true,
	}
	if _, err := clientInvalid.Query(WithLocaleContext(context.Background(), "en"), "ref-1", "image"); err != nil {
		t.Fatalf("Query invalid locale failed: %v", err)
	}
	if seenLocale != "" {
		t.Fatalf("expected no locale header for invalid Locale, got %q", seenLocale)
	}
}
