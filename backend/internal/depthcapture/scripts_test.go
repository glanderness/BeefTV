package depthcapture

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestBundledDepthScriptsMatchToolsDir(t *testing.T) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	toolsDir := filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", "..", "tools", "depth-capture", "depth_capture"))
	entries, err := os.ReadDir(toolsDir)
	if err != nil {
		t.Fatalf("read tools depth_capture dir: %v", err)
	}
	embeddedDir := filepath.Join(filepath.Dir(file), "scriptdata", "depth_capture")
	expected := make(map[string]struct{})
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".py") {
			continue
		}
		expected[entry.Name()] = struct{}{}
		src, err := os.ReadFile(filepath.Join(toolsDir, entry.Name()))
		if err != nil {
			t.Fatalf("read %s: %v", entry.Name(), err)
		}
		dst, err := os.ReadFile(filepath.Join(embeddedDir, entry.Name()))
		if err != nil {
			t.Fatalf("embedded script missing %s (re-sync scriptdata/depth_capture): %v", entry.Name(), err)
		}
		if !bytes.Equal(src, dst) {
			t.Fatalf("embedded script %s drifted from tools/depth-capture/depth_capture/%s; re-copy it", entry.Name(), entry.Name())
		}
	}
	embeddedEntries, err := os.ReadDir(embeddedDir)
	if err != nil {
		t.Fatalf("read embedded depth_capture dir: %v", err)
	}
	for _, entry := range embeddedEntries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".py") {
			continue
		}
		if _, ok := expected[entry.Name()]; !ok {
			t.Fatalf("orphan embedded script %s missing from tools/depth-capture/depth_capture", entry.Name())
		}
	}
}

func TestEnsureBundledScriptDirOverwritesStaleScriptsAndCleansExtras(t *testing.T) {
	dataDir := t.TempDir()
	pkgDir := filepath.Join(dataDir, "depth-capture-scripts", "depth_capture")
	if err := os.MkdirAll(pkgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Simulate an outdated cli.py missing --image / --output plus an obsolete file.
	if err := os.WriteFile(filepath.Join(pkgDir, "cli.py"), []byte("# stale v1 cli"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "obsolete.py"), []byte("# stale"), 0o644); err != nil {
		t.Fatal(err)
	}

	root, err := ensureBundledScriptDir(dataDir)
	if err != nil {
		t.Fatalf("ensureBundledScriptDir: %v", err)
	}
	cliBytes, err := os.ReadFile(filepath.Join(root, "depth_capture", "cli.py"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(cliBytes), "--image") || !strings.Contains(string(cliBytes), "--output") {
		t.Fatalf("materialized cli.py missing image depth flags")
	}
	if _, err := os.Stat(filepath.Join(root, "depth_capture", "obsolete.py")); !os.IsNotExist(err) {
		t.Fatalf("expected stale obsolete.py to be removed, stat err=%v", err)
	}
}

func TestWithPrependedPythonPathPrecedence(t *testing.T) {
	env := []string{"PATH=/usr/bin", "PYTHONPATH=/old/tool:/old/vda"}
	got := withPrependedPythonPath(env, "/data/depth-capture-scripts")
	sep := string(os.PathListSeparator)
	want := "PYTHONPATH=/data/depth-capture-scripts" + sep + "/old/tool:/old/vda"
	found := false
	for _, entry := range got {
		if strings.HasPrefix(entry, "PYTHONPATH=") {
			if found {
				t.Fatalf("duplicate PYTHONPATH entries: %v", got)
			}
			found = true
			if entry != want {
				t.Fatalf("PYTHONPATH = %q, want %q", entry, want)
			}
		}
	}
	if !found {
		t.Fatalf("PYTHONPATH missing in %v", got)
	}
}
