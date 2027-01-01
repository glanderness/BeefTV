package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

const (
	webFeedbackMaxBodyBytes        = 128 << 10
	webFeedbackMaxDiagnosticsBytes = 64 << 10
	webFeedbackMaxMessageLen       = 4000
	webFeedbackRateLimitMax        = 5
	webFeedbackRateLimitWindow     = 10 * time.Minute
)

var (
	webFeedbackAllowedCategories = map[string]bool{
		"bug":        true,
		"generation": true,
		"billing":    true,
		"feature":    true,
		"other":      true,
	}
	webFeedbackWriteMu sync.Mutex
	webFeedbackWebhookSem = make(chan struct{}, 8)
)

type webFeedbackRateLimiter struct {
	mu      sync.Mutex
	buckets map[string][]time.Time
}

func newWebFeedbackRateLimiter() *webFeedbackRateLimiter {
	return &webFeedbackRateLimiter{buckets: make(map[string][]time.Time)}
}

func (l *webFeedbackRateLimiter) Allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	cutoff := now.Add(-webFeedbackRateLimitWindow)
	if len(l.buckets) > 256 {
		for k, timestamps := range l.buckets {
			valid := timestamps[:0]
			for _, ts := range timestamps {
				if ts.After(cutoff) {
					valid = append(valid, ts)
				}
			}
			if len(valid) == 0 {
				delete(l.buckets, k)
			} else {
				l.buckets[k] = valid
			}
		}
	}
	prev := l.buckets[key]
	kept := prev[:0]
	for _, ts := range prev {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= webFeedbackRateLimitMax {
		l.buckets[key] = kept
		return false
	}
	l.buckets[key] = append(kept, now)
	return true
}

type webFeedbackRequest struct {
	Category    string          `json:"category"`
	Message     string          `json:"message"`
	PagePath    string          `json:"pagePath"`
	CanvasID    string          `json:"canvasId"`
	Locale      string          `json:"locale"`
	AppVersion  string          `json:"appVersion"`
	Diagnostics json.RawMessage `json:"diagnostics"`
}

type webFeedbackRecord struct {
	FeedbackID  string          `json:"feedbackId"`
	ReceivedAt  string          `json:"receivedAt"`
	UserID      string          `json:"userId"`
	Category    string          `json:"category"`
	Message     string          `json:"message"`
	PagePath    string          `json:"pagePath,omitempty"`
	CanvasID    string          `json:"canvasId,omitempty"`
	Locale      string          `json:"locale,omitempty"`
	AppVersion  string          `json:"appVersion,omitempty"`
	UserAgent   string          `json:"userAgent,omitempty"`
	Diagnostics json.RawMessage `json:"diagnostics,omitempty"`
}

func newWebFeedbackID(now time.Time) string {
	var raw [4]byte
	_, _ = rand.Read(raw[:])
	return fmt.Sprintf("FB-%s-%s", now.UTC().Format("20060102"), strings.ToUpper(hex.EncodeToString(raw[:])))
}

func clampFeedbackText(s string, maxLen int) string {
	trimmed := strings.TrimSpace(s)
	runes := []rune(trimmed)
	if len(runes) <= maxLen {
		return trimmed
	}
	return string(runes[:maxLen])
}

