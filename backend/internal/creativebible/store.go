package creativebible

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

const (
	ScopeProject    = "project"
	ScopeCanvas     = "canvas"
	maxPayloadBytes = 64 << 10
	maxCharacters   = 40
	maxLocations    = 40
	maxProps        = 40
	maxDigestRunes  = 1800
)

// ProductionPolicy 锁定整部剧的主/试片/生图/配音模型分工、一手母图铁律与多人空间调度规范，
// 防止长会话或跨集制作时中途随意换厂串戏或链式二次参考导致漂移。
type ProductionPolicy struct {
	PrimaryVideoModel    string `json:"primaryVideoModel,omitempty"`
	DraftVideoModel      string `json:"draftVideoModel,omitempty"`
	ImageModel           string `json:"imageModel,omitempty"`
	AudioModel           string `json:"audioModel,omitempty"`
	AuxiliaryNotes       string `json:"auxiliaryNotes,omitempty"`
	FirstHandAnchorsOnly *bool  `json:"firstHandAnchorsOnly,omitempty"`
	StagingRules         string `json:"stagingRules,omitempty"`
}

// ProductionPolicyUpdate 使用指针字段区分“未传（保留原值）”与“显式传空（清空）”。
type ProductionPolicyUpdate struct {
	PrimaryVideoModel    *string `json:"primaryVideoModel,omitempty"`
	DraftVideoModel      *string `json:"draftVideoModel,omitempty"`
	ImageModel           *string `json:"imageModel,omitempty"`
	AudioModel           *string `json:"audioModel,omitempty"`
	AuxiliaryNotes       *string `json:"auxiliaryNotes,omitempty"`
	FirstHandAnchorsOnly *bool   `json:"firstHandAnchorsOnly,omitempty"`
	StagingRules         *string `json:"stagingRules,omitempty"`
}

func (p *ProductionPolicy) isEmpty() bool {
	if p == nil {
		return true
	}
	return strings.TrimSpace(p.PrimaryVideoModel) == "" &&
		strings.TrimSpace(p.DraftVideoModel) == "" &&
		strings.TrimSpace(p.ImageModel) == "" &&
		strings.TrimSpace(p.AudioModel) == "" &&
		strings.TrimSpace(p.AuxiliaryNotes) == "" &&
		(p.FirstHandAnchorsOnly == nil || !*p.FirstHandAnchorsOnly) &&
		strings.TrimSpace(p.StagingRules) == ""
}

type CharacterEntry struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Appearance       string `json:"appearance,omitempty"`
	Wardrobe         string `json:"wardrobe,omitempty"`
	Voice            string `json:"voice,omitempty"`
	Notes            string `json:"notes,omitempty"`
	ReferenceNodeID  string `json:"referenceNodeId,omitempty"`
	ReferenceAssetID string `json:"referenceAssetId,omitempty"`
}

type LocationEntry struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Description      string `json:"description,omitempty"`
	Lighting         string `json:"lighting,omitempty"`
	Notes            string `json:"notes,omitempty"`
	ReferenceNodeID  string `json:"referenceNodeId,omitempty"`
	ReferenceAssetID string `json:"referenceAssetId,omitempty"`
}

type PropEntry struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Description      string `json:"description,omitempty"`
	ReferenceNodeID  string `json:"referenceNodeId,omitempty"`
	ReferenceAssetID string `json:"referenceAssetId,omitempty"`
}

// Bible stores the shared project-level (or standalone canvas-level) creative
// specification read by the UI, built-in assistant, and external MCP clients.
type Bible struct {
	ScopeKind        string            `json:"scopeKind"`
	ScopeID          string            `json:"scopeId"`
	Shared           bool              `json:"shared,omitempty"`
	Title            string            `json:"title,omitempty"`
	Logline          string            `json:"logline,omitempty"`
	VisualStyle      string            `json:"visualStyle,omitempty"`
	ColorPalette     string            `json:"colorPalette,omitempty"`
	CameraRules      string            `json:"cameraRules,omitempty"`
	Taboos           string            `json:"taboos,omitempty"`
	Characters       []CharacterEntry  `json:"characters"`
	Locations        []LocationEntry   `json:"locations"`
	Props            []PropEntry       `json:"props"`
	ProductionPolicy *ProductionPolicy `json:"productionPolicy,omitempty"`
	Locked           bool              `json:"locked,omitempty"`
	LockedAt         string            `json:"lockedAt,omitempty"`
	LockNote         string            `json:"lockNote,omitempty"`
	Revision         int64             `json:"revision"`
	UpdatedAt        string            `json:"updatedAt,omitempty"`
}

