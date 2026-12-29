package repository

import (
	"errors"
	"strings"

	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (r *Repository) assistantTurnDB(tx *gorm.DB) *gorm.DB {
	if tx != nil {
		return tx
	}
	if r == nil {
		return nil
	}
	return r.db
}

func (r *Repository) assistantTurnReadDB(tx *gorm.DB) *gorm.DB {
	if tx != nil {
		return tx
	}
	if r == nil {
		return nil
	}
	return r.reader()
}

func (r *Repository) AssistantTurnByID(tx *gorm.DB, turnID string) (*model.AssistantTurn, error) {
	db := r.assistantTurnReadDB(tx)
	if db == nil {
		return nil, errors.New("助手回合存储不可用")
	}
	var row model.AssistantTurn
	err := db.Where("turn_id = ?", strings.TrimSpace(turnID)).First(&row).Error
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *Repository) InsertAssistantTurn(tx *gorm.DB, row *model.AssistantTurn) (inserted bool, err error) {
	db := r.assistantTurnDB(tx)
	if db == nil {
		return false, errors.New("助手回合存储不可用")
	}
	result := db.Clauses(clause.OnConflict{DoNothing: true}).Create(row)
	if result.Error != nil {
		return false, result.Error
	}
	return result.RowsAffected == 1, nil
}

func (r *Repository) SaveAssistantTurn(tx *gorm.DB, row *model.AssistantTurn) error {
	db := r.assistantTurnDB(tx)
	if db == nil {
		return errors.New("助手回合存储不可用")
	}
	// Only explicit intent invalidation writes ContinuationInvalidated, and
	// historical snapshot columns are read-only legacy data now that Records no
	// longer round-trip them.
	return db.Omit("ContinuationInvalidated", "GenerationAuthorizationJSON", "Document", "CanvasSnapshotsJSON").Save(row).Error
}

func (r *Repository) SucceededAgentOpsByTurn(tx *gorm.DB, userID, turnID string) ([]model.AgentOpRecord, error) {
	db := r.assistantTurnReadDB(tx)
	if db == nil {
		return nil, errors.New("助手操作回执不可用")
	}
	var rows []model.AgentOpRecord
	err := db.Where("user_id = ? AND turn_id = ? AND status = ?", userID, turnID, "succeeded").Find(&rows).Error
	return rows, err
}
