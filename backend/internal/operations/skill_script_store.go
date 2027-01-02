package operations

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/detachedexec"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/skills"
)

var (
	confirmScriptInFlightMu sync.Mutex
	confirmScriptInFlight   = map[string]struct{}{}
)

func tryEnterConfirmScript(userID, proposalID string) bool {
	key := strings.TrimSpace(userID) + "\x00" + strings.TrimSpace(proposalID)
	confirmScriptInFlightMu.Lock()
	defer confirmScriptInFlightMu.Unlock()
	if _, exists := confirmScriptInFlight[key]; exists {
		return false
	}
	confirmScriptInFlight[key] = struct{}{}
	return true
}

func leaveConfirmScript(userID, proposalID string) {
	key := strings.TrimSpace(userID) + "\x00" + strings.TrimSpace(proposalID)
	confirmScriptInFlightMu.Lock()
	delete(confirmScriptInFlight, key)
	confirmScriptInFlightMu.Unlock()
}

const (
	skillScriptProposalOpName    = "skill.script.proposal"
	skillScriptAllowOpName       = "skill.script.session_allow"
	skillScriptAutoRunSettingKey = "assistant_skill_script_auto_run"
)

type SkillScriptProposal struct {
	ProposalID            string                  `json:"proposalId"`
	OpID                  string                  `json:"opId,omitempty"`
	DetachKey             string                  `json:"detachKey,omitempty"`
	TurnID                string                  `json:"turnId"`
	CanvasID              string                  `json:"canvasId"`
	SessionID             string                  `json:"sessionId,omitempty"`
	SkillID               string                  `json:"skillId"`
	SkillName             string                  `json:"skillName"`
	VersionID             string                  `json:"versionId"`
	Version               string                  `json:"version"`
	ContentHash           string                  `json:"contentHash"`
	ScriptPath            string                  `json:"scriptPath"`
	Interpreter           string                  `json:"interpreter"`
	Args                  []string                `json:"args"`
	Stdin                 string                  `json:"stdin,omitempty"`
	StdinPreview          string                  `json:"stdinPreview,omitempty"`
	HasStdin              bool                    `json:"hasStdin,omitempty"`
	TimeoutSec            int                     `json:"timeoutSec"`
	UseWorkspaceOutputDir bool                    `json:"useWorkspaceOutputDir,omitempty"`
	Note                  string                  `json:"note,omitempty"`
	Status                string                  `json:"status"`
	Result                *skills.ScriptRunResult `json:"result,omitempty"`
	CreatedAt             string                  `json:"createdAt,omitempty"`
	UpdatedAt             string                  `json:"updatedAt,omitempty"`
}

func (p SkillScriptProposal) PublicView() SkillScriptProposal {
	out := p
	out.Stdin = ""
	if out.Args == nil {
		out.Args = []string{}
	}
	return out
}

func skillScriptProposalOpID(proposalID string) string {
	return "script-proposal:" + strings.TrimSpace(proposalID)
}

func newSkillScriptProposalID() string {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return fmt.Sprintf("sp-%d", time.Now().UnixNano())
	}
	return "sp-" + hex.EncodeToString(buf[:])
}

func skillScriptAllowOpID(canvasID, sessionID string, pin skills.Pin, scriptPath string) string {
	id := pin.Identity()
	raw := strings.Join([]string{
		strings.TrimSpace(canvasID),
		strings.TrimSpace(sessionID),
		strings.TrimSpace(id.SkillID),
		strings.TrimSpace(id.VersionID),
		strings.TrimSpace(id.ContentHash),
		strings.TrimSpace(scriptPath),
	}, "\x00")
	sum := sha256.Sum256([]byte(raw))
	return "script-allow:" + hex.EncodeToString(sum[:])
}

