package app

import (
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
	_, _, err = operations.PrepareVariableImageOutputNodes(s.repo, s.canvasDomain(), task, outputs)
	return err
}
