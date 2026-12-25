package repository

import (
	"errors"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"infinite-canvas/backend/internal/model"
)

func TestInsertOwnedAssetAndIgnoringConflictIdempotent(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Asset{}); err != nil {
		t.Fatal(err)
	}

	asset := &model.Asset{ID: "asset-1", UserID: "user-1", Kind: "image", Status: "ready", Title: "first"}
	if err := db.Transaction(func(tx *gorm.DB) error {
		if err := insertOwnedAsset(tx, asset); err != nil {
			return err
		}
		// Duplicate insert by the same owner must succeed without aborting the transaction.
		return insertOwnedAsset(tx, &model.Asset{ID: "asset-1", UserID: "user-1", Kind: "image", Status: "ready", Title: "dup"})
	}); err != nil {
		t.Fatalf("same-owner duplicate insertOwnedAsset failed: %v", err)
	}

	// Duplicate insert by a different owner must return ErrAssetOwnedByAnotherUser.
	err = db.Transaction(func(tx *gorm.DB) error {
		return insertOwnedAsset(tx, &model.Asset{ID: "asset-1", UserID: "user-2", Kind: "image", Status: "ready", Title: "steal"})
	})
	if !errors.Is(err, ErrAssetOwnedByAnotherUser) {
		t.Fatalf("expected ErrAssetOwnedByAnotherUser, got %v", err)
	}

	// insertIgnoringConflict should silently skip duplicate IDs.
	if err := db.Transaction(func(tx *gorm.DB) error {
		return insertIgnoringConflict(tx, &model.Asset{ID: "asset-1", UserID: "user-1", Kind: "image", Status: "ready", Title: "skip"})
	}); err != nil {
		t.Fatalf("insertIgnoringConflict failed: %v", err)
	}
}

func TestTaskTargetedClientOpConflictPreservesOtherUniqueErrors(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Task{}); err != nil {
		t.Fatal(err)
	}
	op1 := "op-1"
	op2 := "op-2"
	op3 := "op-3"
	sub1 := "sub-1"
	sub2 := "sub-2"
	insertTargeted := func(task *model.Task) (int64, error) {
		res := db.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "user_id"}, {Name: "client_operation_id"}},
			DoNothing: true,
		}).Create(task)
		return res.RowsAffected, res.Error
	}

	// Initial insert succeeds.
	rows, err := insertTargeted(&model.Task{
		ID:                   "task-1",
		UserID:               "user-1",
		ClientOperationID:    &op1,
		CreationSubmissionID: &sub1,
		Type:                 "image",
		Status:               model.TaskStatusQueued,
	})
	if err != nil || rows != 1 {
		t.Fatalf("initial insert failed: rows=%d err=%v", rows, err)
	}

	// Duplicate (user_id, client_operation_id) is cleanly suppressed (RowsAffected == 0, nil error).
	rows, err = insertTargeted(&model.Task{
		ID:                   "task-2",
		UserID:               "user-1",
		ClientOperationID:    &op1,
		CreationSubmissionID: &sub2,
		Type:                 "image",
		Status:               model.TaskStatusQueued,
	})
	if err != nil || rows != 0 {
		t.Fatalf("expected suppressed client_op conflict, got rows=%d err=%v", rows, err)
	}

	// Colliding primary key ID must still return a real unique error.
	_, err = insertTargeted(&model.Task{
		ID:                   "task-1",
		UserID:               "user-1",
		ClientOperationID:    &op2,
		CreationSubmissionID: &sub2,
		Type:                 "image",
		Status:               model.TaskStatusQueued,
	})
	if err == nil || !isUniqueConstraint(err) {
		t.Fatalf("expected unique constraint error on duplicate PK id, got %v", err)
	}

	// Colliding creation_submission_id must still return a real unique error.
	_, err = insertTargeted(&model.Task{
		ID:                   "task-3",
		UserID:               "user-1",
		ClientOperationID:    &op3,
		CreationSubmissionID: &sub1,
		Type:                 "image",
		Status:               model.TaskStatusQueued,
	})
	if err == nil || !isUniqueConstraint(err) {
		t.Fatalf("expected unique constraint error on duplicate creation_submission_id, got %v", err)
	}
}
