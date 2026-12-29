package assistantturns

import (
	"context"
	"encoding/json"
	"errors"
	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/skills"
	localtask "infinite-canvas/backend/internal/task"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"infinite-canvas/backend/internal/model"
)

// Service owns assistant business-round algorithms. pi owns model session
// history; this type never stores a transcript.
type Service struct {
	store   Store
	canvas  CanvasFactory
	jsonDir string
	now     func() time.Time
}

// New constructs the domain service. jsonDir is the legacy assistant-turns
// directory; files there are imported on the accessed ID only.
func New(store Store, canvas CanvasFactory, jsonDir string) *Service {
	return &Service{store: store, canvas: canvas, jsonDir: jsonDir, now: func() time.Time { return time.Now().UTC() }}
}

func (s *Service) storeReady() bool {
	return s != nil && s.store != nil && s.store.Available()
}

func (s *Service) load(tx *gorm.DB, turnID string) (Record, error) {
	id := NormalizeTurnID(turnID)
	if id == "" {
		return Record{}, errInvalidID()
	}
	if s.storeReady() {
		row, err := s.store.Get(tx, id)
		if err == nil {
			return recordFromModel(row)
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return Record{}, err
		}
	}
	rec, err := s.importLegacyIfMissing(tx, id)
	if err != nil {
		return Record{}, err
	}
	return rec, nil
}

func (s *Service) persist(tx *gorm.DB, rec Record) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	return s.store.Save(tx, recordToModel(rec, s.now()))
}

func beginCollision() *Error {
	return &Error{Reason: ReasonIDCollision, Message: "同一轮次标识已用于不同的范围或身份"}
}

// Begin captures the pre-turn canvas document and verified references.
// Replaying the same ID with the same actor and scope returns the original
// snapshot revision. A different scope on that ID is refused. Legacy files
// are read-only migration inputs; this method never writes them.
func (s *Service) Begin(userID, canvasID, turnID string, input Input) (int64, error) {
	return s.BeginContext(context.Background(), userID, canvasID, turnID, input)
}

func (s *Service) BeginContext(ctx context.Context, userID, canvasID, turnID string, input Input) (int64, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	seenSkill := map[string]bool{}
	for _, pin := range input.SkillPins {
		if err := skills.ValidatePin(pin); err != nil {
			return 0, err
		}
		if seenSkill[pin.SkillID] {
			return 0, errors.New("技能版本选择重复")
		}
		seenSkill[pin.SkillID] = true
	}
	if err := requireActor(userID, canvasID); err != nil {
		return 0, err
	}
	id := NormalizeTurnID(turnID)
	if id == "" {
		return 0, errInvalidID()
	}
	if s.canvas == nil {
		return 0, errors.New("画布存储不可用")
	}
	if !s.storeReady() {
		return 0, storeUnavailable()
	}
	var rec Record
	if !ValidMode(input.PermissionMode) {
		return 0, &Error{Reason: "invalid_permission_mode", Message: "助手权限无效"}
	}
	err := s.store.DB().WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		existing, found, resolveErr := s.resolveIdentity(tx, id)
		if resolveErr != nil {
			return resolveErr
		}
		if found {
			if !existing.sameBeginScope(userID, canvasID, input) {
				return beginCollision()
			}
			if _, getErr := s.store.Get(tx, id); errors.Is(getErr, gorm.ErrRecordNotFound) {
				if _, insErr := s.store.Insert(tx, recordToModel(existing, s.now())); insErr != nil {
					return insErr
				}
			} else if getErr != nil {
				return getErr
			}
			rec = existing
			return nil
		}
		raw, canvasErr := s.canvas.BoundTo(tx).UserCanvasProject(userID, canvasID)
		if canvasErr != nil {
			return canvasErr
		}
		var doc map[string]any
		if err := json.Unmarshal(raw, &doc); err != nil {
			return err
		}
		associatedAssets, associatedTasks := AssociatedReferences(raw)
		rec = Record{
			PermissionMode:        Mode(input.PermissionMode),
			TurnID:                id,
			UserID:                userID,
			CanvasID:              canvasID,
			RevisionBefore:        DocumentRevision(doc),
			CreatedAt:             s.now(),
			State:                 StateOpen,
			SelectedNodeIDs:       uniqueSorted(input.SelectedNodeIDs),
			ReferencedAssetIDs:    uniqueSorted(input.AssetIDs),
			ReferencedCanvasIDs:   uniqueSorted(input.CanvasIDs),
			ReferencedResourceIDs: uniqueSorted(input.ResourceIDs),
			ExternalAssets:        NormalizeExternalAssetRefs(input.ExternalAssets),
			AssociatedAssetIDs:    associatedAssets,
			AssociatedTaskIDs:     associatedTasks,
			SkillPins:             SortedSkillPins(input.SkillPins),
		}
		now := s.now()
		inserted, insErr := s.store.Insert(tx, recordToModel(rec, now))
		if insErr != nil {
			return insErr
		}
		if inserted {
			return nil
		}
		existingRow, getErr := s.store.Get(tx, id)
		if getErr != nil {
			return getErr
		}
		existingRec, recErr := recordFromModel(existingRow)
		if recErr != nil {
			return recErr
		}
		if !existingRec.sameBeginScope(userID, canvasID, input) {
			return beginCollision()
		}
		rec = existingRec
		return nil
	})
	if err != nil {
		return 0, err
	}
	s.prune()
	return rec.RevisionBefore, nil
}

