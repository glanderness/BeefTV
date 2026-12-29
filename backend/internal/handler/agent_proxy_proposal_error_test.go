package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/taskdelivery"
)

func TestFailAssistantProposalMapsDuplicateTaskOutputToConflict(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	failAssistantProposal(c, taskdelivery.ErrTaskOutputDuplicate)
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409; body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if payload["reason"] != "task_mismatch" {
		t.Fatalf("reason = %#v, want task_mismatch", payload["reason"])
	}
}
