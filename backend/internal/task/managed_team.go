package task

import (
	"context"
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
)

// TaskTeamID returns the durable admission-time team ID stored on task.TeamID,
// falling back to the legacy snapshotted managedTeamId inside InputJSON when empty.
func TaskTeamID(task model.Task) string {
	if teamID := strings.TrimSpace(task.TeamID); teamID != "" {
		return teamID
	}
	return ManagedTeamIDFromInput(task.InputJSON)
}

func resolveAdmissionTeamID(ctx context.Context, inputJSON string) string {
	if cred, ok := beeftv.RequestCredentialFromContext(ctx); ok {
		return strings.TrimSpace(cred.ActiveTeamID)
	}
	return ManagedTeamIDFromInput(inputJSON)
}

// ManagedTeamIDFromTasks returns the first non-empty team ID across tasks.
func ManagedTeamIDFromTasks(tasks []model.Task) string {
	for _, t := range tasks {
		if teamID := TaskTeamID(t); teamID != "" {
			return teamID
		}
	}
	return ""
}

// ManagedTeamIDFromInput extracts the active Studio team ID snapshotted at
// submission time from either top-level `managedTeamId` or `config.managedTeamId`
// inside a persisted Task.InputJSON payload.
func ManagedTeamIDFromInput(inputJSON string) string {
	trimmed := strings.TrimSpace(inputJSON)
	if trimmed == "" {
		return ""
	}
	var parsed struct {
		ManagedTeamID string `json:"managedTeamId"`
		Config        struct {
			ManagedTeamID string `json:"managedTeamId"`
		} `json:"config"`
	}
	if json.Unmarshal([]byte(trimmed), &parsed) != nil {
		return ""
	}
	if teamID := strings.TrimSpace(parsed.Config.ManagedTeamID); teamID != "" {
		return teamID
	}
	return strings.TrimSpace(parsed.ManagedTeamID)
}