// ScopeForHost returns the verified range for an open, non-undone round
// owned by userID. ok is false when the round is missing, foreign, settled,
// or already undone.
func (s *Service) ScopeForHost(userID, turnID string) (Scope, bool, error) {
	if strings.TrimSpace(userID) == "" {
		return Scope{}, false, nil
	}
	if NormalizeTurnID(turnID) == "" {
		return Scope{}, false, nil
	}
	rec, err := s.load(nil, turnID)
	if err != nil {
		if isMissing(err) {
			return Scope{}, false, nil
		}
		var turnErr *Error
		if errors.As(err, &turnErr) && turnErr.Reason == ReasonNotFound {
			return Scope{}, false, nil
		}
		return Scope{}, false, err
	}
	if rec.UserID != userID || rec.Undone || rec.effectiveState() != StateOpen {
		return Scope{}, false, nil
	}
	readDB := s.readDB()
	if err := s.continuationTurnAllowed(readDB, turnID); err != nil {
		return Scope{}, false, err
	}
	authorizedTaskIDs, receiptAssetIDs, receiptMediaResourceIDs, err := s.receiptMediaRefsForTurn(rec.UserID, rec, true)
	if err != nil {
		return Scope{}, false, err
	}
	sessionAssets, sessionMediaResources, sessionTaskIDs, err := s.sessionMediaRefs(rec)
	if err != nil {
		return Scope{}, false, err
	}
	taskOutputAssetIDs, taskOutputResourceIDs, err := s.taskOutputMediaRefs(
		readDB,
		rec.UserID,
		rec.CanvasID,
		Mode(rec.PermissionMode) == PermissionFullAccess,
		append(append([]string{}, authorizedTaskIDs...), sessionTaskIDs...),
	)
	if err != nil {
		return Scope{}, false, err
	}
	sessionPins, err := s.sessionSkillPins(rec)
	if err != nil {
		return Scope{}, false, err
	}
	// Active pins authorize exact resources on a continued round without
	// confusing the historical transcript union with the current selection.
	activePins := []skills.Pin{}
	if rec.DurableSessionID != "" {
		var contextRow model.AssistantSkillContext
		queryErr := readDB.Where(&model.AssistantSkillContext{UserID: userID, CanvasID: rec.CanvasID, DurableSessionID: rec.DurableSessionID}).First(&contextRow).Error
		if queryErr == nil {
			current, decodeErr := contextProjection(contextRow)
			if decodeErr != nil {
				return Scope{}, false, decodeErr
			}
			if current.Lifecycle != "active" {
				return Scope{}, false, contextError("skill_scope_reset_pending", "独立任务正在准备")
			}
			activePins = current.ActivePins
		} else if !errors.Is(queryErr, gorm.ErrRecordNotFound) {
			return Scope{}, false, queryErr
		}
	}
	sessionResources, err := s.sessionResourceIDs(rec)
	if err != nil {
		return Scope{}, false, err
	}
	sessionExternals, err := loadSessionExternalAssets(readDB, rec)
	if err != nil {
		return Scope{}, false, err
	}
	referencedAssetIDs := uniqueSorted(append(append(append(append([]string{}, rec.ReferencedAssetIDs...), receiptAssetIDs...), sessionAssets...), taskOutputAssetIDs...))
	mediaResourceIDs := uniqueSorted(append(append(append([]string{}, receiptMediaResourceIDs...), sessionMediaResources...), taskOutputResourceIDs...))
	return Scope{
		PermissionMode:     Mode(rec.PermissionMode),
		CanvasID:           rec.CanvasID,
		AssetIDs:           uniqueSorted(append(append([]string{}, referencedAssetIDs...), rec.AssociatedAssetIDs...)),
		ReferencedAssetIDs: referencedAssetIDs,
		CanvasIDs:          uniqueSorted(rec.ReferencedCanvasIDs),
		ResourceIDs:        uniqueSorted(append(append([]string{}, rec.ReferencedResourceIDs...), sessionResources...)),
		MediaResourceIDs:   mediaResourceIDs,
		ExternalAssets:     NormalizeExternalAssetRefs(append(sessionExternals, rec.ExternalAssets...)),
		TaskIDs:            authorizedTaskIDs,
		SkillPins:          SortedSkillPins(rec.SkillPins),
		ActiveSkillPins:    activePins,
		SessionSkillPins:   sessionPins,
	}, true, nil
}

