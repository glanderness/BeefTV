package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"infinite-canvas/backend/internal/beeftv"
)

func TestBizEditionBlocksCustomChannelsAndBYOKSmuggling(t *testing.T) {
	svc, _, _, _ := creationTestService(t)

	// Baseline standard desktop mode allows custom channels.
	if avail, err := svc.FeatureAvailability(); err != nil || !avail.CustomChannelsEnabled {
		t.Fatalf("baseline FeatureAvailability = (%+v, %v), want CustomChannelsEnabled=true", avail, err)
	}

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/beeftv/partner/exchange" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"api_key":               "sk-biz-live-key",
			"base_url":              srv.URL + "/v1",
			"market":                "enterprise",
			"group":                 "enterprise",
			"key_name":              "BeefTV-acme",
			"token_id":              88,
			"account":               map[string]any{"id": 501, "username": "p_acme_test"},
			"balance_cny":           "10.00",
			"quota":                 5000000,
			"quota_per_unit":        500000,
			"edition":               "biz",
			"billing_unit":          "credits",
			"credits_per_cny":       100,
			"credits_balance":       1000,
			"allow_custom_channels": false,
		})
	}))
	defer srv.Close()

	beef, err := beeftv.New(beeftv.Options{
		DataDir:    t.TempDir(),
		Origin:     srv.URL,
		HTTPClient: srv.Client(),
		FetchCatalog: func(apiKey, baseURL string) ([]beeftv.CatalogModel, error) {
			return []beeftv.CatalogModel{{ID: "seedream-5.0-pro"}}, nil
		},
	})
	if err != nil {
		t.Fatalf("beeftv.New: %v", err)
	}
	defer beef.Close()
	svc.SetBeefTV(beef)

	_, err = beef.PartnerLogin(context.Background(), beeftv.PartnerTicketInput{
		Partner:   "acme",
		UID:       "acme-100",
		Timestamp: time.Now().Unix(),
		Nonce:     "nonce_biz_test_0123456789",
		Signature: "deadbeefdeadbeefdeadbeefdeadbeef",
	})
	if err != nil {
		t.Fatalf("PartnerLogin: %v", err)
	}

	avail, err := svc.FeatureAvailability()
	if err != nil || avail.CustomChannelsEnabled {
		t.Fatalf("Biz FeatureAvailability = (%+v, %v), want CustomChannelsEnabled=false", avail, err)
	}
	if enabled, err := svc.FeatureEnabled(FeatureCustomChannels); err != nil || enabled {
		t.Fatalf("Biz FeatureEnabled(FeatureCustomChannels) = (%v, %v), want (false, nil)", enabled, err)
	}
	if err := svc.RequireFeature(FeatureCustomChannels); err == nil {
		t.Fatal("expected RequireFeature(FeatureCustomChannels) to fail in Biz mode")
	}

	// Custom channel task input must be rejected.
	customInput := map[string]any{
		"config": map[string]any{
			"baseUrl": "https://custom.example.com/v1",
			"apiKey":  "sk-byok",
		},
	}
	if err := svc.requireCustomChannelsForTaskInput(customInput); err == nil {
		t.Fatal("expected custom BYOK task input to be rejected in Biz mode")
	}

	// BYOK smuggling via credentialRef:"BEEFTV" + custom baseUrl/apiKey must ALSO be rejected.
	smuggledInput := map[string]any{
		"config": map[string]any{
			"credentialRef": "BEEFTV",
			"baseUrl":       "https://thirdparty.example/v1",
			"apiKey":        "sk-byok",
		},
	}
	if err := svc.requireCustomChannelsForTaskInput(smuggledInput); err == nil {
		t.Fatal("expected smuggled credentialRef=BEEFTV BYOK task input to be rejected in Biz mode")
	}
	if _, err := svc.resolveManagedBeefTVSecrets(smuggledInput); err == nil {
		t.Fatal("expected resolveManagedBeefTVSecrets to reject smuggled BYOK input in Biz mode")
	}

	// Clean managed BeefTV task input must resolve and pass admission in Biz mode.
	managedInput := map[string]any{
		"config": map[string]any{
			"credentialRef": beeftv.CredentialRef,
			"channelId":     beeftv.ChannelID,
		},
	}
	resolvedManaged, err := svc.resolveManagedBeefTVSecrets(managedInput)
	if err != nil {
		t.Fatalf("resolveManagedBeefTVSecrets(managedInput) = %v", err)
	}
	if err := svc.requireCustomChannelsForTaskInput(resolvedManaged); err != nil {
		t.Fatalf("resolved managed BeefTV task input must be allowed in Biz mode, got: %v", err)
	}
}
