package task

import (
	"context"
	"errors"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/repository"
)

func TestRefreshManagedArtifactURLRefreshesExpiredAndTransientStatuses(t *testing.T) {
	_, db, _ := specializedSQLite(t, nil)
	repo := repository.New(db)
	if err := db.Create(&model.Task{ID: "refresh-task", UserID: "owner", ProjectID: "canvas-1", Type: "canvas_video", Status: model.TaskStatusSucceeded}).Error; err != nil {
		t.Fatal(err)
	}
	queryCalls := 0
	queryManaged := func(_ context.Context, task model.Task) (string, []beeftv.MediaOutput, bool, bool, error) {
		queryCalls++
		if task.ID != "refresh-task" {
			t.Fatalf("unexpected task id %q", task.ID)
		}
		return "completed", []beeftv.MediaOutput{{Kind: "video", URL: "https://fresh.example/video.mp4"}}, true, false, nil
	}

	for _, status := range []int{401, 403, 404, 410, 408, 429, 500, 502, 503} {
		queryCalls = 0
		url, refreshed, err := RefreshManagedArtifactURL(
			context.Background(), repo, queryManaged, "owner", "refresh-task:0", "video",
			&outbound.HTTPStatusError{StatusCode: status, Message: "远程资源下载失败"},
		)
		if err != nil || !refreshed || url != "https://fresh.example/video.mp4" || queryCalls != 1 {
			t.Fatalf("status %d: url=%q refreshed=%v err=%v calls=%d", status, url, refreshed, err, queryCalls)
		}
	}

	for _, status := range []int{400, 422} {
		queryCalls = 0
		url, refreshed, err := RefreshManagedArtifactURL(
			context.Background(), repo, queryManaged, "owner", "refresh-task:0", "video",
			&outbound.HTTPStatusError{StatusCode: status, Message: "远程资源下载失败"},
		)
		if err != nil || refreshed || url != "" || queryCalls != 0 {
			t.Fatalf("status %d must not refresh: url=%q refreshed=%v err=%v calls=%d", status, url, refreshed, err, queryCalls)
		}
	}

	queryErr := errors.New("lookup failed")
	url, refreshed, err := RefreshManagedArtifactURL(
		context.Background(), repo,
		func(context.Context, model.Task) (string, []beeftv.MediaOutput, bool, bool, error) {
			return "", nil, false, false, queryErr
		},
		"owner", "refresh-task:0", "video",
		&outbound.HTTPStatusError{StatusCode: 404, Message: "远程资源下载失败"},
	)
	if !errors.Is(err, queryErr) || refreshed || url != "" {
		t.Fatalf("lookup error = %v url=%q refreshed=%v", err, url, refreshed)
	}
}
