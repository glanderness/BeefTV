package depthcapture

import (
	"bytes"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
)

//go:embed scriptdata/depth_capture/*.py
var bundledDepthScripts embed.FS

var scriptMaterializeMu sync.Mutex

// ensureBundledScriptDir materializes the embedded depth_capture Python package
// under <dataDir>/depth-capture-scripts so older downloaded runtime zips still
// execute the latest CLI flags and fixes.
func ensureBundledScriptDir(dataDir string) (string, error) {
	scriptMaterializeMu.Lock()
	defer scriptMaterializeMu.Unlock()
	base := strings.TrimSpace(dataDir)
	if base == "" {
		return "", errors.New("depth script materialization requires a non-empty dataDir")
	}
	root := filepath.Join(base, "depth-capture-scripts")
	pkgDir := filepath.Join(root, "depth_capture")
	if err := os.MkdirAll(pkgDir, 0o755); err != nil {
		return "", fmt.Errorf("create depth-capture-scripts dir: %w", err)
	}

	entries, err := fs.ReadDir(bundledDepthScripts, "scriptdata/depth_capture")
	if err != nil {
		return "", fmt.Errorf("read embedded depth scripts: %w", err)
	}
	keep := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".py") {
			continue
		}
		name := entry.Name()
		keep[name] = struct{}{}
		raw, err := fs.ReadFile(bundledDepthScripts, path.Join("scriptdata/depth_capture", name))
		if err != nil {
			return "", fmt.Errorf("read embedded script %s: %w", name, err)
		}
		target := filepath.Join(pkgDir, name)
		if existing, readErr := os.ReadFile(target); readErr == nil && bytes.Equal(existing, raw) {
			continue
		}
		tmp, err := os.CreateTemp(pkgDir, name+".tmp.*")
		if err != nil {
			return "", fmt.Errorf("create temp script %s: %w", name, err)
		}
		tmpName := tmp.Name()
		writeErr := func() error {
			defer tmp.Close()
			if _, err := tmp.Write(raw); err != nil {
				return err
			}
			return tmp.Chmod(0o644)
		}()
		if writeErr != nil {
			_ = os.Remove(tmpName)
			return "", fmt.Errorf("write embedded script %s: %w", name, writeErr)
		}
		if err := os.Rename(tmpName, target); err != nil {
			_ = os.Remove(tmpName)
			return "", fmt.Errorf("install embedded script %s: %w", name, err)
		}
	}

	// Remove stale .py files from older builds while ignoring __pycache__ etc.
	if existingEntries, err := os.ReadDir(pkgDir); err == nil {
		for _, entry := range existingEntries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".py") {
				continue
			}
			if _, ok := keep[entry.Name()]; !ok {
				_ = os.Remove(filepath.Join(pkgDir, entry.Name()))
			}
		}
	}
	return root, nil
}

// withPrependedPythonPath returns a copy of env with scriptDir placed at the
// front of PYTHONPATH so bundled depth_capture scripts take precedence over any
// older scripts shipped inside the downloaded runtime directory.
func withPrependedPythonPath(env []string, scriptDir string) []string {
	clean := strings.TrimSpace(scriptDir)
	if clean == "" {
		return env
	}
	out := make([]string, 0, len(env)+1)
	found := false
	sep := string(os.PathListSeparator)
	for _, entry := range env {
		key, val, ok := strings.Cut(entry, "=")
		if ok && strings.EqualFold(key, "PYTHONPATH") {
			if !found {
				found = true
				if strings.TrimSpace(val) == "" {
					out = append(out, "PYTHONPATH="+clean)
				} else {
					out = append(out, "PYTHONPATH="+clean+sep+val)
				}
			}
			continue
		}
		out = append(out, entry)
	}
	if !found {
		out = append(out, "PYTHONPATH="+clean)
	}
	return out
}