var mediaReceiptOps = []string{
	"asset.entity.upsert",
	"localmount.materialize",
	"director.prop.generate_3d",
	"canvas.timeline.render",
	"canvas.generation.submit",
	"canvas.generation.regenerate",
	"canvas.media.upscale",
	"canvas.video.smart_erase",
}

func (s *Service) receiptMediaRefsForTurn(userID string, rec Record, strict bool) (taskIDs, assetIDs, mediaResourceIDs []string, err error) {
	receipts, err := s.store.SucceededByTurn(nil, userID, rec.TurnID)
	if err != nil {
		return nil, nil, nil, err
	}
	parsedTasks, parsedAssets, parsedMedia, err := parseReceiptMediaRefs(rec.CanvasID, rec.PermissionMode, receipts, strict)
	if err != nil {
		return nil, nil, nil, err
	}
	return uniqueSorted(append(append([]string{}, rec.AssociatedTaskIDs...), parsedTasks...)), parsedAssets, parsedMedia, nil
}

func parseReceiptMediaRefs(canvasID, permissionMode string, receipts []model.AgentOpRecord, strict bool) (taskIDs, assetIDs, mediaResourceIDs []string, err error) {
	fullAccess := Mode(permissionMode) == PermissionFullAccess
	for _, receipt := range receipts {
		switch receipt.Op {
		case "asset.entity.upsert":
			var result struct {
				AssetID string `json:"assetId"`
			}
			if json.Unmarshal([]byte(receipt.ResultJSON), &result) == nil && strings.TrimSpace(result.AssetID) != "" {
				assetIDs = append(assetIDs, strings.TrimSpace(result.AssetID))
			}
		case "localmount.materialize":
			var result struct {
				ResourceID string `json:"resourceId"`
				AssetID    string `json:"assetId"`
			}
			if json.Unmarshal([]byte(receipt.ResultJSON), &result) == nil {
				if id := strings.TrimSpace(result.ResourceID); id != "" {
					mediaResourceIDs = append(mediaResourceIDs, id)
				}
				if id := strings.TrimSpace(result.AssetID); id != "" {
					assetIDs = append(assetIDs, id)
				}
			}
		case "director.prop.generate_3d":
			var result struct {
				CanvasID          string `json:"canvasId"`
				PreviewResourceID string `json:"previewResourceId"`
			}
			if json.Unmarshal([]byte(receipt.ResultJSON), &result) == nil &&
				(result.CanvasID == canvasID || fullAccess) {
				if id := strings.TrimSpace(result.PreviewResourceID); id != "" {
					mediaResourceIDs = append(mediaResourceIDs, id)
				}
			}
		case "canvas.timeline.render",
			"canvas.generation.submit",
			"canvas.generation.regenerate",
			"canvas.media.upscale",
			"canvas.video.smart_erase":
			var result struct {
				CanvasID string   `json:"canvasId"`
				TaskID   string   `json:"taskId"`
				TaskIDs  []string `json:"taskIds"`
			}
			if json.Unmarshal([]byte(receipt.ResultJSON), &result) != nil {
				if strict {
					return nil, nil, nil, errors.New("本地渲染回执损坏")
				}
				continue
			}
			if (result.CanvasID == canvasID || fullAccess) && strings.TrimSpace(result.TaskID) != "" {
				taskIDs = append(taskIDs, result.TaskID)
			}
			if result.CanvasID == canvasID {
				taskIDs = append(taskIDs, result.TaskIDs...)
			}
		}
	}
	return uniqueSorted(taskIDs), uniqueSorted(assetIDs), uniqueSorted(mediaResourceIDs), nil
}

