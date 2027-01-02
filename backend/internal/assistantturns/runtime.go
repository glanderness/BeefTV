package assistantturns

import (
	"context"
	"encoding/json"
	"gorm.io/gorm"
)

// RuntimeState rechecks current ownership before a persisted host resumes.
// Reading a historical transcript never grants permission to resume writes.
type RuntimeState struct {
	PermissionMode       string  `json:"permissionMode"`
	TurnID               string  `json:"turnId"`
	CanvasID             string  `json:"canvasId"`
	DurableSessionID     string  `json:"durableSessionId,omitempty"`
	Open                 bool    `json:"open"`
	WebMode              bool    `json:"webMode,omitempty"`
	Revision             int64   `json:"revision"`
	Change               *Change `json:"change,omitempty"`
	StudioContextVersion string  `json:"studioContextVersion,omitempty"`
}

func (s *Service) RuntimeState(userID, turnID string) (*RuntimeState, error) {
	return s.RuntimeStateContext(context.Background(), userID, turnID)
}

func (s *Service) RuntimeStateContext(ctx context.Context, userID, turnID string) (*RuntimeState, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	rec, err := s.load(nil, turnID)
	if err != nil {
		return nil, err
	}
	if rec.UserID != userID || userID == "" {
		return nil, errNotFound()
	}
	var session CanvasSession
	if db := s.readDB(); db != nil {
		session = s.canvas.BoundTo(db.WithContext(ctx))
	} else {
		session = s.canvas.BoundTo(nil)
	}
	var revision int64
	if revReader, ok := session.(interface {
		UserCanvasProjectRevision(userID, canvasID string) (int64, error)
	}); ok {
		revision, err = revReader.UserCanvasProjectRevision(userID, rec.CanvasID)
		if err != nil {
			return nil, err
		}
	} else {
		raw, getErr := session.UserCanvasProject(userID, rec.CanvasID)
		if getErr != nil {
			return nil, getErr
		}
		var doc map[string]any
		if err := json.Unmarshal(raw, &doc); err != nil {
			return nil, err
		}
		revision = DocumentRevision(doc)
	}
	return &RuntimeState{TurnID: rec.TurnID, CanvasID: rec.CanvasID, DurableSessionID: rec.DurableSessionID, PermissionMode: Mode(rec.PermissionMode),
		Open:     !rec.Undone && rec.effectiveState() == StateOpen,
		Revision: revision}, nil
}

// Extend authorizes only references already verified by the HTTP boundary.
// A stop/undo racing a supplement wins through the same transaction lock as ops.
func (s *Service) Extend(userID, canvasID, turnID string, input Input) error {
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		rec, err := s.lockOpenTurn(tx, userID, turnID, canvasID)
		if err != nil {
			return err
		}
		if rec.CanvasID != canvasID {
			return errNotFound()
		}
		if input.PermissionMode != "" && Mode(input.PermissionMode) != Mode(rec.PermissionMode) {
			return &Error{Reason: "permission_mode_frozen", Message: "执行中不能修改助手权限"}
		}
		rec.ReferencedAssetIDs = uniqueSorted(append(rec.ReferencedAssetIDs, input.AssetIDs...))
		rec.ReferencedCanvasIDs = uniqueSorted(append(rec.ReferencedCanvasIDs, input.CanvasIDs...))
		rec.ReferencedResourceIDs = uniqueSorted(append(rec.ReferencedResourceIDs, input.ResourceIDs...))
		mergedExternals, extErr := MergeExternalAssetRefs(rec.ExternalAssets, input.ExternalAssets)
		if extErr != nil {
			return extErr
		}
		rec.ExternalAssets = mergedExternals
		for _, pin := range input.SkillPins {
			found := false
			for i, existing := range rec.SkillPins {
				if existing.SkillID == pin.SkillID {
					if existing.Identity() != pin.Identity() {
						if !input.ReplaceSkillPins {
							return &Error{Reason: "skill_version_conflict", Message: "执行中不能替换同一技能的版本，请在新对话中选择"}
						}
						rec.SkillPins[i] = pin
					}
					found = true
					break
				}
			}
			if !found {
				rec.SkillPins = append(rec.SkillPins, pin)
			}
		}
		rec.SkillPins = SortedSkillPins(rec.SkillPins)
		return s.persist(tx, rec)
	})
}
