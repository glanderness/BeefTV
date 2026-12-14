package app

import (
	"context"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/operations"
)

type AssistantAttachment = operations.AssistantAttachment

func (s *Service) ValidateAssistantAttachments(userID, canvasID string, items []AssistantAttachment) error {
	return s.ValidateAssistantAttachmentsContext(context.Background(), userID, canvasID, items)
}

func (s *Service) ValidateAssistantAttachmentsContext(ctx context.Context, userID, canvasID string, items []AssistantAttachment) error {
	var tx *gorm.DB
	if s != nil && s.repo != nil && s.repo.DB() != nil {
		if ctx == nil {
			ctx = context.Background()
		}
		tx = s.repo.DB().WithContext(ctx)
	}
	return operations.ValidateAssistantAttachments(s.BindDomain(tx), userID, canvasID, items)
}
