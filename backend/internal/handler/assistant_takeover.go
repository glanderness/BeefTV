package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/assistantturns"
)

type takeoverSnapshotEntry struct {
	Snapshot  assistantturns.CanvasTakeoverSnapshot
	CreatedAt time.Time
}

type takeoverSnapshotStore struct {
	mu    sync.Mutex
	items map[string]takeoverSnapshotEntry
}

func newTakeoverSnapshotStore() *takeoverSnapshotStore {
	return &takeoverSnapshotStore{items: map[string]takeoverSnapshotEntry{}}
}

func (s *takeoverSnapshotStore) key(userID, canvasID, takeoverID string) string {
	return strings.TrimSpace(userID) + ":" + strings.TrimSpace(canvasID) + ":" + strings.TrimSpace(takeoverID)
}

func (s *takeoverSnapshotStore) Put(userID, canvasID, takeoverID string, snap assistantturns.CanvasTakeoverSnapshot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	for k, v := range s.items {
		if now.Sub(v.CreatedAt) > 24*time.Hour {
			delete(s.items, k)
		}
	}
	s.items[s.key(userID, canvasID, takeoverID)] = takeoverSnapshotEntry{
		Snapshot:  snap,
		CreatedAt: now,
	}
}

func (s *takeoverSnapshotStore) Get(userID, canvasID, takeoverID string) (assistantturns.CanvasTakeoverSnapshot, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := s.key(userID, canvasID, takeoverID)
	entry, ok := s.items[k]
	if ok {
		return entry.Snapshot, true
	}
	return assistantturns.CanvasTakeoverSnapshot{}, false
}

func (s *takeoverSnapshotStore) Delete(userID, canvasID, takeoverID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.items, s.key(userID, canvasID, takeoverID))
}

func randomTakeoverID() string {
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	return "to_" + hex.EncodeToString(buf)
}

func attachWebSignalAuthToBody(c *gin.Context, reqCtx context.Context, host *assistantruntime.Host, bodyMap map[string]any) context.Context {
	if host == nil || c == nil {
		return reqCtx
	}
	if principal, okWeb := WebPrincipalFromContext(c); okWeb && host.IsMultiTenant() {
		deps, _ := runtimeDependencies(c)
		if deps.WebAuth != nil {
			if sigAuth, err := BuildWebSignalAuthResolver(deps.WebAuth, deps.BeefTV)(reqCtx, principal.User.ID, principal.EffectiveTeamID); err == nil {
				reqCtx = assistantruntime.WithTenantForwardContext(reqCtx, sigAuth.TenantForward)
				bodyMap["runtimeAuth"] = sigAuth.RuntimeAuth
				bodyMap["opsForwardHeaders"] = sigAuth.OpsForwardHeaders
				return reqCtx
			}
		}
		bodyMap["runtimeAuth"] = buildWebRuntimeAuthPayloadForUser(reqCtx, deps.BeefTV, principal.User.ID, principal.Credential, "")
		opsHeaders := map[string]string{
			assistantruntime.ForwardUserIDHeader:          principal.User.ID,
			assistantruntime.ForwardWebSessionTokenHeader: principal.RawSessionToken,
		}
		if strings.TrimSpace(principal.EffectiveTeamID) != "" {
			opsHeaders[assistantruntime.ForwardTeamIDHeader] = principal.EffectiveTeamID
		}
		bodyMap["opsForwardHeaders"] = opsHeaders
	}
	return reqCtx
}

