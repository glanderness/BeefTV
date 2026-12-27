package app

import "infinite-canvas/backend/internal/generation"

func (s *Service) syncProviderTaskProgress(taskID string, responseBody []byte) {
	if s == nil {
		return
	}
	generation.SyncProviderTaskProgress(s.repo, taskID, responseBody)
}
