package modelcatalog

import (
	"encoding/json"
	"testing"
)

func TestNormalizeCatalogVideoPricingCombinedSeconds(t *testing.T) {
	raw := json.RawMessage(`{"currency":"CNY","mode":"combined_seconds","min_reference_seconds":4,"rates":{"720p":{"output":0.48,"reference_video":0.48},"1080p":{"output":0.96,"reference_video":0.96}}}`)
	got, ok := NormalizeCatalogVideoPricing(raw)
	if !ok {
		t.Fatal("combined_seconds pricing was rejected")
	}
	if got["mode"] != "combined_seconds" || got["min_reference_seconds"] != 4 {
		t.Fatalf("normalized combined_seconds = %#v", got)
	}
	if _, ok := got["rates"].(map[string]any)["720p"]; !ok {
		t.Fatalf("normalized rates missing 720p: %#v", got["rates"])
	}
	for _, invalid := range []string{
		`{"currency":"CNY","mode":"combined_seconds","rates":{"720p":{"output":0.48,"reference_video":0.48,"hdr":0.1}}}`,
		`{"currency":"CNY","mode":"combined_seconds","min_reference_seconds":-1,"rates":{"720p":{"output":0.48,"reference_video":0.48}}}`,
	} {
		if _, ok := NormalizeCatalogVideoPricing(json.RawMessage(invalid)); ok {
			t.Fatalf("accepted invalid combined_seconds pricing: %s", invalid)
		}
	}
}
