package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
)

func TestValidateHostedCardCheckoutURL(t *testing.T) {
	okURLs := []string{
		"https://app.anyway.sh/pay/PL_TEST_123?reference_id=global_abc",
		"https://checkout.stripe.com/c/pay/cs_test_123",
	}
	for _, raw := range okURLs {
		if _, err := ValidateHostedCardCheckoutURL(raw); err != nil {
			t.Fatalf("expected %s to be allowed, got %v", raw, err)
		}
	}
	badURLs := []string{
		"http://app.anyway.sh/pay/PL_TEST",
		"https://evil.example.com/pay/PL_TEST",
		"https://user:pass@app.anyway.sh/pay/PL_TEST",
		"https://app.anyway.sh/pay/PL_TEST#frag",
	}
	for _, raw := range badURLs {
		if _, err := ValidateHostedCardCheckoutURL(raw); err == nil {
			t.Fatalf("expected %s to be rejected", raw)
		}
	}
}

func TestGlobalUSDTopUpAndMembershipCheckout(t *testing.T) {
	var seenMethod string
	svc := newConnectedTopUpTestServiceWithOpen(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/beeftv/topup/info":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"currency":            "USD",
					"enable_online_topup": false,
					"enable_card_topup":   true,
					"min_topup":           5,
					"max_topup":           10000,
					"amount_options":      []int{10, 29, 79, 249},
					"balance_usd":         "42.00",
					"card": map[string]any{
						"payment_currency": "USD",
						"credit_currency":  "USD",
						"min_amount":       5,
						"max_amount":       10000,
					},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/beeftv/topup/checkout":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"checkout_url":   "https://app.anyway.sh/pay/PL_GLOBAL?reference_id=global_1",
					"trade_no":       "global_1",
					"payment_method": "card",
					"amount":         map[string]any{"currency": "USD", "value": "29.00"},
					"credit":         map[string]any{"currency": "USD", "value": "29.00", "quota": 14500000},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/beeftv/membership/orders/checkout":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenMethod, _ = body["payment_method"].(string)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"trade_no":         "AWM_123",
					"payment_method":   "anyway_card",
					"currency":         "USD",
					"amount_usd_cents": 900,
					"amount_usd":       "9.00",
					"description":      "Pro Monthly",
					"checkout_url":     "https://checkout.stripe.com/c/pay/cs_test_mem",
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/beeftv/account/activity":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"tab":         "usage",
					"page":        1,
					"page_size":   20,
					"total":       0,
					"has_more":    false,
					"currency":    "USD",
					"balance_usd": "42.00",
					"items":       []any{},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}, func(string) error { return nil })

	info, err := svc.TopUpInfo(context.Background())
	if err != nil {
		t.Fatalf("TopUpInfo: %v", err)
	}
	if info.Currency != "USD" || info.BalanceUSD != "42.00" || len(info.AmountOptions) != 4 || info.AmountOptions[1] != 29 {
		t.Fatalf("unexpected global topup info: %+v", info)
	}

	checkout, err := svc.StartTopUpCheckout(context.Background(), TopUpCheckoutInput{
		PaymentMethod: "card",
		AmountUSD:     "29.00",
	})
	if err != nil {
		t.Fatalf("StartTopUpCheckout: %v", err)
	}
	if checkout.TradeNo != "global_1" || checkout.Amount.Currency != "USD" {
		t.Fatalf("unexpected card checkout: %+v", checkout)
	}

	mem, err := svc.StartMembershipCheckout(context.Background(), MembershipCheckoutInput{
		Action:        "subscribe",
		PlanCode:      "pro",
		BillingCycle:  "monthly",
		PaymentMethod: "anyway_card",
	})
	if err != nil {
		t.Fatalf("StartMembershipCheckout: %v", err)
	}
	if seenMethod != "anyway_card" || mem.CheckoutURL != "https://checkout.stripe.com/c/pay/cs_test_mem" || mem.AmountUSD != "9.00" {
		t.Fatalf("unexpected membership card checkout: seen=%q res=%+v", seenMethod, mem)
	}

	act, err := svc.AccountActivity(context.Background(), "usage", 1, 20)
	if err != nil {
		t.Fatalf("AccountActivity: %v", err)
	}
	if act.Currency != "USD" || act.BalanceUSD != "42.00" {
		t.Fatalf("unexpected global activity header: %+v", act)
	}
}
