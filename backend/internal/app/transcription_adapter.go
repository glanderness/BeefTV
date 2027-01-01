package app

import (
	"context"
	"fmt"
	"io"

	"infinite-canvas/backend/internal/operations"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/transcription"
)

type transcribeMediaOpener struct {
	service *Service
	userID  string
}

func (o transcribeMediaOpener) Open(ctx context.Context, resourceID string) (transcription.Media, io.ReadCloser, error) {
	if o.service == nil {
		return transcription.Media{}, nil, fmt.Errorf("无法读取待转写媒体，可能已被删除")
	}
	resource, reader, err := o.service.resourceDomain().WithContext(ctx).Open(o.userID, resourceID)
	if err != nil || resource == nil || reader == nil {
		return transcription.Media{}, nil, fmt.Errorf("无法读取待转写媒体，可能已被删除: %w", err)
	}
	return transcription.Media{MimeType: resource.MimeType}, reader, nil
}

func (s *Service) transcriptionExecutor(userID, baseURL string) *transcription.Executor {
	return &transcription.Executor{Media: transcribeMediaOpener{service: s, userID: userID}, Client: transcription.NewClient(baseURL)}
}

func (s *operationSession) ResolveMediaTranscriptionClient(ctx context.Context, modelID string) (*transcription.Client, error) {
	return localtask.ResolveTranscriptionClientWithConfig(ctx, s.service.beefTV, s.service.ReadLocalModelConfig, s.service.protocolRegistry(), modelID)
}

var _ operations.MediaTranscriptionClientResolver = (*operationSession)(nil)
