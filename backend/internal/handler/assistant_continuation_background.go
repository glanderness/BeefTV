package handler

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"

	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/webauth"
)

type assistantTurnFinalizer interface {
	FinalizeAssistantTurn(turnID string) error
}

// AssistantContinuationSubmitter uses the same owned host admission and
// completion receipts as /assistant/chat, with no composer or browser state.
func AssistantContinuationSubmitter(svc assistantTurnFinalizer, host *assistantruntime.Host) func(context.Context, assistantturns.ContinuationView) error {
	return AssistantContinuationSubmitterWithWebAuth(svc, host, nil, nil)
}

// AssistantContinuationSubmitterWithWebAuth injects verified multi-tenant headers
// and per-tenant runtimeAuth when ProfileWeb submits a background continuation.
func AssistantContinuationSubmitterWithWebAuth(
	svc assistantTurnFinalizer,
	host *assistantruntime.Host,
	beef *beeftv.Service,
	webAuthSvc *webauth.Service,
) func(context.Context, assistantturns.ContinuationView) error {
	client := assistantChatClient(host, assistantChatHeaderTimeout)
	return func(ctx context.Context, row assistantturns.ContinuationView) error {
		payload := map[string]any{
			"canvasId": row.CanvasID, "sessionId": row.SessionID,
			"continuationId": row.ID, "turnId": row.TurnID,
			"requestId": row.RequestID, "revisionBefore": row.RevisionBefore,
			"permissionMode": row.PermissionMode, "message": row.Message,
			"selectedNodeIds": row.SelectedNodeIDs,
		}
		reqCtx := ctx
		if host != nil && host.IsMultiTenant() {
			if webAuthSvc == nil {
				return fmt.Errorf("multi-tenant continuation missing webauth resolver")
			}
			sigAuth, authErr := BuildWebSignalAuthResolver(webAuthSvc, beef)(ctx, row.UserID, row.TeamID)
			if authErr != nil {
				return authErr
			}
			reqCtx = assistantruntime.WithTenantForwardContext(reqCtx, sigAuth.TenantForward)
			payload["runtimeAuth"] = sigAuth.RuntimeAuth
			payload["opsForwardHeaders"] = sigAuth.OpsForwardHeaders
		}
		body, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		request, err := host.NewChildRequest(reqCtx, http.MethodPost, "/chat", bytes.NewReader(body))
		if err != nil {
			return err
		}
		request.Header.Set("Content-Type", "application/json")
		response, err := client.Do(request)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		if response.StatusCode/100 != 2 {
			_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 8<<10))
			return fmt.Errorf("assistant continuation admission HTTP %d", response.StatusCode)
		}
		reader := bufio.NewReaderSize(response.Body, 32<<10)
		for {
			line, readErr := reader.ReadBytes('\n')
			if assistantTerminalLine(line, row.TurnID) {
				return svc.FinalizeAssistantTurn(row.TurnID)
			}
			if readErr != nil {
				// EOF is an observer interruption. Only an actual terminal or
				// the existing host-only completion callback settles the turn.
				return readErr
			}
		}
	}
}
