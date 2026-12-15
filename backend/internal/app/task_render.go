package app

import (
	"context"

	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
)

const timelineRenderFileName = localtask.TimelineRenderFileName

func timelineRenderArtifactIdentity(taskID string) string {
	return localtask.TimelineRenderArtifactIdentity(taskID)
}

func (w *taskWorkerCoordinator) processTimelineRender(task *model.Task, ctx context.Context) error {
	s := w.service
	ctx = s.beefTV.WithResolvedUserCredential(ctx, task.UserID, localtask.TaskTeamID(*task))
	return localtask.ProcessTimelineRender(ctx, s.repo, s.resourceDomain(), s.nativeRenderer, s.DeliverSucceededTask, s.logInfo, task)
}
