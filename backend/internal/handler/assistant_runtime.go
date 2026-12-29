package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/skills"
	"infinite-canvas/backend/internal/supporttrace"
)

type assistantTurnFinalizer interface {
	FinalizeAssistantTurn(turnID string) error
}

type assistantRuntimeRouteService interface {
	workspaceOwners
	ownerCredentialDirs
	assistantTurnFinalizer
	AssistantTurns() *assistantturns.Service
	ValidateAgentSkills(userID string, pins []skills.Pin) ([]skills.Pin, error)
	SupportTrace() *supporttrace.Recorder
	RegisterAssistantNativeSource(ctx context.Context, userID, currentTurnID, originTurnID, sessionID string, source operations.MediaSource) error
	RevalidateAssistantNativeSource(ctx context.Context, userID, currentTurnID, originTurnID, sessionID string, source operations.MediaSource) (any, error)
	BeginAssistantTurn(userID, canvasID, turnID string, input app.AssistantTurnInput) (int64, error)
	Task(userID, id string) (*model.Task, error)
}

// Runtime lifecycle is a host capability, never a model-discoverable operation.
func isNotFoundCanvasErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return true
	}
	var appErr *app.AppError
	return errors.As(err, &appErr) && appErr != nil && appErr.Status == http.StatusNotFound
}

func isTransientUpstreamError(err error) bool {
	if err == nil {
		return false
	}
	var appErr *app.AppError
	if !errors.As(err, &appErr) || appErr == nil {
		return false
	}
	return appErr.Status == http.StatusTooManyRequests ||
		appErr.Status == http.StatusBadGateway ||
		appErr.Status == http.StatusServiceUnavailable ||
		appErr.Status == http.StatusGatewayTimeout
}

func populateRuntimeStudioContextVersion(c *gin.Context, svc assistantRuntimeRouteService, userID string, state *assistantturns.RuntimeState, opsRegistry *agentops.Registry) {
	if state == nil || !state.Open {
		return
	}
	binder, okBinder := any(svc).(operations.DomainBinder)
	if !okBinder {
		return
	}
	var db *gorm.DB
	if dbProvider, okDB := any(svc).(interface{ Database() *gorm.DB }); okDB {
		if rawDB := dbProvider.Database(); rawDB != nil {
			db = rawDB.WithContext(c.Request.Context())
		}
	}
	if db == nil {
		return
	}
	var billingDisplayFn operations.BillingDisplayProvider
	if opsRegistry != nil {
		billingDisplayFn = opsRegistry.BillingDisplayProvider()
	}
	readOnly := assistantturns.Mode(state.PermissionMode) == assistantturns.PermissionReadOnly
	opCtx := &operations.Context{
		Context:          c.Request.Context(),
		Domain:           binder.BindDomain(db),
		Tx:               db,
		UserID:           userID,
		TurnID:           state.TurnID,
		TurnCanvasID:     state.CanvasID,
		BillingDisplayFn: billingDisplayFn,
		Caller: operations.AssistantCaller(&agentops.AssistantScope{
			PermissionMode: string(state.PermissionMode),
			CanvasID:       state.CanvasID,
		}, readOnly),
	}
	state.StudioContextVersion = operations.AssistantStudioContextVersion(opCtx, state.CanvasID)
}

