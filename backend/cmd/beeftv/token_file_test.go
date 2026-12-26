package main

import (
	"os"
	"path/filepath"
	"testing"

	"infinite-canvas/backend/internal/desktopstorage"
)

func TestResolveClientTokenPrefersFileAndDoesNotFallBack(t *testing.T) {
	dir := t.TempDir()
	tokenFile := filepath.Join(dir, "claude.token")
	if err := os.WriteFile(tokenFile, []byte("  file-token \n"), 0o600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("BEEFTV_CLIENT_TOKEN", "env-token")
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", tokenFile)
	if got := resolveClientToken(); got != "file-token" {
		t.Fatalf("file token should win, got %q", got)
	}

	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", filepath.Join(dir, "missing.token"))
	if got := resolveClientToken(); got != "" {
		t.Fatalf("missing token file must not fall back to the env token, got %q", got)
	}

	emptyFile := filepath.Join(dir, "empty.token")
	if err := os.WriteFile(emptyFile, []byte(" \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", emptyFile)
	if got := resolveClientToken(); got != "" {
		t.Fatalf("empty token file must be unauthenticated, got %q", got)
	}

	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", "")
	if got := resolveClientToken(); got != "env-token" {
		t.Fatalf("manual env token should still work, got %q", got)
	}
}

func TestResolveClientTokenFollowsMigratedWorkspaceOnly(t *testing.T) {
	configHome := t.TempDir()
	t.Setenv("HOME", configHome)
	t.Setenv("USERPROFILE", configHome)
	t.Setenv("XDG_CONFIG_HOME", configHome)
	t.Setenv("APPDATA", configHome)

	root, err := desktopstorage.DefaultRoot()
	if err != nil {
		t.Fatal(err)
	}
	migrated := filepath.Join(t.TempDir(), "migrated-beeftv")
	tokenRel := filepath.Join("agent-clients", "codex.token")
	if err := os.MkdirAll(filepath.Join(migrated, "agent-clients"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(migrated, tokenRel), []byte("migrated-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := desktopstorage.Save(root, migrated, root); err != nil {
		t.Fatal(err)
	}

	// Token path strictly inside the migrated-from root follows to the new dir.
	t.Setenv("BEEFTV_DATA_DIR", root)
	t.Setenv("BEEFTV_CLIENT_TOKEN", "env-token-must-not-be-used")
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", filepath.Join(root, tokenRel))
	if got := resolveClientToken(); got != "migrated-token" {
		t.Fatalf("expected migrated token, got %q", got)
	}

	// Even when a stale old token file still exists, the migrated file must win.
	if err := os.MkdirAll(filepath.Join(root, "agent-clients"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, tokenRel), []byte("stale-revoked-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := resolveClientToken(); got != "migrated-token" {
		t.Fatalf("migrated token must win over stale old file, got %q", got)
	}

	// A path escaping BEEFTV_DATA_DIR must never redirect to the migrated dir.
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", filepath.Join(filepath.Dir(root), "outside.token"))
	if got := resolveClientToken(); got != "" {
		t.Fatalf("outside token path must not redirect or fall back, got %q", got)
	}

	// An unrelated custom workspace must never redirect to the migrated dir.
	unrelated := t.TempDir()
	t.Setenv("BEEFTV_DATA_DIR", unrelated)
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", filepath.Join(unrelated, tokenRel))
	if got := resolveClientToken(); got != "" {
		t.Fatalf("unrelated workspace must not read migrated token, got %q", got)
	}
}