// taskOutputMediaRefs extracts secondary (outputIndex > 0) multi-output
// generation artifacts (e.g. extra stems from stem_separation, companion audio
// from video_translation, or extra images from multi-image/layers tasks) that
// cannot bind to the task's primary node. Primary (outputIndex == 0) outputs
// intentionally continue requiring node binding before media inspection.
// When !fullAccess and the tasks table exists, candidateTaskIDs are filtered
// to rows owned by (userID, canvasID) so cross-canvas task IDs cannot leak.
func (s *Service) taskOutputMediaRefs(readDB *gorm.DB, userID, canvasID string, fullAccess bool, candidateTaskIDs []string) (assetIDs, resourceIDs []string, err error) {
	authorizedTaskIDs := uniqueSorted(candidateTaskIDs)
	if len(authorizedTaskIDs) == 0 || readDB == nil {
		return nil, nil, nil
	}
	if !readDB.Migrator().HasTable(&model.Result{}) {
		return nil, nil, nil
	}
	if !fullAccess && readDB.Migrator().HasTable(&model.Task{}) {
		var ownedTaskIDs []string
		if err := readDB.Model(&model.Task{}).
			Where("user_id = ? AND project_id = ? AND id IN ?", userID, canvasID, authorizedTaskIDs).
			Pluck("id", &ownedTaskIDs).Error; err != nil {
			return nil, nil, err
		}
		authorizedTaskIDs = uniqueSorted(ownedTaskIDs)
		if len(authorizedTaskIDs) == 0 {
			return nil, nil, nil
		}
	}
	var rows []model.Result
	if err := readDB.Select("url", "payload").
		Where("user_id = ? AND task_id IN ? AND kind = ?", userID, authorizedTaskIDs, localtask.ResultKindGenerationOutput).
		Find(&rows).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range rows {
		out, decodeErr := localtask.DecodeOutputPayload(row.Payload)
		if decodeErr != nil {
			continue
		}
		if out.OutputIndex <= 0 || strings.TrimSpace(out.MaterializationErrorCode) != "" {
			continue
		}
		if id := strings.TrimSpace(out.MaterializedAssetID); id != "" {
			assetIDs = append(assetIDs, id)
		}
		resID := strings.TrimSpace(out.ResourceID)
		if resID == "" {
			resID = assets.ResourceID(row.URL)
		}
		if resID != "" {
			resourceIDs = append(resourceIDs, resID)
		}
	}
	return uniqueSorted(assetIDs), uniqueSorted(resourceIDs), nil
}

