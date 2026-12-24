package handler

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/operations"
)

type assistantPendingCanvasSync struct {
	OperationID      string          `json:"operationId"`
	ExpectedRevision *int64          `json:"expectedRevision,omitempty"`
	Patch            json.RawMessage `json:"patch,omitempty"`
	Document         json.RawMessage `json:"document,omitempty"`
}

func applyAssistantPendingCanvasSync(
	c *gin.Context,
	opsRegistry *agentops.Registry,
	userID string,
	canvasID string,
	syncReq *assistantPendingCanvasSync,
) (int64, bool) {
	if syncReq == nil {
		return 0, true
	}
	opID := strings.TrimSpace(syncReq.OperationID)
	if opID == "" {
		fail(c, http.StatusBadRequest, app.BadAuthRequest("pendingCanvasSync.operationId 必填"))
		return 0, false
	}
	if opsRegistry == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"code":   http.StatusServiceUnavailable,
			"reason": "canvas_sync_unavailable",
			"msg":    "当前后端未启用画布内联同步",
		})
		return 0, false
	}

	var (
		opName string
		params json.RawMessage
	)
	if len(strings.TrimSpace(string(syncReq.Patch))) > 0 && string(syncReq.Patch) != "null" {
		var patchMap map[string]any
		if err := json.Unmarshal(syncReq.Patch, &patchMap); err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("pendingCanvasSync.patch 不是合法 JSON"))
			return 0, false
		}
		patchMap["canvasId"] = canvasID
		encoded, err := json.Marshal(patchMap)
		if err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("pendingCanvasSync.patch 序列化失败"))
			return 0, false
		}
		opName = "canvas.document.patch"
		params = encoded
	} else if len(strings.TrimSpace(string(syncReq.Document))) > 0 && string(syncReq.Document) != "null" {
		if syncReq.ExpectedRevision == nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("pendingCanvasSync.expectedRevision 必填"))
			return 0, false
		}
		commitMap := map[string]any{
			"canvasId":         canvasID,
			"expectedRevision": *syncReq.ExpectedRevision,
			"document":         json.RawMessage(syncReq.Document),
		}
		encoded, err := json.Marshal(commitMap)
		if err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("pendingCanvasSync.document 序列化失败"))
			return 0, false
		}
		opName = "canvas.document.commit"
		params = encoded
	} else {
		fail(c, http.StatusBadRequest, app.BadAuthRequest("pendingCanvasSync 需要提供 patch 或 document"))
		return 0, false
	}

	res, err := opsRegistry.Execute(operations.Request{
		Context: c.Request.Context(),
		OpID:    opID,
		Op:      opName,
		UserID:  userID,
		Caller: agentops.Caller{
			Kind:        agentops.CallerManual,
			ClientLabel: "assistant-turn-sync",
		},
		Params: params,
	})
	if err != nil {
		if opErr := operations.AsError(err); opErr != nil {
			status := http.StatusBadRequest
			reason := opErr.Reason
			switch opErr.Code {
			case operations.CodeConflict:
				status = http.StatusConflict
				if reason == "" || reason == "revision_conflict" {
					reason = "stale_revision"
				}
			case operations.CodeNotFound:
				status = http.StatusNotFound
			case operations.CodePermissionDenied, operations.CodeReadOnly:
				status = http.StatusForbidden
			case operations.CodePreconditionFailed:
				status = http.StatusPreconditionFailed
			case operations.CodeInternal:
				status = http.StatusInternalServerError
			}
			c.JSON(status, gin.H{
				"code":   status,
				"reason": reason,
				"msg":    opErr.Message,
			})
			return 0, false
		}
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":   http.StatusInternalServerError,
			"reason": "canvas_sync_failed",
			"msg":    err.Error(),
		})
		return 0, false
	}
	return res.Revision, true
}
