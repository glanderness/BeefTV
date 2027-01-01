package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
)

func TestBeefTVVideoSettlementPendingThenFailed(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	svc, db := openDBRuntimeMatrix(t, t.TempDir())
	defer closeDBRuntimeMatrix(t, svc, db)

	var polls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/v1/videos/vid-settle-1" {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != "/v1/video/generations/vid-settle-1" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		call := polls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if call == 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":                 "vid-settle-1",
				"status":             "FAILURE",
				"usage_state":        "pending",
				"reconcile_deadline": "2026-04-20T12:00:00Z",
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":          "vid-settle-1",
			"status":      "FAILURE",
			"usage_state": "failed",
		})
	}))
	defer gateway.Close()

	inputJSON, err := json.Marshal(canvasGenerationInput{
		Mode:   "video",
		Prompt: "test video",
		Config: providerConfig{
			BaseURL:       gateway.URL,
			APIKey:        "test-key",
			Model:         "seedance-2.0",
			InterfaceType: "newapi",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	task := model.Task{
		ID:                "beef-video-settle",
		UserID:            "local",
		Type:              "canvas_video",
		Status:            model.TaskStatusFailed,
		ProviderRequestID: "vid-settle-1",
		InputJSON:         string(inputJSON),
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}

	ctx := generation.WithEndpoints(context.Background(), generation.Endpoints{BeefTVVideoBaseURL: gateway.URL})
	_ = svc.recoverFailedVideo(ctx, task)

	first, err := svc.Task("local", task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if first.BeefUsageState == nil || *first.BeefUsageState != "pending" {
		t.Fatalf("BeefUsageState = %v, want pending", first.BeefUsageState)
	}
	if first.NextPollAt == nil {
		t.Fatalf("expected NextPollAt to be scheduled while usage_state is pending")
	}
	if first.Outcome == nil || first.Outcome.Phase != "failed" || first.Outcome.Regenerate != "blocked" || first.Outcome.Reason != "settlement_pending" || first.Outcome.ReconcileDeadline != "2026-04-20T12:00:00Z" {
		t.Fatalf("first outcome = %+v", first.Outcome)
	}

	_ = svc.recoverFailedVideo(ctx, *first)

	second, err := svc.Task("local", task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if second.BeefUsageState == nil || *second.BeefUsageState != "failed" {
		t.Fatalf("BeefUsageState = %v, want failed", second.BeefUsageState)
	}
	if second.BeefReconcileDeadline != nil {
		t.Fatalf("expected BeefReconcileDeadline cleared, got %v", *second.BeefReconcileDeadline)
	}
	if second.NextPollAt != nil {
		t.Fatalf("expected NextPollAt cleared once usage_state settled, got %v", second.NextPollAt)
	}
	if second.Outcome == nil || second.Outcome.Phase != "failed" || second.Outcome.Regenerate != "allowed" || second.Outcome.Reason != "no_result" {
		t.Fatalf("second outcome = %+v", second.Outcome)
	}
}

func TestBeefTVImageJobSettlementPendingRefundedAndAbsent(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")

	t.Run("pending-to-refunded", func(t *testing.T) {
		s, db, _, _ := creationTestService(t)
		var polls atomic.Int32
		gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != "/v1/images/jobs/job-img-1" {
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				w.WriteHeader(http.StatusNotFound)
				return
			}
			call := polls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			if call == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id":                 "job-img-1",
					"status":             "failed",
					"billing_state":      "",
					"reconcile_deadline": "2026-04-20T15:00:00Z",
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":            "job-img-1",
				"status":        "failed",
				"billing_state": "refunded",
			})
		}))
		defer gateway.Close()

		inputJSON, _ := json.Marshal(canvasGenerationInput{
			Mode: "image",
			Config: providerConfig{
				BaseURL: gateway.URL,
				APIKey:  "test-key",
				Model:   "gpt-image-1",
			},
		})
		task := model.Task{
			ID:         "beef-img-pending",
			UserID:     "user",
			Type:       "canvas_image",
			Status:     model.TaskStatusFailed,
			Stage:      "submission_unknown",
			ImageJobID: "job-img-1",
			InputJSON:  string(inputJSON),
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}

		ctx := generation.WithEndpoints(context.Background(), generation.Endpoints{BeefTVVideoBaseURL: gateway.URL})
		if err := s.recoverFailedImage(ctx, task); err != nil {
			t.Fatal(err)
		}
		first, err := s.Task("user", task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if first.BeefBillingState == nil || *first.BeefBillingState != "" {
			t.Fatalf("BeefBillingState = %v, want empty string", first.BeefBillingState)
		}
		if first.NextPollAt == nil {
			t.Fatalf("expected NextPollAt scheduled while billing_state is empty string")
		}
		if first.Outcome == nil || first.Outcome.Phase != "failed" || first.Outcome.Regenerate != "blocked" || first.Outcome.Reason != "settlement_pending" || first.Outcome.ReconcileDeadline != "2026-04-20T15:00:00Z" {
			t.Fatalf("first outcome = %+v", first.Outcome)
		}

		if err := s.recoverFailedImage(ctx, *first); err != nil {
			t.Fatal(err)
		}
		second, err := s.Task("user", task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if second.BeefBillingState == nil || *second.BeefBillingState != "refunded" {
			t.Fatalf("BeefBillingState = %v, want refunded", second.BeefBillingState)
		}
		if second.NextPollAt != nil {
			t.Fatalf("expected NextPollAt cleared once billing_state settled, got %v", second.NextPollAt)
		}
		if second.Outcome == nil || second.Outcome.Phase != "failed" || second.Outcome.Regenerate != "allowed" || second.Outcome.Reason != "result_unrecoverable" {
			t.Fatalf("second outcome = %+v", second.Outcome)
		}
	})

	t.Run("settled-unrecoverable", func(t *testing.T) {
		s, db, _, _ := creationTestService(t)
		gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":            "job-img-2",
				"status":        "completed",
				"billing_state": "settled",
			})
		}))
		defer gateway.Close()

		inputJSON, _ := json.Marshal(canvasGenerationInput{
			Mode: "image",
			Config: providerConfig{
				BaseURL: gateway.URL,
				APIKey:  "test-key",
				Model:   "gpt-image-1",
			},
		})
		task := model.Task{
			ID:         "beef-img-settled",
			UserID:     "user",
			Type:       "canvas_image",
			Status:     model.TaskStatusFailed,
			Stage:      "submission_unknown",
			ImageJobID: "job-img-2",
			InputJSON:  string(inputJSON),
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}

		ctx := generation.WithEndpoints(context.Background(), generation.Endpoints{BeefTVVideoBaseURL: gateway.URL})
		if err := s.recoverFailedImage(ctx, task); err != nil {
			t.Fatal(err)
		}
		got, err := s.Task("user", task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.Outcome == nil || got.Outcome.Phase != "failed" || got.Outcome.Regenerate != "confirm" || got.Outcome.Reason != "charged_result_unrecoverable" {
			t.Fatalf("settled unrecoverable outcome = %+v", got.Outcome)
		}
	})

	t.Run("billing-state-absent-fallback", func(t *testing.T) {
		s, db, _, _ := creationTestService(t)
		gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "job-img-3",
				"status": "failed",
			})
		}))
		defer gateway.Close()

		inputJSON, _ := json.Marshal(canvasGenerationInput{
			Mode: "image",
			Config: providerConfig{
				BaseURL: gateway.URL,
				APIKey:  "test-key",
				Model:   "gpt-image-1",
			},
		})
		task := model.Task{
			ID:         "beef-img-absent",
			UserID:     "user",
			Type:       "canvas_image",
			Status:     model.TaskStatusFailed,
			Stage:      "submission_unknown",
			ImageJobID: "job-img-3",
			InputJSON:  string(inputJSON),
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}

		ctx := generation.WithEndpoints(context.Background(), generation.Endpoints{BeefTVVideoBaseURL: gateway.URL})
		if err := s.recoverFailedImage(ctx, task); err != nil {
			t.Fatal(err)
		}
		got, err := s.Task("user", task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.BeefBillingState != nil {
			t.Fatalf("expected BeefBillingState to remain nil when billing_state key is absent, got %q", *got.BeefBillingState)
		}
		if got.NextPollAt != nil {
			t.Fatalf("expected NextPollAt to be nil when billing_state key is absent")
		}
		if got.Outcome == nil || got.Outcome.Phase != "failed" || got.Outcome.Regenerate != "confirm" {
			t.Fatalf("absent billing_state fallback outcome = %+v", got.Outcome)
		}
	})
}