// sessionMediaRefs collects assets, receipt-produced media resource IDs, and
// prior authorized task IDs from earlier rounds of the same Durable
// conversation, owner, and canvas in a single pair of queries.
// Receipt-produced media resources are exposed only via MediaResourceIDs
// (media.* and canvas.node.bind_asset), never ResourceIDs (file.read).
func (s *Service) sessionMediaRefs(rec Record) (assetIDs, mediaResourceIDs, taskIDs []string, err error) {
	readDB := s.readDB()
	if strings.TrimSpace(rec.DurableSessionID) == "" || readDB == nil {
		return nil, nil, nil, nil
	}
	var rows []model.AssistantTurn
	if err := readDB.Select("turn_id", "referenced_asset_ids", "associated_task_ids").
		Where("user_id = ? AND canvas_id = ? AND durable_session_id = ? AND turn_id <> ? AND created_at <= ?", rec.UserID, rec.CanvasID, rec.DurableSessionID, rec.TurnID, rec.CreatedAt).
		Find(&rows).Error; err != nil {
		return nil, nil, nil, err
	}
	if len(rows) == 0 {
		return nil, nil, nil, nil
	}
	priorTurnIDs := make([]string, 0, len(rows))
	for _, row := range rows {
		priorTurnIDs = append(priorTurnIDs, row.TurnID)
		ids, decErr := decodeStringList(row.ReferencedAssetIDs)
		if decErr != nil {
			return nil, nil, nil, decErr
		}
		assetIDs = append(assetIDs, ids...)
		tIDs, decErr := decodeStringList(row.AssociatedTaskIDs)
		if decErr != nil {
			return nil, nil, nil, decErr
		}
		taskIDs = append(taskIDs, tIDs...)
	}
	var receipts []model.AgentOpRecord
	if err := readDB.Select("turn_id", "op", "result_json").
		Where("user_id = ? AND turn_id IN ? AND op IN ? AND status = ?", rec.UserID, priorTurnIDs, mediaReceiptOps, "succeeded").
		Find(&receipts).Error; err != nil {
		return nil, nil, nil, err
	}
	parsedTasks, parsedAssets, parsedMedia, err := parseReceiptMediaRefs(rec.CanvasID, rec.PermissionMode, receipts, false)
	if err != nil {
		return nil, nil, nil, err
	}
	taskIDs = uniqueSorted(append(taskIDs, parsedTasks...))
	assetIDs = uniqueSorted(append(assetIDs, parsedAssets...))
	mediaResourceIDs = uniqueSorted(parsedMedia)
	return assetIDs, mediaResourceIDs, taskIDs, nil
}

// sessionResourceIDs returns resource IDs attached in earlier rounds of the
// same Durable conversation, owner, and canvas so follow-up turns can read them
// without crossing project boundaries.
func (s *Service) sessionResourceIDs(rec Record) ([]string, error) {
	readDB := s.readDB()
	if strings.TrimSpace(rec.DurableSessionID) == "" || readDB == nil {
		return nil, nil
	}
	var rows []model.AssistantTurn
	if err := readDB.Select("turn_id", "referenced_resource_ids").
		Where("user_id = ? AND canvas_id = ? AND durable_session_id = ? AND turn_id <> ? AND referenced_resource_ids <> ''", rec.UserID, rec.CanvasID, rec.DurableSessionID, rec.TurnID).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := []string{}
	for _, row := range rows {
		ids, err := decodeStringList(row.ReferencedResourceIDs)
		if err != nil {
			return nil, err
		}
		out = append(out, ids...)
	}
	return uniqueSorted(out), nil
}

// sessionSkillPins returns the exact pins of other rounds bound to the same
// Durable conversation and owner. Undone rounds still count: their skill text
// remains in the conversation transcript.
func (s *Service) sessionSkillPins(rec Record) ([]skills.Pin, error) {
	readDB := s.readDB()
	if strings.TrimSpace(rec.DurableSessionID) == "" || readDB == nil {
		return nil, nil
	}
	var rows []model.AssistantTurn
	if err := readDB.Select("turn_id", "skill_pins_json").
		Where("user_id = ? AND durable_session_id = ? AND turn_id <> ? AND skill_pins_json <> ''", rec.UserID, rec.DurableSessionID, rec.TurnID).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	seen := map[skills.Pin]bool{}
	pins := []skills.Pin{}
	for _, row := range rows {
		var stored []skills.Pin
		if json.Unmarshal([]byte(row.SkillPinsJSON), &stored) != nil {
			return nil, errCorruptStored()
		}
		for _, pin := range stored {
			if identity := pin.Identity(); !seen[identity] {
				seen[identity] = true
				pins = append(pins, pin)
			}
		}
	}
	return SortedSkillPins(pins), nil
}

