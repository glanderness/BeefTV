package beeftv

import (
	"context"
	"slices"
	"strings"

	"infinite-canvas/backend/internal/modelcatalog"
)

// WebDefaultModels stores user-selected official model defaults (beeftv::*).
// Pointer fields distinguish "unset" (nil → use managed default) from explicit
// "" ("follow textModel" for AssistantModel, "disable" for MediaReviewModel).
type WebDefaultModels struct {
	TextModel        *string
	ImageModel       *string
	VideoModel       *string
	AudioModel       *string
	AssistantModel   *string
	MediaReviewModel *string
}

// WebModelPreferences holds cloud-synced official model preferences for ProfileWeb.
type WebModelPreferences struct {
	DefaultModels *WebDefaultModels
	PinnedModels  []string
	HiddenModels  []string
}

// SetWebModelPreferencesResolver registers the ProfileWeb callback used to read
// a user's cloud-synced official model defaults, pins, and hidden list.
func (s *Service) SetWebModelPreferencesResolver(fn func(ctx context.Context, userID string) (*WebModelPreferences, error)) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.webModelPrefsResolver = fn
	s.mu.Unlock()
}

func (s *Service) resolveWebModelPreferences(ctx context.Context, userID string) *WebModelPreferences {
	if s == nil {
		return nil
	}
	cleanUserID := strings.TrimSpace(userID)
	s.mu.Lock()
	resolver := s.webModelPrefsResolver
	s.mu.Unlock()
	if resolver == nil || cleanUserID == "" {
		return nil
	}
	prefs, err := resolver(ctx, cleanUserID)
	if err != nil {
		return nil
	}
	return prefs
}

func isValidWebAssistantModel(m CatalogModel) bool {
	capability, protocol := catalogCapabilityAndProtocol(m)
	return capability == "text" && (protocol == "chat-completion" || protocol == "claude-api" || protocol == "responses" || protocol == "openai-response")
}

func isValidWebMediaReviewModel(m CatalogModel) bool {
	if m.SupportsMediaReview != nil && !*m.SupportsMediaReview {
		return false
	}
	capability, protocol := catalogCapabilityAndProtocol(m)
	modalities := catalogInputModalities(m, capability, protocol)
	return capability == "text" && modelcatalog.IsSupportedMediaReviewProtocol(protocol, m.ID) &&
		slices.Contains(modalities, "image") &&
		slices.Contains(modalities, "video") &&
		slices.Contains(modalities, "audio")
}

func resolveCatalogModelKey(key string, byID map[string]CatalogModel, valid func(CatalogModel) bool) (string, bool) {
	trimmed := strings.TrimSpace(key)
	if !strings.HasPrefix(trimmed, ChannelID+"::") {
		return "", false
	}
	id := strings.TrimSpace(strings.TrimPrefix(trimmed, ChannelID+"::"))
	m, ok := byID[id]
	if !ok {
		return "", false
	}
	if valid != nil && !valid(m) {
		return "", false
	}
	return ChannelID + "::" + id, true
}

func applyWebModelPreferences(cfg map[string]any, models []CatalogModel, prefs *WebModelPreferences) {
	if prefs == nil {
		return
	}
	byID := make(map[string]CatalogModel, len(models))
	for _, m := range models {
		id := strings.TrimSpace(m.ID)
		if id != "" {
			byID[id] = m
		}
	}
	if dm := prefs.DefaultModels; dm != nil {
		applyRequired := func(field string, ptr *string, capMatch string) {
			if ptr == nil {
				return
			}
			key, ok := resolveCatalogModelKey(*ptr, byID, func(m CatalogModel) bool {
				capability, _ := catalogCapabilityAndProtocol(m)
				return capability == capMatch
			})
			if ok {
				cfg[field] = key
			}
		}
		applyRequired("textModel", dm.TextModel, "text")
		applyRequired("imageModel", dm.ImageModel, "image")
		applyRequired("videoModel", dm.VideoModel, "video")
		applyRequired("audioModel", dm.AudioModel, "audio")

		if dm.AssistantModel != nil {
			val := strings.TrimSpace(*dm.AssistantModel)
			if val == "" {
				delete(cfg, "assistantModel")
			} else if key, ok := resolveCatalogModelKey(val, byID, isValidWebAssistantModel); ok {
				cfg["assistantModel"] = key
			}
		}
		if dm.MediaReviewModel != nil {
			val := strings.TrimSpace(*dm.MediaReviewModel)
			if val == "" {
				cfg["mediaReviewModel"] = ""
			} else if key, ok := resolveCatalogModelKey(val, byID, isValidWebMediaReviewModel); ok {
				cfg["mediaReviewModel"] = key
			}
		}
	}
	if prefs.PinnedModels != nil || prefs.HiddenModels != nil {
		pinned := filterAvailableWebModelKeys(prefs.PinnedModels, byID)
		hidden := filterAvailableWebModelKeys(prefs.HiddenModels, byID)
		userPrefs := map[string]any{}
		if prefs.PinnedModels != nil {
			userPrefs["pinnedModels"] = pinned
		}
		if prefs.HiddenModels != nil {
			userPrefs["hiddenModels"] = hidden
		}
		cfg["userModelPreferences"] = userPrefs
	}
}

func filterAvailableWebModelKeys(keys []string, byID map[string]CatalogModel) []string {
	out := make([]string, 0, len(keys))
	seen := make(map[string]struct{}, len(keys))
	for _, raw := range keys {
		key, ok := resolveCatalogModelKey(raw, byID, nil)
		if !ok {
			continue
		}
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, key)
	}
	return out
}

// ResolveWebAssistantModelID resolves the assistant model ID for a ProfileWeb
// turn or background signal wake, honoring the user's cloud-synced assistantModel
// (falling back to textModel if explicitly "", or DefaultManagedAssistantModel).
func (s *Service) ResolveWebAssistantModelID(ctx context.Context, userID, requestedModel string) (modelID string, explicit bool) {
	modelID = strings.TrimSpace(requestedModel)
	if prefix, rest, hasSep := strings.Cut(modelID, "::"); hasSep {
		cleanPrefix := strings.TrimSpace(prefix)
		if cleanPrefix == "" || cleanPrefix == ChannelID || cleanPrefix == "beeftv-official" {
			modelID = strings.TrimSpace(rest)
		}
	}
	if modelID != "" {
		return modelID, true
	}
	prefs := s.resolveWebModelPreferences(ctx, userID)
	if prefs != nil && prefs.DefaultModels != nil {
		if dm := prefs.DefaultModels; dm.AssistantModel != nil {
			val := strings.TrimSpace(*dm.AssistantModel)
			if val == "" && dm.TextModel != nil {
				val = strings.TrimSpace(*dm.TextModel)
			}
			if val != "" {
				stripped := strings.TrimSpace(strings.TrimPrefix(val, ChannelID+"::"))
				if m, found := s.LookupWebModel(ctx, stripped); found && m != nil && isValidWebAssistantModel(*m) {
					return stripped, true
				}
			}
		}
	}
	return DefaultManagedAssistantModel, false
}
