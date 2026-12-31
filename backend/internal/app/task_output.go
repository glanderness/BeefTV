package app

import (
	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
)

type TaskSummary = localtask.Summary

func taskSummariesForOutput(tasks []model.Task) []TaskSummary {
	return localtask.SummariesForOutput(tasks)
}

func taskSummaryForOutput(task model.Task) TaskSummary {
	return localtask.SummaryForOutput(task)
}

func taskForOutput(task model.Task) *model.Task {
	return localtask.TaskForOutput(task)
}

func publicTaskInputJSON(raw string) string {
	return localtask.PublicTaskInputJSON(raw)
}
