package beeftv

import (
	"testing"
)

func TestCanonicalOriginDefaultsToProduction(t *testing.T) {
	t.Setenv(TestOriginEnv, "")
	origin, err := CanonicalOrigin("")
	if err != nil {
		t.Fatal(err)
	}
	if origin != ProductionOrigin {
		t.Fatalf("origin = %q", origin)
	}
}

func TestCanonicalOriginRejectsPublicTestOverride(t *testing.T) {
	t.Setenv(TestOriginEnv, "https://evil.example")
	if _, err := CanonicalOrigin(""); err == nil {
		t.Fatal("public override must be rejected")
	}
}

func TestCanonicalOriginAllowsLoopback(t *testing.T) {
	origin, err := CanonicalOrigin("http://127.0.0.1:8765")
	if err != nil {
		t.Fatal(err)
	}
	if origin != "http://127.0.0.1:8765" {
		t.Fatalf("origin = %q", origin)
	}
}

func TestCanonicalOriginAllowsEnterpriseLocalhostPreview(t *testing.T) {
	origin, err := CanonicalOrigin("http://enterprise.localhost:35184")
	if err != nil {
		t.Fatal(err)
	}
	if origin != "http://enterprise.localhost:35184" {
		t.Fatalf("origin = %q", origin)
	}
	t.Setenv(TestOriginEnv, "http://enterprise.localhost:35184")
	fromEnv, err := CanonicalOrigin("")
	if err != nil || fromEnv != "http://enterprise.localhost:35184" {
		t.Fatalf("env origin = %q err=%v", fromEnv, err)
	}
}

func TestCanonicalOriginAllowsGlobalAPIAndMapsWalletOrigin(t *testing.T) {
	origin, err := CanonicalOrigin("https://api.beeftv.ai")
	if err != nil {
		t.Fatalf("CanonicalOrigin(https://api.beeftv.ai): %v", err)
	}
	if origin != "https://api.beeftv.ai" {
		t.Fatalf("origin = %q, want https://api.beeftv.ai", origin)
	}
	if got := WalletOrigin("https://api.beeftv.ai"); got != "https://beeftv.ai" {
		t.Fatalf("WalletOrigin(https://api.beeftv.ai) = %q, want https://beeftv.ai", got)
	}
	if got := WalletOrigin("https://api.beeftv.ai:443"); got != "https://beeftv.ai" {
		t.Fatalf("WalletOrigin(https://api.beeftv.ai:443) = %q, want https://beeftv.ai", got)
	}
	if _, err := ValidateVerificationURL("https://api.beeftv.ai", "https://beeftv.ai/desktop-auth?user_code=ABCD"); err != nil {
		t.Fatalf("ValidateVerificationURL(global api -> beeftv.ai): %v", err)
	}
	if _, err := ValidateVerificationURL("https://api.beeftv.ai", "https://api.beeftv.ai/desktop-auth?user_code=ABCD"); err == nil {
		t.Fatal("expected api.beeftv.ai verification URL to be rejected when WalletOrigin maps to beeftv.ai")
	}
	if got := WalletURL("https://api.beeftv.ai"); got != "https://beeftv.ai/console/topup" {
		t.Fatalf("WalletURL(https://api.beeftv.ai) = %q, want https://beeftv.ai/console/topup", got)
	}
	if _, err := ValidateWalletURL("https://api.beeftv.ai", "https://beeftv.ai/console/topup"); err != nil {
		t.Fatalf("ValidateWalletURL(global api -> beeftv.ai): %v", err)
	}
	if _, err := ValidateWalletURL("https://api.beeftv.ai", "https://api.beeftv.ai/console/topup"); err == nil {
		t.Fatal("expected api.beeftv.ai console URL to be rejected when WalletOrigin maps to beeftv.ai")
	}
	for _, invalid := range []string{"http://api.beeftv.ai", "https://evil.beeftv.ai"} {
		if _, err := CanonicalOrigin(invalid); err == nil {
			t.Fatalf("CanonicalOrigin(%q) unexpectedly accepted", invalid)
		}
	}

	// Fallback to BEEFTV_ORIGIN when BEEFTV_OFFICIAL_ORIGIN is unset.
	t.Setenv(TestOriginEnv, "")
	t.Setenv(OfficialOriginEnv, "")
	t.Setenv("BEEFTV_ORIGIN", "https://api.beeftv.ai")
	gotEnv, err := CanonicalOrigin("")
	if err != nil || gotEnv != "https://api.beeftv.ai" {
		t.Fatalf("CanonicalOrigin('') with BEEFTV_ORIGIN = (%q, %v), want (https://api.beeftv.ai, nil)", gotEnv, err)
	}
}

