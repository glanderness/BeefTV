package app

import (
	"context"
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/assistant"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/workspace"
)

const (
	AssistantReasonModelNotConfigured  = assistant.ReasonModelNotConfigured
	AssistantReasonCredentialMissing   = assistant.ReasonCredentialMissing
	AssistantReasonProtocolUnsupported = assistant.ReasonProtocolUnsupported
)

type AssistantUnavailableError = assistant.UnavailableError
type AssistantProvider = assistant.Provider
type assistantConfigSnapshot = modelcatalog.AssistantConfigSnapshot

func (s *Service) assistantConfigForContext(ctx context.Context, userID string) (assistantConfigSnapshot, error) {
	if s.beefTV != nil && s.beefTV.IsWebMode() {
		return s.beefTV.WebAssistantConfigSnapshot(ctx, userID, "")
	}
	var snapshot assistantConfigSnapshot
	store, err := workspace.NewProviderConfig(s.dataDir)
	if err != nil {
		return snapshot, err
	}
	effective, _, err := store.LoadEffectiveModelConfig()
	if err != nil {
		return snapshot, modelcatalog.AssistantUnavailable(AssistantReasonModelNotConfigured, "本地模型配置不可读")
	}
	body, err := json.Marshal(effective.Config)
	if err != nil {
		return snapshot, err
	}
	if err := json.Unmarshal(body, &snapshot); err != nil {
		return snapshot, modelcatalog.AssistantUnavailable(AssistantReasonModelNotConfigured, "本地模型配置无法解析")
	}
	snapshot.Revision = effective.Revision
	return snapshot, nil
}

func (s *Service) ResolveAssistantProvider() (AssistantProvider, error) {
	snapshot, err := s.assistantConfigForContext(context.Background(), "")
	if err != nil {
		return AssistantProvider{}, err
	}
	for index, channel := range snapshot.Channels {
		if strings.TrimSpace(channel.Name) == "" && channel.ID == beeftv.ChannelID {
			snapshot.Channels[index].Name = "BeefTV"
		}
	}
	provider, resolveErr := modelcatalog.ResolveAssistantProvider(snapshot, s.assistantManagedCredentialLookup(context.Background(), ""))
	if resolveErr == nil {
		provider.Headers = beeftv.WithTeamHeader(provider.Headers, provider.ChannelID, provider.BaseURL, s.beefTV.ActiveTeamID())
	}
	return provider, resolveErr
}

func (s *Service) assistantManagedCredentialLookup(ctx context.Context, userID string) modelcatalog.ManagedCredentialLookup {
	return func(channelID, credentialRef, baseURL string) (string, string, bool) {
		if !(beeftv.IsManagedChannel(channelID, credentialRef, baseURL) || channelID == beeftv.ChannelID) {
			return "", "", false
		}
		if s.beefTV != nil && s.beefTV.IsWebMode() {
			cred, credErr := s.beefTV.ResolveForUser(ctx, userID, "")
			if credErr != nil || strings.TrimSpace(cred.APIKey) == "" {
				return "", "", false
			}
			return cred.APIKey, beeftv.TokenBaseURL(cred.BaseURL), true
		}
		apiKey, resolvedBaseURL, _, _, lookupErr := s.lookupBeefTVCredential()
		if lookupErr != nil || strings.TrimSpace(apiKey) == "" {
			return "", "", false
		}
		return apiKey, resolvedBaseURL, true
	}
}

func (s *Service) AssistantGenerationModel(kind string) (display string, modelKey string) {
	display, modelKey, _, _, _ = s.ResolveAssistantGenerationModel(kind, "")
	return display, modelKey
}

func (s *Service) ResolveAssistantGenerationModel(kind, selectedModel string) (display string, modelKey string, revision int64, kindMismatch bool, err error) {
	return s.ResolveAssistantGenerationModelContext(context.Background(), "", kind, selectedModel)
}

func (s *Service) ResolveAssistantGenerationModelContext(ctx context.Context, userID, kind, selectedModel string) (display string, modelKey string, revision int64, kindMismatch bool, err error) {
	snapshot, err := s.assistantConfigForContext(ctx, userID)
	if err != nil {
		return "", "", 0, false, err
	}
	choice := modelcatalog.ResolveAssistantGenerationModel(snapshot, kind, selectedModel)
	return choice.Display, choice.ModelKey, snapshot.Revision, choice.KindMismatch, nil
}
