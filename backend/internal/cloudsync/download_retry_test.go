package cloudsync

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDownloadBlobStreamRetriesTransientTransportWithFreshConnection(t *testing.T) {
	var attempts atomic.Int32
	var secondClose bool
	client := NewClientWithOptions(nil, &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			n := attempts.Add(1)
			if n == 1 {
				return nil, errors.New("TLS handshake timeout")
			}
			secondClose = r.Close
			return &http.Response{
				StatusCode:    http.StatusOK,
				ContentLength: 2,
				Body:          io.NopCloser(strings.NewReader("ok")),
				Header:        make(http.Header),
			}, nil
		}),
	}, true)

	body, size, err := client.DownloadBlobStream(context.Background(), "https://example.test/blob", 1024)
	if err != nil {
		t.Fatalf("expected retry success, got %v", err)
	}
	defer body.Close()
	data, _ := io.ReadAll(body)
	if string(data) != "ok" || size != 2 {
		t.Fatalf("unexpected body=%q size=%d", data, size)
	}
	if attempts.Load() != 2 || !secondClose {
		t.Fatalf("attempts=%d secondClose=%v", attempts.Load(), secondClose)
	}
}

func TestDownloadBlobStreamRetriesHTTP502(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			http.Error(w, "bad gateway", http.StatusBadGateway)
			return
		}
		_, _ = w.Write([]byte("recovered"))
	}))
	defer srv.Close()

	client := NewClientWithOptions(nil, srv.Client(), true)
	body, _, err := client.DownloadBlobStream(context.Background(), srv.URL+"/blob", 1024)
	if err != nil {
		t.Fatalf("expected 502 retry success, got %v", err)
	}
	defer body.Close()
	data, _ := io.ReadAll(body)
	if string(data) != "recovered" || attempts.Load() != 2 {
		t.Fatalf("data=%q attempts=%d", data, attempts.Load())
	}
}

func TestDownloadBlobStreamDoesNotRetry404OrCanceledContext(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		http.Error(w, "missing", http.StatusNotFound)
	}))
	defer srv.Close()

	client := NewClientWithOptions(nil, srv.Client(), true)
	if _, _, err := client.DownloadBlobStream(context.Background(), srv.URL+"/missing", 1024); err == nil {
		t.Fatal("expected 404 error")
	}
	if attempts.Load() != 1 {
		t.Fatalf("404 should not retry, got %d attempts", attempts.Load())
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var canceledAttempts atomic.Int32
	canceledClient := NewClientWithOptions(nil, &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			canceledAttempts.Add(1)
			return nil, context.Canceled
		}),
	}, true)
	if _, _, err := canceledClient.DownloadBlobStream(ctx, "https://example.test/blob", 1024); err == nil {
		t.Fatal("expected canceled error")
	}
	if canceledAttempts.Load() != 0 {
		t.Fatalf("canceled context should not dispatch, got %d", canceledAttempts.Load())
	}
}
