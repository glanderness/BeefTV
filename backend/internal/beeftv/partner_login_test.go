package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPartnerLoginExchangesTicketPersistsBizCreditsAndBlocksBYOK(t *testing.T) {
	t.Setenv(EditionEnv, "")
	t.Setenv(TestOriginEnv, "")
	t.Setenv(OfficialOriginEnv, "")

	var gotBody map[string]any
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/beeftv/partner/exchange":
			if r.Method != http.MethodPost {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			_ = json.NewDecoder(r.Body).Decode(&gotBody)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"api_key":               "sk-biz-partner-test-key",
				"base_url":              srv.URL + "/v1",
				"market":                "enterprise",
				"group":                 "enterprise",
				"key_name":              "BeefTV-acme",
				"token_id":              77,
				"account":               map[string]any{"id": 901, "username": "p_abc12345", "display_name": "Acme User"},
				"balance_cny":           "15.50",
				"quota":                 7750000,
				"quota_per_unit":        500000,
				"edition":               "biz",
				"billing_unit":          "credits",
				"credits_per_cny":       100,
				"credits_balance":       1550,
				"next_expiring_credits": 1550,
				"next_expiring_at":      time.Now().Add(48 * time.Hour).Unix(),
				"expiring_soon":         true,
				"credits_expiry_policy": "next_month_end",
				"allow_custom_channels": false,
				"migrated_credits":      1550,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	svc, err := New(Options{
		DataDir:    t.TempDir(),
		Origin:     srv.URL,
		HTTPClient: srv.Client(),
		FetchCatalog: func(apiKey, baseURL string) ([]CatalogModel, error) {
			return []CatalogModel{{ID: "seedream-5.0-pro", DisplayName: "Seedream 5.0 Pro"}}, nil
		},
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer svc.Close()

	summary, err := svc.PartnerLogin(context.Background(), PartnerTicketInput{
		Partner:   "acme",
		UID:       "acme_u_888",
		Timestamp: time.Now().Unix(),
		Nonce:     "nonce_abcdef1234567890",
		Signature: "0123456789abcdef0123456789abcdef",
	})
	if err != nil {
		t.Fatalf("PartnerLogin: %v", err)
	}
	if summary.State != StateConnected || !summary.HasCredential {
		t.Fatalf("summary state = %q hasCredential=%v", summary.State, summary.HasCredential)
	}
	if summary.BillingUnit != "credits" || summary.CreditsPerCNY != 100 || summary.MigratedCredits != 1550 {
		t.Fatalf("unexpected billing fields: %+v", summary)
	}
	if summary.CreditsBalance == nil || *summary.CreditsBalance != 1550 {
		t.Fatalf("creditsBalance = %v, want 1550", summary.CreditsBalance)
	}
	if !summary.ExpiringSoon || summary.NextExpiringCredits == nil || *summary.NextExpiringCredits != 1550 {
		t.Fatalf("unexpected expiry fields: %+v", summary)
	}
	if summary.AllowCustomChannels == nil || *summary.AllowCustomChannels {
		t.Fatalf("expected allowCustomChannels=false, got %v", summary.AllowCustomChannels)
	}
	if svc.AllowCustomChannels() {
		t.Fatal("svc.AllowCustomChannels() = true, want false")
	}
	if gotBody["partner"] != "acme" || gotBody["uid"] != "acme_u_888" {
		t.Fatalf("unexpected exchange payload: %+v", gotBody)
	}
	cred, err := svc.Resolve()
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if cred.APIKey != "sk-biz-partner-test-key" || cred.BaseURL != srv.URL {
		t.Fatalf("unexpected resolved credential: %+v", cred)
	}

	// Reject control characters in ticket fields.
	if _, err := svc.PartnerLogin(context.Background(), PartnerTicketInput{
		Partner:   "acme",
		UID:       "bad\nuid",
		Timestamp: time.Now().Unix(),
		Nonce:     "nonce_abcdef1234567890",
		Signature: "0123456789abcdef0123456789abcdef",
	}); err == nil {
		t.Fatal("expected control-character UID to be rejected")
	}
}

func TestCanonicalOriginBizEditionAndBizHost(t *testing.T) {
	t.Setenv(TestOriginEnv, "")
	t.Setenv(OfficialOriginEnv, "")
	t.Setenv(EditionEnv, EditionBiz)

	origin, err := CanonicalOrigin("")
	if err != nil {
		t.Fatalf("CanonicalOrigin biz env: %v", err)
	}
	if origin != BizOrigin {
		t.Fatalf("origin = %q, want %q", origin, BizOrigin)
	}
	if WalletOrigin(BizOrigin) != BizOrigin {
		t.Fatalf("WalletOrigin(BizOrigin) = %q, want %q", WalletOrigin(BizOrigin), BizOrigin)
	}
	if !IsManagedBaseURL("https://biz.beeftv.cn/v1") {
		t.Fatal("biz.beeftv.cn must be recognized as managed base URL")
	}
}

func TestDisconnectedBizSummaryAndPartnerErrorCopy(t *testing.T) {
	t.Setenv(EditionEnv, EditionBiz)
	t.Setenv(PartnerNameEnv, "超频三 CPS")
	t.Setenv(TestOriginEnv, "")
	t.Setenv(OfficialOriginEnv, "")

	mode := "expired"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if mode == "ratelimit" {
			w.Header().Set("Retry-After", "45")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":"rate_limit_exceeded"}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"ticket_expired"}`))
	}))
	defer srv.Close()

	svc, err := New(Options{
		DataDir:    t.TempDir(),
		Origin:     srv.URL,
		HTTPClient: srv.Client(),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer svc.Close()

	status := svc.Status()
	if status.State != StateDisconnected || status.HasCredential {
		t.Fatalf("expected disconnected without credential, got %+v", status)
	}
	if status.Edition != EditionBiz || status.BillingUnit != "credits" || status.CreditsPerCNY != 100 || status.CreditsExpiryPolicy != "next_month_end" {
		t.Fatalf("disconnected biz metadata missing: %+v", status)
	}
	if status.AllowCustomChannels == nil || *status.AllowCustomChannels {
		t.Fatalf("expected allowCustomChannels=false when disconnected in biz mode: %+v", status)
	}
	if status.PartnerName != "超频三 CPS" {
		t.Fatalf("partnerName = %q, want 超频三 CPS", status.PartnerName)
	}
	if status.CreditsBalance != nil {
		t.Fatalf("disconnected biz summary must not invent creditsBalance: %+v", status.CreditsBalance)
	}

	_, err = svc.PartnerLogin(context.Background(), PartnerTicketInput{
		Partner:   "pccooler",
		UID:       "u1",
		Timestamp: time.Now().Unix(),
		Nonce:     "nonce_abcdef1234567890",
		Signature: "0123456789abcdef0123456789abcdef",
	})
	if err == nil || err.Error() != "登录状态已过期，请回到超频三 CPS 重新打开 BeefTV" {
		t.Fatalf("unexpected expired ticket error: %v", err)
	}

	mode = "ratelimit"
	_, err = svc.PartnerLogin(context.Background(), PartnerTicketInput{
		Partner:   "pccooler",
		UID:       "u1",
		Timestamp: time.Now().Unix(),
		Nonce:     "nonce_abcdef1234567890",
		Signature: "0123456789abcdef0123456789abcdef",
	})
	if err == nil || err.Error() != "登录请求过于频繁，请等待 45 秒后重试" {
		t.Fatalf("unexpected 429 error: %v", err)
	}
}
