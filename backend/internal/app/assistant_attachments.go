package app

import (
	"context"
	"infinite-canvas/backend/internal/operations"
)

type AssistantAttachment = operations.AssistantAttachment

func (s *Service) BindDomainContext(ctx context.Context) operations.Domain {
	if db := s.Database(); db != nil {
		if ctx == nil {
			ctx = context.Background()
		}
		return s.BindDomain(db.WithContext(ctx))
	}
	return s.BindDomain(nil)
}

func (s *Service) ValidateAssistantAttachments(userID, canvasID string, items []AssistantAttachment) error {
	return s.ValidateAssistantAttachmentsContext(context.Background(), userID, canvasID, items)
}

func (s *Service) ValidateAssistantAttachmentsContext(ctx context.Context, userID, canvasID string, items []AssistantAttachment) error {
	return operations.ValidateAssistantAttachments(s.BindDomainContext(ctx), userID, canvasID, items)
}