func registerAssistantRuntimeRoutes(r gin.IRouter, svc assistantRuntimeRouteService, host *assistantruntime.Host, opsRegistry *agentops.Registry) {
	r.POST("/assistant/runtime/turns/:turnId/skill-pins", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以登记技能"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var body struct {
			CanvasID string       `json:"canvasId"`
			Pins     []skills.Pin `json:"pins"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 16384))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&body) != nil || !errors.Is(decoder.Decode(new(any)), io.EOF) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("技能登记参数无效"))
			return
		}
		body.CanvasID = strings.TrimSpace(body.CanvasID)
		if body.CanvasID == "" || len(body.Pins) == 0 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("canvasId 与 pins 必填"))
			return
		}
		validated, err := svc.ValidateAgentSkills(user.ID, body.Pins)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.AssistantTurns().Extend(user.ID, body.CanvasID, c.Param("turnId"), assistantturns.Input{SkillPins: validated}); err != nil {
			var turnErr *assistantturns.Error
			if errors.As(err, &turnErr) {
				status := http.StatusBadRequest
				switch turnErr.Reason {
				case assistantturns.ReasonNotFound:
					status = http.StatusNotFound
				case assistantturns.ReasonNotOpen, "skill_version_conflict":
					status = http.StatusConflict
				}
				c.JSON(status, gin.H{"code": status, "reason": turnErr.Reason, "msg": turnErr.Error()})
				return
			}
			failService(c, err)
			return
		}
		ok(c, gin.H{"pins": validated})
	})
	if host != nil && !isNilService(svc) {
		host.ConfigureTaskWaitEvaluator(func(_ context.Context, userID, taskID string) (assistantruntime.TaskWaitEvaluation, error) {
			task, err := svc.Task(userID, taskID)
			if err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return assistantruntime.TaskWaitEvaluation{NotFound: true}, nil
				}
				var appErr *app.AppError
				if errors.As(err, &appErr) && appErr.Status == http.StatusNotFound {
					return assistantruntime.TaskWaitEvaluation{NotFound: true}, nil
				}
				return assistantruntime.TaskWaitEvaluation{}, err
			}
			if task == nil {
				return assistantruntime.TaskWaitEvaluation{NotFound: true}, nil
			}
			eval := operations.EvaluateTaskWaitSignal(*task)
			return assistantruntime.TaskWaitEvaluation{
				Settled: eval.Settled,
				Payload: eval.Payload,
			}, nil
		})
	}
	handle := func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以恢复或结束任务"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		state, err := svc.AssistantTurns().RuntimeStateContext(c.Request.Context(), user.ID, c.Param("turnId"))
		if err != nil {
			if isTransientUpstreamError(err) {
				failService(c, err)
				return
			}
			fail(c, http.StatusForbidden, app.Forbidden("任务不可恢复"))
			return
		}
		if c.Request.Method == http.MethodPost {
			if err := svc.FinalizeAssistantTurn(state.TurnID); err != nil {
				failService(c, err)
				return
			}
			state.Open = false
			if hist, hErr := svc.AssistantTurns().History(user.ID, state.CanvasID, state.TurnID); hErr == nil && hist != nil {
				state.Change = hist.Change
			}
			if deps, okDeps := runtimeDependencies(c); okDeps && deps.CloudSpace != nil {
				if p, hasP := WebPrincipalFromContext(c); hasP {
					deps.CloudSpace.ScheduleCanvasSessionsPush(c.Request.Context(), p.User.ID, p.EffectiveTeamID, state.CanvasID)
				}
			}
		}
		state.WebMode = operations.IsWebMode()
		populateRuntimeStudioContextVersion(c, svc, user.ID, state, opsRegistry)
		ok(c, state)
	}

	r.POST("/assistant/runtime/turns/:turnId/bind-session", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以绑定会话"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var body struct {
			SessionID     string                  `json:"sessionId"`
			Historical    bool                    `json:"historical"`
			CurrentTurnID string                  `json:"currentTurnId"`
			Source        *operations.MediaSource `json:"source"`
		}
		decoder := json.NewDecoder(io.LimitReader(c.Request.Body, 8192))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&body) != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("会话绑定参数无效"))
			return
		}
		if err := svc.AssistantTurns().BindDurableSession(user.ID, c.Param("turnId"), body.SessionID, body.Historical); err != nil {
			failService(c, err)
			return
		}
		if body.Source != nil {
			if err := svc.RegisterAssistantNativeSource(c.Request.Context(), user.ID, body.CurrentTurnID, c.Param("turnId"), body.SessionID, *body.Source); err != nil {
				failService(c, err)
				return
			}
		}
		ok(c, map[string]any{"bound": true})
	})
	r.POST("/assistant/runtime/turns/:turnId/native-rehydrate", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以恢复历史素材"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var body struct {
			SessionID    string                 `json:"sessionId"`
			OriginTurnID string                 `json:"originTurnId"`
			Source       operations.MediaSource `json:"source"`
		}
		decoder := json.NewDecoder(io.LimitReader(c.Request.Body, 8192))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&body) != nil || body.Source.Version == "" || body.Source.ResourceID == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("历史素材参数无效"))
			return
		}
		result, err := svc.RevalidateAssistantNativeSource(c.Request.Context(), user.ID, c.Param("turnId"), body.OriginTurnID, body.SessionID, body.Source)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/assistant/runtime/turns", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以开启任务"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var body struct {
			TurnID         string `json:"turnId"`
			CanvasID       string `json:"canvasId"`
			PermissionMode string `json:"permissionMode"`
			SessionID      string `json:"sessionId"`
		}
		decoder := json.NewDecoder(io.LimitReader(c.Request.Body, 8192))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&body) != nil || body.TurnID == "" || body.CanvasID == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("任务启动参数无效"))
			return
		}
		mode := body.PermissionMode
		if mode == "" {
			mode = "canvas"
		}
		if _, err := svc.AssistantTurns().BeginContext(c.Request.Context(), user.ID, body.CanvasID, body.TurnID, app.AssistantTurnInput{PermissionMode: mode}); err != nil {
			failService(c, err)
			return
		}
		svc.SupportTrace().Event(c.Request.Context(), "assistant.turn", supporttrace.Fields{UserID: user.ID, CanvasID: body.CanvasID, TurnID: body.TurnID, SessionID: body.SessionID, Reason: "turn_opened"})
		if body.SessionID != "" {
			if err := svc.AssistantTurns().BindDurableSession(user.ID, body.TurnID, body.SessionID, false); err != nil {
				failService(c, err)
				return
			}
		}
		state, err := svc.AssistantTurns().RuntimeStateContext(c.Request.Context(), user.ID, body.TurnID)
		if err != nil {
			if isNotFoundCanvasErr(err) {
				fail(c, http.StatusNotFound, err)
				return
			}
			failService(c, err)
			return
		}
		state.WebMode = operations.IsWebMode()
		populateRuntimeStudioContextVersion(c, svc, user.ID, state, opsRegistry)
		ok(c, state)
	})
	r.POST("/assistant/runtime/task-waits", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以登记任务等待"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if host == nil || host.TaskWaits() == nil {
			fail(c, http.StatusServiceUnavailable, app.BadAuthRequest("内置助手宿主未就绪"))
			return
		}
		var body struct {
			CanvasID      string   `json:"canvasId"`
			SessionID     string   `json:"sessionId"`
			DurableTaskID int64    `json:"durableTaskId"`
			Signal        string   `json:"signal"`
			TaskIDs       []string `json:"taskIds"`
		}
		decoder := json.NewDecoder(io.LimitReader(c.Request.Body, 16384))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&body) != nil ||
			strings.TrimSpace(body.CanvasID) == "" ||
			strings.TrimSpace(body.SessionID) == "" ||
			body.DurableTaskID <= 0 ||
			len(body.TaskIDs) == 0 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("任务等待参数无效"))
			return
		}
		if !host.HasSignalEndpoint() {
			ok(c, map[string]any{
				"registered":    false,
				"reason":        "signal_endpoint_unavailable",
				"durableTaskId": body.DurableTaskID,
				"taskIds":       body.TaskIDs,
			})
			return
		}
		var tenantKey, teamID string
		if p, ok := WebPrincipalFromContext(c); ok {
			tenantKey = p.TenantKey
			teamID = p.EffectiveTeamID
		}
		if err := host.TaskWaits().Register(assistantruntime.TaskWaitSubscription{
			TenantKey:     tenantKey,
			UserID:        user.ID,
			TeamID:        teamID,
			CanvasID:      strings.TrimSpace(body.CanvasID),
			SessionID:     strings.TrimSpace(body.SessionID),
			DurableTaskID: body.DurableTaskID,
			Signal:        strings.TrimSpace(body.Signal),
			TaskIDs:       body.TaskIDs,
		}); err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest(err.Error()))
			return
		}
		ok(c, map[string]any{
			"registered":    true,
			"durableTaskId": body.DurableTaskID,
			"taskIds":       body.TaskIDs,
		})
	})
	r.POST("/assistant/runtime/task-waits/cancel", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以取消任务等待"))
			return
		}
		if _, err := currentUser(c, svc); err != nil {
			failService(c, err)
			return
		}
		var body struct {
			CanvasID      string   `json:"canvasId"`
			SessionID     string   `json:"sessionId"`
			DurableTaskID int64    `json:"durableTaskId"`
			TaskIDs       []string `json:"taskIds"`
		}
		decoder := json.NewDecoder(io.LimitReader(c.Request.Body, 16384))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&body) != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("取消任务等待参数无效"))
			return
		}
		if host != nil && host.TaskWaits() != nil {
			var cancelTenants []string
			if p, ok := WebPrincipalFromContext(c); ok && p.TenantKey != "" {
				cancelTenants = []string{p.TenantKey}
			}
			host.TaskWaits().Cancel(strings.TrimSpace(body.CanvasID), strings.TrimSpace(body.SessionID), body.DurableTaskID, cancelTenants...)
		}
		ok(c, map[string]any{"cancelled": true})
	})
	r.POST("/assistant/runtime/tool-precheck", func(c *gin.Context) {
		if !allowAssistantRuntimeOrigin(c) || !isAssistantHostRequest(c, svc) {
			fail(c, http.StatusForbidden, app.Forbidden("仅内置助手宿主可以预检工具授权"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req operations.ToolPrecheckRequest
		decoder := json.NewDecoder(io.LimitReader(c.Request.Body, 1<<20))
		if decoder.Decode(&req) != nil || (strings.TrimSpace(req.OpName) == "" && strings.TrimSpace(req.ToolName) == "") {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("工具授权预检参数无效"))
			return
		}
		dbProvider, hasDB := svc.(interface{ Database() *gorm.DB })
		binder, hasBinder := svc.(operations.DomainBinder)
		if !hasDB || dbProvider.Database() == nil {
			fail(c, http.StatusServiceUnavailable, app.BadAuthRequest("数据库未就绪"))
			return
		}
		db := dbProvider.Database().WithContext(c.Request.Context())
		if hasBinder {
			processor, _ := svc.(operations.MediaProcessor)
			operations.PrefetchPaidToolQuote(c.Request.Context(), db, binder.BindDomain(db), processor, user.ID, &req)
		}
		if deps, ok := runtimeDependencies(c); ok && deps.BeefTV != nil {
			if deps.BeefTV.IsWebMode() {
				req.ActiveTeamID = deps.BeefTV.ActiveTeamIDContext(c.Request.Context())
			} else if summary := deps.BeefTV.Status(); strings.TrimSpace(summary.ActiveTeamInvalidReason) == "" {
				req.ActiveTeamID = strings.TrimSpace(summary.ActiveTeamID)
			}
		}
		var precheck operations.ToolPrecheckResult
		if err := db.Transaction(func(tx *gorm.DB) error {
			var domain operations.Domain
			if hasBinder {
				domain = binder.BindDomain(tx)
			}
			var evalErr error
			precheck, evalErr = operations.EvaluatePaidToolPrecheckInTx(tx, domain, user.ID, req)
			return evalErr
		}); err != nil {
			failAssistantProposal(c, err)
			return
		}
		if precheck.Decision == "deny" {
			if rec := svc.SupportTrace(); rec != nil {
				traceCanvasID := strings.TrimSpace(req.CanvasID)
				if traceCanvasID == "" && len(req.Params) > 0 {
					var p struct {
						CanvasID string `json:"canvasId"`
					}
					if json.Unmarshal(req.Params, &p) == nil {
						traceCanvasID = strings.TrimSpace(p.CanvasID)
					}
				}
				rec.Event(c.Request.Context(), "assistant.tool_precheck_denied", supporttrace.Fields{
					UserID:    user.ID,
					RequestID: RequestID(c),
					CanvasID:  traceCanvasID,
					TurnID:    strings.TrimSpace(req.TurnID),
					Reason:    strings.TrimSpace(precheck.Reason),
				})
			}
		}
		ok(c, precheck)
	})
	r.GET("/assistant/runtime/turns/:turnId", handle)
	r.POST("/assistant/runtime/turns/:turnId/complete", handle)
}
