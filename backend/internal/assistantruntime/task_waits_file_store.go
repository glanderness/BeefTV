package assistantruntime

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// fileTaskWaitStore implements TaskWaitStore backed by an atomic JSON file for
// desktop/single-node mode without adding a SQLite schema migration.
type fileTaskWaitStore struct {
	mu       sync.Mutex
	filePath string
	items    map[string]TaskWaitSubscription
}

func newFileTaskWaitStore(filePath string) *fileTaskWaitStore {
	return &fileTaskWaitStore{
		filePath: filePath,
		items:    map[string]TaskWaitSubscription{},
	}
}

func (s *fileTaskWaitStore) LoadAll() ([]TaskWaitSubscription, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.items = map[string]TaskWaitSubscription{}
			return nil, nil
		}
		return nil, err
	}
	var loaded []TaskWaitSubscription
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return nil, err
	}
	s.items = make(map[string]TaskWaitSubscription, len(loaded))
	now := time.Now().UTC()
	out := make([]TaskWaitSubscription, 0, len(loaded))
	for _, item := range loaded {
		item.TenantKey = strings.TrimSpace(item.TenantKey)
		item.UserID = strings.TrimSpace(item.UserID)
		item.TeamID = strings.TrimSpace(item.TeamID)
		item.CanvasID = strings.TrimSpace(item.CanvasID)
		item.SessionID = strings.TrimSpace(item.SessionID)
		item.Signal = strings.TrimSpace(item.Signal)
		item.TaskIDs = normalizeTaskIDs(item.TaskIDs)
		item.DeliveredTaskIDs = normalizeTaskIDs(item.DeliveredTaskIDs)
		if item.Signal == "" {
			item.Signal = defaultBusinessTaskSignal
		}
		if item.CanvasID == "" || item.SessionID == "" || item.DurableTaskID <= 0 || len(item.TaskIDs) == 0 {
			continue
		}
		if createdAt, parseErr := time.Parse(time.RFC3339Nano, item.CreatedAt); parseErr == nil && now.Sub(createdAt) > taskWaitMaxAge {
			continue
		}
		key := taskWaitKey(item.TenantKey, item.CanvasID, item.SessionID, item.DurableTaskID)
		s.items[key] = item
		out = append(out, item)
	}
	return out, nil
}

func (s *fileTaskWaitStore) Upsert(sub TaskWaitSubscription) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := taskWaitKey(sub.TenantKey, sub.CanvasID, sub.SessionID, sub.DurableTaskID)
	s.items[key] = sub
	return s.persistLocked()
}

func (s *fileTaskWaitStore) Delete(tenantKey, canvasID, sessionID string, durableTaskID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.items, taskWaitKey(tenantKey, canvasID, sessionID, durableTaskID))
	return s.persistLocked()
}

func (s *fileTaskWaitStore) persistLocked() error {
	if len(s.items) == 0 {
		if err := os.Remove(s.filePath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	items := make([]TaskWaitSubscription, 0, len(s.items))
	for _, sub := range s.items {
		items = append(items, sub)
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].TenantKey != items[j].TenantKey {
			return items[i].TenantKey < items[j].TenantKey
		}
		if items[i].CanvasID != items[j].CanvasID {
			return items[i].CanvasID < items[j].CanvasID
		}
		if items[i].SessionID != items[j].SessionID {
			return items[i].SessionID < items[j].SessionID
		}
		return items[i].DurableTaskID < items[j].DurableTaskID
	})
	raw, err := json.MarshalIndent(items, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, taskWaitsFileName+".*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(raw); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Chmod(0o600); err != nil && !errors.Is(err, os.ErrPermission) {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, s.filePath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}