// UpdateInput updates fields on a Creative Bible with optimistic revision CAS.
type UpdateInput struct {
	ExpectedRevision *int64                  `json:"expectedRevision,omitempty"`
	Title            *string                 `json:"title,omitempty"`
	Logline          *string                 `json:"logline,omitempty"`
	VisualStyle      *string                 `json:"visualStyle,omitempty"`
	ColorPalette     *string                 `json:"colorPalette,omitempty"`
	CameraRules      *string                 `json:"cameraRules,omitempty"`
	Taboos           *string                 `json:"taboos,omitempty"`
	Characters       *[]CharacterEntry       `json:"characters,omitempty"`
	Locations        *[]LocationEntry        `json:"locations,omitempty"`
	Props            *[]PropEntry            `json:"props,omitempty"`
	ProductionPolicy *ProductionPolicyUpdate `json:"productionPolicy,omitempty"`
	Locked           *bool                   `json:"locked,omitempty"`
	LockNote         *string                 `json:"lockNote,omitempty"`
	// EnforceLock rejects writes (including unlock attempts) when the bible is already locked.
	// Enabled for built-in assistant / automated writers so only the creator UI can unlock.
	EnforceLock bool `json:"-"`
}

func Empty(scopeKind, scopeID string) Bible {
	return Bible{
		ScopeKind:  scopeKind,
		ScopeID:    scopeID,
		Characters: []CharacterEntry{},
		Locations:  []LocationEntry{},
		Props:      []PropEntry{},
		Revision:   0,
	}
}

func (b Bible) IsEmpty() bool {
	return strings.TrimSpace(b.Title) == "" &&
		strings.TrimSpace(b.Logline) == "" &&
		strings.TrimSpace(b.VisualStyle) == "" &&
		strings.TrimSpace(b.ColorPalette) == "" &&
		strings.TrimSpace(b.CameraRules) == "" &&
		strings.TrimSpace(b.Taboos) == "" &&
		len(b.Characters) == 0 &&
		len(b.Locations) == 0 &&
		len(b.Props) == 0 &&
		b.ProductionPolicy.isEmpty()
}

func settingKey(userID, scopeKind, scopeID string) string {
	prefix := "cb:c:"
	if scopeKind == ScopeProject {
		prefix = "cb:p:"
	}
	sum := sha256.Sum256([]byte(strings.TrimSpace(userID) + "\x00" + scopeKind + "\x00" + strings.TrimSpace(scopeID)))
	return prefix + hex.EncodeToString(sum[:20])
}

// ResolveScopeForCanvas maps a canvas to its owning project's shared Creative Bible
// when the canvas belongs to a project, or to the shared workspaceProjectId group
// for multi-canvas projects (verified owned by userID), falling back to the canvas ID.
// CanvasLookupFunc resolves an owned canvas record without querying canvas_projects directly.
type CanvasLookupFunc func(userID, canvasID string) (*model.CanvasProject, error)

func firstCanvasLookup(lookups []CanvasLookupFunc) CanvasLookupFunc {
	for _, fn := range lookups {
		if fn != nil {
			return fn
		}
	}
	return nil
}

func extractCanvasScopeIDs(payloadJSON string) (string, string) {
	trimmed := strings.TrimSpace(payloadJSON)
	if trimmed == "" || (!strings.Contains(trimmed, "projectId") && !strings.Contains(trimmed, "workspaceProjectId")) {
		return "", ""
	}
	var doc struct {
		ProjectID          string `json:"projectId"`
		WorkspaceProjectID string `json:"workspaceProjectId"`
	}
	if json.Unmarshal([]byte(trimmed), &doc) != nil {
		return "", ""
	}
	return strings.TrimSpace(doc.ProjectID), strings.TrimSpace(doc.WorkspaceProjectID)
}

