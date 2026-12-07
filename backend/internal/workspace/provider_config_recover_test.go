package workspace

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestProviderConfigFirstSaveCreatesBackupAndAutoRecoversTruncatedPrimary(t *testing.T) {
	dir := t.TempDir()
	store, err := NewProviderConfig(dir)
	if err != nil {
		t.Fatal(err)
	}
	seed := []byte(`{"channels":[{"id":"custom-first","apiKey":"first-save-secret","enabled":true}]}`)
	if err := store.SaveLocalModelConfig(seed); err != nil {
		t.Fatalf("first SaveLocalModelConfig() err = %v", err)
	}

	backupPath := filepath.Join(dir, LocalProviderConfigFile+".bak")
	if _, err := os.Stat(backupPath); err != nil {
		t.Fatalf("expected .bak immediately after first save, got %v", err)
	}

	// 模拟首次保存后主文件突然截断损坏，无需第二次保存也应自动从 .bak 恢复。
	primaryPath := filepath.Join(dir, LocalProviderConfigFile)
	if err := os.WriteFile(primaryPath, []byte(`{"schemaVersion":`), 0o600); err != nil {
		t.Fatal(err)
	}

	effective, health, err := store.LoadEffectiveModelConfig()
	if err != nil {
		t.Fatalf("LoadEffectiveModelConfig() err = %v", err)
	}
	if health != ConfigHealthRecovered || effective.Revision != 1 {
		t.Fatalf("health=%q revision=%d, want recovered/1", health, effective.Revision)
	}
	if got := requireEffectiveChannel(t, effective, "custom-first")["apiKey"]; got != "first-save-secret" {
		t.Fatalf("recovered apiKey = %v, want first-save-secret", got)
	}
}

