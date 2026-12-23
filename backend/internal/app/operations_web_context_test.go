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

func TestWebModeOperationSessionUsesRequestContextForCatalogAndPricing(t *testing.T) {
	var seenPricingAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/models":
			if r.Header.Get("Authorization") != "Bearer web-test-key" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []any{
					map[string]any{
						"id":                         "web-image-model",
						"owned_by":                   "beeftv",
						"model_type":                 "image",
						"supported_endpoint_types":   []string{"image-generation"},
						"image_capabilities_version": "v1",
						"image_capabilities":         map[string]any{"size": map[string]any{"parameter": "size", "values": []string{"1K"}, "default": "1K", "allowCustom": false}},
					},
				},
			})
		case "/v1/pricing/estimate":
			seenPricingAuth = r.Header.Get("Authorization")
			amount := 0.12
			_ = json.NewEncoder(w).Encode(map[string]any{
				"items":   []any{map[string]any{"amount": amount, "text": "约 ¥0.12"}},
				"summary": map[string]any{"priced": 1, "text": "共 ¥0.12"},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	svc, db := newModelCatalogTestService(t)
	webBeef, err := beeftv.NewWebService(beeftv.WebOptions{Origin: srv.URL, HTTPClient: srv.Client()})
	if err != nil {
		t.Fatalf("NewWebService: %v", err)
	}
	t.Cleanup(webBeef.Close)
	svc.SetBeefTV(webBeef)

	reqCtx := beeftv.WithRequestCredential(context.Background(), beeftv.Credential{
		APIKey:    "web-test-key",
		BaseURL:   srv.URL,
		AccountID: "acct-web-1",
	})
	session := svc.BindDomain(db.WithContext(reqCtx)).(*operationSession)

	catalog, err := session.AgentModelCatalog()
	if err != nil {
		t.Fatalf("AgentModelCatalog in web mode: %v", err)
	}
	if len(catalog.Channels) != 1 || len(catalog.Channels[0].Models) == 0 {
		t.Fatalf("expected web catalog model, got %+v", catalog)
	}

	// Simulate operations/generation_estimate.go passing a fresh timeout context
	// without request credentials attached.
	freshCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	resp, err := session.EstimateServerPricing(freshCtx, beeftv.PricingEstimateRequest{
		Targets: []beeftv.PricingEstimateTarget{{Model: "web-image-model", Kind: "image", Count: 1}},
	})
	if err != nil {
		t.Fatalf("EstimateServerPricing in web mode: %v", err)
	}
	if seenPricingAuth != "Bearer web-test-key" {
		t.Fatalf("expected web auth header on pricing estimate, got %q", seenPricingAuth)
	}
	if len(resp.Items) != 1 || resp.Items[0].Amount == nil || *resp.Items[0].Amount != 0.12 {
		t.Fatalf("unexpected pricing estimate response: %+v", resp)
	}
}