func UpsertSkillScriptProposal(db *gorm.DB, userID string, proposal SkillScriptProposal) error {
	if db == nil || strings.TrimSpace(proposal.ProposalID) == "" {
		return nil
	}
	if proposal.Args == nil {
		proposal.Args = []string{}
	}
	encoded, err := json.Marshal(proposal)
	if err != nil {
		return err
	}
	opID := skillScriptProposalOpID(proposal.ProposalID)
	status := "script:" + strings.TrimSpace(proposal.Status)
	var existing model.AgentOpRecord
	findErr := db.Where("user_id = ? AND op_id = ?", userID, opID).First(&existing).Error
	if errors.Is(findErr, gorm.ErrRecordNotFound) {
		return db.Create(&model.AgentOpRecord{
			OpID:        opID,
			UserID:      userID,
			Op:          skillScriptProposalOpName,
			PayloadHash: strings.TrimSpace(proposal.CanvasID),
			Status:      status,
			ResultJSON:  string(encoded),
			TurnID:      strings.TrimSpace(proposal.TurnID),
			ClientID:    strings.TrimSpace(proposal.SessionID),
		}).Error
	}
	if findErr != nil {
		return findErr
	}
	return db.Model(&model.AgentOpRecord{}).Where("user_id = ? AND op_id = ?", userID, opID).Updates(map[string]any{
		"payload_hash": strings.TrimSpace(proposal.CanvasID),
		"status":       status,
		"result_json":  string(encoded),
		"turn_id":      strings.TrimSpace(proposal.TurnID),
		"client_id":    strings.TrimSpace(proposal.SessionID),
	}).Error
}

func LookupSkillScriptProposal(db *gorm.DB, userID, proposalID string) (*SkillScriptProposal, error) {
	if db == nil || strings.TrimSpace(proposalID) == "" {
		return nil, nil
	}
	var rec model.AgentOpRecord
	err := db.Where("user_id = ? AND op_id = ?", userID, skillScriptProposalOpID(proposalID)).First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var proposal SkillScriptProposal
	if err := json.Unmarshal([]byte(rec.ResultJSON), &proposal); err != nil {
		return nil, err
	}
	return &proposal, nil
}

func canonicalProposalDetachKey(proposalID, opID string) string {
	if trimmedOp := strings.TrimSpace(opID); trimmedOp != "" {
		return "op:" + trimmedOp
	}
	return "proposal:" + strings.TrimSpace(proposalID)
}

func LookupScriptProposalByOpID(db *gorm.DB, userID, opID string) (*SkillScriptProposal, error) {
	opID = strings.TrimSpace(opID)
	if db == nil || opID == "" {
		return nil, nil
	}
	var recs []model.AgentOpRecord
	if err := db.Where("user_id = ? AND op = ?", userID, skillScriptProposalOpName).
		Order("updated_at DESC").Find(&recs).Error; err != nil {
		return nil, err
	}
	for _, rec := range recs {
		var proposal SkillScriptProposal
		if err := json.Unmarshal([]byte(rec.ResultJSON), &proposal); err != nil {
			continue
		}
		if strings.TrimSpace(proposal.OpID) == opID {
			return &proposal, nil
		}
	}
	return nil, nil
}

func hasRunningOpRecord(db *gorm.DB, userID, opID string) bool {
	opID = strings.TrimSpace(opID)
	if db == nil || opID == "" {
		return false
	}
	var rec model.AgentOpRecord
	err := db.Select("status").Where("user_id = ? AND op_id = ?", userID, opID).First(&rec).Error
	return err == nil && rec.Status == "running"
}