func TestProviderConfigRecoverCorruptQuarantinesAndResetsCleanConfig(t *testing.T) {
	dir := t.TempDir()
	store, err := NewProviderConfig(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SaveLocalModelConfig([]byte(`{"channels":[{"id":"direct","apiKey":"secret-1"}]}`)); err != nil {
		t.Fatal(err)
	}

	primaryPath := filepath.Join(dir, LocalProviderConfigFile)
	backupPath := filepath.Join(dir, LocalProviderConfigFile+".bak")
	corruptPrimary := []byte(`{"schemaVersion":2,"encryptedConfig":`)
	corruptBackup := []byte(`not-valid-json-backup`)
	if err := os.WriteFile(primaryPath, corruptPrimary, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(backupPath, corruptBackup, 0o600); err != nil {
		t.Fatal(err)
	}

	if _, _, err := store.LoadEffectiveModelConfig(); !errors.Is(err, ErrMalformedProviderConfig) {
		t.Fatalf("LoadEffectiveModelConfig() err = %v, want ErrMalformedProviderConfig", err)
	}

	prevNow := nowConfigUTC
	t.Cleanup(func() { nowConfigUTC = prevNow })
	nowConfigUTC = func() time.Time { return time.Date(2026, 12, 7, 7, 30, 45, 0, time.UTC) }

	quarantined, err := store.RecoverCorruptLocalModelConfig()
	if err != nil {
		t.Fatalf("RecoverCorruptLocalModelConfig() err = %v", err)
	}
	if len(quarantined) != 2 {
		t.Fatalf("quarantined = %v, want 2 files", quarantined)
	}
	if quarantined[0] != "local-model-config.corrupt-20261207T073045Z.json" {
		t.Fatalf("primary quarantine name = %q", quarantined[0])
	}
	if quarantined[1] != "local-model-config.corrupt-20261207T073045Z.bak.json" {
		t.Fatalf("backup quarantine name = %q", quarantined[1])
	}

	gotPrimaryQuarantine, err := os.ReadFile(filepath.Join(dir, quarantined[0]))
	if err != nil || !bytes.Equal(gotPrimaryQuarantine, corruptPrimary) {
		t.Fatalf("primary quarantine mismatch: err=%v body=%q", err, gotPrimaryQuarantine)
	}
	gotBackupQuarantine, err := os.ReadFile(filepath.Join(dir, quarantined[1]))
	if err != nil || !bytes.Equal(gotBackupQuarantine, corruptBackup) {
		t.Fatalf("backup quarantine mismatch: err=%v body=%q", err, gotBackupQuarantine)
	}

	// 重置后主文件与 .bak 均存在且可读，返回干净默认配置。
	if _, err := os.Stat(primaryPath); err != nil {
		t.Fatalf("missing reset primary: %v", err)
	}
	if _, err := os.Stat(backupPath); err != nil {
		t.Fatalf("missing reset backup: %v", err)
	}
	effective, health, err := store.LoadEffectiveModelConfig()
	if err != nil {
		t.Fatalf("LoadEffectiveModelConfig() after recovery err = %v", err)
	}
	if health != ConfigHealthReady || effective.Revision != 0 {
		t.Fatalf("after recovery health=%q revision=%d, want ready/0", health, effective.Revision)
	}
	if channel := requireEffectiveChannel(t, effective, "beeftv"); channel["id"] != "beeftv" {
		t.Fatalf("missing builtin beeftv preset after reset: %#v", channel)
	}
}

func TestProviderConfigRecoverCorruptRefusesHealthyRecoverableAndKeyUnavailableStates(t *testing.T) {
	t.Run("missing_default_config_is_healthy", func(t *testing.T) {
		store, err := NewProviderConfig(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.RecoverCorruptLocalModelConfig(); !errors.Is(err, ErrProviderConfigHealthy) {
			t.Fatalf("err = %v, want ErrProviderConfigHealthy", err)
		}
	})

	t.Run("valid_config_is_never_wiped", func(t *testing.T) {
		dir := t.TempDir()
		store, err := NewProviderConfig(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.SaveLocalModelConfig([]byte(`{"channels":[{"id":"keep-me","apiKey":"secret-keep"}]}`)); err != nil {
			t.Fatal(err)
		}
		primaryBefore, err := os.ReadFile(filepath.Join(dir, LocalProviderConfigFile))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.RecoverCorruptLocalModelConfig(); !errors.Is(err, ErrProviderConfigHealthy) {
			t.Fatalf("err = %v, want ErrProviderConfigHealthy", err)
		}
		requireFileUnchanged(t, filepath.Join(dir, LocalProviderConfigFile), primaryBefore)
	})

	t.Run("corrupt_primary_with_healthy_backup_is_not_wiped", func(t *testing.T) {
		dir := t.TempDir()
		store, err := NewProviderConfig(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.SaveLocalModelConfig([]byte(`{"channels":[{"id":"keep-backup","apiKey":"secret-backup"}]}`)); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, LocalProviderConfigFile), []byte(`{"broken":`), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := store.RecoverCorruptLocalModelConfig(); !errors.Is(err, ErrProviderConfigHealthy) {
			t.Fatalf("err = %v, want ErrProviderConfigHealthy when .bak can auto-recover", err)
		}
		effective, health, err := store.LoadEffectiveModelConfig()
		if err != nil || health != ConfigHealthRecovered {
			t.Fatalf("health=%q err=%v", health, err)
		}
		if got := requireEffectiveChannel(t, effective, "keep-backup")["apiKey"]; got != "secret-backup" {
			t.Fatalf("apiKey = %v, want secret-backup", got)
		}
	})

	t.Run("missing_settings_key_is_not_treated_as_corrupt_reset", func(t *testing.T) {
		dir := t.TempDir()
		store, err := NewProviderConfig(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.SaveLocalModelConfig([]byte(`{"channels":[{"id":"direct","apiKey":"secret-key"}]}`)); err != nil {
			t.Fatal(err)
		}
		primaryBefore, err := os.ReadFile(filepath.Join(dir, LocalProviderConfigFile))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(filepath.Join(dir, ".settings-key")); err != nil {
			t.Fatal(err)
		}
		if _, err := store.RecoverCorruptLocalModelConfig(); !errors.Is(err, ErrProviderConfigKeyUnavailable) {
			t.Fatalf("err = %v, want ErrProviderConfigKeyUnavailable", err)
		}
		requireFileUnchanged(t, filepath.Join(dir, LocalProviderConfigFile), primaryBefore)
	})
}

func TestProviderConfigCrossProcessFileLockSerializesAndTimesOut(t *testing.T) {
	dir := t.TempDir()
	store, err := NewProviderConfig(dir)
	if err != nil {
		t.Fatal(err)
	}

	lockFile, err := os.OpenFile(filepath.Join(dir, LocalProviderConfigLockFile), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer lockFile.Close()
	locked, err := tryLockProviderConfigFile(lockFile)
	if err != nil || !locked {
		t.Fatalf("expected external file lock to succeed: locked=%v err=%v", locked, err)
	}

	prevTimeout := providerConfigLockTimeout
	prevPoll := providerConfigLockPollInterval
	t.Cleanup(func() {
		providerConfigLockTimeout = prevTimeout
		providerConfigLockPollInterval = prevPoll
	})
	providerConfigLockTimeout = 80 * time.Millisecond
	providerConfigLockPollInterval = 10 * time.Millisecond

	err = store.SaveLocalModelConfig([]byte(`{"channels":[{"id":"direct","apiKey":"blocked"}]}`))
	if !errors.Is(err, ErrProviderConfigLocked) {
		t.Fatalf("save while externally locked err = %v, want ErrProviderConfigLocked", err)
	}

	// 释放外部进程锁后应能正常写入。
	unlockProviderConfigFile(lockFile)
	providerConfigLockTimeout = time.Second
	if err := store.SaveLocalModelConfig([]byte(`{"channels":[{"id":"direct","apiKey":"after-unlock"}]}`)); err != nil {
		t.Fatalf("save after unlock err = %v", err)
	}
	effective, _, err := store.LoadEffectiveModelConfig()
	if err != nil {
		t.Fatal(err)
	}
	if got := requireEffectiveChannel(t, effective, "direct")["apiKey"]; got != "after-unlock" {
		t.Fatalf("apiKey = %v, want after-unlock", got)
	}
	// Ensure quarantine filename prefix never collides with lock file name.
	if strings.HasPrefix(LocalProviderConfigLockFile, corruptRecoveryPrefix) {
		t.Fatalf("lock file name collides with quarantine prefix")
	}
}
