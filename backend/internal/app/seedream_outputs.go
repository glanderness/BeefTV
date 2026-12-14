package app

import (
	"context"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	localtask "infinite-canvas/backend/internal/task"
)

func (s *Service) prepareSeedreamOutputNodes(task model.Task) error {
	if localtask.SeedreamOutputRoot(task) == "" || task.ProjectID == "" {
		return nil
	}
	outputs, err := s.generationDeliverer().LoadedOutputs(task.ID)
	if err != nil {
		return err
	}
	ctx := s.beefTV.WithResolvedUserCredential(context.Background(), task.UserID, localtask.TaskTeamID(task))
	_, _, err = operations.PrepareVariableImageOutputNodes(s.repo, s.canvasDomain().WithContext(ctx), task, outputs)
	return err
}
