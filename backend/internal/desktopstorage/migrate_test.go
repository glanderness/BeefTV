package desktopstorage

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestMigrationCopiesAndVerifiesCompleteWorkspaceAndKeepsSource(t *testing.T) {
	source := filepath.Join(t.TempDir(), "old")
	target := filepath.Join(t.TempDir(), "new")
	for name, value := range map[string]string{"open_ai_canvas.db": "sqlite-fixture", "open_ai_canvas.db-wal": "latest-write", "resources/video.mp4": "media", "local-model-config.json": "encrypted-config", ".settings-key": "test-key", "local-model-config.json.bak": "backup"} {
		path := filepath.Join(source, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := CopyClosedWorkspace(context.Background(), source, target); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"open_ai_canvas.db", "open_ai_canvas.db-wal", "resources/video.mp4", "local-model-config.json", ".settings-key", "local-model-config.json.bak"} {
		before, err := os.ReadFile(filepath.Join(source, name))
		if err != nil {
			t.Fatal(err)
		}
		after, err := os.ReadFile(filepath.Join(target, name))
		if err != nil || string(before) != string(after) {
			t.Fatalf("did not preserve %s", name)
		}
	}
	root := t.TempDir()
	if err := Save(root, target, source); err != nil {
		t.Fatal(err)
	}
	if got, err := Resolve(root); err != nil || got != target {
		t.Fatalf("restart selected %q: %v", got, err)
	}
	if err := os.Rename(target, target+"-disconnected"); err != nil {
		t.Fatal(err)
	}
	if _, err := Resolve(root); err == nil {
		t.Fatal("missing selected volume silently became a fresh workspace")
	}
}

func TestMigrationRejectsOverlapExistingDataAndCancellation(t *testing.T) {
	source := t.TempDir()
	if err := os.WriteFile(filepath.Join(source, "config"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{source, filepath.Join(source, "child"), filepath.Dir(source)} {
		if _, err := Validate(source, target); err == nil {
			t.Fatalf("accepted overlap %s", target)
		}
	}
	target := t.TempDir()
	if err := os.WriteFile(filepath.Join(target, "foreign"), []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := CopyClosedWorkspace(context.Background(), source, target); err == nil {
		t.Fatal("overwrote occupied target")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	emptyTarget := filepath.Join(t.TempDir(), "cancelled")
	if err := CopyClosedWorkspace(ctx, source, emptyTarget); err == nil {
		t.Fatal("ignored cancellation")
	}
	body, err := os.ReadFile(filepath.Join(source, "config"))
	if err != nil || string(body) != "keep" {
		t.Fatal("source modified on failure")
	}
}

func TestSaveMigrationReplacesReadOnlyLocationAndVerifiesReadback(t *testing.T) {
	root := filepath.Join(t.TempDir(), "profile")
	first := filepath.Join(t.TempDir(), "first")
	second := filepath.Join(t.TempDir(), "second")
	for _, dir := range []string{first, second} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := SaveMigration(root+string(filepath.Separator), first+string(filepath.Separator), root, map[string]string{"db": "abc"}); err != nil {
		t.Fatalf("first SaveMigration: %v", err)
	}
	if err := os.Chmod(filepath.Join(root, locationFile), 0400); err != nil {
		t.Fatalf("chmod read-only: %v", err)
	}
	if err := SaveMigration(root, second, first, map[string]string{"db": "def"}); err != nil {
		t.Fatalf("second SaveMigration over read-only pointer: %v", err)
	}
	got, err := Resolve(root + string(filepath.Separator))
	if err != nil || got != second {
		t.Fatalf("Resolve(root) = %q, err=%v; want %q", got, err, second)
	}
	// UTF-8 BOM and whitespace in storage-location.json must still resolve cleanly.
	bomBody := append([]byte("\xef\xbb\xbf"), []byte(`{"dataDir":"  `+filepath.ToSlash(second)+`  "}`)...)
	if err := os.Chmod(filepath.Join(root, locationFile), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, locationFile), bomBody, 0600); err != nil {
		t.Fatal(err)
	}
	got, err = Resolve(root)
	if err != nil || !SameLocation(got, second) {
		t.Fatalf("Resolve with BOM = %q, err=%v; want %q", got, err, second)
	}
	// Saving a non-existent DataDir must fail without overwriting the existing pointer.
	missing := filepath.Join(t.TempDir(), "missing-target")
	if err := Save(root, missing, second); err == nil {
		t.Fatal("expected Save to fail for missing directory")
	}
	gotAfterFail, err := Resolve(root)
	if err != nil || !SameLocation(gotAfterFail, second) {
		t.Fatalf("Resolve(root) after failed Save = %q, err=%v; want %q", gotAfterFail, err, second)
	}

	// Post-replace sync failure must roll back storage-location.json to previous bytes;
	// if rollback sync itself also fails, ErrLocationRollbackFailed must surface.
	third := filepath.Join(t.TempDir(), "third-target")
	if err := os.MkdirAll(third, 0700); err != nil {
		t.Fatal(err)
	}
	origSync := syncLocationDir
	t.Cleanup(func() { syncLocationDir = origSync })

	calls := 0
	syncLocationDir = func(dir string) error {
		calls++
		if calls == 1 {
			return errors.New("injected post-replace dir sync failure")
		}
		return origSync(dir)
	}
	err = Save(root, third, second)
	if err == nil || errors.Is(err, ErrLocationRollbackFailed) {
		t.Fatalf("expected post-replace error with clean rollback, got %v", err)
	}
	gotAfterRollback, err := Resolve(root)
	if err != nil || !SameLocation(gotAfterRollback, second) {
		t.Fatalf("Resolve(root) after post-replace rollback = %q, err=%v; want %q", gotAfterRollback, err, second)
	}

	syncLocationDir = func(string) error {
		return errors.New("persistent dir sync failure")
	}
	err = Save(root, third, second)
	if !errors.Is(err, ErrLocationRollbackFailed) {
		t.Fatalf("expected ErrLocationRollbackFailed when rollback sync fails, got %v", err)
	}
}

func TestMigrationSkipsOSMetadataAndReportsTargetMismatchAccurately(t *testing.T) {
	source := filepath.Join(t.TempDir(), "source")
	target := filepath.Join(t.TempDir(), "target")
	for name, content := range map[string]string{
		"open_ai_canvas.db":  "sqlite-bytes",
		"resources/clip.png": "png-bytes",
		".DS_Store":          "finder-meta",
		"resources/._clip.png": "appledouble",
	} {
		path := filepath.Join(source, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(target, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(target, ".DS_Store"), []byte("target-meta"), 0600); err != nil {
		t.Fatal(err)
	}

	files, err := Snapshot(source)
	if err != nil {
		t.Fatalf("Snapshot(source): %v", err)
	}
	if len(files) != 2 {
		t.Fatalf("Snapshot(source) got %d files, want 2: %v", len(files), files)
	}
	if err := CopyClosedWorkspace(context.Background(), source, target); err != nil {
		t.Fatalf("CopyClosedWorkspace with OS metadata in source/target: %v", err)
	}
	// Simulate macOS ExFAT writing AppleDouble/Finder metadata into target immediately after copy.
	for name, content := range map[string]string{
		".DS_Store":             "exfat-ds-store",
		"._open_ai_canvas.db":   "exfat-appledouble",
		"resources/._clip.png":  "exfat-resource-appledouble",
	} {
		if err := os.WriteFile(filepath.Join(target, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := VerifySnapshot(source, files, false); err != nil {
		t.Fatalf("VerifySnapshot(source): %v", err)
	}
	if err := VerifyTargetSnapshot(target, files); err != nil {
		t.Fatalf("VerifyTargetSnapshot(target) failed on OS metadata: %v", err)
	}

	// Real corruption or extra non-metadata file in target must fail with target-specific message, never "原目录".
	if err := os.WriteFile(filepath.Join(target, "unexpected.txt"), []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	err = VerifyTargetSnapshot(target, files)
	if err == nil || !errors.Is(err, err) {
		t.Fatal("expected VerifyTargetSnapshot to fail on unexpected file")
	}
	if got := err.Error(); got == "" || !containsSubstring(got, "新目录") || containsSubstring(got, "原目录有新增") {
		t.Fatalf("VerifyTargetSnapshot error = %q, want target-specific message", got)
	}
}

func containsSubstring(s, sub string) bool {
	return len(s) >= len(sub) && (s == sub || len(sub) == 0 || indexString(s, sub) >= 0)
}

func indexString(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

func TestResolveMigratedFollowsOnlyRootOrPreviousDir(t *testing.T) {
	root := filepath.Join(t.TempDir(), "profile")
	prev := filepath.Join(t.TempDir(), "prev")
	current := filepath.Join(t.TempDir(), "current")
	unrelated := filepath.Join(t.TempDir(), "unrelated")
	for _, dir := range []string{root, prev, current, unrelated} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := Save(root, current, prev); err != nil {
		t.Fatal(err)
	}
	if got, ok := ResolveMigrated(root, root); !ok || !SameLocation(got, current) {
		t.Fatalf("expected root to redirect to current, got (%q, %v)", got, ok)
	}
	if got, ok := ResolveMigrated(root, prev); !ok || !SameLocation(got, current) {
		t.Fatalf("expected previousDir to redirect to current, got (%q, %v)", got, ok)
	}
	if got, ok := ResolveMigrated(root, current); ok || got != "" {
		t.Fatalf("current dir should not self-redirect, got (%q, %v)", got, ok)
	}
	if got, ok := ResolveMigrated(root, unrelated); ok || got != "" {
		t.Fatalf("unrelated dir must never redirect, got (%q, %v)", got, ok)
	}
}
