package operations

import (
	"encoding/json"
	"fmt"
	"strings"

	"infinite-canvas/backend/internal/assets"
)

func assertResourceAllowedInScope(ctx *Context, rid string, restrictedResources map[string]bool) error {
	if restrictedResources == nil {
		return nil
	}
	if restrictedResources[rid] {
		return nil
	}
	if ctx != nil && ctx.Caller.Scope != nil {
		readOp := Op{ID: "file.read", ReadOnly: true, AssistantCanvas: true, Scope: ScopeWorkspaceRead}
		readParams, _ := json.Marshal(map[string]string{"resourceId": rid})
		if ctx.Caller.Scope.Allows(&readOp, readParams) == nil {
			return nil
		}
	}
	return PermissionDenied("resource_out_of_scope", "该资源不属于当前画布或本次对话，无法在画布模式下写入主体卡: "+rid)
}

func isAllowedLegacyExternalURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	lower := strings.ToLower(trimmed)
	return strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://")
}

func buildValidatedEntityRepresentations(ctx *Context, items []entityUpsertRepInput, existingReps []entityRepresentation, restrictedResources map[string]bool) ([]entityRepresentation, error) {
	if len(items) > maxEntityCardRepresentations {
		return nil, InvalidArg("too_many_representations", fmt.Sprintf("主体卡最多保存 %d 张参考图", maxEntityCardRepresentations))
	}
	existingURLs := map[string]bool{}
	for _, rep := range existingReps {
		if u := strings.TrimSpace(rep.URL); u != "" {
			existingURLs[u] = true
		}
	}
	seen := map[string]bool{}
	out := make([]entityRepresentation, 0, len(items))
	for i, item := range items {
		rid := strings.TrimSpace(item.ResourceID)
		rawURL := strings.TrimSpace(item.URL)
		if rid == "" && rawURL != "" {
			if inferred := assets.ResourceID(rawURL); inferred != "" {
				rid = inferred
			}
		}
		role := strings.TrimSpace(item.Role)
		if role == "" {
			if i == 0 {
				role = "primary"
			} else {
				role = "variant"
			}
		}
		if rid == "" {
			if rawURL == "" {
				return nil, InvalidArg("invalid_params", "参考图条目缺少 resourceId")
			}
			// Preserve legacy external http(s) URLs already present or supplied by manual UI.
			if !isAllowedLegacyExternalURL(rawURL) || (!existingURLs[rawURL] && ctx.Caller.Kind != CallerManual) {
				return nil, InvalidArg("invalid_params", "外部参考图请先上传入库并使用 resourceId")
			}
			key := "url:" + rawURL
			if seen[key] {
				continue
			}
			seen[key] = true
			id := strings.TrimSpace(item.ID)
			if id == "" {
				id = fmt.Sprintf("rep-url-%d", i+1)
			}
			out = append(out, entityRepresentation{
				ID:     id,
				Role:   role,
				Label:  strings.TrimSpace(item.Label),
				URL:    rawURL,
				Width:  item.Width,
				Height: item.Height,
				Notes:  strings.TrimSpace(item.Notes),
			})
			continue
		}
		if seen[rid] {
			continue
		}
		if err := assertResourceAllowedInScope(ctx, rid, restrictedResources); err != nil {
			return nil, err
		}
		res, err := ctx.Domain.OwnedReadyResource(ctx.UserID, rid)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if res == nil {
			return nil, NotFound("resource_not_found", "参考图资源不存在或尚未就绪: "+rid)
		}
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(res.MimeType)), "image/") {
			return nil, InvalidArg("invalid_representation_mime", "主体卡参考图必须是图片资源: "+rid)
		}
		seen[rid] = true
		id := strings.TrimSpace(item.ID)
		if id == "" {
			id = fmt.Sprintf("rep-%s", rid)
		}
		out = append(out, entityRepresentation{
			ID:         id,
			Role:       role,
			Label:      strings.TrimSpace(item.Label),
			URL:        "/api/resources/" + res.ID + "/file",
			StorageKey: "resource:" + res.ID,
			ResourceID: res.ID,
			Width:      res.Width,
			Height:     res.Height,
			Notes:      strings.TrimSpace(item.Notes),
		})
	}
	return out, nil
}

func mergeEntityRepresentations(existing, incoming []entityRepresentation) []entityRepresentation {
	seen := make(map[string]bool, len(existing)+len(incoming))
	out := make([]entityRepresentation, 0, len(existing)+len(incoming))
	for _, item := range existing {
		key := strings.TrimSpace(item.ResourceID)
		if key == "" {
			key = strings.TrimPrefix(strings.TrimSpace(item.StorageKey), "resource:")
		}
		if key == "" && strings.TrimSpace(item.URL) != "" {
			key = "url:" + strings.TrimSpace(item.URL)
		}
		if key != "" {
			seen[key] = true
		}
		out = append(out, item)
	}
	for _, item := range incoming {
		key := strings.TrimSpace(item.ResourceID)
		if key == "" && strings.TrimSpace(item.URL) != "" {
			key = "url:" + strings.TrimSpace(item.URL)
		}
		if key != "" && seen[key] {
			continue
		}
		if key != "" {
			seen[key] = true
		}
		out = append(out, item)
	}
	return out
}

