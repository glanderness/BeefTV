package cloudsync

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"infinite-canvas/backend/internal/kernel"
)

func TestGetRetriesTransient429AndReturnsRateLimited(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if n < 3 {
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"success":false,"code":"rate_limited","message":"too many requests"}`))
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"data":{"enabled":true}}`))
	}))
	defer srv.Close()

	c := NewClientWithOptions(srv.Client(), srv.Client(), true)
	status, err := c.GetStatus(context.Background(), Credential{Origin: srv.URL, APIKey: "sk-test"})
	if err != nil {
		t.Fatalf("expected retry to succeed, got %v", err)
	}
	if !status.Enabled {
		t.Fatalf("expected status enabled=true")
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("expected 3 attempts, got %d", got)
	}
}

func TestGet429MapsToRateLimitedAppError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"success":false,"message":"rate limited"}`))
	}))
	defer srv.Close()

	c := NewClientWithOptions(srv.Client(), srv.Client(), true)
	_, err := c.GetStatus(context.Background(), Credential{Origin: srv.URL, APIKey: "sk-test"})
	if err == nil {
		t.Fatal("expected error")
	}
	var appErr *kernel.AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *kernel.AppError, got %T: %v", err, err)
	}
	if appErr.Status != http.StatusTooManyRequests || string(appErr.Reason) != "rate_limited" {
		t.Fatalf("expected 429 rate_limited, got status=%d reason=%q", appErr.Status, appErr.Reason)
	}
}

func TestNonGetDoesNotRetry429(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"success":false,"message":"busy"}`))
	}))
	defer srv.Close()

	c := NewClientWithOptions(srv.Client(), srv.Client(), true)
	_, err := c.PutCanvas(context.Background(), Credential{Origin: srv.URL, APIKey: "sk-test"}, "c1", PutCanvasRequest{BaseRevision: 0})
	if err == nil {
		t.Fatal("expected error")
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("non-GET must not retry, got %d attempts", got)
	}
}

func TestGet429DownloadQuotaDoesNotRetry(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"success":false,"code":"` + ReasonDownloadQuotaExceeded + `","message":"quota exceeded"}`))
	}))
	defer srv.Close()

	c := NewClientWithOptions(srv.Client(), srv.Client(), true)
	_, err := c.GetStatus(context.Background(), Credential{Origin: srv.URL, APIKey: "sk-test"})
	if err == nil {
		t.Fatal("expected error")
	}
	var appErr *kernel.AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *kernel.AppError, got %T: %v", err, err)
	}
	if string(appErr.Reason) != ReasonDownloadQuotaExceeded {
		t.Fatalf("expected %q, got %q", ReasonDownloadQuotaExceeded, appErr.Reason)
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("download quota 429 must not retry, got %d attempts", got)
	}
}
