package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
)

var decisionCardIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{4,80}$`)

func registerAssistantDecisionCardRoutes(
	r gin.IRouter,
	svc agentProxyService,
	host *assistantruntime.Host,
	guard func(c *gin.Context, requireModel bool) bool,
	requireOwnedCanvas func(c *gin.Context, canvasID string) (json.RawMessage, bool),
) {
	r.POST("/assistant/decision-cards/:cardId/submit", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		if rejectAgentTokenForApproval(c, svc) {
			return
		}
		cardID := strings.TrimSpace(c.Param("cardId"))
		if !decisionCardIDPattern.MatchString(cardID) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("决策卡标识无效"))
			return
		}
		rawBody, err := io.ReadAll(io.LimitReader(c.Request.Body, 16*1024+1))
		if err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("无法读取决策卡提交内容"))
			return
		}
		if len(rawBody) > 16*1024 {
			fail(c, http.StatusRequestEntityTooLarge, app.BadAuthRequest("决策卡提交内容过大"))
			return
		}
		var body map[string]any
		if json.Unmarshal(rawBody, &body) != nil || body == nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("决策卡提交格式不是合法 JSON"))
			return
		}
		canvasID, _ := body["canvasId"].(string)
		sessionID, _ := body["sessionId"].(string)
		canvasID = strings.TrimSpace(canvasID)
		sessionID = strings.TrimSpace(sessionID)
		if _, allowed := requireOwnedCanvas(c, canvasID); !allowed {
			return
		}
		if missingAssistantHost(c, host) {
			return
		}

		action, _ := body["action"].(string)
		action = strings.TrimSpace(action)
		if action != "cancel" {
			action = "submit"
		}
		var durableTaskID int64
		if rawTaskID, okNum := body["durableTaskId"].(float64); okNum && rawTaskID > 0 {
			durableTaskID = int64(rawTaskID)
		}

		signalValue := buildDecisionCardSignalValue(cardID, action, body)

		signalReq := map[string]any{
			"canvasId":  canvasID,
			"sessionId": sessionID,
			"signal":    "decision_card_submitted",
			"key":       cardID,
			"value":     signalValue,
		}
		if durableTaskID > 0 {
			signalReq["durableTaskId"] = durableTaskID
		}
		reqCtx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		reqCtx = attachWebSignalAuthToBody(c, reqCtx, host, signalReq)
		encoded, err := json.Marshal(signalReq)
		if err != nil {
			fail(c, http.StatusInternalServerError, app.BadAuthRequest("无法编码决策卡提交信号"))
			return
		}
		req, err := host.NewChildRequest(reqCtx, http.MethodPost, "/signals", bytes.NewReader(encoded))
		if err != nil {
			fail(c, http.StatusServiceUnavailable, app.BadAuthRequest("助手尚未就绪"))
			return
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := agentHostClient(host, 15*time.Second).Do(req)
		if err != nil {
			fail(c, http.StatusServiceUnavailable, app.BadAuthRequest("无法连接到创作助手"))
			return
		}
		defer resp.Body.Close()
		respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		var decoded map[string]any
		if json.Unmarshal(respBytes, &decoded) != nil {
			fail(c, http.StatusBadGateway, app.BadAuthRequest("助手返回格式异常"))
			return
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			ok(c, map[string]any{
				"ok":     true,
				"cardId": cardID,
				"action": action,
				"signal": decoded,
			})
			return
		}
		c.Data(resp.StatusCode, "application/json", respBytes)
	})
}

func trimRunes(s string, max int) string {
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}

func buildDecisionCardSignalValue(cardID, action string, body map[string]any) map[string]any {
	signalValue := map[string]any{
		"action": action,
		"cardId": cardID,
	}
	for _, k := range []string{"answers", "source", "nodeIds", "assetIds", "attachments", "selectedIds", "itemNotes", "verdict", "pickedId", "issueTags", "optionId", "widgetData", "note"} {
		if val, exists := body[k]; exists && val != nil {
			signalValue[k] = val
		}
	}
	if rawSummary, okStr := body["widgetSummary"].(string); okStr {
		if cleaned := trimRunes(rawSummary, 240); cleaned != "" {
			signalValue["widgetSummary"] = cleaned
		}
	}
	if rawErr, okStr := body["widgetError"].(string); okStr {
		if cleaned := trimRunes(rawErr, 300); cleaned != "" {
			signalValue["widgetError"] = cleaned
		}
	}
	return signalValue
}
