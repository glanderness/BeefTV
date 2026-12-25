package handler

import (
	"errors"
	"net/http"
	"testing"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/app"
)

func TestCanvasUpstreamErrorClassification(t *testing.T) {
	if !isNotFoundCanvasErr(gorm.ErrRecordNotFound) {
		t.Fatal("gorm.ErrRecordNotFound should be classified as not found")
	}
	if !isNotFoundCanvasErr(&app.AppError{Status: http.StatusNotFound, Message: "missing"}) {
		t.Fatal("404 AppError should be classified as not found")
	}
	rateLimited := &app.AppError{Status: http.StatusTooManyRequests, Code: http.StatusTooManyRequests, Reason: "rate_limited", Message: "slow down"}
	if isNotFoundCanvasErr(rateLimited) {
		t.Fatal("429 must NOT be classified as canvas not found")
	}
	if !isTransientUpstreamError(rateLimited) {
		t.Fatal("429 should be classified as transient upstream error")
	}
	if !isTransientUpstreamError(&app.AppError{Status: http.StatusBadGateway, Message: "bad gateway"}) {
		t.Fatal("502 should be classified as transient upstream error")
	}
	if isTransientUpstreamError(errors.New("plain error")) {
		t.Fatal("plain error should not be classified as transient upstream error")
	}
	if isTransientUpstreamError(&app.AppError{Status: http.StatusForbidden, Message: "denied"}) {
		t.Fatal("403 should not be classified as transient upstream error")
	}
}
