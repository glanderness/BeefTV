package app

import (
	"context"
	"fmt"
	"io"
	"strings"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/platform"
	localtask "infinite-canvas/backend/internal/task"
)

func taskInputFromCanvas(input canvasGenerationInput) modelcatalog.TaskInput {
	return generation.TaskInputFromCanvas(input)
}

func safePersistedFailureMessage(message, stage, errorCode string) string {
	text, _ := localtask.PersistedFailureView(message, stage, errorCode)
	return text
}

func (s *Service) assistantGenerationConfigContext(ctx context.Context, userID string, target operations.GenerationTarget) (map[string]any, error) {
	readCfg := s.ReadLocalModelConfig
	if s.beefTV != nil && s.beefTV.IsWebMode() {
		readCfg = func() ([]byte, error) { return s.beefTV.WebLocalModelConfigJSON(ctx, userID, "") }
	}
	body, err := readCfg()
	if err != nil {
		return nil, err
	}
	return operations.BuildGenerationTargetConfig(body, target)
}

func (s *Service) hydrateGenerationMedia(userID string, input *canvasGenerationInput, policy providerMediaHydrationPolicy) error {
	ctx := s.enrichGenerationRuntime(context.Background(), generation.CallMeta{UserID: userID})
	return generation.HydrateMedia(ctx, userID, input, policy)
}

func (s *Service) resolveVideoCapability(ctx context.Context, input *canvasGenerationInput) error {
	return generation.ResolveVideoCapability(ctx, s.repo, s.ReadLocalModelConfig, input)
}

func (s *Service) validateResolvedVideoCapability(input *canvasGenerationInput) error {
	return generation.ValidateResolvedVideoCapabilityContext(context.Background(), s.repo, s.ReadLocalModelConfig, input)
}

func stringField(payload map[string]interface{}, key string) string {
	value, err := platform.OptionalJSONString(payload, key)
	if err != nil {
		return ""
	}
	return value
}

func queryBeefTVVideoResult(ctx context.Context, input canvasGenerationInput, id string) (map[string]interface{}, string, error) {
	result, status, _, err := generation.QueryManagedLegacyVideo(ctx, input, id)
	return result, status, err
}

func prepareBeefTVSeedanceReferencesForUser(ctx context.Context, userID string, input *canvasGenerationInput, openResource func(userID, resourceID string) (*model.Resource, io.ReadCloser, error)) error {
	if input == nil || input.Mode != "video" || !generation.IsBeefTVSeedancePreuploadConfig(ctx, input.Config) {
		return nil
	}
	return generation.PrepareBeefTVVideoReferences(ctx, input.Config, input, func(kind string, media providerMedia) ([]byte, string, bool, error) {
		if generation.SkipBeefTVSeedanceMedia(media) {
			return nil, "", true, nil
		}
		raw := strings.TrimSpace(media.DataURL)
		if raw == "" {
			raw = strings.TrimSpace(media.URL)
		}
		if strings.HasPrefix(raw, "data:") {
			mimeType, data, err := generation.DecodeProviderDataURL(raw)
			if err != nil {
				return nil, "", false, err
			}
			if media.MimeType != "" {
				mimeType = media.MimeType
			}
			return data, mimeType, false, nil
		}
		if !strings.HasPrefix(media.StorageKey, "resource:") {
			return nil, "", true, nil
		}
		if media.Bytes > 0 {
			if err := generation.ValidateBeefTVSeedanceMediaSize(kind, media.Bytes); err != nil {
				return nil, "", false, err
			}
		}
		resourceID := strings.TrimPrefix(media.StorageKey, "resource:")
		resource, body, err := openResource(userID, resourceID)
		if err != nil {
			return nil, "", false, fmt.Errorf("读取任务参考资源失败：%w", err)
		}
		defer body.Close()
		limit := generation.BeefTVSeedanceKindMaxBytes(kind)
		data, err := io.ReadAll(io.LimitReader(body, limit+1))
		if err != nil {
			return nil, "", false, fmt.Errorf("读取任务参考资源失败：%w", err)
		}
		mimeType := media.MimeType
		if mimeType == "" {
			mimeType = resource.MimeType
		}
		return data, mimeType, false, nil
	})
}