// Finalize settles an open round from this round's succeeded receipts.
// Receipt query failure keeps the snapshot. Already settled or undone rounds
// are left unchanged.
func (s *Service) Finalize(turnID string) error {
	id := NormalizeTurnID(turnID)
	if id == "" {
		return nil
	}
	if !s.storeReady() {
		_, err := s.readLegacyFile(id)
		if isMissing(err) {
			return nil
		}
		if err != nil {
			return err
		}
		return storeUnavailable()
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		// Share the operation guard's root-row lock before reading receipts.
		var locked model.AssistantTurn
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("turn_id = ?", id).Find(&locked).Error; err != nil {
			return err
		}
		rec, err := s.load(tx, id)
		if err != nil {
			if isMissing(err) {
				return nil
			}
			var turnErr *Error
			if errors.As(err, &turnErr) && (turnErr.Reason == ReasonNotFound || turnErr.Reason == ReasonCorruptFile) {
				if turnErr.Reason == ReasonCorruptFile {
					return err
				}
				return nil
			}
			return err
		}
		if rec.Undone || rec.effectiveState() == StateSettled {
			return nil
		}
		receipts, err := s.store.SucceededByTurn(tx, rec.UserID, rec.TurnID)
		if err != nil {
			return err
		}
		change, err := changeFromReceipts(rec, receipts)
		if err != nil {
			return err
		}
		rec.State = StateSettled
		rec.Change = change
		if err := s.persist(tx, rec); err != nil {
			return err
		}
		if err := tx.Model(&model.AgentOpRecord{}).
			Where("user_id = ? AND op = ? AND turn_id = ? AND status = ?", rec.UserID, "assistant.tool.approval", rec.TurnID, "approval:pending").
			Update("status", "approval:closed").Error; err != nil {
			return err
		}
		return tx.Model(&model.AssistantContinuation{}).Where("turn_id = ? AND state IN ?", rec.TurnID, []string{"claimed", "running"}).Update("state", "done").Error
	})
}

// History projects durable receipts for an owner-scoped round. Open rounds
// reconstruct change from receipts without settling.
func (s *Service) History(userID, canvasID, turnID string) (*HistoryState, error) {
	if NormalizeTurnID(turnID) == "" {
		return nil, nil
	}
	if err := requireActor(userID, canvasID); err != nil {
		return nil, nil
	}
	rec, err := s.load(nil, turnID)
	if err != nil {
		if isMissing(err) {
			return nil, nil
		}
		var turnErr *Error
		if errors.As(err, &turnErr) && turnErr.Reason == ReasonNotFound {
			return nil, nil
		}
		return nil, err
	}
	if rec.UserID != userID || rec.CanvasID != canvasID {
		return nil, nil
	}
	change := rec.Change
	if rec.effectiveState() == StateOpen && !rec.Undone {
		if !s.storeReady() {
			return nil, storeUnavailable()
		}
		receipts, err := s.store.SucceededByTurn(nil, rec.UserID, rec.TurnID)
		if err != nil {
			return nil, err
		}
		change, err = changeFromReceipts(rec, receipts)
		if err != nil {
			return nil, err
		}
	}
	return &HistoryState{Change: change, Undone: rec.Undone, ContinuationInvalidated: rec.ContinuationInvalidated, PermissionMode: Mode(rec.PermissionMode), SkillPins: SortedSkillPins(rec.SkillPins)}, nil
}

// CheckProposalRunnable is the server gate before a generation the round
// suggested is started. Undo and a changed intent both invalidate unstarted
// proposals, even when automatic continuation is disabled. Missing or foreign
// rounds read as not found.
func (s *Service) CheckProposalRunnable(userID, canvasID, turnID string) error {
	if err := requireActor(userID, canvasID); err != nil {
		return err
	}
	if NormalizeTurnID(turnID) == "" {
		return errNotFound()
	}
	rec, err := s.load(nil, turnID)
	if err != nil {
		if isMissing(err) {
			return errNotFound()
		}
		return err
	}
	if rec.UserID != userID || rec.CanvasID != canvasID {
		return errNotFound()
	}
	if rec.Undone {
		return &Error{Reason: ReasonUndone, Message: "这一轮已撤销，不会生成。"}
	}
	if rec.ContinuationInvalidated {
		return continuationError("intent_changed")
	}
	return nil
}

// Undone reports whether the owner-scoped round carries a durable undo marker.
func (s *Service) Undone(userID, canvasID, turnID string) bool {
	if err := requireActor(userID, canvasID); err != nil {
		return false
	}
	if NormalizeTurnID(turnID) == "" {
		return false
	}
	rec, err := s.load(nil, turnID)
	return err == nil && rec.UserID == userID && rec.CanvasID == canvasID && rec.Undone
}