func TestBeefTVCancelledVideoPendingSettlementRecoversAndUnlocks(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")

	t.Run("cancelled-queued-clears-deadline-then-refunded-unlocks", func(t *testing.T) {
		svc, db := openDBRuntimeMatrix(t, t.TempDir())
		defer closeDBRuntimeMatrix(t, svc, db)

		var polls atomic.Int32
		gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet && r.URL.Path == "/v1/videos/vid-cancel-unlock" {
				http.NotFound(w, r)
				return
			}
			if r.Method != http.MethodGet || r.URL.Path != "/v1/video/generations/vid-cancel-unlock" {
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if polls.Add(1) == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id":          "vid-cancel-unlock",
					"status":      "QUEUED",
					"usage_state": "pending",
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":          "vid-cancel-unlock",
				"status":      "FAILURE",
				"usage_state": "failed",
			})
		}))
		defer gateway.Close()

		inputJSON, _ := json.Marshal(canvasGenerationInput{
			Mode:   "video",
			Prompt: "cancelled h3 task",
			Config: providerConfig{
				BaseURL:       gateway.URL,
				APIKey:        "test-key",
				Model:         "minimax-h3-beeftv",
				InterfaceType: "newapi",
			},
		})
		pending := "pending"
		staleDeadline := "2027-01-01T06:32:46Z"
		now := time.Now()
		task := model.Task{
			ID:                    "beef-video-cancelled-unlock",
			UserID:                "local",
			Type:                  "canvas_video",
			Status:                model.TaskStatusCancelled,
			Stage:                 "任务已取消",
			ProviderRequestID:     "vid-cancel-unlock",
			BeefUsageState:        &pending,
			BeefReconcileDeadline: &staleDeadline,
			InputJSON:             string(inputJSON),
			CreatedAt:             now,
			UpdatedAt:             now,
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}

		candidates, err := svc.repo.FailedVideosForRecovery("", 8)
		if err != nil || len(candidates) != 1 || candidates[0].ID != task.ID {
			t.Fatalf("cancelled pending video missing from FailedVideosForRecovery: candidates=%+v err=%v", candidates, err)
		}

		ctx := generation.WithEndpoints(context.Background(), generation.Endpoints{BeefTVVideoBaseURL: gateway.URL})
		_ = svc.recoverFailedVideo(ctx, task)

		first, err := svc.Task("local", task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if first.BeefReconcileDeadline != nil {
			t.Fatalf("expected stale BeefReconcileDeadline cleared on QUEUED poll, got %q", *first.BeefReconcileDeadline)
		}
		if first.NextPollAt == nil || !first.MediaSettlementPending() {
			t.Fatalf("expected cancelled pending video to continue polling: nextPoll=%v usage=%v", first.NextPollAt, first.BeefUsageState)
		}
		if first.Outcome == nil || first.Outcome.Regenerate != "blocked" {
			t.Fatalf("expected blocked while queued, got %+v", first.Outcome)
		}

		_ = svc.recoverFailedVideo(ctx, *first)

		second, err := svc.Task("local", task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if second.BeefUsageState == nil || *second.BeefUsageState != "failed" {
			t.Fatalf("BeefUsageState = %v, want failed", second.BeefUsageState)
		}
		if second.NextPollAt != nil {
			t.Fatalf("expected NextPollAt cleared once refunded, got %v", second.NextPollAt)
		}
		if second.Outcome == nil || second.Outcome.Regenerate != "allowed" {
			t.Fatalf("expected unlocked outcome after refund, got %+v", second.Outcome)
		}
	})

	t.Run("cancelled-completed-recovers-paid-video", func(t *testing.T) {
		svc, db := openDBRuntimeMatrix(t, t.TempDir())
		defer closeDBRuntimeMatrix(t, svc, db)

		var gateway *httptest.Server
		gateway = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v1/videos/vid-cancel-paid":
				http.NotFound(w, r)
			case "/v1/video/generations/vid-cancel-paid":
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id":          "vid-cancel-paid",
					"status":      "SUCCESS",
					"usage_state": "completed",
					"url":         gateway.URL + "/files/paid.mp4",
				})
			case "/files/paid.mp4":
				w.Header().Set("Content-Type", "video/mp4")
				_, _ = w.Write([]byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"))
			default:
				http.NotFound(w, r)
			}
		}))
		defer gateway.Close()

		inputJSON, _ := json.Marshal(canvasGenerationInput{
			Mode:   "video",
			Prompt: "paid video after cancel",
			Config: providerConfig{
				BaseURL:       gateway.URL,
				APIKey:        "test-key",
				Model:         "minimax-h3-beeftv",
				InterfaceType: "newapi",
			},
		})
		pending := "pending"
		staleDeadline := "2027-01-01T06:32:46Z"
		now := time.Now()
		task := model.Task{
			ID:                    "beef-video-cancelled-paid",
			UserID:                "local",
			Type:                  "canvas_video",
			Status:                model.TaskStatusCancelled,
			Stage:                 "任务已取消",
			ProviderRequestID:     "vid-cancel-paid",
			BeefUsageState:        &pending,
			BeefReconcileDeadline: &staleDeadline,
			InputJSON:             string(inputJSON),
			CreatedAt:             now,
			UpdatedAt:             now,
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}

		ctx := generation.WithEndpoints(context.Background(), generation.Endpoints{BeefTVVideoBaseURL: gateway.URL})
		if err := svc.recoverFailedVideo(ctx, task); err != nil {
			t.Fatalf("recoverFailedVideo returned error: %v", err)
		}

		got, err := svc.Task("local", task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.Status != model.TaskStatusSucceeded {
			t.Fatalf("status = %s, want succeeded (paid video must be delivered)", got.Status)
		}
		if got.BeefUsageState == nil || *got.BeefUsageState != "completed" {
			t.Fatalf("BeefUsageState = %v, want completed", got.BeefUsageState)
		}
		if got.BeefReconcileDeadline != nil {
			t.Fatalf("expected BeefReconcileDeadline cleared on completion, got %q", *got.BeefReconcileDeadline)
		}
		if got.ResultJSON == "" {
			t.Fatalf("expected recovered video result in ResultJSON")
		}
	})

	t.Run("cancelled-download-error-preserves-pending-and-fences-lease", func(t *testing.T) {
		svc, db := openDBRuntimeMatrix(t, t.TempDir())
		defer closeDBRuntimeMatrix(t, svc, db)

		pending := "pending"
		reserved := "reserved"
		stale := "2027-01-01T06:32:46Z"
		now := time.Now()
		task := model.Task{
			ID:                    "beef-video-fence-01",
			UserID:                "local",
			Type:                  "canvas_video",
			Status:                model.TaskStatusCancelled,
			ProviderCancelStatus:  model.ProviderCancelStatusRequested,
			BeefUsageState:        &pending,
			BeefBillingState:      &reserved,
			BeefReconcileDeadline: &stale,
			CreatedAt:             now,
			UpdatedAt:             now,
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}

		// Completed/settled writes from observers/polls must NOT drop pending on cancelled rows,
		// while still clearing the stale reconcile deadline.
		completed := "completed"
		settled := "settled"
		empty := ""
		if err := svc.repo.UpdateTaskBeefVideoSettlement(task.ID, &completed, &empty); err != nil {
			t.Fatal(err)
		}
		if err := svc.repo.UpdateTaskBeefImageSettlement(task.ID, &settled, &empty); err != nil {
			t.Fatal(err)
		}
		afterPoll, err := svc.repo.Task(task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if afterPoll.BeefReconcileDeadline != nil {
			t.Fatalf("expected stale deadline cleared, got %q", *afterPoll.BeefReconcileDeadline)
		}
		if !afterPoll.MediaSettlementPending() {
			t.Fatalf("cancelled task lost pending guard on observer/poll write: usage=%v billing=%v", afterPoll.BeefUsageState, afterPoll.BeefBillingState)
		}

		// Active manual-recovery lease must NOT be wiped by UpdateTaskProviderCancellation.
		if err := svc.repo.ClaimFailedTaskProviderRecovery(task.ID, "local", "manual-recovery:test-1", time.Minute); err != nil {
			t.Fatal(err)
		}
		if err := svc.repo.UpdateTaskProviderCancellation(task.ID, model.ProviderCancelStatusRequested, model.ProviderCancelStatusUncertain, "busy", nil, nil); err != nil {
			t.Fatal(err)
		}
		afterCancelUpdate, _ := svc.repo.Task(task.ID)
		if afterCancelUpdate.LeaseOwner != "manual-recovery:test-1" {
			t.Fatalf("UpdateTaskProviderCancellation clobbered recovery lease: %q", afterCancelUpdate.LeaseOwner)
		}

		// SaveTaskCompletion atomically settles BOTH usage_state and billing_state on commit.
		afterCancelUpdate.Status = model.TaskStatusSucceeded
		afterCancelUpdate.ResultJSON = `{"videos":["ok.mp4"]}`
		if err := svc.repo.SaveTaskCompletion(afterCancelUpdate, model.TaskStatusCancelled, nil); err != nil {
			t.Fatal(err)
		}
		done, _ := svc.repo.Task(task.ID)
		if done.MediaSettlementPending() || done.BeefUsageState == nil || *done.BeefUsageState != "completed" || done.BeefBillingState == nil || *done.BeefBillingState != "settled" {
			t.Fatalf("SaveTaskCompletion did not atomically settle both states: usage=%v billing=%v", done.BeefUsageState, done.BeefBillingState)
		}
	})
}
