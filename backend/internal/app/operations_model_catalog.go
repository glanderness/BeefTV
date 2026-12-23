package app

import (
	"context"
	"errors"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/workspace"
)

func (s *operationSession) loadLocalModelConfig() ([]byte, int64, error) { return workspace.ReadEffectiveLocalModelConfig(s.service.dataDir) }
func (s *operationSession) readLocalModelConfig() ([]byte, error)        { return s.models.LocalConfig(s.loadLocalModelConfig) }
func (s *operationSession) webAssistantSnapshot(ctx context.Context, userID string) (assistantConfigSnapshot, error) {
	return s.service.beefTV.WebAssistantConfigSnapshot(ctx, userID, "")
}

func (s *operationSession) readLocalModelConfigContext(ctx context.Context, userID string) ([]byte, error) {
	if s.service.beefTV != nil && s.service.beefTV.IsWebMode() {
		return s.models.WebConfig(ctx, userID, func(c context.Context, u string) ([]byte, error) {
			return s.service.beefTV.WebLocalModelConfigJSON(c, u, "")
		})
	}
	return s.readLocalModelConfig()
}

// Desktop execution uses its provider snapshot, not hosted database channels.
// The public sanitizer excludes execution addresses, headers and credentials.
func (s *operationSession) AgentModelCatalog() (*modelcatalog.CatalogResponse, error) {
	if s.service.beefTV != nil && s.service.beefTV.IsWebMode() {
		webLoad := func() ([]byte, int64, error) {
			raw, err := s.service.beefTV.WebLocalModelConfigJSON(s.ctx(), "", "")
			return raw, 0, err
		}
		return s.models.Catalog(true, webLoad, s.service.PluginDomain().LookupWorkflow, nil)
	}
	return s.models.Catalog(s.service.IsLocalMode(), s.loadLocalModelConfig, s.service.PluginDomain().LookupWorkflow, func() (*modelcatalog.CatalogResponse, error) {
		return s.service.ModelCatalog(nil)
	})
}

func (s *operationSession) EstimateServerPricing(ctx context.Context, req beeftv.PricingEstimateRequest) (beeftv.PricingEstimateResponse, error) {
	if s.service == nil || s.service.beefTV == nil {
		return beeftv.PricingEstimateResponse{}, errors.New("beeftv connection unavailable")
	}
	if _, ok := beeftv.RequestCredentialFromContext(ctx); !ok {
		if cred, ok := beeftv.RequestCredentialFromContext(s.ctx()); ok {
			ctx = beeftv.WithRequestCredential(ctx, cred)
		}
	}
	if !s.service.beefTV.HasManagedCredentialContext(ctx) {
		return beeftv.PricingEstimateResponse{}, errors.New("beeftv connection unavailable")
	}
	return s.service.beefTV.EstimatePricing(ctx, req)
}