func registerAssistantTakeoverRoutes(
	r gin.IRouter,
	svc agentProxyService,
	host *assistantruntime.Host,
	guard func(c *gin.Context, requireModel bool) bool,
	requireOwnedCanvas func(c *gin.Context, canvasID string) (json.RawMessage, bool),
) {
	snapshots := newTakeoverSnapshotStore()

	r.POST("/assistant/takeover", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		if rejectAgentTokenForApproval(c, svc) {
			return
		}
		var payload struct {
			CanvasID         string `json:"canvasId"`
			SessionID        string `json:"sessionId"`
			Trigger          string `json:"trigger"`
			TriggerNodeID    string `json:"triggerNodeId"`
			TriggerNodeTitle string `json:"triggerNodeTitle"`
		}
		if _, _, valid := readAssistantBody(c, &payload); !valid {
			return
		}
		rawCanvas, allowed := requireOwnedCanvas(c, payload.CanvasID)
		if !allowed {
			return
		}
		if missingAssistantHost(c, host) {
			return
		}
		snap := assistantturns.CaptureCanvasTakeoverSnapshot(rawCanvas)
		takeoverID := randomTakeoverID()
		trigger := "manual"
		if strings.TrimSpace(payload.Trigger) == "auto_edit" {
			trigger = "auto_edit"
		}
		reqBody := map[string]any{
			"canvasId":         strings.TrimSpace(payload.CanvasID),
			"sessionId":        strings.TrimSpace(payload.SessionID),
			"takeoverId":       takeoverID,
			"trigger":          trigger,
			"triggerNodeId":    strings.TrimSpace(payload.TriggerNodeID),
			"triggerNodeTitle": strings.TrimSpace(payload.TriggerNodeTitle),
			"revisionBefore":   snap.Revision,
		}
		reqCtx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		reqCtx = attachWebSignalAuthToBody(c, reqCtx, host, reqBody)
		encoded, err := json.Marshal(reqBody)
		if err != nil {
			fail(c, http.StatusInternalServerError, app.BadAuthRequest("无法编码接管请求"))
			return
		}
		req, err := host.NewChildRequest(reqCtx, http.MethodPost, "/takeover", bytes.NewReader(encoded))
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
			effectiveID := takeoverID
			if tk, okTk := decoded["takeover"].(map[string]any); okTk {
				if id, okID := tk["takeoverId"].(string); okID && strings.TrimSpace(id) != "" {
					effectiveID = strings.TrimSpace(id)
				}
			}
			if already, _ := decoded["alreadyActive"].(bool); !already {
				snapshots.Put(c.GetString("agentUserId"), payload.CanvasID, effectiveID, snap)
			}
			ok(c, decoded)
			return
		}
		c.Data(resp.StatusCode, "application/json", respBytes)
	})

	r.POST("/assistant/handback", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		if rejectAgentTokenForApproval(c, svc) {
			return
		}
		var payload struct {
			CanvasID       string `json:"canvasId"`
			SessionID      string `json:"sessionId"`
			TakeoverID     string `json:"takeoverId"`
			Action         string `json:"action"`
			UserNote       string `json:"userNote"`
			RevisionBefore int64  `json:"revisionBefore"`
		}
		if _, _, valid := readAssistantBody(c, &payload); !valid {
			return
		}
		if len(payload.UserNote) > 4000 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("交还附言不能超过 4000 字节"))
			return
		}
		rawCanvas, allowed := requireOwnedCanvas(c, payload.CanvasID)
		if !allowed {
			return
		}
		if missingAssistantHost(c, host) {
			return
		}
		afterSnap := assistantturns.CaptureCanvasTakeoverSnapshot(rawCanvas)
		userID := c.GetString("agentUserId")
		var diff assistantturns.CanvasTakeoverDiff
		if beforeSnap, found := snapshots.Get(userID, payload.CanvasID, payload.TakeoverID); found {
			diff = assistantturns.DiffCanvasTakeoverSnapshots(beforeSnap, afterSnap)
		} else {
			diff = assistantturns.CanvasTakeoverDiff{
				RevisionBefore: payload.RevisionBefore,
				RevisionAfter:  afterSnap.Revision,
			}
			if payload.RevisionBefore > 0 && afterSnap.Revision > payload.RevisionBefore {
				diff.Changed = true
				diff.Summary = "你在接管期间修改了画布"
			}
		}
		action := "resume"
		if strings.TrimSpace(payload.Action) == "cancel" {
			action = "cancel"
		}
		reqBody := map[string]any{
			"canvasId":       strings.TrimSpace(payload.CanvasID),
			"sessionId":      strings.TrimSpace(payload.SessionID),
			"takeoverId":     strings.TrimSpace(payload.TakeoverID),
			"action":         action,
			"canvasChanged":  diff.Changed,
			"revisionBefore": diff.RevisionBefore,
			"revisionAfter":  diff.RevisionAfter,
			"diffSummary":    diff.Summary,
			"userNote":       strings.TrimSpace(payload.UserNote),
		}
		reqCtx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
		defer cancel()
		reqCtx = attachWebSignalAuthToBody(c, reqCtx, host, reqBody)
		encoded, err := json.Marshal(reqBody)
		if err != nil {
			fail(c, http.StatusInternalServerError, app.BadAuthRequest("无法编码交还请求"))
			return
		}
		req, err := host.NewChildRequest(reqCtx, http.MethodPost, "/handback", bytes.NewReader(encoded))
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
			snapshots.Delete(userID, payload.CanvasID, payload.TakeoverID)
			decoded["diff"] = diff
			ok(c, decoded)
			return
		}
		c.Data(resp.StatusCode, "application/json", respBytes)
	})
}
