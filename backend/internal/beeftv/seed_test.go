package beeftv

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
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
