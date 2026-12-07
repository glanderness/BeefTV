package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

const corruptRecoveryPrefix = "local-model-config.corrupt-"

// RecoverCorruptLocalModelConfig quarantines unreadable corrupt primary/backup
// config files under UTC-timestamped filenames (never deleting them) and writes
// a fresh default config and backup. It refuses with ErrProviderConfigHealthy
// whenever the current config is healthy or already recoverable from backup.
func (s *ProviderConfig) RecoverCorruptLocalModelConfig() ([]string, error) {
	unlock, err := s.lock(true)
	if err != nil {
		return nil, err
	}
	defer unlock()

	_, _, _, readErr := s.readDocumentWithBackup()
	if readErr == nil {
		return nil, ErrProviderConfigHealthy
	}
	if !errors.Is(readErr, ErrMalformedProviderConfig) {
		return nil, readErr
	}

	// Pre-encode the clean replacement before touching any on-disk file so an
	// unreadable or invalid .settings-key fails without quarantining anything.
	canonical, err := s.encodeStoredDocument(newProviderState(map[string]any{}, 0))
	if err != nil {
		return nil, fmt.Errorf("编码默认本地模型配置失败: %w", err)
	}
	if err := os.Chmod(s.dataDir, 0o700); err != nil {
		return nil, wrapConfigIOError("设置本地配置目录权限失败", err)
	}

	stamp := nowConfigUTC().Format("20060102T150405Z")
	type quarantineMove struct {
		src string
		dst string
	}
	var moves []quarantineMove
	if _, statErr := os.Stat(s.path()); statErr == nil {
		moves = append(moves, quarantineMove{
			src: s.path(),
			dst: s.nextCorruptRecoveryPath(stamp, ".json"),
		})
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return nil, wrapConfigIOError("检查损坏的本地模型配置失败", statErr)
	}
	if _, statErr := os.Stat(s.backupPath()); statErr == nil {
		moves = append(moves, quarantineMove{
			src: s.backupPath(),
			dst: s.nextCorruptRecoveryPath(stamp, ".bak.json"),
		})
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return nil, wrapConfigIOError("检查损坏的模型配置备份失败", statErr)
	}

	quarantined := make([]string, 0, len(moves))
	completed := make([]quarantineMove, 0, len(moves))
	for _, move := range moves {
		if err := replaceConfigFile(move.src, move.dst); err != nil {
			for i := len(completed) - 1; i >= 0; i-- {
				_ = replaceConfigFile(completed[i].dst, completed[i].src)
			}
			return nil, wrapConfigIOError("隔离损坏的本地模型配置失败", err)
		}
		_ = os.Chmod(move.dst, 0o600)
		completed = append(completed, move)
		quarantined = append(quarantined, filepath.Base(move.dst))
	}

	if err := s.writeEncodedPrimaryAndBackup(canonical); err != nil {
		return nil, err
	}
	return quarantined, nil
}

func (s *ProviderConfig) nextCorruptRecoveryPath(stamp, suffix string) string {
	base := filepath.Join(s.dataDir, corruptRecoveryPrefix+stamp)
	candidate := base + suffix
	if _, err := os.Stat(candidate); errors.Is(err, os.ErrNotExist) {
		return candidate
	}
	for index := 1; index < 1000; index++ {
		numbered := fmt.Sprintf("%s-%03d%s", base, index, suffix)
		if _, err := os.Stat(numbered); errors.Is(err, os.ErrNotExist) {
			return numbered
		}
	}
	return fmt.Sprintf("%s-%d%s", base, time.Now().UnixNano(), suffix)
}
