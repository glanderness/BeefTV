package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestScheduleBalanceRefreshCoalescesAndNotifiesOnChange(t *testing.T) {
	t.Setenv(EditionEnv, "")
	t.Setenv(TestOriginEnv, "")
	t.Setenv(OfficialOriginEnv, "")

	var balanceCalls atomic.Int32
	var notifyCalls atomic.Int32
	var currentCredits atomic.Int64
	currentCredits.Store(500)

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/beeftv/partner/exchange":
			credits := currentCredits.Load()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"api_key":               "sk-biz-refresh-test-key",
				"base_url":              srv.URL + "/v1",
				"market":                "enterprise",
				"group":                 "enterprise",
				"key_name":              "BeefTV-pccooler",
				"token_id":              1,
				"account":               map[string]any{"id": 10, "username": "p_test", "display_name": "pccooler:cps_demo_video_01"},
				"balance_cny":           "5.00",
				"quota":                 credits * 5000,
				"quota_per_unit":        500000,
				"edition":               "biz",
				"billing_unit":          "credits",
				"credits_per_cny":       100,
				"credits_balance":       credits,
				"next_expiring_credits": credits,
				"next_expiring_at":      time.Now().Add(720 * time.Hour).Unix(),
				"allow_custom_channels": false,
			})
		case "/v1/beeftv/connection":
			balanceCalls.Add(1)
			credits := currentCredits.Load()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"account":               map[string]any{"id": 10, "username": "p_test", "display_name": "pccooler:cps_demo_video_01"},
				"key_name":              "BeefTV-pccooler",
				"market":                "enterprise",
				"balance_cny":           "4.74",
				"quota":                 credits * 5000,
				"quota_per_unit":        500000,
				"edition":               "biz",
				"billing_unit":          "credits",
				"credits_per_cny":       100,
				"credits_balance":       credits,
				"next_expiring_credits": credits,
				"next_expiring_at":      time.Now().Add(720 * time.Hour).Unix(),
				"allow_custom_channels": false,
			})
		case "/v1/beeftv/connection/delete":
			w.WriteHeader(http.StatusOK)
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
			return []CatalogModel{{ID: "minimax-h3-beeftv", DisplayName: "MiniMax H3"}}, nil
		},
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer svc.Close()
	svc.balanceRefreshDelay = 25 * time.Millisecond
	svc.SetOnSpaceChanged(func() {
		notifyCalls.Add(1)
	})

	// Disconnected service must ignore scheduled refreshes.
	svc.ScheduleBalanceRefresh()
	time.Sleep(60 * time.Millisecond)
	if balanceCalls.Load() != 0 {
		t.Fatalf("expected 0 balance calls while disconnected, got %d", balanceCalls.Load())
	}

	_, err = svc.PartnerLogin(context.Background(), PartnerTicketInput{
		Partner:   "pccooler",
		UID:       "cps_demo_video_01",
		Timestamp: time.Now().Unix(),
		Nonce:     "nonce_refresh_test_123456",
		Signature: "0123456789abcdef0123456789abcdef",
	})
	if err != nil {
		t.Fatalf("PartnerLogin: %v", err)
	}
	if notifyCalls.Load() != 1 {
		t.Fatalf("expected 1 notify on PartnerLogin, got %d", notifyCalls.Load())
	}

	// Simulate consumption and burst 5 rapid completions: should coalesce into 1 HTTP refresh.
	currentCredits.Store(474)
	for i := 0; i < 5; i++ {
		svc.ScheduleBalanceRefresh()
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if balanceCalls.Load() >= 1 && notifyCalls.Load() >= 2 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if balanceCalls.Load() != 1 {
		t.Fatalf("expected coalesced 1 balance call, got %d", balanceCalls.Load())
	}
	if notifyCalls.Load() != 2 {
		t.Fatalf("expected 2 notify calls (login + balance change), got %d", notifyCalls.Load())
	}
	status := svc.Status()
	if status.CreditsBalance == nil || *status.CreditsBalance != 474 {
		t.Fatalf("expected updated creditsBalance=474, got %+v", status.CreditsBalance)
	}

	// Disconnect must notify connected UIs.
	if _, err := svc.Disconnect(context.Background()); err != nil {
		t.Fatalf("Disconnect: %v", err)
	}
	if notifyCalls.Load() != 3 {
		t.Fatalf("expected 3 notify calls after Disconnect, got %d", notifyCalls.Load())
	}
}
