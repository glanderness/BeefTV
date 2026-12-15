package task

import (
	"context"
	"errors"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

var errStoreRequired = errors.New("task store is required")

type repoStore struct{ repo *repository.Repository }

func NewStore(repo *repository.Repository) Store {
	return repoStore{repo: repo}
}

func (s repoStore) require() error {
	if s.repo == nil {
		return kernel.WrapAppError(kernel.CodeInternal, "任务服务不可用", errStoreRequired)
	}
	return nil
}

func (s repoStore) TaskForUser(userID, id string) (*model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.TaskForUser(userID, id)
}

func (s repoStore) TaskByClientOperation(userID, key string) (*model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.TaskByClientOperation(userID, key)
}

func (s repoStore) ActiveTaskCount(userID string) (int64, error) {
	if err := s.require(); err != nil {
		return 0, err
	}
	return s.repo.ActiveTaskCountForUser(userID)
}

func (s repoStore) CreateWithLimit(task *model.Task, limit int) error {
	if err := s.require(); err != nil {
		return err
	}
	return s.repo.CreateTaskWithActiveLimit(task, limit)
}

func (s repoStore) Retry(userID string, prepared *model.Task, limit int) (*model.Task, error) {
	return s.RetryContext(context.Background(), userID, prepared, limit)
}

func (s repoStore) RetryContext(ctx context.Context, userID string, prepared *model.Task, limit int) (*model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.WithContext(ctx).RetryTask(userID, prepared, limit)
}

func (s repoStore) RetryWithExpectedInput(userID string, prepared *model.Task, limit int, expectedInputJSON string) (*model.Task, error) {
	return s.RetryWithExpectedInputContext(context.Background(), userID, prepared, limit, expectedInputJSON)
}

func (s repoStore) RetryWithExpectedInputContext(ctx context.Context, userID string, prepared *model.Task, limit int, expectedInputJSON string) (*model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.WithContext(ctx).RetryTaskWithExpectedInput(userID, prepared, limit, expectedInputJSON)
}

func (s repoStore) CancelIfStatus(userID, id string, expected model.TaskStatus, now time.Time) (bool, error) {
	if err := s.require(); err != nil {
		return false, err
	}
	return s.repo.CancelTaskIfStatus(userID, id, expected, now)
}

func (s repoStore) StopRecoveryIfFailed(userID, id string, now time.Time) (bool, error) {
	if err := s.require(); err != nil {
		return false, err
	}
	return s.repo.StopTaskRecoveryIfFailed(userID, id, now)
}

func (s repoStore) List(userID string, limit int, projectID string, activeOnly bool) ([]model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.Tasks(userID, limit, projectID, activeOnly)
}

func (s repoStore) ListByIDs(userID string, ids []string) ([]model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.TasksByIDsForUser(userID, ids)
}

func (s repoStore) ListActiveCandidatesAfter(userID string, projectID string, beforeCreatedAt *time.Time, beforeID string, limit int) ([]model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.ActiveCandidateTasksAfter(userID, projectID, beforeCreatedAt, beforeID, limit)
}

func (s repoStore) EvidenceReadable() bool {
	if s.repo == nil {
		return false
	}
	return s.repo.EvidenceReadable()
}

func (s repoStore) ListTerminalForUnreadableEvidenceAfter(userID string, projectID string, beforeCreatedAt *time.Time, beforeID string, limit int) ([]model.Task, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.TerminalTasksForUnreadableEvidenceAfter(userID, projectID, beforeCreatedAt, beforeID, limit)
}

func (s repoStore) Logs(userID, id string) ([]model.TaskLog, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.TaskLogs(userID, id)
}

func (s repoStore) LatestProviderRequestID(taskID string) (string, error) {
	if err := s.require(); err != nil {
		return "", err
	}
	return s.repo.LatestProviderRequestIDForTask(taskID)
}

func (s repoStore) LatestProviderRequestIDs(taskIDs []string) (map[string]string, error) {
	if err := s.require(); err != nil {
		return nil, err
	}
	return s.repo.LatestProviderRequestIDsForTasks(taskIDs)
}