// ResolveScopeForCanvas determines the owning Creative Bible scope for canvasID,
// returning (ScopeProject, projectID) when nested under a project or workspace root,
// or (ScopeCanvas, canvasID) when standalone. When an optional lookup is provided,
// canvas metadata is resolved via lookup instead of querying canvas_projects.
func ResolveScopeForCanvas(db *gorm.DB, userID, canvasID string, lookups ...CanvasLookupFunc) (string, string, error) {
	cleanCanvasID := strings.TrimSpace(canvasID)
	if cleanCanvasID == "" {
		return "", "", kernel.BadAuthRequest("canvasId 必填")
	}
	lookup := firstCanvasLookup(lookups)
	if lookup != nil {
		proj, err := lookup(userID, cleanCanvasID)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return "", "", kernel.NotFound("画布不存在")
			}
			return "", "", err
		}
		if proj == nil {
			return "", "", kernel.NotFound("画布不存在")
		}
		payloadPID, wsID := extractCanvasScopeIDs(proj.PayloadJSON)
		pid := payloadPID
		if pid == "" {
			colPID := strings.TrimSpace(proj.ProjectID)
			if colPID != "" && colPID != wsID {
				pid = colPID
			}
		}
		if pid != "" {
			return ScopeProject, pid, nil
		}
		if wsID != "" && len(wsID) <= 128 {
			if wsID == cleanCanvasID {
				return ScopeCanvas, wsID, nil
			}
			root, rootErr := lookup(userID, wsID)
			if rootErr == nil && root != nil {
				rootPayloadPID, rootWSID := extractCanvasScopeIDs(root.PayloadJSON)
				rootColPID := strings.TrimSpace(root.ProjectID)
				if rootPayloadPID == "" && (rootColPID == "" || rootColPID == rootWSID) {
					return ScopeCanvas, wsID, nil
				}
			}
		}
		return ScopeCanvas, cleanCanvasID, nil
	}
	if db == nil {
		return ScopeCanvas, cleanCanvasID, nil
	}
	var row struct {
		ID                 string
		ProjectID          string
		WorkspaceProjectID string
	}
	selectExpr := "id, project_id, CASE WHEN json_valid(payload_json) THEN TRIM(COALESCE(CAST(json_extract(payload_json, '$.workspaceProjectId') AS TEXT), '')) ELSE '' END AS workspace_project_id"
	if db.Dialector != nil && db.Dialector.Name() != "sqlite" {
		selectExpr = "id, project_id, CASE WHEN beeftv_safe_jsonb(payload_json) IS NOT NULL THEN TRIM(COALESCE(beeftv_safe_jsonb(payload_json) ->> 'workspaceProjectId', '')) ELSE '' END AS workspace_project_id"
	}
	err := db.Model(&model.CanvasProject{}).
		Select(selectExpr).
		Where("id = ? AND user_id = ?", cleanCanvasID, userID).
		First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", "", kernel.NotFound("画布不存在")
	}
	if err != nil {
		return "", "", err
	}
	if pid := strings.TrimSpace(row.ProjectID); pid != "" {
		return ScopeProject, pid, nil
	}
	if wsID := strings.TrimSpace(row.WorkspaceProjectID); wsID != "" && len(wsID) <= 128 {
		if wsID == cleanCanvasID {
			return ScopeCanvas, wsID, nil
		}
		var rootCount int64
		if err := db.Model(&model.CanvasProject{}).
			Where("id = ? AND user_id = ? AND TRIM(COALESCE(project_id, '')) = ''", wsID, userID).
			Count(&rootCount).Error; err == nil && rootCount > 0 {
			return ScopeCanvas, wsID, nil
		}
	}
	return ScopeCanvas, cleanCanvasID, nil
}

func isSharedWorkspaceGroup(db *gorm.DB, userID, scopeKind, scopeID string) bool {
	if scopeKind == ScopeProject {
		return true
	}
	if db == nil || strings.TrimSpace(scopeID) == "" {
		return false
	}
	whereClause := `((json_valid(payload_json) AND TRIM(COALESCE(CAST(json_extract(payload_json, '$.workspaceProjectId') AS TEXT), '')) = ?)
			  OR (id = ? AND (NOT json_valid(payload_json) OR TRIM(COALESCE(CAST(json_extract(payload_json, '$.workspaceProjectId') AS TEXT), '')) = '')))`
	if db.Dialector != nil && db.Dialector.Name() != "sqlite" {
		whereClause = `((beeftv_safe_jsonb(payload_json) IS NOT NULL AND TRIM(COALESCE(beeftv_safe_jsonb(payload_json) ->> 'workspaceProjectId', '')) = ?)
			  OR (id = ? AND (beeftv_safe_jsonb(payload_json) IS NULL OR TRIM(COALESCE(beeftv_safe_jsonb(payload_json) ->> 'workspaceProjectId', '')) = '')))`
	}
	var count int64
	if err := db.Model(&model.CanvasProject{}).
		Where("user_id = ? AND TRIM(COALESCE(project_id, '')) = ''", userID).
		Where(whereClause, scopeID, scopeID).
		Count(&count).Error; err != nil {
		return false
	}
	return count > 1
}

