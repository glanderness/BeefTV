package app

import (
	"context"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
)

func (s *Service) ValidateTaskCapability(input map[string]any) error {
	return s.validateTaskCapabilityWithConfig(input, s.ReadLocalModelConfig)
}

func (s *Service) validateTaskCapabilityWithConfig(input map[string]any, readCfg func() ([]byte, error)) error {
	return generation.ValidateTaskCapability(input, func(ctx context.Context, in *canvasGenerationInput) error {
		return generation.ResolveVideoCapability(ctx, s.repo, readCfg, in)
	}, s.channelModelLookup(), func(in *generation.Input) error { return generation.ResolveImageCapability(s.repo, readCfg, in) })
}

func (s *Service) channelModelLookup() modelcatalog.ChannelModelLookup {
	return func(channelID, modelKey string) (*model.ChannelModel, error) {
		return s.repo.ChannelModelByKey(channelID, modelKey)
	}
}
