package app

import (
	"context"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/operations"
)

func (s *operationSession) ReviewMedia(ctx context.Context, parts []operations.MediaReviewPart, question string) (operations.MediaReviewObservation, error) {
	if len(parts) == 0 {
		return operations.MediaReviewObservation{}, operations.InvalidArg("media_review_requires_media", "审片工具只接受已校验的视频、音频或图片片段")
	}
	snapshot, err := s.service.assistantConfigForContext(ctx, "")
	if err != nil {
		return operations.MediaReviewObservation{}, err
	}
	result, err := generation.ReviewMediaForSnapshot(ctx, snapshot, s.service.assistantManagedCredentialLookup(ctx, ""), s.service.beefTV.ActiveTeamIDContext(ctx), buildReviewMediaInput(parts, question), generation.ReviewMediaOptions{ReferenceStorage: s.service.newReferenceStoragePort()})
	return mapReviewMediaOutcome(result, err)
}

func buildReviewMediaInput(parts []operations.MediaReviewPart, question string) generation.ReviewMediaInput {
	input := generation.ReviewMediaInput{Label: parts[0].Label, MimeType: parts[0].Part.MimeType, Base64Data: parts[0].Part.Data, Question: question}
	for _, ref := range parts[1:] {
		input.CompareWith = append(input.CompareWith, generation.ReviewMediaAttachment{Label: ref.Label, MimeType: ref.Part.MimeType, Base64Data: ref.Part.Data})
	}
	return input
}

func mapReviewMediaOutcome(result generation.ReviewMediaResult, err error) (operations.MediaReviewObservation, error) {
	if err == nil {
		return operations.MediaReviewObservation{Model: result.Model, RequestID: result.RequestID, Text: result.Text, Usage: result.Usage}, nil
	}
	invalidArg, unsupported, reason, msg := generation.ClassifyMediaReviewError(err)
	if invalidArg {
		return operations.MediaReviewObservation{}, operations.InvalidArg(reason, msg)
	}
	if unsupported {
		return operations.MediaReviewObservation{}, operations.Unsupported(reason, "请在「设置 → 模型与渠道」选择支持所选媒体类型的默认审片模型，或先查 model.catalog 再通过 workspace.settings.update 设置 defaultModels.mediaReviewModel")
	}
	return operations.MediaReviewObservation{}, operations.PreconditionFailed(reason, msg, nil)
}

func (s *operationSession) MediaReviewAvailability(ctx context.Context) operations.MediaReviewAvailability {
	snapshot, err := s.service.assistantConfigForContext(ctx, "")
	if err != nil {
		return operations.MediaReviewAvailability{Available: false, Reason: "config_unavailable"}
	}
	ok, model, reason := generation.MediaReviewAvailabilityForSnapshot(snapshot, s.service.assistantManagedCredentialLookup(ctx, ""))
	return operations.MediaReviewAvailability{Available: ok, Model: model, Reason: reason}
}

func (s *operationSession) RewriteFactPrompt(ctx context.Context, systemPrompt, userPrompt string) (string, string, error) {
	snapshot, err := s.service.assistantConfigForContext(ctx, "")
	if err != nil {
		return "", "", err
	}
	return generation.RewriteFactPromptForSnapshot(ctx, snapshot, s.service.assistantManagedCredentialLookup(ctx, ""), s.service.beefTV.ActiveTeamIDContext(ctx), systemPrompt, userPrompt)
}

var _ operations.MediaReviewer = (*operationSession)(nil)
var _ operations.MediaReviewAvailabilityChecker = (*operationSession)(nil)
var _ operations.FactPromptRewriter = (*operationSession)(nil)