// ReconcileDetachedSkillProposal finalizes a running proposal if its detached script already completed on disk.
func ReconcileDetachedSkillProposal(db *gorm.DB, dataDir, userID string, proposal *SkillScriptProposal) bool {
	if db == nil || proposal == nil || proposal.Status != "running" || IsWebMode() {
		return false
	}
	if strings.TrimSpace(dataDir) == "" {
		root := detachedexec.DefaultRoot()
		if root != "" {
			dataDir = filepath.Dir(root)
		}
	}
	if strings.TrimSpace(dataDir) == "" {
		return false
	}
	detachKey := strings.TrimSpace(proposal.DetachKey)
	if detachKey == "" {
		detachKey = canonicalProposalDetachKey(proposal.ProposalID, proposal.OpID)
	}
	res, finished := skills.CollectDetachedSkillResult(dataDir, userID, detachKey, proposal.CanvasID, proposal.ProposalID, proposal.UseWorkspaceOutputDir)
	if !finished || res == nil {
		// Only heal orphaned dead-without-exit proposals after a conservative grace window
		// so we never race with an in-flight proposal launch, and never interfere while an
		// uncommitted AgentOpRecord is still awaiting replay.
		if !hasRunningOpRecord(db, userID, proposal.OpID) && skills.IsDetachedSkillRunOrphaned(dataDir, userID, detachKey) {
			if updatedAt, err := time.Parse(time.RFC3339, proposal.UpdatedAt); err == nil && time.Since(updatedAt) > 15*time.Second {
				proposal.Status = "failed"
				proposal.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
				if UpsertSkillScriptProposal(db, userID, *proposal) == nil {
					skills.CleanupDetachedSkillRun(dataDir, userID, detachKey)
					return true
				}
			}
		}
		return false
	}
	PersistScriptOutputResources(db, dataDir, userID, proposal.CanvasID, proposal.ProposalID, res)
	proposal.Status = scriptStatusFromResult(res)
	proposal.Result = res
	proposal.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := UpsertSkillScriptProposal(db, userID, *proposal); err != nil {
		return false
	}
	// Preserve runDir while the parent AgentOpRecord is still "running" so a post-restart
	// replay can safely finalize the op before removing detached artifacts.
	if !hasRunningOpRecord(db, userID, proposal.OpID) {
		skills.CleanupDetachedSkillRun(dataDir, userID, detachKey)
	}
	return true
}

func ListTurnSkillScriptProposals(db *gorm.DB, userID, canvasID, turnID string) ([]SkillScriptProposal, error) {
	if db == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(turnID) == "" {
		return []SkillScriptProposal{}, nil
	}
	query := db.Where("user_id = ? AND op = ? AND turn_id = ?", userID, skillScriptProposalOpName, strings.TrimSpace(turnID))
	if trimmedCanvas := strings.TrimSpace(canvasID); trimmedCanvas != "" {
		query = query.Where("payload_hash = ?", trimmedCanvas)
	}
	var rows []model.AgentOpRecord
	if err := query.Order("created_at ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]SkillScriptProposal, 0, len(rows))
	for _, row := range rows {
		var item SkillScriptProposal
		if json.Unmarshal([]byte(row.ResultJSON), &item) != nil {
			continue
		}
		if item.Status == "running" {
			ReconcileDetachedSkillProposal(db, "", userID, &item)
		}
		out = append(out, item.PublicView())
	}
	return out, nil
}

func RecordSessionScriptAllow(db *gorm.DB, userID, canvasID, sessionID string, pin skills.Pin, scriptPath string) error {
	if db == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(canvasID) == "" || strings.TrimSpace(sessionID) == "" || strings.TrimSpace(scriptPath) == "" {
		return nil
	}
	opID := skillScriptAllowOpID(canvasID, sessionID, pin, scriptPath)
	payload, _ := json.Marshal(map[string]any{
		"canvasId":    canvasID,
		"sessionId":   sessionID,
		"skillId":     pin.SkillID,
		"versionId":   pin.VersionID,
		"contentHash": pin.ContentHash,
		"scriptPath":  scriptPath,
	})
	var existing model.AgentOpRecord
	err := db.Where("user_id = ? AND op_id = ?", userID, opID).First(&existing).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return db.Create(&model.AgentOpRecord{
			OpID:        opID,
			UserID:      userID,
			Op:          skillScriptAllowOpName,
			PayloadHash: strings.TrimSpace(canvasID),
			Status:      "allow:active",
			ResultJSON:  string(payload),
			ClientID:    strings.TrimSpace(sessionID),
		}).Error
	}
	if err != nil {
		return err
	}
	return db.Model(&model.AgentOpRecord{}).Where("user_id = ? AND op_id = ?", userID, opID).Update("status", "allow:active").Error
}

func IsSessionScriptAllowed(db *gorm.DB, userID, canvasID, sessionID string, pin skills.Pin, scriptPath string) bool {
	if db == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(canvasID) == "" || strings.TrimSpace(sessionID) == "" || strings.TrimSpace(scriptPath) == "" {
		return false
	}
	opID := skillScriptAllowOpID(canvasID, sessionID, pin, scriptPath)
	var rec model.AgentOpRecord
	err := db.Where("user_id = ? AND op_id = ? AND status = ?", userID, opID, "allow:active").First(&rec).Error
	return err == nil
}