func buildValidatedEntityVoice(ctx *Context, input *entityUpsertVoiceInput, existing *entityVoiceBinding, restrictedResources map[string]bool) (*entityVoiceBinding, error) {
	if input == nil {
		return nil, nil
	}
	binding := &entityVoiceBinding{}
	if existing != nil {
		*binding = *existing
	}
	switchedVoiceSource := false
	if input.VoiceKey != nil {
		next := strings.TrimSpace(*input.VoiceKey)
		if next != binding.VoiceKey {
			switchedVoiceSource = true
		}
		binding.VoiceKey = next
	}
	if input.VoiceName != nil {
		binding.VoiceName = strings.TrimSpace(*input.VoiceName)
	}
	if input.Provider != nil {
		binding.Provider = strings.TrimSpace(*input.Provider)
	}
	if input.Language != nil {
		binding.Language = strings.TrimSpace(*input.Language)
	}
	if input.VoiceAge != nil {
		binding.VoiceAge = strings.TrimSpace(*input.VoiceAge)
	}
	if input.Timbre != nil {
		binding.Timbre = strings.TrimSpace(*input.Timbre)
	}
	if input.Instructions != nil {
		binding.Instructions = strings.TrimSpace(*input.Instructions)
	}
	hasSampleURL := input.SampleURL != nil && strings.TrimSpace(*input.SampleURL) != ""
	if input.SampleResourceID != nil && (strings.TrimSpace(*input.SampleResourceID) != "" || !hasSampleURL) {
		rid := strings.TrimSpace(*input.SampleResourceID)
		if rid == "" {
			if binding.SampleResourceID != "" || binding.SampleStorageKey != "" || binding.SampleURL != "" {
				switchedVoiceSource = true
			}
			binding.SampleResourceID = ""
			binding.SampleStorageKey = ""
			binding.SampleURL = ""
			binding.SampleMimeType = ""
			binding.SampleDurationMs = 0
		} else {
			if rid != binding.SampleResourceID {
				switchedVoiceSource = true
			}
			if err := assertResourceAllowedInScope(ctx, rid, restrictedResources); err != nil {
				return nil, err
			}
			res, err := ctx.Domain.OwnedReadyResource(ctx.UserID, rid)
			if err != nil {
				return nil, mapDomainError(err)
			}
			if res == nil {
				return nil, NotFound("resource_not_found", "音色参考音频资源不存在或尚未就绪: "+rid)
			}
			if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(res.MimeType)), "audio/") {
				return nil, InvalidArg("invalid_voice_sample_mime", "角色音色样本必须是音频资源: "+rid)
			}
			binding.SampleResourceID = res.ID
			binding.SampleStorageKey = "resource:" + res.ID
			binding.SampleURL = "/api/resources/" + res.ID + "/file"
			binding.SampleMimeType = res.MimeType
			binding.SampleDurationMs = res.DurationMs
			if binding.Provider == "" {
				binding.Provider = "custom_sample"
			}
		}
	} else if input.SampleURL != nil {
		nextURL := strings.TrimSpace(*input.SampleURL)
		if nextURL == "" {
			if binding.SampleResourceID == "" {
				binding.SampleURL = ""
			}
		} else {
			if binding.SampleResourceID != "" || binding.SampleStorageKey != "" {
				switchedVoiceSource = true
				binding.SampleResourceID = ""
				binding.SampleStorageKey = ""
				binding.SampleMimeType = ""
				binding.SampleDurationMs = 0
			}
			if existing != nil && nextURL == strings.TrimSpace(existing.SampleURL) {
				binding.SampleURL = nextURL
			} else if isAllowedLegacyExternalURL(nextURL) && ctx.Caller.Kind == CallerManual {
				binding.SampleURL = nextURL
			} else {
				return nil, InvalidArg("invalid_params", "音色样本请先上传入库并使用 sampleResourceId")
			}
		}
	}
	if input.ProfileID != nil {
		binding.ProfileID = strings.TrimSpace(*input.ProfileID)
	} else if switchedVoiceSource {
		// Switching voiceKey or sampleResourceId invalidates any prior VoiceProfile link.
		binding.ProfileID = ""
	}
	if binding.VoiceKey == "" && binding.SampleResourceID == "" && binding.SampleURL == "" && binding.VoiceName == "" && binding.Language == "" && binding.VoiceAge == "" && binding.Timbre == "" && binding.Instructions == "" {
		return nil, nil
	}
	return binding, nil
}

func normalizeUniqueTags(tags []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		t := strings.TrimSpace(raw)
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}