// ChangeFromReceipts reconstructs canvas changes from succeeded receipts for this turn.
func (s *Service) ChangeFromReceipts(rec Record) (*Change, error) {
	if strings.TrimSpace(rec.TurnID) == "" {
		return nil, errors.New("助手操作回执不可用")
	}
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	receipts, err := s.store.SucceededByTurn(nil, rec.UserID, rec.TurnID)
	if err != nil {
		return nil, err
	}
	return changeFromReceipts(rec, receipts)
}

func (s *Service) prune() {
	if !s.storeReady() {
		return
	}
	ids, err := s.store.ListPrunable(nil, retainSettled)
	if err != nil || len(ids) == 0 {
		return
	}
	_ = s.store.CompactDocuments(nil, ids)
}

// Load is used by app tests that previously inspected JSON files.
func (s *Service) Load(turnID string) (Record, error) {
	return s.load(nil, turnID)
}

// VerifyOpenTurnInTx must run INSIDE the operation transaction that writes
// the canvas mutation and AgentOpRecord. An external ScopeForHost preflight
// does not close the settle/write race: Finalize can settle between preflight
// and the operation commit.
//
// Signature for Lead / common-ops:
//
//	func (s *assistantturns.Service) VerifyOpenTurnInTx(tx *gorm.DB, userID, turnID, canvasID string) error
//
// Call with the same tx used to insert agent_op_records. Empty turnID means
// the write is not turn-attributed (CLI/MCP) and is allowed. A non-empty
// turnID takes a write lock on the round row and refuses settled, undone,
// foreign, or canvas-mismatched rounds.
func (s *Service) VerifyOpenTurnInTx(tx *gorm.DB, userID, turnID, canvasID string) error {
	if strings.TrimSpace(turnID) == "" {
		return nil
	}
	if tx == nil {
		return errors.New("助手回合校验必须在操作事务内执行")
	}
	if strings.TrimSpace(canvasID) != "" {
		if err := requireActor(userID, canvasID); err != nil {
			return err
		}
	} else if strings.TrimSpace(userID) == "" {
		return &Error{Reason: ReasonIdentity, Message: "缺少用户或画布身份"}
	}
	id := NormalizeTurnID(turnID)
	if id == "" {
		return errInvalidID()
	}
	if !s.storeReady() {
		return storeUnavailable()
	}
	rec, err := s.lockOpenTurn(tx, userID, turnID, canvasID)
	if err != nil {
		return err
	}
	if Mode(rec.PermissionMode) == PermissionReadOnly {
		return &Error{Reason: "scope_denied", Message: "本轮助手只能读取"}
	}
	return nil
}

func (s *Service) lockOpenTurn(tx *gorm.DB, userID, turnID, canvasID string) (Record, error) {
	id := NormalizeTurnID(turnID)
	var rec Record
	var row model.AssistantTurn
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("turn_id = ?", id).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		imported, importErr := s.importLegacyIfMissing(tx, id)
		if importErr != nil {
			if isMissing(importErr) {
				return Record{}, &Error{Reason: ReasonNotOpen, Message: "这一轮不存在或已结束"}
			}
			return Record{}, importErr
		}
		rec = imported
	} else if err != nil {
		return Record{}, err
	} else {
		decoded, recErr := recordFromModel(&row)
		if recErr != nil {
			return Record{}, recErr
		}
		rec = decoded
	}
	if rec.UserID != userID || (canvasID != "" && rec.CanvasID != canvasID && Mode(rec.PermissionMode) != PermissionFullAccess) || rec.Undone || rec.effectiveState() != StateOpen {
		return Record{}, &Error{Reason: ReasonNotOpen, Message: "这一轮不存在或已结束"}
	}
	if err := s.continuationTurnAllowed(tx, id); err != nil {
		return Record{}, err
	}
	result := tx.Model(&model.AssistantTurn{}).
		Where("turn_id = ? AND user_id = ? AND state = ? AND undone = ?", id, userID, StateOpen, false).
		Update("updated_at", s.now())
	if result.Error != nil {
		return Record{}, result.Error
	}
	if result.RowsAffected != 1 {
		return Record{}, &Error{Reason: ReasonNotOpen, Message: "这一轮不存在或已结束"}
	}
	return rec, nil
}