func RevokeSessionScriptAllows(db *gorm.DB, userID, canvasID, sessionID string) error {
	if db == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(canvasID) == "" {
		return nil
	}
	query := db.Where("user_id = ? AND op = ? AND payload_hash = ?", userID, skillScriptAllowOpName, strings.TrimSpace(canvasID))
	if trimmedSession := strings.TrimSpace(sessionID); trimmedSession != "" {
		query = query.Where("client_id = ?", trimmedSession)
	}
	return query.Delete(&model.AgentOpRecord{}).Error
}

// SkillScriptAutoRunEnabled reports the workspace setting that lets the
// assistant run skill scripts without a per-script confirmation card.
func SkillScriptAutoRunEnabled(db *gorm.DB) bool {
	if db == nil {
		return false
	}
	var setting model.SystemSetting
	if err := db.Select("value_json").First(&setting, "key = ?", skillScriptAutoRunSettingKey).Error; err != nil {
		return false
	}
	var enabled bool
	if err := json.Unmarshal([]byte(setting.ValueJSON), &enabled); err != nil {
		return false
	}
	return enabled
}

// SetSkillScriptAutoRun persists the workspace setting in the same
// SystemSetting store used by other local workspace preferences.
func SetSkillScriptAutoRun(db *gorm.DB, enabled bool) error {
	if db == nil {
		return errors.New("settings unavailable")
	}
	encoded, err := json.Marshal(enabled)
	if err != nil {
		return err
	}
	var existing model.SystemSetting
	findErr := db.Select("key").First(&existing, "key = ?", skillScriptAutoRunSettingKey).Error
	if errors.Is(findErr, gorm.ErrRecordNotFound) {
		return db.Create(&model.SystemSetting{Key: skillScriptAutoRunSettingKey, ValueJSON: string(encoded)}).Error
	}
	if findErr != nil {
		return findErr
	}
	return db.Model(&model.SystemSetting{}).Where("key = ?", skillScriptAutoRunSettingKey).Update("value_json", string(encoded)).Error
}

func lookupTurnSessionID(db *gorm.DB, userID, turnID string) string {
	if db == nil || strings.TrimSpace(turnID) == "" {
		return ""
	}
	var row model.AssistantTurn
	if err := db.Select("durable_session_id").Where("turn_id = ? AND user_id = ?", strings.TrimSpace(turnID), userID).First(&row).Error; err != nil {
		return ""
	}
	return strings.TrimSpace(row.DurableSessionID)
}

func scriptStatusFromResult(res *skills.ScriptRunResult) string {
	if res == nil {
		return "failed"
	}
	if res.Cancelled {
		return "cancelled"
	}
	if res.TimedOut || res.ExitCode != 0 {
		return "failed"
	}
	return "completed"
}