// GetForCanvas reads the resolved Creative Bible for canvasID, falling back cleanly
// to any pre-existing per-canvas bible when a multi-canvas episode's shared workspace
// bible has not been created yet (Revision == 0).
func GetForCanvas(db *gorm.DB, userID, canvasID string, lookups ...CanvasLookupFunc) (Bible, error) {
	cleanCanvasID := strings.TrimSpace(canvasID)
	lookup := firstCanvasLookup(lookups)
	scopeKind, scopeID, err := ResolveScopeForCanvas(db, userID, cleanCanvasID, lookup)
	if err != nil {
		return Bible{}, err
	}
	bible, err := Get(db, userID, scopeKind, scopeID)
	if err != nil {
		return Bible{}, err
	}
	shared := scopeKind == ScopeProject
	if lookup != nil {
		shared = shared || scopeID != cleanCanvasID
	} else {
		shared = isSharedWorkspaceGroup(db, userID, scopeKind, scopeID)
	}
	if bible.Revision == 0 && bible.IsEmpty() && scopeKind == ScopeCanvas && scopeID != cleanCanvasID {
		legacy, legacyErr := Get(db, userID, ScopeCanvas, cleanCanvasID)
		if legacyErr == nil && !legacy.IsEmpty() {
			legacy.ScopeKind = ScopeCanvas
			legacy.ScopeID = scopeID
			legacy.Revision = 0
			legacy.Shared = shared
			return legacy, nil
		}
	}
	bible.Shared = shared
	return bible, nil
}

// SaveForCanvas resolves the shared scope for canvasID and transactionally promotes
// any legacy per-canvas bible when the shared group bible does not yet exist (Revision == 0),
// so partial updates from a child episode preserve legacy fields instead of dropping them.
func SaveForCanvas(db *gorm.DB, userID, canvasID string, in UpdateInput, lookups ...CanvasLookupFunc) (Bible, error) {
	cleanCanvasID := strings.TrimSpace(canvasID)
	lookup := firstCanvasLookup(lookups)
	scopeKind, scopeID, err := ResolveScopeForCanvas(db, userID, cleanCanvasID, lookup)
	if err != nil {
		return Bible{}, err
	}
	saved, err := saveScope(db, userID, scopeKind, scopeID, cleanCanvasID, in)
	if err == nil && lookup != nil {
		saved.Shared = scopeKind == ScopeProject || scopeID != cleanCanvasID
	}
	return saved, err
}

// VerifyProjectOwnership confirms the project exists and belongs to userID.
func VerifyProjectOwnership(db *gorm.DB, userID, projectID string) error {
	cleanID := strings.TrimSpace(projectID)
	if cleanID == "" {
		return kernel.BadAuthRequest("projectId 必填")
	}
	if db == nil {
		return kernel.NewAppError(503, "数据库暂不可用")
	}
	var count int64
	if err := db.Model(&model.Project{}).Where("id = ? AND user_id = ?", cleanID, userID).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return kernel.NotFound("项目不存在")
	}
	return nil
}

func Get(db *gorm.DB, userID, scopeKind, scopeID string) (Bible, error) {
	out := Empty(scopeKind, scopeID)
	if db == nil {
		return out, nil
	}
	var setting model.SystemSetting
	err := db.Select("value_json").First(&setting, "key = ?", settingKey(userID, scopeKind, scopeID)).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal([]byte(setting.ValueJSON), &out); err != nil {
		return Empty(scopeKind, scopeID), nil
	}
	out.ScopeKind = scopeKind
	out.ScopeID = scopeID
	out.Shared = scopeKind == ScopeProject
	if out.Characters == nil {
		out.Characters = []CharacterEntry{}
	}
	if out.Locations == nil {
		out.Locations = []LocationEntry{}
	}
	if out.Props == nil {
		out.Props = []PropEntry{}
	}
	return out, nil
}

