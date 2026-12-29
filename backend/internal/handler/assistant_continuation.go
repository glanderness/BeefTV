package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
)

func assistantContinuationFailure(c *gin.Context, err error) {
	var typed *assistantturns.Error
	if errors.As(err, &typed) {
		status := http.StatusBadRequest
		switch typed.Reason {
		case assistantturns.ReasonNotFound:
			status = http.StatusNotFound
		case "continuation_conflict", "continuation_cancelled", "continuation_scope_changed", "continuation_intent_changed", "continuation_target_changed":
			status = http.StatusConflict
		}
		c.JSON(status, gin.H{"code": status, "reason": typed.Reason, "msg": typed.Error()})
		return
	}
	failService(c, err)
}

type assistantContinuationService interface {
	workspaceOwners
	ownerCredentialDirs
	AssistantTurns() *assistantturns.Service
}

func registerAssistantContinuationRoutes(r gin.IRouter, svc assistantContinuationService, guard func(*gin.Context, bool) bool) {
	r.POST("/assistant/continuations", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, input, valid := readAssistantBody(c, assistantturns.ContinuationInput{})
		if !valid {
			return
		}
		if principal, okWeb := WebPrincipalFromContext(c); okWeb {
			input.TeamID = principal.EffectiveTeamID
		}
		result, err := svc.AssistantTurns().ArmContinuation(c.GetString("agentUserId"), input)
		if err != nil {
			assistantContinuationFailure(c, err)
			return
		}
		ok(c, result)
	})
	r.GET("/assistant/continuations", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		result, err := svc.AssistantTurns().ListContinuations(c.GetString("agentUserId"), c.Query("canvasId"), c.Query("sessionId"))
		if err != nil {
			assistantContinuationFailure(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/assistant/continuations/:id/manifest", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, input, valid := readAssistantBody(c, assistantturns.ContinuationManifest{})
		if !valid {
			return
		}
		if err := svc.AssistantTurns().RegisterContinuationManifest(c.GetString("agentUserId"), c.Param("id"), input); err != nil {
			assistantContinuationFailure(c, err)
			return
		}
		ok(c, gin.H{"accepted": true})
	})
	r.POST("/assistant/continuations/cancel", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, input, valid := readAssistantBody(c, struct {
			CanvasID  string `json:"canvasId"`
			SessionID string `json:"sessionId"`
		}{})
		if !valid {
			return
		}
		if input.CanvasID == "" || input.SessionID == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("canvasId 与 sessionId 必填"))
			return
		}
		if err := svc.AssistantTurns().CancelContinuations(c.GetString("agentUserId"), input.CanvasID, input.SessionID, false); err != nil {
			assistantContinuationFailure(c, err)
			return
		}
		ok(c, gin.H{"cancelled": true})
	})
	r.POST("/assistant/runtime/continuations/:id/verify", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "forbidden", "msg": "需要内置助手宿主身份"})
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		_, input, valid := readAssistantBody(c, struct {
			TurnID    string `json:"turnId"`
			SessionID string `json:"sessionId"`
		}{})
		if !valid {
			return
		}
		if err = svc.AssistantTurns().VerifyContinuation(user.ID, c.Param("id"), input.TurnID, input.SessionID); err != nil {
			assistantContinuationFailure(c, err)
			return
		}
		ok(c, gin.H{"allowed": true})
	})
}
