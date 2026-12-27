package beeftv

import (
	"context"
	"encoding/json"
	"fmt"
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
	var teamBalance atomic.Int64
	var blockFirstRefresh atomic.Bool
	firstEntered := make(chan struct{}, 1)
	releaseFirst := make(chan struct{})
	currentCredits.Store(500)
	teamBalance.Store(1000)
	expAt := time.Now().Add(720 * time.Hour).Unix()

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
				"next_expiring_at":      expAt,
				"allow_custom_channels": false,
				"teams": []map[string]any{
					{
						"team": map[string]any{
							"id":               "tm_1",
							"name":             "Demo Team",
							"status":           "active",
							"pool_has_balance": true,
							"quota":            teamBalance.Load() * 5000,
							"balance_cny":      fmt.Sprintf("%.2f", float64(teamBalance.Load())/100),
						},
						"my_member": map[string]any{
							"role":   "owner",
							"status": "active",
						},
					},
				},
			})
		case "/v1/beeftv/connection":
			n := balanceCalls.Add(1)
			credits := currentCredits.Load()
			if n == 2 && blockFirstRefresh.CompareAndSwap(true, false) {
				select {
				case firstEntered <- struct{}{}:
				default:
				}
				<-releaseFirst
			}
			balCNY := "4.74"
			if credits == 450 {
				balCNY = "4.50"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"account":               map[string]any{"id": 10, "username": "p_test", "display_name": "pccooler:cps_demo_video_01"},
				"key_name":              "BeefTV-pccooler",
				"market":                "enterprise",
				"balance_cny":           balCNY,
				"quota":                 credits * 5000,
				"quota_per_unit":        500000,
				"edition":               "biz",
				"billing_unit":          "credits",
				"credits_per_cny":       100,
				"credits_balance":       credits,
				"next_expiring_credits": credits,
				"next_expiring_at":      expAt,
				"allow_custom_channels": false,
				"teams": []map[string]any{
					{
						"team": map[string]any{
							"id":               "tm_1",
							"name":             "Demo Team",
							"status":           "active",
							"pool_has_balance": true,
							"quota":            teamBalance.Load() * 5000,
							"balance_cny":      fmt.Sprintf("%.2f", float64(teamBalance.Load())/100),
						},
						"my_member": map[string]any{
							"role":   "owner",
							"status": "active",
						},
					},
				},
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
	svc.balanceRefreshDelay = 20 * time.Millisecond
	svc.SetOnSpaceChanged(func() {
		notifyCalls.Add(1)
	})

	// 1. Disconnected service must ignore scheduled refreshes.
	svc.ScheduleBalanceRefresh()
	time.Sleep(50 * time.Millisecond)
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

	// 2. Burst 5 completions -> coalesced into 1 HTTP refresh, notifies on change.
	currentCredits.Store(474)
	for i := 0; i < 5; i++ {
		svc.ScheduleBalanceRefresh()
	}
	waitFor(t, func() bool { return balanceCalls.Load() == 1 && notifyCalls.Load() == 2 }, "first refresh")
	if status := svc.Status(); status.CreditsBalance == nil || *status.CreditsBalance != 474 {
		t.Fatalf("expected creditsBalance=474, got %+v", status.CreditsBalance)
	}

	// 3. In-flight arrival sets dirty flag and executes trailing refresh strictly after.
	blockFirstRefresh.Store(true)
	svc.ScheduleBalanceRefresh() // call #2 (blocks in handler)
	select {
	case <-firstEntered:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for in-flight refresh")
	}
	// Update balance and schedule while call #2 is still in flight.
	currentCredits.Store(450)
	svc.ScheduleBalanceRefresh()
	close(releaseFirst)
	waitFor(t, func() bool { return balanceCalls.Load() == 3 && notifyCalls.Load() == 3 }, "trailing refresh")
	if status := svc.Status(); status.CreditsBalance == nil || *status.CreditsBalance != 450 {
		t.Fatalf("expected trailing creditsBalance=450, got %+v", status.CreditsBalance)
	}

	// 4. Unchanged balance emits 0 extra notifies.
	svc.ScheduleBalanceRefresh()
	waitFor(t, func() bool { return balanceCalls.Load() == 4 }, "unchanged refresh")
	time.Sleep(40 * time.Millisecond)
	if notifyCalls.Load() != 3 {
		t.Fatalf("expected unchanged refresh not to notify, got %d", notifyCalls.Load())
	}

	// 5. Team Space balance change alone triggers notify via summary DeepEqual.
	teamBalance.Store(800)
	svc.ScheduleBalanceRefresh()
	waitFor(t, func() bool { return balanceCalls.Load() == 5 && notifyCalls.Load() == 4 }, "team balance change notify")

	// 6. Disconnect notifies connected UIs.
	if _, err := svc.Disconnect(context.Background()); err != nil {
		t.Fatalf("Disconnect: %v", err)
	}
	if notifyCalls.Load() != 5 {
		t.Fatalf("expected 5 notify calls after Disconnect, got %d", notifyCalls.Load())
	}
}

func TestScheduleBalanceRefreshCloseCancelsPendingTimer(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	svc, err := New(Options{DataDir: t.TempDir(), Origin: srv.URL, HTTPClient: srv.Client()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	svc.balanceRefreshDelay = 10 * time.Second
	svc.mu.Lock()
	svc.state.Status = StateConnected
	svc.state.Acked = true
	svc.state.EncryptedAPIKey = "dummy"
	svc.mu.Unlock()

	svc.ScheduleBalanceRefresh()
	start := time.Now()
	svc.Close()
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("Close blocked for %v instead of canceling pending refresh timer", elapsed)
	}
	if calls.Load() != 0 {
		t.Fatalf("expected 0 HTTP calls after canceled close, got %d", calls.Load())
	}
}

func waitFor(t *testing.T, cond func() bool, label string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", label)
}