func ProposeOrRunSkillScript(ctx context.Context, db *gorm.DB, skillSvc *skills.Service, userID, turnID string, req skills.ScriptRunRequest) (any, error) {
	if skillSvc == nil {
		return nil, Unsupported("skill_unavailable", "当前工作区无法运行技能脚本")
	}
	if strings.TrimSpace(turnID) == "" {
		return nil, PermissionDenied("scope_denied", "技能脚本只能在内置助手对话轮次中发起运行")
	}
	validated, err := skillSvc.ValidateScriptRun(userID, req, "")
	if err != nil {
		return nil, mapDomainError(err)
	}
	sessionID := strings.TrimSpace(req.SessionID)
	if sessionID == "" {
		sessionID = lookupTurnSessionID(db, userID, turnID)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	opID := strings.TrimSpace(req.DetachKey)
	var existingRunning *SkillScriptProposal
	if opID != "" && detachedexec.Enabled() && !IsWebMode() {
		if existing, lookupErr := LookupScriptProposalByOpID(db, userID, opID); lookupErr == nil && existing != nil {
			if (existing.Status == "completed" || existing.Status == "failed" || existing.Status == "cancelled") && existing.Result != nil {
				existingKey := strings.TrimSpace(existing.DetachKey)
				if existingKey == "" {
					existingKey = canonicalProposalDetachKey(existing.ProposalID, opID)
				}
				skills.CleanupDetachedSkillRun(skillSvc.DataDir(), userID, existingKey)
				return map[string]any{
					"canvasId": existing.CanvasID,
					"status":   existing.Status,
					"proposal": existing.PublicView(),
					"result":   existing.Result,
				}, nil
			}
			if existing.Status == "running" {
				existingRunning = existing
			}
		}
	}
	proposalID := newSkillScriptProposalID()
	detachKey := canonicalProposalDetachKey(proposalID, opID)
	if existingRunning != nil {
		proposalID = existingRunning.ProposalID
		if strings.TrimSpace(existingRunning.DetachKey) != "" {
			detachKey = strings.TrimSpace(existingRunning.DetachKey)
		} else {
			detachKey = canonicalProposalDetachKey(proposalID, opID)
		}
	}
	proposal := SkillScriptProposal{
		ProposalID:            proposalID,
		OpID:                  opID,
		DetachKey:             detachKey,
		TurnID:                strings.TrimSpace(turnID),
		CanvasID:              strings.TrimSpace(req.CanvasID),
		SessionID:             sessionID,
		SkillID:               validated.Pin.SkillID,
		SkillName:             validated.SkillName,
		VersionID:             validated.Pin.VersionID,
		Version:               validated.VersionLabel,
		ContentHash:           validated.Pin.ContentHash,
		ScriptPath:            validated.ScriptPath,
		Interpreter:           validated.Interpreter,
		Args:                  validated.Args,
		Stdin:                 validated.Stdin,
		StdinPreview:          validated.StdinPreview,
		HasStdin:              validated.HasStdin,
		TimeoutSec:            validated.TimeoutSec,
		UseWorkspaceOutputDir: validated.UseOutputDir,
		Note:                  validated.Note,
		Status:                "pending",
		CreatedAt:             now,
		UpdatedAt:             now,
	}
	if existingRunning != nil || SkillScriptAutoRunEnabled(db) || (sessionID != "" && IsSessionScriptAllowed(db, userID, req.CanvasID, sessionID, validated.Pin, validated.ScriptPath)) {
		proposal.Status = "running"
		if err := UpsertSkillScriptProposal(db, userID, proposal); err != nil {
			return nil, AsError(err)
		}
		req.ProposalID = proposalID
		req.SessionID = sessionID
		req.TurnID = strings.TrimSpace(turnID)
		req.DetachKey = detachKey
		res, runErr := skillSvc.ExecuteSkillScript(ctx, userID, req, "")
		if runErr != nil {
			if errors.Is(runErr, detachedexec.ErrDetached) {
				return nil, detachedexec.ErrDetached
			}
			proposal.Status = "failed"
			proposal.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			_ = UpsertSkillScriptProposal(db, userID, proposal)
			return nil, mapDomainError(runErr)
		}
		if !IsWebMode() {
			PersistScriptOutputResources(db, skillSvc.DataDir(), userID, proposal.CanvasID, proposal.ProposalID, res)
		}
		proposal.Status = scriptStatusFromResult(res)
		proposal.Result = res
		proposal.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		if err := UpsertSkillScriptProposal(db, userID, proposal); err != nil {
			return nil, AsError(err)
		}
		skills.CleanupDetachedSkillRun(skillSvc.DataDir(), userID, detachKey)
		return map[string]any{
			"canvasId": proposal.CanvasID,
			"status":   proposal.Status,
			"proposal": proposal.PublicView(),
			"result":   res,
		}, nil
	}
	if err := UpsertSkillScriptProposal(db, userID, proposal); err != nil {
		return nil, AsError(err)
	}
	return map[string]any{
		"canvasId": proposal.CanvasID,
		"status":   "requires_confirmation",
		"proposal": proposal.PublicView(),
		"message":  "脚本运行提议已提交，等待用户在界面确认后运行。",
	}, nil
}

func ConfirmSkillScriptProposal(ctx context.Context, db *gorm.DB, skillSvc *skills.Service, userID, turnID, proposalID, canvasID string, alwaysAllowSession bool) (*SkillScriptProposal, *skills.ScriptRunResult, error) {
	if db == nil || skillSvc == nil {
		return nil, nil, Unsupported("skill_unavailable", "当前工作区无法运行技能脚本")
	}
	proposal, err := LookupSkillScriptProposal(db, userID, proposalID)
	if err != nil {
		return nil, nil, AsError(err)
	}
	if proposal == nil {
		return nil, nil, NotFound("script_proposal_not_found", "未找到对应的脚本运行提议")
	}
	if strings.TrimSpace(turnID) == "" || proposal.CanvasID != strings.TrimSpace(canvasID) || proposal.TurnID == "" || proposal.TurnID != strings.TrimSpace(turnID) {
		return nil, nil, PermissionDenied("script_proposal_mismatch", "脚本运行提议不属于当前画布或对话轮次")
	}
	if (proposal.Status == "completed" || proposal.Status == "failed") && proposal.Result != nil {
		pub := proposal.PublicView()
		return &pub, proposal.Result, nil
	}
	if proposal.Status == "running" {
		if !detachedexec.Enabled() || IsWebMode() {
			return nil, nil, Conflict("script_already_running", "该脚本正在运行中", nil)
		}
	}
	if !tryEnterConfirmScript(userID, proposal.ProposalID) {
		return nil, nil, Conflict("script_already_running", "该脚本正在运行中", nil)
	}
	defer leaveConfirmScript(userID, proposal.ProposalID)
	if proposal.SessionID == "" {
		proposal.SessionID = lookupTurnSessionID(db, userID, turnID)
	}
	pin := skills.Pin{SkillID: proposal.SkillID, VersionID: proposal.VersionID, ContentHash: proposal.ContentHash}
	if alwaysAllowSession && proposal.SessionID != "" {
		if err := RecordSessionScriptAllow(db, userID, proposal.CanvasID, proposal.SessionID, pin, proposal.ScriptPath); err != nil {
			return nil, nil, AsError(err)
		}
	}
	detachKey := strings.TrimSpace(proposal.DetachKey)
	if detachKey == "" {
		detachKey = canonicalProposalDetachKey(proposal.ProposalID, proposal.OpID)
		proposal.DetachKey = detachKey
	}
	proposal.Status = "running"
	proposal.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := UpsertSkillScriptProposal(db, userID, *proposal); err != nil {
		return nil, nil, AsError(err)
	}
	res, runErr := skillSvc.ExecuteSkillScript(ctx, userID, skills.ScriptRunRequest{
		CanvasID:              proposal.CanvasID,
		SessionID:             proposal.SessionID,
		TurnID:                proposal.TurnID,
		ProposalID:            proposal.ProposalID,
		DetachKey:             detachKey,
		Pin:                   pin,
		ScriptPath:            proposal.ScriptPath,
		Args:                  proposal.Args,
		Stdin:                 proposal.Stdin,
		TimeoutSec:            proposal.TimeoutSec,
		UseWorkspaceOutputDir: proposal.UseWorkspaceOutputDir,
		Note:                  proposal.Note,
	}, "")
	if runErr != nil {
		if errors.Is(runErr, detachedexec.ErrDetached) {
			return nil, nil, detachedexec.ErrDetached
		}
		proposal.Status = "failed"
		proposal.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		_ = UpsertSkillScriptProposal(db, userID, *proposal)
		return nil, nil, mapDomainError(runErr)
	}
	if !IsWebMode() {
		PersistScriptOutputResources(db, skillSvc.DataDir(), userID, proposal.CanvasID, proposal.ProposalID, res)
	}
	proposal.Status = scriptStatusFromResult(res)
	proposal.Result = res
	proposal.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := UpsertSkillScriptProposal(db, userID, *proposal); err != nil {
		return nil, nil, AsError(err)
	}
	skills.CleanupDetachedSkillRun(skillSvc.DataDir(), userID, detachKey)
	pub := proposal.PublicView()
	return &pub, res, nil
}