func Save(db *gorm.DB, userID, scopeKind, scopeID string, in UpdateInput) (Bible, error) {
	return saveScope(db, userID, scopeKind, scopeID, "", in)
}

func saveScope(db *gorm.DB, userID, scopeKind, scopeID, legacyCanvasID string, in UpdateInput) (Bible, error) {
	if db == nil {
		return Bible{}, kernel.NewAppError(503, "数据库暂不可用")
	}
	if scopeKind != ScopeProject && scopeKind != ScopeCanvas {
		return Bible{}, kernel.BadAuthRequest("设定集作用域无效")
	}
	key := settingKey(userID, scopeKind, scopeID)
	var saved Bible
	err := db.Transaction(func(tx *gorm.DB) error {
		current, err := Get(tx, userID, scopeKind, scopeID)
		if err != nil {
			return err
		}
		promotedLegacy := false
		if current.Revision == 0 && current.IsEmpty() && scopeKind == ScopeCanvas && legacyCanvasID != "" && legacyCanvasID != scopeID {
			if legacy, legacyErr := Get(tx, userID, ScopeCanvas, legacyCanvasID); legacyErr == nil && !legacy.IsEmpty() {
				legacy.ScopeKind = ScopeCanvas
				legacy.ScopeID = scopeID
				legacy.Revision = 0
				current = legacy
				promotedLegacy = true
			}
		}
		if in.ExpectedRevision != nil && *in.ExpectedRevision != current.Revision {
			return kernel.NewAppError(409, fmt.Sprintf("设定集已被更新（当前版本 %d），请刷新后再保存", current.Revision))
		}
		if in.EnforceLock && current.Locked {
			return kernel.NewAppError(409, "当前项目创作设定集已定稿锁定，自动化助手/外部客户端不可私自改写或解锁；请由创作者在「创作设定集」面板解锁后再调整")
		}
		next := current
		if in.Locked != nil {
			wasLocked := current.Locked
			next.Locked = *in.Locked
			if next.Locked && !wasLocked {
				next.LockedAt = time.Now().UTC().Format(time.RFC3339)
			} else if !next.Locked {
				next.LockedAt = ""
			}
		}
		if in.LockNote != nil {
			next.LockNote = trimMax(*in.LockNote, 240)
		}
		if in.Title != nil {
			next.Title = trimMax(*in.Title, 160)
		}
		if in.Logline != nil {
			next.Logline = trimMax(*in.Logline, 2000)
		}
		if in.VisualStyle != nil {
			next.VisualStyle = trimMax(*in.VisualStyle, 2000)
		}
		if in.ColorPalette != nil {
			next.ColorPalette = trimMax(*in.ColorPalette, 1000)
		}
		if in.CameraRules != nil {
			next.CameraRules = trimMax(*in.CameraRules, 2000)
		}
		if in.Taboos != nil {
			next.Taboos = trimMax(*in.Taboos, 2000)
		}
		if in.Characters != nil {
			if len(*in.Characters) > maxCharacters {
				return kernel.BadAuthRequest(fmt.Sprintf("角色档案最多支持 %d 个", maxCharacters))
			}
			chars := make([]CharacterEntry, 0, len(*in.Characters))
			for idx, c := range *in.Characters {
				name := trimMax(c.Name, 120)
				if name == "" {
					continue
				}
				id := strings.TrimSpace(c.ID)
				if id == "" {
					id = fmt.Sprintf("char-%d", idx+1)
				}
				chars = append(chars, CharacterEntry{
					ID:               trimMax(id, 64),
					Name:             name,
					Appearance:       trimMax(c.Appearance, 800),
					Wardrobe:         trimMax(c.Wardrobe, 500),
					Voice:            trimMax(c.Voice, 300),
					Notes:            trimMax(c.Notes, 800),
					ReferenceNodeID:  trimMax(c.ReferenceNodeID, 80),
					ReferenceAssetID: trimMax(c.ReferenceAssetID, 80),
				})
			}
			next.Characters = chars
		}
		if in.Locations != nil {
			if len(*in.Locations) > maxLocations {
				return kernel.BadAuthRequest(fmt.Sprintf("场景档案最多支持 %d 个", maxLocations))
			}
			locs := make([]LocationEntry, 0, len(*in.Locations))
			for idx, l := range *in.Locations {
				name := trimMax(l.Name, 120)
				if name == "" {
					continue
				}
				id := strings.TrimSpace(l.ID)
				if id == "" {
					id = fmt.Sprintf("loc-%d", idx+1)
				}
				locs = append(locs, LocationEntry{
					ID:               trimMax(id, 64),
					Name:             name,
					Description:      trimMax(l.Description, 800),
					Lighting:         trimMax(l.Lighting, 400),
					Notes:            trimMax(l.Notes, 800),
					ReferenceNodeID:  trimMax(l.ReferenceNodeID, 80),
					ReferenceAssetID: trimMax(l.ReferenceAssetID, 80),
				})
			}
			next.Locations = locs
		}
		if in.Props != nil {
			if len(*in.Props) > maxProps {
				return kernel.BadAuthRequest(fmt.Sprintf("道具档案最多支持 %d 个", maxProps))
			}
			props := make([]PropEntry, 0, len(*in.Props))
			for idx, p := range *in.Props {
				name := trimMax(p.Name, 120)
				if name == "" {
					continue
				}
				id := strings.TrimSpace(p.ID)
				if id == "" {
					id = fmt.Sprintf("prop-%d", idx+1)
				}
				props = append(props, PropEntry{
					ID:               trimMax(id, 64),
					Name:             name,
					Description:      trimMax(p.Description, 800),
					ReferenceNodeID:  trimMax(p.ReferenceNodeID, 80),
					ReferenceAssetID: trimMax(p.ReferenceAssetID, 80),
				})
			}
			next.Props = props
		}
		if in.ProductionPolicy != nil {
			var merged ProductionPolicy
			if next.ProductionPolicy != nil {
				merged = *next.ProductionPolicy
			}
			if in.ProductionPolicy.PrimaryVideoModel != nil {
				merged.PrimaryVideoModel = trimMax(*in.ProductionPolicy.PrimaryVideoModel, 120)
			}
			if in.ProductionPolicy.DraftVideoModel != nil {
				merged.DraftVideoModel = trimMax(*in.ProductionPolicy.DraftVideoModel, 120)
			}
			if in.ProductionPolicy.ImageModel != nil {
				merged.ImageModel = trimMax(*in.ProductionPolicy.ImageModel, 120)
			}
			if in.ProductionPolicy.AudioModel != nil {
				merged.AudioModel = trimMax(*in.ProductionPolicy.AudioModel, 120)
			}
			if in.ProductionPolicy.AuxiliaryNotes != nil {
				merged.AuxiliaryNotes = trimMax(*in.ProductionPolicy.AuxiliaryNotes, 400)
			}
			if in.ProductionPolicy.FirstHandAnchorsOnly != nil {
				v := *in.ProductionPolicy.FirstHandAnchorsOnly
				merged.FirstHandAnchorsOnly = &v
			}
			if in.ProductionPolicy.StagingRules != nil {
				merged.StagingRules = trimMax(*in.ProductionPolicy.StagingRules, 800)
			}
			if merged.isEmpty() {
				next.ProductionPolicy = nil
			} else {
				next.ProductionPolicy = &merged
			}
		}
		if !promotedLegacy && bibleContentEqual(current, next) {
			saved = current
			saved.Shared = isSharedWorkspaceGroup(tx, userID, scopeKind, scopeID)
			return nil
		}
		next.Revision = current.Revision + 1
		next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		next.Shared = false
		encoded, err := json.Marshal(next)
		if err != nil {
			return err
		}
		if len(encoded) > maxPayloadBytes {
			return kernel.BadAuthRequest("创作设定集内容超过 64KB 上限，请精简后再保存")
		}
		var existing model.SystemSetting
		findErr := tx.Select("key").First(&existing, "key = ?", key).Error
		if errors.Is(findErr, gorm.ErrRecordNotFound) {
			if err := tx.Create(&model.SystemSetting{Key: key, ValueJSON: string(encoded), UpdatedBy: userID}).Error; err != nil {
				return err
			}
		} else if findErr != nil {
			return findErr
		} else {
			if err := tx.Model(&model.SystemSetting{}).Where("key = ?", key).Updates(map[string]any{
				"value_json": string(encoded),
				"updated_by": userID,
			}).Error; err != nil {
				return err
			}
		}
		saved = next
		saved.Shared = isSharedWorkspaceGroup(tx, userID, scopeKind, scopeID)
		return nil
	})
	return saved, err
}