func persistWebFeedbackRecord(dataDir string, rec webFeedbackRecord, now time.Time) error {
	if strings.TrimSpace(dataDir) == "" {
		return errors.New("feedback storage directory is not configured")
	}
	dir := filepath.Join(dataDir, "web-feedback")
	line, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	line = append(line, '\n')

	webFeedbackWriteMu.Lock()
	defer webFeedbackWriteMu.Unlock()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	filePath := filepath.Join(dir, now.UTC().Format("2006-01-02")+".jsonl")
	f, err := os.OpenFile(filePath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(line)
	return err
}

func dispatchWebFeedbackWebhook(webhookURL string, rec webFeedbackRecord) {
	u := strings.TrimSpace(webhookURL)
	if !strings.HasPrefix(u, "https://") && !strings.HasPrefix(u, "http://") {
		return
	}
	payload := map[string]any{
		"feedbackId":     rec.FeedbackID,
		"receivedAt":     rec.ReceivedAt,
		"userId":         rec.UserID,
		"category":       rec.Category,
		"message":        rec.Message,
		"pagePath":       rec.PagePath,
		"canvasId":       rec.CanvasID,
		"locale":         rec.Locale,
		"appVersion":     rec.AppVersion,
		"hasDiagnostics": len(rec.Diagnostics) > 0,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return
	}
	select {
	case webFeedbackWebhookSem <- struct{}{}:
	default:
		log.Printf("web feedback webhook queue full; dropping notification for %s", rec.FeedbackID)
		return
	}
	go func() {
		defer func() { <-webFeedbackWebhookSem }()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
		if err != nil {
			log.Printf("web feedback webhook request error for %s: %v", rec.FeedbackID, err)
			return
		}
		req.Header.Set("Content-Type", "application/json")
		client := outbound.OutboundHTTPClient(5 * time.Second)
		resp, err := client.Do(req)
		if err != nil {
			log.Printf("web feedback webhook send error for %s: %v", rec.FeedbackID, err)
			return
		}
		_ = resp.Body.Close()
		if resp.StatusCode >= 300 {
			log.Printf("web feedback webhook non-2xx for %s: status=%d", rec.FeedbackID, resp.StatusCode)
		}
	}()
}

func registerWebFeedbackRoutes(r *gin.RouterGroup, dataDir string) {
	if r == nil {
		return
	}
	limiter := newWebFeedbackRateLimiter()
	webhookURL := os.Getenv("BEEFTV_FEEDBACK_WEBHOOK_URL")

	r.POST("/web/feedback", func(c *gin.Context) {
		p, okPrincipal := WebPrincipalFromContext(c)
		if !okPrincipal || p == nil || p.User == nil {
			fail(c, http.StatusUnauthorized, app.BadAuthRequest("Please sign in to submit feedback."))
			return
		}
		now := time.Now().UTC()
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, webFeedbackMaxBodyBytes)
		var req webFeedbackRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("Invalid feedback payload."))
			return
		}
		category := strings.ToLower(strings.TrimSpace(req.Category))
		if !webFeedbackAllowedCategories[category] {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("Invalid feedback category."))
			return
		}
		msg := strings.TrimSpace(req.Message)
		if len([]rune(msg)) < 3 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("Please include at least 3 characters describing the issue."))
			return
		}
		if len([]rune(msg)) > webFeedbackMaxMessageLen {
			msg = string([]rune(msg)[:webFeedbackMaxMessageLen])
		}
		var diag json.RawMessage
		if len(req.Diagnostics) > 0 && string(bytes.TrimSpace(req.Diagnostics)) != "null" {
			if len(req.Diagnostics) > webFeedbackMaxDiagnosticsBytes {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("Diagnostics payload exceeds maximum size."))
				return
			}
			diag = req.Diagnostics
		}
		if !limiter.Allow(p.User.ID, now) {
			fail(c, http.StatusTooManyRequests, kernel.NewAppError(http.StatusTooManyRequests, "Too many feedback submissions. Please try again in a few minutes."))
			return
		}
		rec := webFeedbackRecord{
			FeedbackID:  newWebFeedbackID(now),
			ReceivedAt:  now.Format(time.RFC3339),
			UserID:      p.User.ID,
			Category:    category,
			Message:     msg,
			PagePath:    clampFeedbackText(req.PagePath, 240),
			CanvasID:    clampFeedbackText(req.CanvasID, 80),
			Locale:      clampFeedbackText(req.Locale, 32),
			AppVersion:  clampFeedbackText(req.AppVersion, 64),
			UserAgent:   clampFeedbackText(c.GetHeader("User-Agent"), 240),
			Diagnostics: diag,
		}
		if err := persistWebFeedbackRecord(dataDir, rec, now); err != nil {
			fail(c, http.StatusInternalServerError, kernel.NewAppError(http.StatusInternalServerError, "Failed to save feedback. Please try again."))
			return
		}
		dispatchWebFeedbackWebhook(webhookURL, rec)
		ok(c, gin.H{"feedbackId": rec.FeedbackID, "receivedAt": rec.ReceivedAt})
	})
}
