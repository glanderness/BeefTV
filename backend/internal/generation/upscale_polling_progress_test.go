package generation

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

type recordingStagePort struct {
	stages []string
}

func (p *recordingStagePort) SetStage(_ context.Context, stage string) error {
	p.stages = append(p.stages, stage)
	return nil
}

func TestFormatCloudProgressStage(t *testing.T) {
	for _, tc := range []struct {
		base, raw, want string
	}{
		{"超分处理中", "45%", "超分处理中 · 45%"},
		{"超分处理中", " 80 ", "超分处理中 · 80%"},
		{"超分处理中", "0%", "超分处理中"},
		{"超分处理中", "100%", "超分处理中"},
		{"超分处理中", "", "超分处理中"},
		{"超分处理中", "invalid", "超分处理中"},
	} {
		if got := FormatCloudProgressStage(tc.base, tc.raw); got != tc.want {
			t.Fatalf("FormatCloudProgressStage(%q, %q) = %q, want %q", tc.base, tc.raw, got, tc.want)
		}
	}
}

func TestRunVideoPollLoopSurvivesPastOneHourWhenServerIsAliveAndBacksOff(t *testing.T) {
	clock := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	var sleeps []time.Duration
	polls := 0
	policy := VideoPollPolicy{
		QueryStage:           "正在确认超分结果",
		InitialDelay:         0,
		Interval:             5 * time.Second,
		MaxInterval:          30 * time.Second,
		AliveMaxDuration:     6 * time.Hour,
		MaxTransientFailures: 12,
		RetryTransient:       true,
		Now:                  func() time.Time { return clock },
		Sleep: func(_ context.Context, d time.Duration) error {
			sleeps = append(sleeps, d)
			clock = clock.Add(d)
			return nil
		},
		Notify: func(context.Context, string, VideoPollEvent, error) {},
	}
	res, err := RunVideoPollLoop(context.Background(), "task-long", policy, func(_ context.Context) (VideoPollOutcome, error) {
		polls++
		if clock.Sub(time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)) >= 65*time.Minute {
			return VideoPollOutcome{Done: true, Result: map[string]any{"ok": true}}, nil
		}
		return VideoPollOutcome{Done: false}, nil
	})
	if err != nil {
		t.Fatalf("expected long-running server-alive task to succeed past 1h, got: %v", err)
	}
	if res["ok"] != true {
		t.Fatalf("unexpected result: %#v", res)
	}
	if len(sleeps) == 0 || sleeps[0] != 5*time.Second || sleeps[len(sleeps)-1] != 30*time.Second {
		t.Fatalf("expected progressive backoff from 5s to 30s, first=%v last=%v", sleeps[0], sleeps[len(sleeps)-1])
	}

	// Dead server stops quickly at MaxTransientFailures instead of waiting hours.
	failPolls := 0
	_, err = RunVideoPollLoop(context.Background(), "task-dead", policy, func(_ context.Context) (VideoPollOutcome, error) {
		failPolls++
		return VideoPollOutcome{}, HTTPError{StatusCode: http.StatusServiceUnavailable, Body: `{"error":"down"}`}
	})
	if err == nil || failPolls != 12 {
		t.Fatalf("expected fast fail after 12 transient errors, polls=%d err=%v", failPolls, err)
	}

	// Immediate terminal failure never retries.
	terminalErr := errors.New("terminal_failure")
	termPolls := 0
	_, err = RunVideoPollLoop(context.Background(), "task-fail", policy, func(_ context.Context) (VideoPollOutcome, error) {
		termPolls++
		return VideoPollOutcome{}, terminalErr
	})
	if !errors.Is(err, terminalErr) || termPolls != 1 {
		t.Fatalf("expected immediate stop on terminal error, polls=%d err=%v", termPolls, err)
	}
}

func TestQueryUpscaleResultFormatsServerProgressStage(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	body := `{"task_id":"up_1","model":"tencent-video-enhance-real","media_type":"video","status":"in_progress","progress":45}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	defer srv.Close()
	stages := &recordingStagePort{}
	runtime := taskRuntime(func(r *Runtime) {
		r.Endpoints.BeefTVVideoBaseURL = srv.URL
		r.Stages = stages
	})
	input := Input{
		Mode:   "video",
		Config: Config{BaseURL: srv.URL, APIKey: "k", Model: "tencent-video-enhance-real", InterfaceType: "newapi"},
	}
	res, status, err := QueryUpscaleResult(WithRuntime(context.Background(), runtime), input, "up_1")
	if err != nil || res != nil || status != "in_progress" {
		t.Fatalf("unexpected query outcome: res=%v status=%q err=%v", res, status, err)
	}
	// Legacy string percentage format remains supported.
	body = `{"task_id":"up_1","model":"tencent-video-enhance-real","media_type":"video","status":"in_progress","progress":"80%"}`
	res, status, err = QueryUpscaleResult(WithRuntime(context.Background(), runtime), input, "up_1")
	if err != nil || res != nil || status != "in_progress" {
		t.Fatalf("unexpected legacy string query outcome: res=%v status=%q err=%v", res, status, err)
	}
	if len(stages.stages) != 2 || stages.stages[0] != "超分处理中 · 45%" || stages.stages[1] != "超分处理中 · 80%" {
		t.Fatalf("expected stages [超分处理中 · 45%% 超分处理中 · 80%%], got %#v", stages.stages)
	}
}
