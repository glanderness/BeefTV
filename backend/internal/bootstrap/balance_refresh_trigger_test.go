package bootstrap

import (
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
)

func strPtr(s string) *string { return &s }

func TestShouldRefreshManagedBalance(t *testing.T) {
	// Verify real persisted canvas/assistant task shapes (no config object in InputJSON).
	personalConn, err := beeftv.New(beeftv.Options{DataDir: t.TempDir()})
	if err != nil {
		t.Fatalf("beeftv.New personal: %v", err)
	}
	t.Cleanup(func() { personalConn.Close() })
	t.Setenv(beeftv.EditionEnv, beeftv.EditionBiz)
	bizConn, err := beeftv.New(beeftv.Options{DataDir: t.TempDir()})
	if err != nil {
		t.Fatalf("beeftv.New biz: %v", err)
	}
	t.Cleanup(func() { bizConn.Close() })

	// Use helper predicates with mock interface checks via real fields:
	// First check non-connected services always return false.
	if shouldRefreshManagedBalance(model.Task{Status: model.TaskStatusSucceeded, BeefBillingState: strPtr("settled")}, personalConn) {
		t.Fatal("expected false when personalConn has no managed credential")
	}
	if shouldRefreshManagedBalance(model.Task{Status: model.TaskStatusSucceeded, BeefBillingState: strPtr("settled")}, nil) {
		t.Fatal("expected false for nil connection")
	}

	// Verify pure predicate helper with explicit flags.
	cases := []struct {
		name        string
		task        model.Task
		hasCred     bool
		allowCustom bool
		want        bool
	}{
		{
			name:        "canvas_image sanitized InputJSON with BeefBillingState settled",
			task:        model.Task{Status: model.TaskStatusSucceeded, InputJSON: `{"metadata":{"source":"assistant-production"},"mode":"image"}`, BeefBillingState: strPtr("settled")},
			hasCred:     true,
			allowCustom: true,
			want:        true,
		},
		{
			name:        "canvas_video sanitized InputJSON with BeefUsageState completed",
			task:        model.Task{Status: model.TaskStatusSucceeded, InputJSON: `{"metadata":{"source":"assistant-production"},"mode":"video","videoParameters":{"model":"minimax-h3-beeftv"}}`, BeefUsageState: strPtr("completed")},
			hasCred:     true,
			allowCustom: true,
			want:        true,
		},
		{
			name:        "personal BYOK task without billing markers or managed config",
			task:        model.Task{Status: model.TaskStatusSucceeded, InputJSON: `{"metadata":{"source":"assistant-production"},"mode":"image"}`},
			hasCred:     true,
			allowCustom: true,
			want:        false,
		},
		{
			name:        "enterprise biz failed task without billing markers still refreshes",
			task:        model.Task{Status: model.TaskStatusFailed, InputJSON: `{"mode":"video"}`},
			hasCred:     true,
			allowCustom: false,
			want:        true,
		},
		{
			name:        "enterprise biz cancelled task without billing markers still refreshes",
			task:        model.Task{Status: model.TaskStatusCancelled, InputJSON: `{"mode":"image"}`},
			hasCred:     true,
			allowCustom: false,
			want:        true,
		},
		{
			name:        "legacy InputJSON with managed credentialRef",
			task:        model.Task{Status: model.TaskStatusSucceeded, InputJSON: `{"mode":"video","config":{"credentialRef":"` + beeftv.CredentialRef + `"}}`},
			hasCred:     true,
			allowCustom: true,
			want:        true,
		},
		{
			name:        "non-terminal running status ignored",
			task:        model.Task{Status: model.TaskStatusRunning, BeefBillingState: strPtr("settled")},
			hasCred:     true,
			allowCustom: false,
			want:        false,
		},
		{
			name:        "non-terminal queued status ignored",
			task:        model.Task{Status: model.TaskStatusQueued, BeefUsageState: strPtr("pending")},
			hasCred:     true,
			allowCustom: false,
			want:        false,
		},
		{
			name:        "no managed credential ignored",
			task:        model.Task{Status: model.TaskStatusSucceeded, BeefBillingState: strPtr("settled")},
			hasCred:     false,
			allowCustom: false,
			want:        false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := shouldRefreshManagedBalanceForState(tc.task, tc.hasCred, tc.allowCustom); got != tc.want {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
	_ = bizConn
}
