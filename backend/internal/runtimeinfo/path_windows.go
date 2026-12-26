package runtimeinfo

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func canonicalizeWindowsPath(path string) string {
	clean := filepath.Clean(path)
	var missing []string
	cur := clean
	for {
		resolved, err := filepath.EvalSymlinks(cur)
		if err == nil {
			for i := len(missing) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, missing[i])
			}
			return filepath.Clean(resolved)
		}
		if !errors.Is(err, os.ErrNotExist) {
			return clean
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return clean
		}
		missing = append(missing, filepath.Base(cur))
		cur = parent
	}
}

func descriptorLocation(dataDir string) (string, string, error) {
	if strings.TrimSpace(dataDir) == "" {
		return "", "", errors.New("数据目录不能为空")
	}
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		return "", "", fmt.Errorf("定位工作区数据目录: %w", err)
	}
	canonical := canonicalizeWindowsPath(abs)
	home, err := os.UserHomeDir()
	if err != nil {
		return "", "", fmt.Errorf("定位用户目录: %w", err)
	}
	if !filepath.IsAbs(home) {
		return "", "", errors.New("用户目录必须是绝对路径")
	}
	// MSIX opens AppData files from its private copy first, even for absolute
	// paths. Use one shared location outside AppData, never a legacy fallback.
	digest := sha256.Sum256([]byte(strings.ToLower(canonical)))
	dataDirHash := hex.EncodeToString(digest[:])
	return filepath.Join(home, ".beeftv", "runtime", dataDirHash+".json"), dataDirHash, nil
}
