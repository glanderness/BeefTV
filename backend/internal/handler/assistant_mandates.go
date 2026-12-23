package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func rejectAgentTokenForApproval(c *gin.Context, svc ownerCredentialDirs) bool {
	if strings.TrimSpace(c.GetHeader("X-Beeftv-Client")) != "" || isAssistantHostRequest(c, svc) {
		c.JSON(http.StatusForbidden, gin.H{
			"code":   http.StatusForbidden,
			"reason": "agent_token_cannot_approve",
			"msg":    "Agent 或宿主凭据不能自批预算包或工具审批，请在 BeefTV 界面或使用工作区 owner 凭据确认",
		})
		return true
	}
	return false
}

func dispatchApprovalSignalToHost(
	c *gin.Context,
	host *assistantruntime.Host,
	rec *operations.ToolApprovalRecord,
	decision, mandateID, reason string,
) bool {
	if host == nil || rec == nil || rec.DurableTaskID <= 0 || c == nil {
		return false
	}
	if strings.TrimSpace(rec.CanvasID) == "" || strings.TrimSpace(rec.SessionID) == "" {
		return false
	}
	if !host.HasSignalEndpoint() {
		return false
	}
	bodyMap := map[string]any{
		"canvasId":      strings.TrimSpace(rec.CanvasID),
		"sessionId":     strings.TrimSpace(rec.SessionID),
		"durableTaskId": rec.DurableTaskID,
		"signal":        "approval_decision",
		"key":           strings.TrimSpace(rec.ProposalID),
		"value": map[string]any{
			"decision":   decision,
			"proposalId": strings.TrimSpace(rec.ProposalID),
			"mandateId":  strings.TrimSpace(mandateID),
			"reason":     strings.TrimSpace(reason),
		},
	}
	reqCtx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	if principal, okWeb := WebPrincipalFromContext(c); okWeb && host.IsMultiTenant() {
		deps, _ := runtimeDependencies(c)
		if deps.WebAuth != nil {
			if sigAuth, err := BuildWebSignalAuthResolver(deps.WebAuth, deps.BeefTV)(reqCtx, principal.User.ID, principal.EffectiveTeamID); err == nil {
				reqCtx = assistantruntime.WithTenantForwardContext(reqCtx, sigAuth.TenantForward)
				bodyMap["runtimeAuth"] = sigAuth.RuntimeAuth
				bodyMap["opsForwardHeaders"] = sigAuth.OpsForwardHeaders
			}
		} else {
			bodyMap["runtimeAuth"] = buildWebRuntimeAuthPayload(reqCtx, deps.BeefTV, principal.Credential, "")
			opsHeaders := map[string]string{
				assistantruntime.ForwardUserIDHeader:          principal.User.ID,
				assistantruntime.ForwardWebSessionTokenHeader: principal.RawSessionToken,
			}
			if strings.TrimSpace(principal.EffectiveTeamID) != "" {
				opsHeaders[assistantruntime.ForwardTeamIDHeader] = principal.EffectiveTeamID
			}
			bodyMap["opsForwardHeaders"] = opsHeaders
		}
	}
	payload, err := json.Marshal(bodyMap)
	if err != nil {
		return false
	}
	req, err := host.NewChildRequest(reqCtx, http.MethodPost, "/signals", bytes.NewReader(payload))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := host.HTTPClient(10 * time.Second).Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func verifyGenerationApprovalTargetDigest(ctx context.Context, svc agentProxyService, userID string, rec *operations.ToolApprovalRecord) error {
	if rec == nil ||
		(rec.OpName != "canvas.generation.submit" && rec.OpName != "canvas.generation.regenerate") ||
		strings.TrimSpace(rec.TargetDigest) == "" ||
		len(rec.NodeIDs) == 0 {
		return nil
	}
	binder, hasBinder := svc.(operations.DomainBinder)
	if !hasBinder {
		return nil
	}
	db := svc.Database().WithContext(ctx)
	domain := binder.BindDomain(db)
	rawDoc, docErr := domain.UserCanvasProject(userID, rec.CanvasID)
	if docErr != nil {
		return operations.Conflict("approval_stale", "目标画布无法读取，请让助手重新发起生成", nil)
	}
	var doc map[string]any
	if unmarshalErr := json.Unmarshal(rawDoc, &doc); unmarshalErr != nil {
		return operations.Conflict("approval_stale", "目标画布无法解析，请让助手重新发起生成", nil)
	}
	extResolver := operations.ExternalAssetResolverForTurn(db, userID, rec.TurnID)
	targets, tErr := operations.GenerationTargetsForUser(domain, userID, doc, rec.NodeIDs, extResolver)
	if tErr != nil || operations.ComputeGenerationTargetsApprovalDigest(rec.OpName, rec.CanvasID, targets) != strings.TrimSpace(rec.TargetDigest) {
		return operations.Conflict("approval_stale", "目标节点内容或模型参数已修改，请让助手重新发起生成", nil)
	}
	return nil
}

func registerAssistantMandateRoutes(
	r gin.IRouter,
	svc agentProxyService,
	host *assistantruntime.Host,
	guard func(*gin.Context, bool) bool,
	requireOwnedCanvas func(*gin.Context, string) (json.RawMessage, bool),
) {
	r.GET("/assistant/mandates", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		canvasID := strings.TrimSpace(c.Query("canvasId"))
		if canvasID != "" {
			if _, allowed := requireOwnedCanvas(c, canvasID); !allowed {
				return
			}
		}
		sessionID := strings.TrimSpace(c.Query("sessionId"))
		status := strings.TrimSpace(c.Query("status"))
		userID := c.GetString("agentUserId")
		mandates, err := operations.ListProductionMandatesInTx(svc.Database(), userID, canvasID, sessionID, status)
		if err != nil {
			failAssistantProposal(c, err)
			return
		}
		var activeMandate *operations.ProductionMandateView
		hasPriorMandate := len(mandates) > 0
		if canvasID != "" {
			if operations.HasPriorMandateInTx(svc.Database(), userID, canvasID, sessionID) {
				hasPriorMandate = true
			}
			if active, aErr := operations.FindActiveMandateInTx(svc.Database(), userID, canvasID, sessionID, time.Now().UTC()); aErr == nil && active != nil {
				view := operations.ProjectProductionMandate(*active)
				activeMandate = &view
				hasPriorMandate = true
			}
		}
		ok(c, gin.H{"mandates": mandates, "activeMandate": activeMandate, "hasPriorMandate": hasPriorMandate})
	})

	r.POST("/assistant/mandates", func(c *gin.Context) {
		if rejectAgentTokenForApproval(c, svc) {
			return
		}
		if !guard(c, true) {
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID         string   `json:"canvasId"`
			SessionID        string   `json:"sessionId"`
			MaxAmountCNY     float64  `json:"maxAmountCny"`
			MaxUnquotedCount int      `json:"maxUnquotedCount"`
			AllowedKinds     []string `json:"allowedKinds"`
			ExpiresInMinutes int      `json:"expiresInMinutes"`
			ProposalID       string   `json:"proposalId"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		userID := c.GetString("agentUserId")
		approvedBy := "ui"
		if identity := strings.TrimSpace(c.GetString("agentIdentity")); identity == "owner" {
			approvedBy = "owner-cli"
		}
		if propID := strings.TrimSpace(payload.ProposalID); propID != "" {
			if !assistantProposalIDPattern.MatchString(propID) {
				failAssistantProposal(c, operations.InvalidArg("invalid_proposal_id", "审批标识无效"))
				return
			}
			if existingApproval, lookupErr := operations.LookupToolApprovalInTx(svc.Database(), userID, propID); lookupErr == nil && existingApproval != nil {
				if digestErr := verifyGenerationApprovalTargetDigest(c.Request.Context(), svc, userID, existingApproval); digestErr != nil {
					failAssistantProposal(c, digestErr)
					return
				}
			}
		}
		var created *model.AssistantProductionMandate
		var wokeApproval *operations.ToolApprovalRecord
		err := svc.Database().Transaction(func(tx *gorm.DB) error {
			in := operations.CreateProductionMandateInput{
				CanvasID:         strings.TrimSpace(payload.CanvasID),
				SessionID:        strings.TrimSpace(payload.SessionID),
				MaxAmountCNY:     payload.MaxAmountCNY,
				MaxUnquotedCount: payload.MaxUnquotedCount,
				AllowedKinds:     payload.AllowedKinds,
				ExpiresInMinutes: payload.ExpiresInMinutes,
				ApprovedBy:       approvedBy,
			}
			if propID := strings.TrimSpace(payload.ProposalID); propID != "" {
				if !assistantProposalIDPattern.MatchString(propID) {
					return operations.InvalidArg("invalid_proposal_id", "审批标识无效")
				}
				rec, m, decErr := operations.DecideToolApprovalInTx(tx, userID, propID, "approve", approvedBy, "", &in)
				if decErr != nil {
					return decErr
				}
				wokeApproval = rec
				created = m
				return nil
			}
			m, createErr := operations.CreateProductionMandateInTx(tx, userID, in)
			if createErr != nil {
				return createErr
			}
			created = m
			return nil
		})
		if err != nil {
			failAssistantProposal(c, err)
			return
		}
		signaled := false
		if wokeApproval != nil {
			signaled = dispatchApprovalSignalToHost(c, host, wokeApproval, "approve", created.ID, "")
		}
		resp := gin.H{
			"mandate":  operations.ProjectProductionMandate(*created),
			"signaled": signaled,
		}
		if wokeApproval != nil {
			resp["approval"] = wokeApproval
		}
		ok(c, resp)
	})

	r.POST("/assistant/mandates/opt-out", func(c *gin.Context) {
		if rejectAgentTokenForApproval(c, svc) {
			return
		}
		if !guard(c, true) {
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID string `json:"canvasId"`
		}{})
		if !valid {
			return
		}
		canvasID := strings.TrimSpace(payload.CanvasID)
		if _, allowed := requireOwnedCanvas(c, canvasID); !allowed {
			return
		}
		userID := c.GetString("agentUserId")
		approvedBy := "ui"
		if identity := strings.TrimSpace(c.GetString("agentIdentity")); identity == "owner" {
			approvedBy = "owner-cli"
		}
		err := svc.Database().Transaction(func(tx *gorm.DB) error {
			return operations.OptOutCanvasDefaultMandateInTx(tx, userID, canvasID, approvedBy)
		})
		if err != nil {
			failAssistantProposal(c, err)
			return
		}
		ok(c, gin.H{"activeMandate": nil, "hasPriorMandate": true})
	})

	r.POST("/assistant/mandates/:id/revoke", func(c *gin.Context) {
		if rejectAgentTokenForApproval(c, svc) {
			return
		}
		if !guard(c, true) {
			return
		}
		mandateID := strings.TrimSpace(c.Param("id"))
		if mandateID == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("预算包 ID 必填"))
			return
		}
		var revoked *model.AssistantProductionMandate
		err := svc.Database().Transaction(func(tx *gorm.DB) error {
			m, revErr := operations.RevokeProductionMandateInTx(tx, c.GetString("agentUserId"), mandateID)
			if revErr != nil {
				return revErr
			}
			revoked = m
			return nil
		})
		if err != nil {
			failAssistantProposal(c, err)
			return
		}
		ok(c, gin.H{"mandate": operations.ProjectProductionMandate(*revoked)})
	})

	r.GET("/assistant/approvals", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		canvasID := strings.TrimSpace(c.Query("canvasId"))
		if canvasID != "" {
			if _, allowed := requireOwnedCanvas(c, canvasID); !allowed {
				return
			}
		}
		sessionID := strings.TrimSpace(c.Query("sessionId"))
		approvals, err := operations.ListPendingToolApprovalsInTx(svc.Database(), c.GetString("agentUserId"), canvasID, sessionID)
		if err != nil {
			failAssistantProposal(c, err)
			return
		}
		ok(c, gin.H{"approvals": approvals})
	})

	r.POST("/assistant/approvals/:proposalId/decide", func(c *gin.Context) {
		if rejectAgentTokenForApproval(c, svc) {
			return
		}
		if !guard(c, true) {
			return
		}
		proposalID := strings.TrimSpace(c.Param("proposalId"))
		if !assistantProposalIDPattern.MatchString(proposalID) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("审批标识无效"))
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID      string                                   `json:"canvasId"`
			Decision      string                                   `json:"decision"`
			Reason        string                                   `json:"reason"`
			CreateMandate *operations.CreateProductionMandateInput `json:"createMandate"`
		}{})
		if !valid {
			return
		}
		if strings.TrimSpace(payload.CanvasID) != "" {
			if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
				return
			}
		}
		if payload.CreateMandate != nil && strings.TrimSpace(payload.CreateMandate.CanvasID) != "" {
			if _, allowed := requireOwnedCanvas(c, payload.CreateMandate.CanvasID); !allowed {
				return
			}
		}
		userID := c.GetString("agentUserId")
		approvedBy := "ui"
		if identity := strings.TrimSpace(c.GetString("agentIdentity")); identity == "owner" {
			approvedBy = "owner-cli"
		}
		existingApproval, lookupApprovalErr := operations.LookupToolApprovalInTx(svc.Database(), userID, proposalID)
		if lookupApprovalErr == nil && existingApproval != nil {
			if strings.TrimSpace(existingApproval.CanvasID) != "" {
				if _, allowed := requireOwnedCanvas(c, existingApproval.CanvasID); !allowed {
					return
				}
			}
		} else if lookupApprovalErr == nil {
			if existingOrder, orderErr := operations.LookupGenerationOrderInTx(svc.Database(), userID, proposalID); orderErr == nil && existingOrder != nil {
				if strings.TrimSpace(existingOrder.CanvasID) != "" {
					if _, allowed := requireOwnedCanvas(c, existingOrder.CanvasID); !allowed {
						return
					}
				}
				decision := strings.ToLower(strings.TrimSpace(payload.Decision))
				switch decision {
				case "reject":
					var dismissed *operations.GenerationOrder
					err := svc.Database().Transaction(func(tx *gorm.DB) error {
						out, dErr := operations.DismissGenerationOrderInTx(tx, userID, proposalID, payload.Reason)
						if dErr != nil {
							return dErr
						}
						dismissed = out
						return nil
					})
					if err != nil {
						failAssistantProposal(c, err)
						return
					}
					projected := operations.ProjectGenerationOrderAsToolApproval(*dismissed)
					ok(c, gin.H{
						"approval": projected,
						"signaled": true,
					})
					return
				case "approve":
					var genResult any
					var approveErr error
					if existingOrder.Status == operations.GenerationOrderSubmitted {
						genResult = operations.SubmittedOrderResponse(existingOrder)
					} else if payload.CreateMandate != nil && strings.TrimSpace(existingOrder.SourceTurnID) != "" && approvedBy == "ui" {
						var targets []operations.GenerationTarget
						if len(existingOrder.ProductionNodeIDs) > 0 {
							targets = existingOrder.Targets
						}
						genResult, approveErr = svc.ConfirmAssistantProduction(userID, existingOrder.SourceTurnID, app.AssistantProductionConfirmation{
							CanvasID:      existingOrder.CanvasID,
							ProposalID:    existingOrder.ProposalID,
							Kind:          existingOrder.Kind,
							NodeIDs:       existingOrder.NodeIDs,
							Targets:       targets,
							ContinuePlan:  len(existingOrder.ProductionNodeIDs) > 0,
							Regenerate:    existingOrder.Regenerate,
							CreateMandate: payload.CreateMandate,
							Context:       c.Request.Context(),
						})
					} else {
						genResult, approveErr = svc.ApproveGenerationOrderContext(c.Request.Context(), userID, proposalID, approvedBy)
					}
					if approveErr != nil {
						failAssistantProposal(c, approveErr)
						return
					}
					updatedOrder, _ := operations.LookupGenerationOrderInTx(svc.Database(), userID, proposalID)
					if updatedOrder == nil {
						copyOrder := *existingOrder
						copyOrder.Status = operations.GenerationOrderSubmitted
						copyOrder.ApprovedBy = approvedBy
						updatedOrder = &copyOrder
					}
					projected := operations.ProjectGenerationOrderAsToolApproval(*updatedOrder)
					resp := gin.H{
						"approval":   projected,
						"signaled":   true,
						"generation": genResult,
					}
					if resultMap, okMap := genResult.(map[string]any); okMap {
						if mandateVal, hasMandate := resultMap["mandate"]; hasMandate {
							resp["mandate"] = mandateVal
						}
					}
					ok(c, resp)
					return
				default:
					failAssistantProposal(c, operations.InvalidArg("invalid_decision", "审批决定必须是 approve 或 reject"))
					return
				}
			}
		}
		if strings.ToLower(strings.TrimSpace(payload.Decision)) == "approve" {
			if digestErr := verifyGenerationApprovalTargetDigest(c.Request.Context(), svc, userID, existingApproval); digestErr != nil {
				failAssistantProposal(c, digestErr)
				return
			}
		}
		var decided *operations.ToolApprovalRecord
		var createdMandate *model.AssistantProductionMandate
		err := svc.Database().Transaction(func(tx *gorm.DB) error {
			rec, m, decErr := operations.DecideToolApprovalInTx(
				tx,
				userID,
				proposalID,
				payload.Decision,
				approvedBy,
				payload.Reason,
				payload.CreateMandate,
			)
			if decErr != nil {
				return decErr
			}
			decided = rec
			createdMandate = m
			return nil
		})
		if err != nil {
			failAssistantProposal(c, err)
			return
		}
		mandateID := decided.MandateID
		if createdMandate != nil {
			mandateID = createdMandate.ID
		}
		signaled := dispatchApprovalSignalToHost(c, host, decided, decided.Decision, mandateID, decided.RejectReason)
		resp := gin.H{
			"approval": decided,
			"signaled": signaled,
		}
		if createdMandate != nil {
			resp["mandate"] = operations.ProjectProductionMandate(*createdMandate)
		}
		ok(c, resp)
	})
}