// FormatDigest produces a compact, deterministic summary for <beeftv_studio>.
// Returns "" when the bible is empty so projects without one pay zero tokens.
func FormatDigest(b Bible) string {
	if b.IsEmpty() {
		return ""
	}
	var lines []string
	header := "创作设定集"
	if b.Title != "" {
		header += "「" + clipRunes(b.Title, 32) + "」"
	}
	if b.Revision > 0 {
		if b.Locked {
			header += fmt.Sprintf("（v%d · 已定稿锁定，严禁私自改写）", b.Revision)
		} else {
			header += fmt.Sprintf("（v%d，改稿和写提示词时务必遵守）", b.Revision)
		}
	} else if b.Locked {
		header += "（已定稿锁定，严禁私自改写）"
	}
	lines = append(lines, header+"：")
	if b.Locked && b.LockNote != "" {
		lines = append(lines, "  锁定说明："+clipRunes(b.LockNote, 160))
	}
	if b.Logline != "" {
		lines = append(lines, "  世界观/故事："+clipRunes(b.Logline, 160))
	}
	if b.VisualStyle != "" {
		lines = append(lines, "  画风质感："+clipRunes(b.VisualStyle, 160))
	}
	if b.ColorPalette != "" {
		lines = append(lines, "  色彩规范："+clipRunes(b.ColorPalette, 120))
	}
	if b.CameraRules != "" {
		lines = append(lines, "  镜头节奏："+clipRunes(b.CameraRules, 120))
	}
	if b.Taboos != "" {
		lines = append(lines, "  创作禁忌："+clipRunes(b.Taboos, 160))
	}
	if !b.ProductionPolicy.isEmpty() {
		p := b.ProductionPolicy
		parts := []string{}
		if p.PrimaryVideoModel != "" {
			parts = append(parts, "主视频:"+clipRunes(p.PrimaryVideoModel, 60))
		}
		if p.DraftVideoModel != "" {
			parts = append(parts, "试片:"+clipRunes(p.DraftVideoModel, 60))
		}
		if p.ImageModel != "" {
			parts = append(parts, "生图:"+clipRunes(p.ImageModel, 60))
		}
		if p.AudioModel != "" {
			parts = append(parts, "音频:"+clipRunes(p.AudioModel, 60))
		}
		if p.AuxiliaryNotes != "" {
			parts = append(parts, "辅助:"+clipRunes(p.AuxiliaryNotes, 100))
		}
		if p.FirstHandAnchorsOnly != nil && *p.FirstHandAnchorsOnly {
			parts = append(parts, "仅一手母图（禁链式二次参考）")
		}
		if len(parts) > 0 {
			lines = append(lines, "  制作模型锁定："+strings.Join(parts, "｜"))
		}
		if p.StagingRules != "" {
			lines = append(lines, "  空间调度与轴线："+clipRunes(p.StagingRules, 200))
		}
	}
	if len(b.Characters) > 0 {
		parts := make([]string, 0, min(len(b.Characters), 8))
		for i, c := range b.Characters {
			if i >= 8 {
				break
			}
			desc := []string{}
			if c.Appearance != "" {
				desc = append(desc, clipRunes(c.Appearance, 80))
			}
			if c.Wardrobe != "" {
				desc = append(desc, "服装:"+clipRunes(c.Wardrobe, 50))
			}
			if c.Voice != "" {
				desc = append(desc, "音色:"+clipRunes(c.Voice, 40))
			}
			if c.ReferenceNodeID != "" {
				desc = append(desc, "参考节点:@[node:"+c.ReferenceNodeID+"]")
			}
			if c.ReferenceAssetID != "" {
				desc = append(desc, "参考素材:"+c.ReferenceAssetID)
			}
			parts = append(parts, c.Name+"("+strings.Join(desc, "，")+")")
		}
		suffix := ""
		if len(b.Characters) > 8 {
			suffix = fmt.Sprintf("…共 %d 个角色", len(b.Characters))
		}
		lines = append(lines, "  角色："+strings.Join(parts, "；")+suffix)
	}
	if len(b.Locations) > 0 {
		parts := make([]string, 0, min(len(b.Locations), 6))
		for i, l := range b.Locations {
			if i >= 6 {
				break
			}
			desc := []string{}
			if l.Description != "" {
				desc = append(desc, clipRunes(l.Description, 70))
			}
			if l.Lighting != "" {
				desc = append(desc, "光影:"+clipRunes(l.Lighting, 40))
			}
			if l.ReferenceNodeID != "" {
				desc = append(desc, "参考节点:@[node:"+l.ReferenceNodeID+"]")
			}
			if l.ReferenceAssetID != "" {
				desc = append(desc, "参考素材:"+l.ReferenceAssetID)
			}
			parts = append(parts, l.Name+"("+strings.Join(desc, "，")+")")
		}
		suffix := ""
		if len(b.Locations) > 6 {
			suffix = fmt.Sprintf("…共 %d 个场景", len(b.Locations))
		}
		lines = append(lines, "  场景："+strings.Join(parts, "；")+suffix)
	}
	if len(b.Props) > 0 {
		parts := make([]string, 0, min(len(b.Props), 6))
		for i, p := range b.Props {
			if i >= 6 {
				break
			}
			desc := []string{}
			if p.Description != "" {
				desc = append(desc, clipRunes(p.Description, 70))
			}
			if p.ReferenceNodeID != "" {
				desc = append(desc, "参考节点:@[node:"+p.ReferenceNodeID+"]")
			}
			if p.ReferenceAssetID != "" {
				desc = append(desc, "参考素材:"+p.ReferenceAssetID)
			}
			parts = append(parts, p.Name+"("+strings.Join(desc, "，")+")")
		}
		suffix := ""
		if len(b.Props) > 6 {
			suffix = fmt.Sprintf("…共 %d 个道具", len(b.Props))
		}
		lines = append(lines, "  道具："+strings.Join(parts, "；")+suffix)
	}
	if len(lines) <= 1 {
		return ""
	}
	return clipRunes(strings.Join(lines, "\n"), maxDigestRunes)
}

