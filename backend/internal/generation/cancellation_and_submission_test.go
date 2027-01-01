package generation

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

func TestProviderCancellationUncertainMessageIsLocal(t *testing.T) {
	if got := providerCancellationUncertainMessage("取消请求结果不明确"); got != "取消请求结果不明确，取消状态待确认" {
		t.Fatalf("local cancellation message = %q", got)
	}
}

func TestRequestProviderCancellationOfficialManagedMediaTask(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "cancel.db")+"?_busy_timeout=5000"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Task{}, &model.RouteAttempt{}, &model.ImageSubmission{}); err != nil {
		t.Fatal(err)
	}
	repo := repository.New(db)
	identity := func(s string) (string, error) { return s, nil }
	resolveCfg := func(cfg Config) (Config, error) { return cfg, nil }

	t.Run("200-refunded-confirms-immediately-and-unlocks", func(t *testing.T) {
		var cancelHits atomic.Int32
		expectedRef := uuid.NewSHA1(uuid.NameSpaceOID, []byte("task-m-200:att-m-200")).String()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost || r.URL.Path != "/v1/media/tasks/"+expectedRef+"/cancel" || r.URL.Query().Get("media_type") != "video" {
				t.Errorf("unexpected cancel request: %s %s?%s", r.Method, r.URL.Path, r.URL.RawQuery)
				http.NotFound(w, r)
				return
			}
			cancelHits.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"task_ref":      expectedRef,
				"task_id":       "task_srv_200",
				"media_type":    "video",
				"status":        "failed",
				"usage_state":   "failed",
				"billing_state": "refunded",
				"outputs":       []any{},
			})
		}))
		defer srv.Close()

		pending := "pending"
		stale := "2027-01-01T06:32:46Z"
		taskRow := &model.Task{
			ID:                    "task-m-200",
			UserID:                "u-1",
			Type:                  "canvas_video",
			Status:                model.TaskStatusCancelled,
			RouteRun:              1,
			BeefUsageState:        &pending,
			BeefReconcileDeadline: &stale,
			InputJSON:             `{"mode":"video","config":{"baseUrl":"` + srv.URL + `","apiKey":"sk-test","credentialRef":"` + beeftv.CredentialRef + `","mediaProtocolVersion":"` + beeftv.MediaProtocolVersion + `","model":"minimax-h3-beeftv"}}`,
			CreatedAt:             time.Now(),
			UpdatedAt:             time.Now(),
		}
		if err := db.Create(taskRow).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.RouteAttempt{ID: "att-m-200", TaskID: taskRow.ID, RouteRun: 1, AttemptNumber: 1, ChannelID: beeftv.ChannelID}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.ImageSubmission{AttemptID: "att-m-200", TaskID: taskRow.ID, UserID: taskRow.UserID, QueryCipher: "retained"}).Error; err != nil {
			t.Fatal(err)
		}

		bindTaskCtx := func(ctx context.Context, _ model.Task) context.Context {
			return WithRuntime(ctx, Runtime{Endpoints: Endpoints{BeefTVVideoBaseURL: srv.URL}})
		}
		if err := RequestProviderCancellation(context.Background(), repo, taskRow, nil, identity, resolveCfg, bindTaskCtx, nil); err != nil {
			t.Fatalf("RequestProviderCancellation error: %v", err)
		}
		if cancelHits.Load() != 1 {
			t.Fatalf("cancelHits = %d, want 1", cancelHits.Load())
		}
		got, err := repo.Task(taskRow.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.ProviderCancelStatus != model.ProviderCancelStatusConfirmed {
			t.Fatalf("ProviderCancelStatus = %q, want confirmed", got.ProviderCancelStatus)
		}
		if got.BeefUsageState == nil || *got.BeefUsageState != "failed" || got.BeefBillingState == nil || *got.BeefBillingState != "refunded" {
			t.Fatalf("settlement not synced: usage=%v billing=%v", got.BeefUsageState, got.BeefBillingState)
		}
		if got.BeefReconcileDeadline != nil {
			t.Fatalf("expected stale deadline cleared, got %q", *got.BeefReconcileDeadline)
		}
		if got.MediaSettlementPending() {
			t.Fatal("expected cancelled+refunded task to no longer be settlement pending")
		}
	})

	t.Run("409-already-completed-keeps-pending-guard-for-recovery", func(t *testing.T) {
		expectedRef := uuid.NewSHA1(uuid.NameSpaceOID, []byte("task-m-409:att-m-409")).String()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/media/tasks/"+expectedRef+"/cancel" {
				t.Errorf("unexpected path %s", r.URL.Path)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"code":    "media_task_already_completed",
					"message": "already completed",
				},
			})
		}))
		defer srv.Close()

		pending := "pending"
		taskRow := &model.Task{
			ID:             "task-m-409",
			UserID:         "u-1",
			Type:           "canvas_video",
			Status:         model.TaskStatusCancelled,
			RouteRun:       1,
			BeefUsageState: &pending,
			InputJSON:      `{"mode":"video","config":{"baseUrl":"` + srv.URL + `","apiKey":"sk-test","credentialRef":"` + beeftv.CredentialRef + `","mediaProtocolVersion":"` + beeftv.MediaProtocolVersion + `","model":"minimax-h3-beeftv"}}`,
			CreatedAt:      time.Now(),
			UpdatedAt:      time.Now(),
		}
		if err := db.Create(taskRow).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.RouteAttempt{ID: "att-m-409", TaskID: taskRow.ID, RouteRun: 1, AttemptNumber: 1, ChannelID: beeftv.ChannelID}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.ImageSubmission{AttemptID: "att-m-409", TaskID: taskRow.ID, UserID: taskRow.UserID, QueryCipher: "retained"}).Error; err != nil {
			t.Fatal(err)
		}

		bindTaskCtx := func(ctx context.Context, _ model.Task) context.Context {
			return WithRuntime(ctx, Runtime{Endpoints: Endpoints{BeefTVVideoBaseURL: srv.URL}})
		}
		if err := RequestProviderCancellation(context.Background(), repo, taskRow, nil, identity, resolveCfg, bindTaskCtx, nil); err != nil {
			t.Fatalf("RequestProviderCancellation error: %v", err)
		}
		got, err := repo.Task(taskRow.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.ProviderCancelStatus != model.ProviderCancelStatusUncertain {
			t.Fatalf("ProviderCancelStatus = %q, want uncertain", got.ProviderCancelStatus)
		}
		if !got.MediaSettlementPending() {
			t.Fatal("expected pending settlement guard preserved so recovery downloads completed video")
		}
	})

	t.Run("409-pre-poll-seeds-pending-settlement-for-recovery", func(t *testing.T) {
		expectedRef := uuid.NewSHA1(uuid.NameSpaceOID, []byte("task-m-409-nil:att-m-409-nil")).String()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/media/tasks/"+expectedRef+"/cancel" {
				t.Errorf("unexpected path %s", r.URL.Path)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "media_task_already_completed", "message": "done"}})
		}))
		defer srv.Close()

		taskRow := &model.Task{
			ID:        "task-m-409-nil",
			UserID:    "u-1",
			Type:      "canvas_video",
			Status:    model.TaskStatusCancelled,
			RouteRun:  1,
			InputJSON: `{"mode":"video","config":{"baseUrl":"` + srv.URL + `","apiKey":"sk-test","credentialRef":"` + beeftv.CredentialRef + `","mediaProtocolVersion":"` + beeftv.MediaProtocolVersion + `","model":"minimax-h3-beeftv"}}`,
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		}
		if err := db.Create(taskRow).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.RouteAttempt{ID: "att-m-409-nil", TaskID: taskRow.ID, RouteRun: 1, AttemptNumber: 1, ChannelID: beeftv.ChannelID}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.ImageSubmission{AttemptID: "att-m-409-nil", TaskID: taskRow.ID, UserID: taskRow.UserID, QueryCipher: "retained", SendCount: 1}).Error; err != nil {
			t.Fatal(err)
		}
		bindTaskCtx := func(ctx context.Context, _ model.Task) context.Context {
			return WithRuntime(ctx, Runtime{Endpoints: Endpoints{BeefTVVideoBaseURL: srv.URL}})
		}
		if err := RequestProviderCancellation(context.Background(), repo, taskRow, nil, identity, resolveCfg, bindTaskCtx, nil); err != nil {
			t.Fatalf("RequestProviderCancellation error: %v", err)
		}
		got, err := repo.Task(taskRow.ID)
		if err != nil {
			t.Fatal(err)
		}
		if !got.MediaSettlementPending() {
			t.Fatalf("expected pre-poll 409 to seed pending settlement, got usage=%v billing=%v", got.BeefUsageState, got.BeefBillingState)
		}
	})

	t.Run("locally-queued-without-submission-is-noop", func(t *testing.T) {
		taskRow := &model.Task{
			ID:        "task-m-noop",
			UserID:    "u-1",
			Type:      "canvas_video",
			Status:    model.TaskStatusCancelled,
			InputJSON: `{"mode":"video","config":{"credentialRef":"` + beeftv.CredentialRef + `","model":"minimax-h3-beeftv"}}`,
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		}
		if err := db.Create(taskRow).Error; err != nil {
			t.Fatal(err)
		}
		if err := RequestProviderCancellation(context.Background(), repo, taskRow, nil, identity, resolveCfg, nil, nil); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		got, _ := repo.Task(taskRow.ID)
		if got.ProviderCancelStatus != "" {
			t.Fatalf("ProviderCancelStatus = %q, want empty for unsubmitted local task", got.ProviderCancelStatus)
		}
	})
}
