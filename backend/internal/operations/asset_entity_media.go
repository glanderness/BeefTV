package operations

import (
	"fmt"
	"slices"
	"strings"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
)

type entityMediaRefLimits struct {
	maxImages            int
	maxAudios            int
	imageCapDeclared     bool
	audioCapDeclared     bool
	allowAudioReference  bool
	isOmniReferenceVideo bool
	videoOperation       string
	supportsVoice        bool
	supportsInstructions bool
	supportsAutoVoice    bool
	voiceRequired        bool
	defaultVoice         string
	allowedVoices        []string
}

func resolveEntityMediaRefLimits(domain Domain, target GenerationTarget) entityMediaRefLimits {
	// Safe defaults when model capability is unknown (aligned with frontend hydrateNodeGenerationContext):
	// inject at most 1 preferred cover image per entity, and never inject voice audio into video models
	// unless the model explicitly declares audio reference support.
	defaults := entityMediaRefLimits{
		maxImages:            1,
		maxAudios:            0,
		allowAudioReference:  target.Kind == "audio",
		supportsVoice:        target.Kind == "audio",
		supportsInstructions: target.Kind == "audio",
	}
	if target.Kind == "audio" {
		defaults.maxAudios = 6
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil || strings.TrimSpace(target.ModelKey) == "" {
		return defaults
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return defaults
	}
	_, foundModel, found := findEstimateModel(catalog, target.ModelKey)
	if !found {
		return defaults
	}
	capCfg := estimateCapability(foundModel.CapabilityConfig)

	switch target.Kind {
	case "image":
		if capCfg != nil && capCfg.Image != nil {
			return entityMediaRefLimits{
				maxImages:        capCfg.Image.References.MaxImages,
				maxAudios:        0,
				imageCapDeclared: true,
				audioCapDeclared: true,
			}
		}
	case "video":
		if capCfg != nil && capCfg.Video != nil {
			op := strings.TrimSpace(dependencyString(target.Metadata, "videoEditOperation"))
			if op == "" {
				if slices.Contains(capCfg.Video.Operations, "reference_to_video") {
					op = "reference_to_video"
				} else if slices.Contains(capCfg.Video.Operations, "image_to_video") {
					op = "image_to_video"
				} else if slices.Contains(capCfg.Video.Operations, "audio_to_video") {
					op = "audio_to_video"
				} else {
					op = strings.TrimSpace(capCfg.Video.DefaultOperation)
				}
			}
			switch op {
			case "reference_to_video", "inpaint", "replace_element", "style_transfer", "extend":
				refs := modelcatalog.VideoReferencesForOperation(capCfg.Video, op)
				return entityMediaRefLimits{
					maxImages:            refs.MaxImages,
					maxAudios:            refs.MaxAudios,
					imageCapDeclared:     true,
					audioCapDeclared:     true,
					allowAudioReference:  refs.MaxAudios > 0,
					isOmniReferenceVideo: refs.MaxVideos > 0 || refs.MaxAudios > 0,
					videoOperation:       op,
				}
			case "audio_to_video":
				audioMax := modelcatalog.VideoAudioMaxAudios(capCfg.Video)
				return entityMediaRefLimits{
					maxImages:           0,
					maxAudios:           audioMax,
					imageCapDeclared:    true,
					audioCapDeclared:    true,
					allowAudioReference: audioMax > 0,
					videoOperation:      op,
				}
			case "text_to_video":
				return entityMediaRefLimits{
					maxImages:           0,
					maxAudios:           0,
					imageCapDeclared:    true,
					audioCapDeclared:    true,
					allowAudioReference: false,
					videoOperation:      op,
				}
			default:
				frameMaxImages, frameMaxAudios := modelcatalog.VideoFrameLimits(capCfg.Video, true)
				return entityMediaRefLimits{
					maxImages:           frameMaxImages,
					maxAudios:           frameMaxAudios,
					imageCapDeclared:    true,
					audioCapDeclared:    true,
					allowAudioReference: frameMaxAudios > 0,
					videoOperation:      op,
				}
			}
		}
	case "audio":
		if audioCap, ok := parseAudioCapabilityJSON(foundModel.MediaCapabilities); ok {
			allowAudio := slices.Contains(audioCap.ReferenceKinds, "audio")
			allowImage := slices.Contains(audioCap.ReferenceKinds, "image")
			maxAudios := 0
			if allowAudio {
				maxAudios = 6
				if ctrl, ok := audioCap.Controls["audio_urls"]; ok && ctrl.Max != nil && *ctrl.Max >= 0 {
					maxAudios = *ctrl.Max
				}
			}
			maxImages := 0
			if allowImage {
				maxImages = 1
			}
			allowedVoices := audioCap.enumValues("voice")
			_, supportsAutoVoice := matchEnumCaseInsensitive("auto", allowedVoices)
			return entityMediaRefLimits{
				maxImages:            maxImages,
				maxAudios:            maxAudios,
				imageCapDeclared:     true,
				audioCapDeclared:     true,
				allowAudioReference:  allowAudio,
				supportsVoice:        audioCap.supportsOption("voice"),
				supportsInstructions: audioCap.supportsOption("instructions"),
				supportsAutoVoice:    supportsAutoVoice,
				voiceRequired:        audioCap.voiceRequired(),
				defaultVoice:         audioCap.defaultVoice(),
				allowedVoices:        allowedVoices,
			}
		}
	}
	return defaults
}

type entityImageCandidate struct {
	resourceID string
	annotation string
}

type injectedEntityImageSlot struct {
	slot       int
	annotation string
}

type resolvedEntityCardMedia struct {
	doc                 *entityAssetDocument
	entityCategory      string
	entityName          string
	imageCandidates     []entityImageCandidate
	voiceSampleRID      string
	voiceKey            string
	voiceStyle          string
	hasExternalImageURL bool
	hasExternalVoiceURL bool
}

func resolveEntityCardReferenceAssets(
	userID string,
	node map[string]any,
	lookupAsset func(userID, assetID string) (*model.Asset, error),
) (resolvedEntityCardMedia, error) {
	meta := dependencyMetadata(node)
	assetID := strings.TrimSpace(dependencyString(meta, "characterAssetId"))
	var doc *entityAssetDocument
	if lookupAsset != nil && assetID != "" {
		asset, err := lookupAsset(userID, assetID)
		if err != nil {
			return resolvedEntityCardMedia{}, err
		}
		// Strictly guard unified EntityAsset (primary_version_id == "") so legacy
		// versioned project_characters are not read as empty unified cards.
		if asset != nil && asset.Kind == "entity" && strings.TrimSpace(asset.PrimaryVersionID) == "" {
			if parsed, parseErr := parseEntityAssetDocument(asset); parseErr == nil {
				doc = &parsed
			}
		}
	}

	entityCategory := normalizeEntityCategory(dependencyString(meta, "entityCategory"))
	if doc != nil {
		entityCategory = normalizeEntityCategory(doc.Category)
	}

	imageCandidates := []entityImageCandidate{}
	seenImg := map[string]bool{}
	hasExternalImageURL := false
	hasExternalVoiceURL := false
	addImgCandidate := func(raw, annotation string) {
		rid, isExt := classifyMediaLocator(raw)
		if rid == "" {
			if isExt {
				hasExternalImageURL = true
			}
			rid = assets.ValidID(raw)
		}
		if rid == "" || seenImg[rid] {
			return
		}
		seenImg[rid] = true
		imageCandidates = append(imageCandidates, entityImageCandidate{resourceID: rid, annotation: strings.TrimSpace(annotation)})
	}

	var voiceSampleRID, voiceKey, voiceStyle string
	entityName := strings.TrimSpace(dependencyString(meta, "characterName"))
	if entityName == "" {
		entityName = strings.TrimSpace(dependencyString(node, "title"))
	}
	if doc != nil {
		if strings.TrimSpace(doc.Title) != "" {
			entityName = strings.TrimSpace(doc.Title)
		}
		if cover := preferredEntityCover(doc.Data.Representations); cover != nil {
			ann := entityRepresentationAnnotation(entityCategory, *cover)
			addImgCandidate(cover.ResourceID, ann)
			addImgCandidate(cover.StorageKey, ann)
			addImgCandidate(cover.URL, ann)
		}
		for _, rep := range doc.Data.Representations {
			ann := entityRepresentationAnnotation(entityCategory, rep)
			addImgCandidate(rep.ResourceID, ann)
			addImgCandidate(rep.StorageKey, ann)
			addImgCandidate(rep.URL, ann)
		}
		if len(imageCandidates) == 0 {
			addImgCandidate(doc.CoverURL, "")
		}
		if entityCategory == "character" {
			voiceStyle = compileEntityVoiceStyle(doc.Data.Voice, doc.Data.Definition)
			if doc.Data.Voice != nil {
				for _, raw := range []string{doc.Data.Voice.SampleResourceID, doc.Data.Voice.SampleStorageKey, doc.Data.Voice.SampleURL} {
					if rid, isExt := classifyMediaLocator(raw); rid != "" {
						voiceSampleRID = rid
						break
					} else if isExt {
						hasExternalVoiceURL = true
					}
					if rid := assets.ValidID(raw); rid != "" {
						voiceSampleRID = rid
						break
					}
				}
				voiceKey = strings.TrimSpace(doc.Data.Voice.VoiceKey)
			}
		}
	} else if entityCategory == "character" {
		voiceStyle = strings.TrimSpace(dependencyString(meta, "characterVoiceInstructions"))
	}
	if len(imageCandidates) == 0 {
		addImgCandidate(dependencyString(meta, "storageKey"), "")
		addImgCandidate(dependencyString(meta, "characterCoverUrl"), "")
	}
	return resolvedEntityCardMedia{
		doc:                 doc,
		entityCategory:      entityCategory,
		entityName:          entityName,
		imageCandidates:     imageCandidates,
		voiceSampleRID:      voiceSampleRID,
		voiceKey:            voiceKey,
		voiceStyle:          voiceStyle,
		hasExternalImageURL: hasExternalImageURL,
		hasExternalVoiceURL: hasExternalVoiceURL,
	}, nil
}

func isEntityVideoAudioMuted(target GenerationTarget, limits entityMediaRefLimits, input map[string]any) bool {
	if target.Kind != "video" || limits.videoOperation == "audio_to_video" {
		return false
	}
	cfgMap, _ := input["config"].(map[string]any)
	isFalse := func(v any) bool {
		switch raw := v.(type) {
		case bool:
			return !raw
		case string:
			return strings.EqualFold(strings.TrimSpace(raw), "false")
		default:
			return false
		}
	}
	return isFalse(target.Metadata["generateAudio"]) ||
		strings.EqualFold(strings.TrimSpace(target.Parameters["generateAudio"]), "false") ||
		(cfgMap != nil && (isFalse(cfgMap["videoGenerateAudio"]) || isFalse(cfgMap["generateAudio"])))
}

func validateEntityCardReferenceReady(domain Domain, userID string, target GenerationTarget, node map[string]any) error {
	if domain == nil {
		return nil
	}
	resolved, err := resolveEntityCardReferenceAssets(userID, node, domain.OwnedAsset)
	if err != nil {
		return PreconditionFailed("generation_dependencies_not_ready", "参考主体卡素材不存在或无权访问", nil)
	}
	limits := resolveEntityMediaRefLimits(domain, target)
	videoAudioMuted := isEntityVideoAudioMuted(target, limits, nil)
	if limits.allowAudioReference && !videoAudioMuted && limits.maxAudios > 0 {
		if resolved.voiceSampleRID != "" {
			res, resErr := domain.OwnedReadyResource(userID, resolved.voiceSampleRID)
			if resErr != nil || res == nil || res.UserID != userID || res.Status != model.ResourceStatusReady {
				return PreconditionFailed("generation_dependencies_not_ready", "参考主体卡的音色样本尚未就绪或不属于当前工作区", nil)
			}
		} else if resolved.hasExternalVoiceURL && resolved.voiceKey == "" {
			return PreconditionFailed("generation_dependencies_not_ready", "参考主体卡的音色样本为外链地址，请先上传入库后再提交生成", nil)
		}
	}
	maxImgs := limits.maxImages
	if !limits.imageCapDeclared {
		maxImgs = 1
	}
	if maxImgs > 0 && (target.Kind != "audio" || (resolved.voiceSampleRID == "" && resolved.voiceKey == "")) {
		if len(resolved.imageCandidates) == 0 && resolved.hasExternalImageURL {
			return PreconditionFailed("generation_dependencies_not_ready", "参考主体卡的参考图为外链地址，请先上传入库后再提交生成", nil)
		}
		checked := 0
		for _, cand := range resolved.imageCandidates {
			if checked >= maxImgs {
				break
			}
			res, resErr := domain.OwnedReadyResource(userID, cand.resourceID)
			if resErr != nil || res == nil || res.UserID != userID || res.Status != model.ResourceStatusReady {
				return PreconditionFailed("generation_dependencies_not_ready", "参考主体卡的参考图尚未就绪或不属于当前工作区", nil)
			}
			checked++
		}
	}
	return nil
}

func appendEntityCardProductionReferenceMedia(
	input map[string]any,
	userID string,
	target GenerationTarget,
	nodeID string,
	node map[string]any,
	entityRoleCounts map[string]int,
	totalCharacterRefs int,
	limits entityMediaRefLimits,
	imageBudget int,
	lookupResource func(resourceID string) (*model.Resource, error),
	lookupAsset func(userID, assetID string) (*model.Asset, error),
	audioBindingLines *[]string,
	videoBindingLines *[]string,
) error {
	meta := dependencyMetadata(node)
	resolved, err := resolveEntityCardReferenceAssets(userID, node, lookupAsset)
	if err != nil {
		return err
	}
	doc := resolved.doc
	entityCategory := resolved.entityCategory
	entityName := resolved.entityName
	imageCandidates := resolved.imageCandidates
	voiceSampleRID := resolved.voiceSampleRID
	voiceKey := resolved.voiceKey
	voiceStyle := resolved.voiceStyle

	entityRoleCounts[entityCategory]++
	roleIndex := entityRoleCounts[entityCategory]

	videoAudioMuted := isEntityVideoAudioMuted(target, limits, input)

	existingAudios, _ := input["referenceAudios"].([]any)
	remainingAudioSlots := limits.maxAudios - len(existingAudios)
	injectedVoiceSlot := 0
	if limits.allowAudioReference && !videoAudioMuted && remainingAudioSlots > 0 && voiceSampleRID != "" && lookupResource != nil {
		res, err := lookupResource(voiceSampleRID)
		if err != nil {
			return err
		}
		if res != nil && res.UserID == userID && res.Status == model.ResourceStatusReady && strings.HasPrefix(strings.ToLower(res.MimeType), "audio/") {
			existingAudios = append(existingAudios, map[string]any{
				"id":         nodeID + ":voice",
				"storageKey": "resource:" + res.ID,
				"mimeType":   res.MimeType,
				"durationMs": res.DurationMs,
			})
			input["referenceAudios"] = existingAudios
			injectedVoiceSlot = len(existingAudios)
		}
	}

	existingImages, _ := input["referenceImages"].([]any)
	remainingImageSlots := limits.maxImages - len(existingImages)
	if !limits.imageCapDeclared {
		// When model capability is undeclared, include at most 1 preferred cover per entity.
		remainingImageSlots = 1
	}
	if imageBudget >= 0 && imageBudget < remainingImageSlots {
		remainingImageSlots = imageBudget
	}

	hasVoiceKey := voiceKey != ""
	includeImages := target.Kind != "audio" || (injectedVoiceSlot == 0 && !hasVoiceKey && len(existingImages) == 0 && len(existingAudios) == 0)
	injectedImageSlots := []injectedEntityImageSlot{}
	if includeImages && remainingImageSlots > 0 && lookupResource != nil {
		added := 0
		for idx, cand := range imageCandidates {
			if added >= remainingImageSlots {
				break
			}
			res, err := lookupResource(cand.resourceID)
			if err != nil {
				return err
			}
			if res == nil || res.UserID != userID || res.Status != model.ResourceStatusReady || !strings.HasPrefix(strings.ToLower(res.MimeType), "image/") {
				continue
			}
			itemID := nodeID
			if idx > 0 {
				itemID = fmt.Sprintf("%s:rep-%d", nodeID, idx+1)
			}
			existingImages = append(existingImages, map[string]any{
				"id":         itemID,
				"storageKey": "resource:" + res.ID,
				"mimeType":   res.MimeType,
				"width":      res.Width,
				"height":     res.Height,
			})
			injectedImageSlots = append(injectedImageSlots, injectedEntityImageSlot{
				slot:       len(existingImages),
				annotation: cand.annotation,
			})
			added++
		}
		if added > 0 {
			input["referenceImages"] = existingImages
		}
	}

	if target.Kind == "audio" {
		// Audio mode MUST NOT inject visual character appearance descriptions into the
		// spoken prompt. Only emit multi-speaker `@角色N -> @音频N` binding notes when
		// multiple characters are synthesized on a multi-audio-ref model; single-speaker
		// or single-ref models (like qwen3-tts-beeftv) receive the audio ref directly
		// so `@角色1` is never spoken aloud.
		if injectedVoiceSlot > 0 {
			if cfg, ok := input["config"].(map[string]any); ok && cfg != nil && limits.supportsAutoVoice {
				cfg["audioVoice"] = "auto"
			}
			if totalCharacterRefs > 1 && limits.maxAudios > 1 && audioBindingLines != nil {
				label := entityName
				if label == "" {
					label = fmt.Sprintf("角色%d", roleIndex)
				}
				*audioBindingLines = append(*audioBindingLines, fmt.Sprintf("@角色%d（「%s」）音色参考 @音频%d。", roleIndex, label, injectedVoiceSlot))
			}
		} else if totalCharacterRefs == 1 {
			if cfg, ok := input["config"].(map[string]any); ok && cfg != nil {
				if voiceKey != "" && limits.supportsVoice {
					if canonical, matched := matchEnumCaseInsensitive(voiceKey, limits.allowedVoices); matched {
						cfg["audioVoice"] = canonical
					} else if len(limits.allowedVoices) == 0 || !isKnownCrossFamilyPresetVoice(voiceKey, limits.allowedVoices) {
						cfg["audioVoice"] = voiceKey
					} else if cur, _ := cfg["audioVoice"].(string); strings.TrimSpace(cur) == "" && limits.voiceRequired && limits.defaultVoice != "" {
						cfg["audioVoice"] = limits.defaultVoice
					}
				} else if limits.voiceRequired && limits.defaultVoice != "" {
					if cur, _ := cfg["audioVoice"].(string); strings.TrimSpace(cur) == "" {
						cfg["audioVoice"] = limits.defaultVoice
					}
				}
			}
		}
		if totalCharacterRefs == 1 && voiceStyle != "" && limits.supportsInstructions {
			if cfg, ok := input["config"].(map[string]any); ok && cfg != nil {
				if prev, _ := cfg["audioInstructions"].(string); strings.TrimSpace(prev) != "" {
					if !strings.Contains(prev, voiceStyle) {
						cfg["audioInstructions"] = voiceStyle + "；" + strings.TrimSpace(prev)
					}
				} else {
					cfg["audioInstructions"] = voiceStyle
				}
			}
		}
		return nil
	}

	emitEntityBinding := (target.Kind == "video" && limits.isOmniReferenceVideo) || (target.Kind == "image" && len(injectedImageSlots) > 0)
	if emitEntityBinding && videoBindingLines != nil && (len(injectedImageSlots) > 0 || injectedVoiceSlot > 0) {
		kindWord := entityRoleLabelForCategory(entityCategory)
		label := entityName
		if label == "" {
			label = fmt.Sprintf("%s%d", kindWord, roleIndex)
		}
		segments := []string{fmt.Sprintf("@%s%d 与「%s」指同一%s。", kindWord, roleIndex, label, kindWord)}
		if len(injectedImageSlots) > 0 {
			imgRefs := make([]string, 0, len(injectedImageSlots))
			annParts := make([]string, 0, len(injectedImageSlots))
			for _, item := range injectedImageSlots {
				ref := fmt.Sprintf("@图片%d", item.slot)
				imgRefs = append(imgRefs, ref)
				if item.annotation != "" {
					annParts = append(annParts, fmt.Sprintf("%s 为%s", ref, item.annotation))
				}
			}
			imgDetail := ""
			if len(injectedImageSlots) == 1 && injectedImageSlots[0].annotation != "" {
				imgDetail = "（" + injectedImageSlots[0].annotation + "）"
			} else if len(annParts) > 0 {
				imgDetail = "（其中 " + strings.Join(annParts, "、") + "）"
			}
			segments = append(segments, fmt.Sprintf("该%s外观参考 %s%s，这些图片均属于同一%s。", kindWord, strings.Join(imgRefs, "、"), imgDetail, kindWord))
		}
		if injectedVoiceSlot > 0 {
			segments = append(segments, fmt.Sprintf("该%s音色参考 @音频%d。", kindWord, injectedVoiceSlot))
		}
		*videoBindingLines = append(*videoBindingLines, strings.Join(segments, ""))
	}

	// For image (and video when not already present), append compiled visual/style anchor.
	refPrompt := ""
	if doc != nil {
		refPrompt = strings.TrimSpace(compileEntityReferencePrompt(*doc))
	} else {
		refPrompt = strings.TrimSpace(dependencyString(meta, "characterPrompt"))
	}
	if refPrompt != "" && (target.Kind == "image" || target.Kind == "video") {
		existingPrompt, _ := input["prompt"].(string)
		if !strings.Contains(existingPrompt, refPrompt) {
			if strings.TrimSpace(existingPrompt) != "" {
				input["prompt"] = strings.TrimSpace(existingPrompt) + "\n\n" + refPrompt
			} else {
				input["prompt"] = refPrompt
			}
		}
	}

	// For video with audio enabled, append the character's speaking style so video acting
	// cadence and dialogue delivery match the card even without a separate voice sample.
	if target.Kind == "video" && voiceStyle != "" && !videoAudioMuted {
		voiceLabel := entityName
		if voiceLabel == "" {
			voiceLabel = fmt.Sprintf("角色%d", roleIndex)
		}
		voiceBlock := fmt.Sprintf("【角色声音：%s】\n说话风格：%s", voiceLabel, voiceStyle)
		existingPrompt, _ := input["prompt"].(string)
		if !strings.Contains(existingPrompt, voiceBlock) {
			if strings.TrimSpace(existingPrompt) != "" {
				input["prompt"] = strings.TrimSpace(existingPrompt) + "\n\n" + voiceBlock
			} else {
				input["prompt"] = voiceBlock
			}
		}
	}
	return nil
}