func bibleContentEqual(a, b Bible) bool {
	if a.Title != b.Title ||
		a.Logline != b.Logline ||
		a.VisualStyle != b.VisualStyle ||
		a.ColorPalette != b.ColorPalette ||
		a.CameraRules != b.CameraRules ||
		a.Taboos != b.Taboos ||
		a.Locked != b.Locked ||
		a.LockNote != b.LockNote {
		return false
	}
	if len(a.Characters) != len(b.Characters) {
		return false
	}
	for i := range a.Characters {
		if a.Characters[i] != b.Characters[i] {
			return false
		}
	}
	if len(a.Locations) != len(b.Locations) {
		return false
	}
	for i := range a.Locations {
		if a.Locations[i] != b.Locations[i] {
			return false
		}
	}
	if len(a.Props) != len(b.Props) {
		return false
	}
	for i := range a.Props {
		if a.Props[i] != b.Props[i] {
			return false
		}
	}
	return productionPolicyEqual(a.ProductionPolicy, b.ProductionPolicy)
}

func productionPolicyEqual(a, b *ProductionPolicy) bool {
	if a.isEmpty() && b.isEmpty() {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	if a.PrimaryVideoModel != b.PrimaryVideoModel ||
		a.DraftVideoModel != b.DraftVideoModel ||
		a.ImageModel != b.ImageModel ||
		a.AudioModel != b.AudioModel ||
		a.AuxiliaryNotes != b.AuxiliaryNotes ||
		a.StagingRules != b.StagingRules {
		return false
	}
	if (a.FirstHandAnchorsOnly != nil && *a.FirstHandAnchorsOnly) != (b.FirstHandAnchorsOnly != nil && *b.FirstHandAnchorsOnly) {
		return false
	}
	return true
}

func trimMax(raw string, maxRunes int) string {
	clean := strings.TrimSpace(raw)
	if clean == "" || utf8.RuneCountInString(clean) <= maxRunes {
		return clean
	}
	return clipRunes(clean, maxRunes)
}

func clipRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "…"
}
