package beeftv

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"infinite-canvas/backend/internal/workspace"
)

func TestSeedManagedCredentialEncryptedIdempotentAndRotates(t *testing.T) {
	dir := t.TempDir()
	const keyV1 = "sk-hosted-managed-v1-secret"
	const keyV2 = "sk-hosted-managed-v2-secret"

	if err := SeedManagedCredential(dir, "https://beeftv.app", keyV1); err != nil {
		t.Fatalf("SeedManagedCredential v1 failed: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, connectionStoreFile))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), keyV1) {
		t.Fatal("beeftv-connection.json must never store plaintext API key")
	}

	// Simulate existing catalog metadata (ETag / balance) on disk.
	state, err := loadState(dir)
	if err != nil {
		t.Fatal(err)
	}
	state.CatalogETag = "etag-preserved"
	state.Balance = BalanceAvailable
	if err := saveState(dir, state); err != nil {
		t.Fatal(err)
	}

	// Re-seeding the exact same origin + key must preserve metadata.
	if err := SeedManagedCredential(dir, "https://beeftv.app", keyV1); err != nil {
		t.Fatalf("idempotent SeedManagedCredential failed: %v", err)
	}
	after, err := loadState(dir)
	if err != nil {
		t.Fatal(err)
	}
	if after.CatalogETag != "etag-preserved" || after.Balance != BalanceAvailable {
		t.Fatalf("idempotent re-seed clobbered metadata: %+v", after)
	}

	// Rotating the key must overwrite with newly encrypted keyV2.
	if err := SeedManagedCredential(dir, "https://beeftv.app", keyV2); err != nil {
		t.Fatalf("SeedManagedCredential rotation failed: %v", err)
	}
	rotated, err := loadState(dir)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := decryptSecret(dir, rotated.EncryptedAPIKey)
	if err != nil || plain != keyV2 {
		t.Fatalf("rotated decrypted key = (%q, %v), want %q", plain, err, keyV2)
	}
}

func TestSetOnCatalogAppliedInvokedAfterCatalogUpdate(t *testing.T) {
	dir := t.TempDir()
	if err := SeedManagedCredential(dir, "https://beeftv.app", "sk-hosted-catalog-test"); err != nil {
		t.Fatal(err)
	}
	providerCfg, err := workspace.NewProviderConfig(dir)
	if err != nil {
		t.Fatal(err)
	}
	svc, err := New(Options{
		DataDir:  dir,
		Origin:   "https://beeftv.app",
		Provider: providerCfg,
		FetchCatalog: func(apiKey, baseURL string) ([]CatalogModel, error) {
			return []CatalogModel{
				{ID: "MiniMax-M3", DisplayName: "MiniMax M3", ModelType: "text", SupportedEndpointTypes: []string{"openai"}},
			}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	var called atomic.Int32
	svc.SetOnCatalogApplied(func() {
		// Verify callback runs without holding svc.mu (Status acquires svc.mu).
		_ = svc.Status()
		called.Add(1)
	})

	if _, err := svc.RefreshCatalog(context.Background()); err != nil {
		t.Fatalf("RefreshCatalog failed: %v", err)
	}
	if called.Load() != 1 {
		t.Fatalf("OnCatalogApplied count = %d, want 1", called.Load())
	}
}
