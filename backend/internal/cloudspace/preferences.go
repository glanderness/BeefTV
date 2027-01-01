package cloudspace

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"infinite-canvas/backend/internal/assistantpersonalization"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
)

const (
	preferencesCacheTTL       = 60 * time.Second
	maxSafeModelKeyLength     = 128
	maxSafeModelPreferenceLen = 200
)

// PreferencesView represents the resolved personal preferences stored in Cloud Sync.
type PreferencesView struct {
	Exists         bool                             `json:"exists"`
	Revision       int64                            `json:"revision"`
	ContentHash    string                           `json:"contentHash"`
	Preferences    cloudsync.SafePreferencesPayload `json:"preferences"`
	LastDeviceName string                           `json:"lastDeviceName,omitempty"`
}

func defaultSafePreferencesPayload() cloudsync.SafePreferencesPayload {
	showHomeShowcase := true
	return cloudsync.SafePreferencesPayload{
		SchemaVersion: cloudsync.SafePreferencesSchemaVersion,
		Workspace: cloudsync.SafeWorkspacePreferences{
			Theme:                     "dark",
			TaskCompletionSound:       false,
			TaskCompletionSoundPreset: "soft",
			TaskCompletionSoundVolume: 70,
			VideoDefaultAudio:         "model",
			CanvasMinimap:             true,
			CanvasSnapToGrid:          true,
			CanvasShowConnections:     true,
			CanvasWheelBehavior:       "zoom",
			CanvasAgentFollow:         true,
			ShowHomeShowcase:          &showHomeShowcase,
		},
		Assistant: cloudsync.SafeAssistantPersonalization{
			Prompts: []cloudsync.SafeAssistantPrompt{},
		},
	}
}

func validateSafePreferences(input *cloudsync.SafePreferencesPayload) error {
	if input == nil {
		return kernel.BadAuthRequest("缺少偏好设置内容")
	}
	if input.SchemaVersion <= 0 {
		input.SchemaVersion = cloudsync.SafePreferencesSchemaVersion
	}
	if input.SchemaVersion != cloudsync.SafePreferencesSchemaVersion {
		return kernel.BadAuthRequest("不支持的偏好设置版本")
	}
	switch strings.TrimSpace(input.Workspace.Locale) {
	case "", "auto", "zh-CN", "en":
		input.Workspace.Locale = strings.TrimSpace(input.Workspace.Locale)
	default:
		return kernel.BadAuthRequest("不支持的语言设置")
	}
	if err := validateSafeModelPreferences(input.Models); err != nil {
		return err
	}
	if err := assistantpersonalization.ValidateInstructionsInput(input.Assistant.Instructions); err != nil {
		return kernel.BadAuthRequest(err.Error())
	}
	prompts := make([]cloudsync.SafeAssistantPrompt, 0, len(input.Assistant.Prompts))
	seen := make(map[string]struct{}, len(input.Assistant.Prompts))
	for _, p := range input.Assistant.Prompts {
		cleanName, err := assistantpersonalization.ValidatePromptInput(p.Name, p.Description, p.Content)
		if err != nil {
			return kernel.BadAuthRequest(err.Error())
		}
		key := strings.ToLower(cleanName)
		if _, dup := seen[key]; dup {
			return kernel.BadAuthRequest("个人提示词名称重复：" + cleanName)
		}
		seen[key] = struct{}{}
		prompts = append(prompts, cloudsync.SafeAssistantPrompt{
			Name:        cleanName,
			Description: strings.TrimSpace(p.Description),
			Content:     p.Content,
		})
	}
	input.Assistant.Prompts = prompts
	return nil
}

func isValidSafeModelKey(key string) bool {
	return strings.HasPrefix(key, "beeftv::") && len(key) > len("beeftv::") && len(key) <= maxSafeModelKeyLength
}

