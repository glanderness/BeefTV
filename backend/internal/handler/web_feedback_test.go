package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/model"
)

func newTestFeedbackEngine(t *testing.T, dataDir string) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	api := r.Group("/api")
	api.Use(func(c *gin.Context) {
		if uid := c.GetHeader("X-Test-User"); uid != "" {
			c.Set(webPrincipalGinKey, &WebPrincipal{
				User: &model.User{ID: uid},
			})
		}
		c.Next()
	})
	registerWebFeedbackRoutes(api, dataDir)
	return r
}

func TestWebFeedbackRoutesValidationPersistenceAndRateLimit(t *testing.T) {
	dir := t.TempDir()
	r := newTestFeedbackEngine(t, dir)

	post := func(user, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/web/feedback", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		if user != "" {
			req.Header.Set("X-Test-User", user)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	// Unauthenticated -> 401
	if rec := post("", `{"category":"bug","message":"Cannot save canvas"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without auth, got %d body=%s", rec.Code, rec.Body.String())
	}

	// Invalid category -> 400
	if rec := post("u1", `{"category":"invalid","message":"Hello world"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 invalid category, got %d body=%s", rec.Code, rec.Body.String())
	}

	// Too short message -> 400
	if rec := post("u1", `{"category":"bug","message":"hi"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 short message, got %d body=%s", rec.Code, rec.Body.String())
	}

	// Oversized diagnostics (>64KB) -> 400
	bigDiag := `{"blob":"` + strings.Repeat("a", webFeedbackMaxDiagnosticsBytes+64) + `"}`
	if rec := post("u1", `{"category":"bug","message":"Big diagnostics test","diagnostics":`+bigDiag+`}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 oversized diagnostics, got %d body=%s", rec.Code, rec.Body.String())
	}

	// Valid submission -> 200 and JSONL persistence with 0600 mode
	rec := post("u1", `{"category":"generation","message":"[QA] Video node stuck","pagePath":"/canvas/abc","canvasId":"abc","locale":"en","appVersion":"v3.1.0","diagnostics":{"profile":"web"}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 valid feedback, got %d body=%s", rec.Code, rec.Body.String())
	}
	var env struct {
		Data struct {
			FeedbackID string `json:"feedbackId"`
			ReceivedAt string `json:"receivedAt"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode response: %v body=%s", err, rec.Body.String())
	}
	if !strings.HasPrefix(env.Data.FeedbackID, "FB-") || env.Data.ReceivedAt == "" {
		t.Fatalf("unexpected feedback response: %+v", env.Data)
	}

	jsonlPath := filepath.Join(dir, "web-feedback", time.Now().UTC().Format("2006-01-02")+".jsonl")
	info, err := os.Stat(jsonlPath)
	if err != nil {
		t.Fatalf("stat feedback file: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("expected jsonl perm 0600, got %o", perm)
	}
	raw, err := os.ReadFile(jsonlPath)
	if err != nil {
		t.Fatalf("read jsonl: %v", err)
	}
	var saved webFeedbackRecord
	if err := json.Unmarshal(bytes.TrimSpace(raw), &saved); err != nil {
		t.Fatalf("unmarshal jsonl record: %v", err)
	}
	if saved.FeedbackID != env.Data.FeedbackID || saved.UserID != "u1" || saved.Category != "generation" || saved.CanvasID != "abc" {
		t.Fatalf("saved record mismatch: %+v", saved)
	}

	// Rate limit: invalid requests do not consume quota; 5 valid submissions allowed per 10 minutes.
	for i := 0; i < 4; i++ {
		if r := post("u1", `{"category":"other","message":"Valid submission ok"}`); r.Code != http.StatusOK {
			t.Fatalf("expected valid request #%d for u1 to succeed, got %d body=%s", i+2, r.Code, r.Body.String())
		}
	}
	if r6 := post("u1", `{"category":"other","message":"Sixth valid attempt blocked"}`); r6.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 6th valid request for u1, got %d body=%s", r6.Code, r6.Body.String())
	}
	// Separate user is unaffected
	if rOther := post("u2", `{"category":"feature","message":"Different user allowed"}`); rOther.Code != http.StatusOK {
		t.Fatalf("expected 200 for separate user u2, got %d body=%s", rOther.Code, rOther.Body.String())
	}
}
