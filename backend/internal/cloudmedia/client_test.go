package cloudmedia

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/kernel"
)

func TestClientTeamHeaderMatchesBodyAndGetQuota(t *testing.T) {
	t.Run("team request sets header and body team_id identically", func(t *testing.T) {
		var seenHeader string
		var seenBodyTeam string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seenHeader = r.Header.Get(beeftv.TeamIDHeader)
			switch r.URL.Path {
			case "/v1/beeftv/media/edit":
				var req EditRequest
				_ = json.NewDecoder(r.Body).Decode(&req)
				seenBodyTeam = req.TeamID
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusAccepted)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"success": true,
					"data":    JobResponse{JobID: "mjob_1", Status: JobStatusQueued},
				})
			case "/v1/beeftv/media/quota":
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"success": true,
					"data": map[string]any{
						"eligible":                   true,
						"plan_code":                  "studio",
						"plan_name":                  "Studio",
						"plan_status":                "active",
						"space_type":                 "team",
						"team_id":                    "team_99",
						"usage_month":                "2026-12",
						"included_minutes_limit":     300,
						"included_minutes_used":      12.5,
						"included_minutes_remaining": 287.5,
						"overage_minutes_used":       0,
						"pricing": map[string]any{
							"compose_standard_cny_per_min":  0.25,
							"compose_top_speed_cny_per_min": 0.65,
							"edit_cny_per_min":              0.15,
							"transcribe_cny_per_min":        0.15,
						},
					},
				})
			}
		}))
		defer srv.Close()

		c := NewClient(nil, WithAllowUnsafeTestURLs(true), WithPollIntervals(time.Millisecond))
		cred := beeftv.Credential{APIKey: "sk-1", BaseURL: srv.URL, ActiveTeamID: "team_99"}
		job, err := c.SubmitEdit(context.Background(), cred, EditRequest{RequestID: "r1", Operation: OpLabel, SHA256: testSHA1})
		if err != nil {
			t.Fatalf("SubmitEdit: %v", err)
		}
		if job.JobID != "mjob_1" || seenHeader != "team_99" || seenBodyTeam != "team_99" {
			t.Fatalf("team mismatch: job=%+v header=%q body=%q", job, seenHeader, seenBodyTeam)
		}

		quota, err := c.GetQuota(context.Background(), cred)
		if err != nil {
			t.Fatalf("GetQuota: %v", err)
		}
		if !quota.Eligible || quota.TeamID != "team_99" || quota.Pricing.ComposeStandardCNYPerMin != 0.25 {
			t.Fatalf("unexpected quota: %+v", quota)
		}
	})

	t.Run("personal request omits team header and body team_id", func(t *testing.T) {
		var hasHeader bool
		var seenBodyTeam string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, hasHeader = r.Header[beeftv.TeamIDHeader]
			var req EditRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			seenBodyTeam = req.TeamID
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_p"}})
		}))
		defer srv.Close()

		c := NewClient(nil, WithAllowUnsafeTestURLs(true))
		cred := beeftv.Credential{APIKey: "sk-1", BaseURL: srv.URL}
		if _, err := c.SubmitEdit(context.Background(), cred, EditRequest{RequestID: "r1", TeamID: "should_be_cleared", Operation: OpLabel, SHA256: testSHA1}); err != nil {
			t.Fatalf("SubmitEdit personal: %v", err)
		}
		if hasHeader || seenBodyTeam != "" {
			t.Fatalf("personal call leaked team: hasHeader=%v bodyTeam=%q", hasHeader, seenBodyTeam)
		}
	})
}

func TestClientBlocksRedirectsToleratesTransient5xxCancelsAndMapsFailure(t *testing.T) {
	t.Run("redirects are blocked", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://example.com/evil", http.StatusFound)
		}))
		defer srv.Close()

		c := NewClient(nil, WithAllowUnsafeTestURLs(true))
		_, err := c.GetQuota(context.Background(), beeftv.Credential{APIKey: "sk-1", BaseURL: srv.URL})
		if err == nil {
			t.Fatal("expected redirect error")
		}
	})

	t.Run("transient 502 recovers during WaitForJob", func(t *testing.T) {
		var polls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := polls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			if n <= 2 {
				w.WriteHeader(http.StatusBadGateway)
				_, _ = w.Write([]byte(`{"success":false,"code":"upstream_busy","message":"busy"}`))
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:   "mjob_ok",
					Status:  JobStatusSucceeded,
					Outputs: []OutputBlob{{ObjectKey: "sync/mps-out/v1/u1/mjob_ok/out.mp4", DownloadURL: "https://cos.example/out.mp4"}},
				},
			})
		}))
		defer srv.Close()

		c := NewClient(nil, WithAllowUnsafeTestURLs(true), WithPollIntervals(time.Millisecond))
		job, err := c.WaitForJob(context.Background(), beeftv.Credential{APIKey: "sk-1", BaseURL: srv.URL}, "mjob_ok", nil)
		if err != nil {
			t.Fatalf("WaitForJob failed after transient 502: %v", err)
		}
		if job.Status != JobStatusSucceeded || polls.Load() != 3 {
			t.Fatalf("unexpected job/polls: status=%q polls=%d", job.Status, polls.Load())
		}
	})

	t.Run("context cancel stops polling immediately", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data":    JobResponse{JobID: "mjob_wait", Status: JobStatusProcessing, Progress: 10},
			})
		}))
		defer srv.Close()

		c := NewClient(nil, WithAllowUnsafeTestURLs(true), WithPollIntervals(200*time.Millisecond))
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
		defer cancel()
		_, err := c.WaitForJob(ctx, beeftv.Credential{APIKey: "sk-1", BaseURL: srv.URL}, "mjob_wait", nil)
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("expected context.DeadlineExceeded, got %v", err)
		}
	})

	t.Run("failed job maps error_code and error_message", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:        "mjob_fail",
					Status:       JobStatusFailed,
					ErrorCode:    "mps_encode_failed",
					ErrorMessage: "编码分辨率超限",
				},
			})
		}))
		defer srv.Close()

		c := NewClient(nil, WithAllowUnsafeTestURLs(true), WithPollIntervals(time.Millisecond))
		_, err := c.WaitForJob(context.Background(), beeftv.Credential{APIKey: "sk-1", BaseURL: srv.URL}, "mjob_fail", nil)
		var appErr *kernel.AppError
		if !errors.As(err, &appErr) {
			t.Fatalf("expected *kernel.AppError, got %T (%v)", err, err)
		}
		if appErr.Reason != "mps_encode_failed" || appErr.Message != "编码分辨率超限" {
			t.Fatalf("unexpected mapped error: %+v", appErr)
		}
	})
}
