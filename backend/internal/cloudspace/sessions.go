package cloudspace

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"time"

	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/webauth"
)

// EnsureCanvasSessionsHydrated pulls remote portable Pi durable sessions into
// the multi-tenant agent-host PostgreSQL store at most once per 60s TTL window
// per (tenantKey, canvasID), coalescing concurrent cold-start requests.
func (s *Service) EnsureCanvasSessionsHydrated(ctx context.Context, userID, teamID, canvasID string) error {
	if s == nil {
		return nil
	}
	cleanCanvas := strings.TrimSpace(canvasID)
	if cleanCanvas == "" {
		return nil
	}
	bridge := s.getSessionBridge()
	if bridge == nil {
		return nil
	}
	tenantKey := webauth.EffectiveTenantKey(strings.TrimSpace(userID), strings.TrimSpace(teamID))
	key := sessionHydrateKey{tenantKey: tenantKey, canvasID: cleanCanvas}

	s.sessionHydrateMu.Lock()
	if last, ok := s.sessionHydratedAt[key]; ok && time.Since(last) < sessionHydrateTTL {
		s.sessionHydrateMu.Unlock()
		return nil
	}
	if inflight, ok := s.sessionHydrateInflight[key]; ok {
		s.sessionHydrateMu.Unlock()
		select {
		case <-inflight.done:
			return inflight.err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	call := &sessionHydrateCall{done: make(chan struct{})}
	s.sessionHydrateInflight[key] = call
	s.sessionHydrateMu.Unlock()

	defer func() {
		s.sessionHydrateMu.Lock()
		delete(s.sessionHydrateInflight, key)
		if call.err == nil {
			s.sessionHydratedAt[key] = time.Now()
		}
		s.sessionHydrateMu.Unlock()
		close(call.done)
	}()

	cred, _, err := s.resolveCred(ctx, userID, teamID)
	if err != nil {
		call.err = err
		return err
	}
	items, err := s.client.ListCanvasSessions(ctx, cred, cleanCanvas, true)
	if err != nil {
		call.err = err
		return err
	}
	if len(items) == 0 {
		return nil
	}
	exports := make([]cloudsync.PortableSessionExport, 0, len(items))
	for _, item := range items {
		if len(item.Payload) == 0 || string(item.Payload) == "null" {
			continue
		}
		updatedAt := ""
		if !item.UpdatedAt.IsZero() {
			updatedAt = item.UpdatedAt.Time.UTC().Format(time.RFC3339)
		}
		exports = append(exports, cloudsync.PortableSessionExport{
			SessionID:   item.SessionID,
			IsCurrent:   item.IsCurrent,
			Title:       item.Title,
			TurnCount:   item.TurnCount,
			ContentHash: item.ContentHash,
			UpdatedAt:   updatedAt,
			Payload:     item.Payload,
		})
	}
	if len(exports) == 0 {
		return nil
	}
	if _, err := bridge.ImportCanvasSessions(ctx, cleanCanvas, exports); err != nil {
		call.err = err
		return err
	}
	return nil
}

// ScheduleCanvasSessionsPush snapshots the request's credential & tenant
// forwarding metadata synchronously and pushes changed durable assistant sessions
// to beeftv.cn asynchronously inside a wg-tracked goroutine.
func (s *Service) ScheduleCanvasSessionsPush(reqCtx context.Context, userID, teamID, canvasID string) {
	if s == nil || s.closed.Load() {
		return
	}
	cleanCanvas := strings.TrimSpace(canvasID)
	if cleanCanvas == "" {
		return
	}
	bridge := s.getSessionBridge()
	if bridge == nil {
		return
	}
	cred, _, err := s.resolveCred(reqCtx, userID, teamID)
	if err != nil {
		return
	}
	forward, hasForward := assistantruntime.TenantForwardContextFromContext(reqCtx)
	if !hasForward {
		forward = assistantruntime.TenantForwardContext{
			TenantKey: webauth.EffectiveTenantKey(strings.TrimSpace(userID), strings.TrimSpace(teamID)),
			UserID:    strings.TrimSpace(userID),
			TeamID:    strings.TrimSpace(teamID),
		}
	}
	tenantKey := forward.TenantKey

	s.bgMu.RLock()
	if s.closed.Load() {
		s.bgMu.RUnlock()
		return
	}
	s.bgWG.Add(1)
	go func() {
		defer s.bgWG.Done()
		bgCtx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		bgCtx = assistantruntime.WithTenantForwardContext(bgCtx, forward)

		if err := s.pushCanvasSessionsSync(bgCtx, bridge, cred, tenantKey, cleanCanvas); err != nil && bgCtx.Err() == nil {
			log.Printf("cloudspace: background session push failed canvas=%s err=%v", cleanCanvas, err)
		}
	}()
	s.bgMu.RUnlock()
}

func (s *Service) pushCanvasSessionsSync(
	ctx context.Context,
	bridge cloudsync.AssistantSessionBridge,
	cred cloudsync.Credential,
	tenantKey string,
	canvasID string,
) error {
	exported, err := bridge.ExportCanvasSessions(ctx, canvasID, 20)
	if err != nil || len(exported) == 0 {
		return err
	}
	remoteItems, err := s.client.ListCanvasSessions(ctx, cred, canvasID, false)
	if err != nil {
		return err
	}
	remoteByID := make(map[string]cloudsync.RemoteCanvasSessionItem, len(remoteItems))
	for _, item := range remoteItems {
		remoteByID[item.SessionID] = item
	}
	for _, exp := range exported {
		if len(exp.Payload) == 0 || string(exp.Payload) == "null" {
			continue
		}
		if !json.Valid(exp.Payload) {
			continue
		}
		remote, hasRemote := remoteByID[exp.SessionID]
		if hasRemote {
			if exp.ContentHash != "" && remote.ContentHash == exp.ContentHash {
				s.recordPushedSessionHash(tenantKey, canvasID, exp.SessionID, exp.ContentHash)
				continue
			}
			// Never overwrite a newer/deeper remote conversation history.
			if exp.TurnCount < remote.TurnCount {
				continue
			}
		}
		if exp.ContentHash != "" && s.lastPushedSessionHash(tenantKey, canvasID, exp.SessionID) == exp.ContentHash && hasRemote {
			continue
		}
		var baseRev int64
		if hasRemote {
			baseRev = remote.Revision
		}
		saved, putErr := s.client.PutCanvasSession(ctx, cred, canvasID, exp.SessionID, cloudsync.PutCanvasSessionRequest{
			BaseRevision: baseRev,
			Force:        false,
			IsCurrent:    exp.IsCurrent,
			Title:        exp.Title,
			TurnCount:    exp.TurnCount,
			DeviceName:   s.deviceName,
			Payload:      exp.Payload,
		})
		if putErr != nil {
			return putErr
		}
		hash := saved.ContentHash
		if hash == "" {
			hash = exp.ContentHash
		}
		if hash != "" {
			s.recordPushedSessionHash(tenantKey, canvasID, exp.SessionID, hash)
		}
	}
	return nil
}

func (s *Service) lastPushedSessionHash(tenantKey, canvasID, sessionID string) string {
	s.sessionHydrateMu.Lock()
	defer s.sessionHydrateMu.Unlock()
	return s.sessionPushHashes[sessionPushKey{tenantKey: tenantKey, canvasID: canvasID, sessionID: sessionID}]
}

func (s *Service) recordPushedSessionHash(tenantKey, canvasID, sessionID, hash string) {
	if hash == "" {
		return
	}
	s.sessionHydrateMu.Lock()
	defer s.sessionHydrateMu.Unlock()
	s.sessionPushHashes[sessionPushKey{tenantKey: tenantKey, canvasID: canvasID, sessionID: sessionID}] = hash
}
