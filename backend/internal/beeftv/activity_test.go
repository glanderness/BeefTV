package beeftv

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestAccountActivityForwardsQueryAndMapsPayload(t *testing.T) {
	var seenPath string
	var seenAuth string
	svc := newConnectedTopUpTestService(t, func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.RequestURI()
		seenAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"success": true,
			"data": {
				"tab": "usage",
				"page": 2,
				"page_size": 20,
				"total": 21,
				"has_more": false,
				"billing_unit": "credits",
				"credits_per_cny": 100,
				"credits_balance": 472,
				"balance_cny": "4.72",
				"items": [{"id":1,"created_at":1735300000,"kind":"consume","model_name":"minimax-h3-beeftv","summary":"模型调用","quota":125000,"amount_cny":"0.25","credits":25}]
			}
		}`))
	}, nil)

	view, err := svc.AccountActivity(context.Background(), "usage", 2, 20)
	if err != nil {
		t.Fatalf("AccountActivity failed: %v", err)
	}
	if !strings.Contains(seenPath, "/v1/beeftv/account/activity?page=2&page_size=20&tab=usage") {
		t.Fatalf("unexpected upstream path: %s", seenPath)
	}
	if seenAuth != "Bearer sk-test-desktop-token" {
		t.Fatalf("unexpected auth header: %s", seenAuth)
	}
	if view.Tab != "usage" || view.Total != 21 || view.CreditsPerCNY != 100 || view.BalanceCNY != "4.72" {
		t.Fatalf("unexpected view: %+v", view)
	}
	if _, err := svc.AccountActivity(context.Background(), "invalid", 1, 20); err == nil {
		t.Fatalf("expected invalid tab error")
	}
}
