package app

import (
	"context"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/operations"
)

func (s *operationSession) ReviewMedia(ctx context.Context, part operations.MediaPart, question string) (operations.MediaReviewObservation, error) {
	modality := modelcatalog.MediaReviewModalityForMime(part.MimeType)
	if modality == "" {
		return operations.MediaReviewObservation{}, operations.InvalidArg("media_review_requires_media", "审片工具只接受已校验的视频、音频或图片片段")
	}
	snapshot, err := s.service.assistantConfigForContext(ctx, "")
	if err != nil {
		return operations.MediaReviewObservation{}, err
	}
	provider, reason := modelcatalog.ResolveMediaReviewProviderForModality(snapshot, modality, s.service.assistantManagedCredentialLookup(ctx, ""))
	if reason != "" {
		return operations.MediaReviewObservation{}, operations.Unsupported("media_review_unavailable", "请在「设置 → 模型与渠道」选择支持该媒体类型的默认审片模型，或先查 model.catalog 再通过 workspace.settings.update 设置 defaultModels.mediaReviewModel")
	}
	provider.Headers = beeftv.WithTeamHeader(provider.Headers, provider.ChannelID, provider.BaseURL, s.service.beefTV.ActiveTeamIDContext(ctx))
	return reviewMediaWithOptions(ctx, provider, part, question, generation.ReviewMediaOptions{ReferenceStorage: s.service.newReferenceStoragePort()})
}

func reviewMediaWithOptions(ctx context.Context, provider AssistantProvider, part operations.MediaPart, question string, opts generation.ReviewMediaOptions) (operations.MediaReviewObservation, error) {
	result, err := generation.ReviewMedia(ctx, provider, generation.ReviewMediaInput{MimeType: part.MimeType, Base64Data: part.Data, Question: question}, opts)
	if err != nil {
		invalidArg, unsupported, reason, msg := generation.ClassifyMediaReviewError(err)
		if invalidArg {
			return operations.MediaReviewObservation{}, operations.InvalidArg(reason, msg)
		}
		if unsupported {
			return operations.MediaReviewObservation{}, operations.Unsupported(reason, msg)
		}
		return operations.MediaReviewObservation{}, operations.PreconditionFailed(reason, msg, nil)
	}
	return operations.MediaReviewObservation{Model: result.Model, RequestID: result.RequestID, Text: result.Text, Usage: result.Usage}, nil
}

func (s *operationSession) MediaReviewAvailability(ctx context.Context) operations.MediaReviewAvailability {
	snapshot, err := s.service.assistantConfigForContext(ctx, "")
	if err != nil {
		return operations.MediaReviewAvailability{Available: false, Reason: "config_unavailable"}
	}
	provider, reason := modelcatalog.ResolveMediaReviewProviderForModality(snapshot, "", s.service.assistantManagedCredentialLookup(ctx, ""))
	if reason != "" {
		return operations.MediaReviewAvailability{Available: false, Reason: reason}
	}
	return operations.MediaReviewAvailability{Available: true, Model: provider.Model}
}

var _ operations.MediaReviewer = (*operationSession)(nil)
var _ operations.MediaReviewAvailabilityChecker = (*operationSession)(nil)
