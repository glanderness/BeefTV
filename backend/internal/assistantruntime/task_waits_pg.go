package assistantruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// TaskWaitStore abstracts durable persistence for parked ToolPark subscriptions
// (file-backed in desktop/server mode, PostgreSQL-backed in ProfileWeb).
type TaskWaitStore interface {
	LoadAll() ([]TaskWaitSubscription, error)
	Upsert(sub TaskWaitSubscription) error
	Delete(tenantKey, canvasID, sessionID string, durableTaskID int64) error
}

// PGTaskWaitStore persists multi-tenant parked tool waits in `assistant_task_waits`.
type PGTaskWaitStore struct {
	db *gorm.DB
}

func NewPGTaskWaitStore(db *gorm.DB) *PGTaskWaitStore {
	if db == nil {
		return nil
	}
	return &PGTaskWaitStore{db: db}
}

func pgWaitKeyID(tenantKey, canvasID, sessionID string, durableTaskID int64) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%s\x00%s\x00%d",
		strings.TrimSpace(tenantKey),
		strings.TrimSpace(canvasID),
		strings.TrimSpace(sessionID),
		durableTaskID,
	)))
	return hex.EncodeToString(sum[:16])
}

func pgWaitRowID(sub TaskWaitSubscription) string {
	return pgWaitKeyID(sub.TenantKey, sub.CanvasID, sub.SessionID, sub.DurableTaskID)
}

func (s *PGTaskWaitStore) LoadAll() ([]TaskWaitSubscription, error) {
	if s == nil || s.db == nil {
		return nil, nil
	}
	var rows []model.AssistantTaskWait
	if err := s.db.Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]TaskWaitSubscription, 0, len(rows))
	for _, r := range rows {
		var taskIDs, delivered []string
		_ = json.Unmarshal([]byte(r.TaskIDsJSON), &taskIDs)
		_ = json.Unmarshal([]byte(r.DeliveredTaskIDsJSON), &delivered)
		out = append(out, TaskWaitSubscription{
			TenantKey:        r.TenantKey,
			UserID:           r.UserID,
			TeamID:           r.TeamID,
			CanvasID:         r.CanvasID,
			SessionID:        r.SessionID,
			DurableTaskID:    parseInt64Safe(r.DurableTaskID),
			Signal:           r.Signal,
			TaskIDs:          taskIDs,
			DeliveredTaskIDs: delivered,
			CreatedAt:        r.CreatedAt.UTC().Format(time.RFC3339Nano),
		})
	}
	return out, nil
}

func (s *PGTaskWaitStore) Upsert(sub TaskWaitSubscription) error {
	if s == nil || s.db == nil {
		return nil
	}
	now := time.Now().UTC()
	rowID := pgWaitRowID(sub)
	idsJSON, _ := json.Marshal(sub.TaskIDs)
	delJSON, _ := json.Marshal(sub.DeliveredTaskIDs)
	created := now
	if parsed, err := time.Parse(time.RFC3339Nano, sub.CreatedAt); err == nil {
		created = parsed.UTC()
	}
	rec := model.AssistantTaskWait{
		ID:                   rowID,
		TenantKey:            strings.TrimSpace(sub.TenantKey),
		UserID:               strings.TrimSpace(sub.UserID),
		TeamID:               strings.TrimSpace(sub.TeamID),
		CanvasID:             strings.TrimSpace(sub.CanvasID),
		SessionID:            strings.TrimSpace(sub.SessionID),
		DurableTaskID:        fmt.Sprintf("%d", sub.DurableTaskID),
		Signal:               strings.TrimSpace(sub.Signal),
		TaskIDsJSON:          string(idsJSON),
		DeliveredTaskIDsJSON: string(delJSON),
		CreatedAt:            created,
		UpdatedAt:            now,
	}
	return s.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "id"}},
		DoUpdates: clause.AssignmentColumns([]string{"tenant_key", "user_id", "team_id", "signal", "task_ids_json", "delivered_task_ids_json", "updated_at"}),
	}).Create(&rec).Error
}

func (s *PGTaskWaitStore) Delete(tenantKey, canvasID, sessionID string, durableTaskID int64) error {
	if s == nil || s.db == nil {
		return nil
	}
	rowID := pgWaitKeyID(tenantKey, canvasID, sessionID, durableTaskID)
	return s.db.Where("id = ?", rowID).Delete(&model.AssistantTaskWait{}).Error
}

func parseInt64Safe(raw string) int64 {
	var v int64
	_, _ = fmt.Sscan(strings.TrimSpace(raw), &v)
	return v
}
