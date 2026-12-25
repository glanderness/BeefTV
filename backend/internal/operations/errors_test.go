package operations

import (
	"net/http"
	"testing"

	"infinite-canvas/backend/internal/kernel"
)

func TestAsErrorPreservesKernelHTTPStatuses(t *testing.T) {
	cases := []struct {
		name       string
		err        error
		wantCode   Code
		wantStatus int
		wantReason string
	}{
		{
			name:       "429 rate limited",
			err:        &kernel.AppError{Status: http.StatusTooManyRequests, Code: http.StatusTooManyRequests, Reason: "rate_limited", Message: "too fast"},
			wantCode:   CodeRateLimited,
			wantStatus: http.StatusTooManyRequests,
			wantReason: "rate_limited",
		},
		{
			name:       "502 upstream unavailable",
			err:        &kernel.AppError{Status: http.StatusBadGateway, Code: http.StatusBadGateway, Reason: "sync_network_error", Message: "down"},
			wantCode:   CodeUnavailable,
			wantStatus: http.StatusServiceUnavailable,
			wantReason: "sync_network_error",
		},
		{
			name:       "404 not found",
			err:        &kernel.AppError{Status: http.StatusNotFound, Code: http.StatusNotFound, Message: "missing"},
			wantCode:   CodeNotFound,
			wantStatus: http.StatusNotFound,
			wantReason: "operation_failed",
		},
		{
			name:       "403 forbidden",
			err:        &kernel.AppError{Status: http.StatusForbidden, Code: http.StatusForbidden, Reason: "sync_forbidden", Message: "denied"},
			wantCode:   CodePermissionDenied,
			wantStatus: http.StatusForbidden,
			wantReason: "sync_forbidden",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			opErr := AsError(tc.err)
			if opErr.Code != tc.wantCode {
				t.Fatalf("code = %q, want %q", opErr.Code, tc.wantCode)
			}
			if got := HTTPStatus(opErr.Code); got != tc.wantStatus {
				t.Fatalf("http status = %d, want %d", got, tc.wantStatus)
			}
			if opErr.Reason != tc.wantReason {
				t.Fatalf("reason = %q, want %q", opErr.Reason, tc.wantReason)
			}
		})
	}
}