func validateSafeModelKeyList(raw []string, label string) ([]string, error) {
	if raw == nil {
		return nil, nil
	}
	if len(raw) == 0 {
		return []string{}, nil
	}
	capHint := len(raw)
	if capHint > maxSafeModelPreferenceLen+1 {
		capHint = maxSafeModelPreferenceLen + 1
	}
	out := make([]string, 0, capHint)
	seen := make(map[string]struct{}, capHint)
	for _, item := range raw {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		if !isValidSafeModelKey(trimmed) {
			return nil, kernel.BadAuthRequest(label + "仅支持同步官方模型标识")
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
		if len(out) > maxSafeModelPreferenceLen {
			return nil, kernel.BadAuthRequest(label + "数量超过上限")
		}
	}
	return out, nil
}

func validateSafeModelPreferences(models *cloudsync.SafeModelPreferences) error {
	if models == nil {
		return nil
	}
	if dm := models.DefaultModels; dm != nil {
		validateOpt := func(ptr **string, allowEmpty bool, label string) error {
			if *ptr == nil {
				return nil
			}
			val := strings.TrimSpace(**ptr)
			if val == "" {
				if allowEmpty {
					empty := ""
					*ptr = &empty
					return nil
				}
				*ptr = nil
				return nil
			}
			if !isValidSafeModelKey(val) {
				return kernel.BadAuthRequest(label + "仅支持同步官方模型标识")
			}
			*ptr = &val
			return nil
		}
		if err := validateOpt(&dm.TextModel, false, "默认文本模型"); err != nil {
			return err
		}
		if err := validateOpt(&dm.ImageModel, false, "默认图像模型"); err != nil {
			return err
		}
		if err := validateOpt(&dm.VideoModel, false, "默认视频模型"); err != nil {
			return err
		}
		if err := validateOpt(&dm.AudioModel, false, "默认音频模型"); err != nil {
			return err
		}
		if err := validateOpt(&dm.AssistantModel, true, "默认助手模型"); err != nil {
			return err
		}
		if err := validateOpt(&dm.MediaReviewModel, true, "默认审片模型"); err != nil {
			return err
		}
	}
	pinned, err := validateSafeModelKeyList(models.PinnedModels, "置顶模型")
	if err != nil {
		return err
	}
	hidden, err := validateSafeModelKeyList(models.HiddenModels, "隐藏模型")
	if err != nil {
		return err
	}
	models.PinnedModels = pinned
	models.HiddenModels = hidden
	return nil
}

func (s *Service) invalidatePreferencesCache(userID string) {
	cleanID := strings.TrimSpace(userID)
	if cleanID == "" {
		return
	}
	s.prefsCacheMu.Lock()
	delete(s.prefsCache, cleanID)
	s.prefsCacheMu.Unlock()
}

func (s *Service) storePreferencesCache(userID string, view PreferencesView) {
	cleanID := strings.TrimSpace(userID)
	if cleanID == "" {
		return
	}
	s.prefsCacheMu.Lock()
	if s.prefsCache == nil {
		s.prefsCache = map[string]cachedPreferencesEntry{}
	}
	if existing, ok := s.prefsCache[cleanID]; ok && existing.view.Revision > view.Revision {
		s.prefsCacheMu.Unlock()
		return
	}
	s.prefsCache[cleanID] = cachedPreferencesEntry{
		fetchedAt: time.Now(),
		view:      view,
	}
	s.prefsCacheMu.Unlock()
}

// CachedModelPreferences returns the user's cloud-synced official model
// defaults/pins/hidden list using a short per-user TTL cache invalidated on PUT.
func (s *Service) CachedModelPreferences(ctx context.Context, userID string) (*beeftv.WebModelPreferences, error) {
	cleanID := strings.TrimSpace(userID)
	if cleanID == "" {
		return nil, nil
	}
	s.prefsCacheMu.RLock()
	entry, ok := s.prefsCache[cleanID]
	s.prefsCacheMu.RUnlock()
	var view PreferencesView
	if ok && time.Since(entry.fetchedAt) < preferencesCacheTTL {
		view = entry.view
	} else {
		fetched, err := s.GetPreferences(ctx, cleanID)
		if err != nil {
			return nil, err
		}
		view = fetched
	}
	if view.Preferences.Models == nil {
		return nil, nil
	}
	src := view.Preferences.Models
	out := &beeftv.WebModelPreferences{
		PinnedModels: cloneStringSlice(src.PinnedModels),
		HiddenModels: cloneStringSlice(src.HiddenModels),
	}
	if dm := src.DefaultModels; dm != nil {
		out.DefaultModels = &beeftv.WebDefaultModels{
			TextModel:        cloneStringPtr(dm.TextModel),
			ImageModel:       cloneStringPtr(dm.ImageModel),
			VideoModel:       cloneStringPtr(dm.VideoModel),
			AudioModel:       cloneStringPtr(dm.AudioModel),
			AssistantModel:   cloneStringPtr(dm.AssistantModel),
			MediaReviewModel: cloneStringPtr(dm.MediaReviewModel),
		}
	}
	return out, nil
}

func cloneStringSlice(in []string) []string {
	if in == nil {
		return nil
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func cloneStringPtr(in *string) *string {
	if in == nil {
		return nil
	}
	v := *in
	return &v
}

// GetPreferences loads personal UX + assistant preferences from beeftv.cn
// without ever scoping to a Studio team (X-BeefTV-Team-Id is strictly omitted).
func (s *Service) GetPreferences(ctx context.Context, userID string) (PreferencesView, error) {
	cred, _, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return PreferencesView{}, mapCloudSyncError(err)
	}
	personalCred := cred.WithTeam("")
	remote, err := s.client.GetPreferences(ctx, personalCred)
	if err != nil {
		return PreferencesView{}, mapCloudSyncError(err)
	}
	payload := defaultSafePreferencesPayload()
	if remote.Exists && len(remote.Preferences) > 0 {
		if unmarshalErr := json.Unmarshal(remote.Preferences, &payload); unmarshalErr != nil {
			return PreferencesView{}, unmarshalErr
		}
		if payload.SchemaVersion <= 0 {
			payload.SchemaVersion = cloudsync.SafePreferencesSchemaVersion
		}
		if payload.Assistant.Prompts == nil {
			payload.Assistant.Prompts = []cloudsync.SafeAssistantPrompt{}
		}
	}
	view := PreferencesView{
		Exists:         remote.Exists,
		Revision:       remote.Revision,
		ContentHash:    remote.ContentHash,
		Preferences:    payload,
		LastDeviceName: remote.LastDeviceName,
	}
	s.storePreferencesCache(userID, view)
	return view, nil
}

// PutPreferences saves personal UX + assistant preferences to beeftv.cn
// strictly in personal space (never a team space).
func (s *Service) PutPreferences(
	ctx context.Context,
	userID string,
	baseRevision int64,
	force bool,
	payload cloudsync.SafePreferencesPayload,
) (PreferencesView, error) {
	if err := validateSafePreferences(&payload); err != nil {
		return PreferencesView{}, err
	}
	canonical, _, err := cloudsync.MarshalCanonicalSafePreferences(payload)
	if err != nil {
		return PreferencesView{}, mapCloudSyncError(err)
	}
	cred, _, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return PreferencesView{}, mapCloudSyncError(err)
	}
	personalCred := cred.WithTeam("")
	remote, err := s.client.PutPreferences(ctx, personalCred, cloudsync.PutPreferencesRequest{
		BaseRevision: baseRevision,
		Force:        force,
		Preferences:  canonical,
		DeviceName:   s.deviceName,
	})
	if err != nil {
		s.invalidatePreferencesCache(userID)
		return PreferencesView{}, mapCloudSyncError(err)
	}
	var decoded cloudsync.SafePreferencesPayload
	if len(remote.Preferences) > 0 {
		if err := json.Unmarshal(remote.Preferences, &decoded); err != nil {
			decoded = payload
		}
	} else {
		decoded = payload
	}
	if decoded.Assistant.Prompts == nil {
		decoded.Assistant.Prompts = []cloudsync.SafeAssistantPrompt{}
	}
	view := PreferencesView{
		Exists:         true,
		Revision:       remote.Revision,
		ContentHash:    remote.ContentHash,
		Preferences:    decoded,
		LastDeviceName: remote.LastDeviceName,
	}
	s.storePreferencesCache(userID, view)
	return view, nil
}