func TestCanonicalOriginRejectsLookalikePreviewHosts(t *testing.T) {
	for _, raw := range []string{
		"http://enterprise.localhost.evil.com",
		"http://evil.enterprise.localhost",
		"https://legacy-enterprise.example.com",
		"https://legacy.example.com",
		"https://example.com",
		"http://10.0.0.8:35184",
	} {
		if _, err := CanonicalOrigin(raw); err == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
}

func TestWalletURLIsConsoleTopup(t *testing.T) {
	origin := "http://enterprise.localhost:35184"
	if WalletURL(origin) != origin+"/console/topup" {
		t.Fatalf("wallet = %q", WalletURL(origin))
	}
	if _, err := ValidateWalletURL(origin, origin+"/console/topup"); err != nil {
		t.Fatal(err)
	}
	if _, err := ValidateWalletURL(origin, origin+"/"); err == nil {
		t.Fatal("home page must not be a wallet URL")
	}
	if _, err := ValidateWalletURL(origin, origin+"/wallet"); err == nil {
		t.Fatal("speculative /wallet must be rejected")
	}
}

func TestValidateVerificationURLRejectsOtherHosts(t *testing.T) {
	if _, err := ValidateVerificationURL(ProductionOrigin, "https://example.com/desktop-auth"); err == nil {
		t.Fatal("expected host mismatch")
	}
	if _, err := ValidateVerificationURL(ProductionOrigin, ProductionOrigin+"/login"); err == nil {
		t.Fatal("expected path mismatch")
	}
	if _, err := ValidateVerificationURL(ProductionOrigin, ProductionOrigin+"/desktop-auth?user_code=ABCD"); err != nil {
		t.Fatal(err)
	}
}

func TestValidateReturnedBaseURLRequiresCanonicalV1(t *testing.T) {
	if err := ValidateReturnedBaseURL(ProductionOrigin, ProductionOrigin+"/v1"); err != nil {
		t.Fatal(err)
	}
	if err := ValidateReturnedBaseURL(ProductionOrigin, ProductionOrigin+"/v1/"); err != nil {
		t.Fatal(err)
	}
	if err := ValidateReturnedBaseURL(ProductionOrigin, ProductionOrigin+"/v1/v1"); err == nil {
		t.Fatal("double /v1 must be rejected")
	}
}

func TestIsManagedBaseURL(t *testing.T) {
	t.Setenv(TestOriginEnv, "")
	for _, managed := range []string{
		"https://beeftv.cn/v1",
		"https://BEEFTV.CN:443/v1",
		"https://api.beeftv.cn/v1",
		"https://beeftv.app/v1",
		"https://BEEFTV.APP:443/v1",
		"https://api.beeftv.app/v1",
		"http://enterprise.localhost:35184/v1",
	} {
		if !IsManagedBaseURL(managed) {
			t.Fatalf("IsManagedBaseURL(%q) = false, want true", managed)
		}
	}
	for _, unmanaged := range []string{
		"",
		"not-a-url",
		"https://relay.thirdparty.example/v1",
		"https://evil-beeftv.app/v1",
		"https://beeftv.app.evil.com/v1",
	} {
		if IsManagedBaseURL(unmanaged) {
			t.Fatalf("IsManagedBaseURL(%q) = true, want false", unmanaged)
		}
	}
	t.Setenv(TestOriginEnv, "http://127.0.0.1:18765")
	if !IsManagedBaseURL("http://127.0.0.1:18765/v1") {
		t.Fatal("expected configured test origin base URL to be treated as managed")
	}
	if IsManagedBaseURL("http://127.0.0.1:19999/v1") {
		t.Fatal("unexpected managed match for different loopback port")
	}
}

func TestIsGlobalOriginAndWebSummary(t *testing.T) {
	for _, global := range []string{"https://api.beeftv.ai", "https://api.beeftv.ai:443/", "https://beeftv.ai"} {
		if !IsGlobalOrigin(global) {
			t.Fatalf("expected %q to be global", global)
		}
	}
	for _, nonGlobal := range []string{"https://beeftv.cn", "http://api.beeftv.ai", "https://evil.beeftv.ai", "https://api.beeftv.ai.evil.com"} {
		if IsGlobalOrigin(nonGlobal) {
			t.Fatalf("expected %q not to be global", nonGlobal)
		}
	}

	globalSvc := &Service{origin: "https://api.beeftv.ai"}
	gs := globalSvc.WebSummary(6922, "u", "User", "u@example.com", "", nil)
	if gs.Market != "global" || gs.Currency != "USD" {
		t.Fatalf("global WebSummary = market=%q currency=%q, want global/USD", gs.Market, gs.Currency)
	}
	if gs.AllowCustomChannels != nil {
		t.Fatalf("global WebSummary must not set AllowCustomChannels (isBizEdition guard), got %v", *gs.AllowCustomChannels)
	}

	domesticSvc := &Service{origin: "https://beeftv.cn"}
	ds := domesticSvc.WebSummary(1, "d", "Dom", "d@example.com", "", nil)
	if ds.Market != "" || ds.Currency != "" {
		t.Fatalf("domestic WebSummary = market=%q currency=%q, want empty", ds.Market, ds.Currency)
	}
	if ds.AllowCustomChannels != nil {
		t.Fatalf("domestic WebSummary must not set AllowCustomChannels (isBizEdition guard), got %v", *ds.AllowCustomChannels)
	}
}
