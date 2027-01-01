package cloudspace

import (
	"context"
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/assistantpersonalization"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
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
	return PreferencesView{
		Exists:         remote.Exists,
		Revision:       remote.Revision,
		ContentHash:    remote.ContentHash,
		Preferences:    payload,
		LastDeviceName: remote.LastDeviceName,
	}, nil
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
		return PreferencesView{}, mapCloudSyncError(err)
	}
	var decoded cloudsync.SafePreferencesPayload
	if len(remote.Preferences) > 0 {
		_ = json.Unmarshal(remote.Preferences, &decoded)
	} else {
		decoded = payload
	}
	if decoded.Assistant.Prompts == nil {
		decoded.Assistant.Prompts = []cloudsync.SafeAssistantPrompt{}
	}
	return PreferencesView{
		Exists:         true,
		Revision:       remote.Revision,
		ContentHash:    remote.ContentHash,
		Preferences:    decoded,
		LastDeviceName: remote.LastDeviceName,
	}, nil
}
