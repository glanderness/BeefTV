package operations

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/providerpreset"
)

func resolveVideoMiddleFrameSupport(videoProfile *modelcatalog.VideoCapabilityConfig, declared bool) string {
	if videoProfile != nil && videoProfile.MiddleFrame != nil {
		if *videoProfile.MiddleFrame {
			return "supported"
		}
		return "unsupported"
	}
	if videoProfile != nil && declared {
		return "unsupported"
	}
	return "opaque"
}

func resolveVideoReferenceOrderSupport(videoProfile *modelcatalog.VideoCapabilityConfig, declared bool) string {
	if videoProfile != nil && videoProfile.ReferenceOrder != nil {
		if *videoProfile.ReferenceOrder {
			return "supported"
		}
		return "unsupported"
	}
	if videoProfile != nil && declared {
		return "unsupported"
	}
	return "opaque"
}

func resolveVideoControlsSupport(videoProfile *modelcatalog.VideoCapabilityConfig, declared bool) string {
	if videoProfile != nil && videoProfile.Controls != nil {
		if videoProfile.Controls.HasAny() {
			return "supported"
		}
		return "unsupported"
	}
	if videoProfile != nil && declared {
		return "unsupported"
	}
	return "opaque"
}

func resolvedProposalVideoScenePreset(domain Domain, modelKey, raw string) string {
	preset := strings.ToLower(strings.TrimSpace(raw))
	if preset == "" || preset == "none" {
		return ""
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil || strings.TrimSpace(modelKey) == "" {
		return preset
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return preset
	}
	_, foundModel, found := findEstimateModel(catalog, modelKey)
	if !found {
		return preset
	}
	capCfg := estimateCapability(foundModel.CapabilityConfig)
	if capCfg == nil || capCfg.Video == nil {
		return preset
	}
	if !capCfg.Video.SupportsScenePreset(preset) {
		return ""
	}
	return preset
}

func resolvedProposalVideoDynamicRange(domain Domain, modelKey, resolution, raw string) string {
	dr := strings.ToLower(strings.TrimSpace(raw))
	if dr != "hdr" {
		return ""
	}
	videoCap := modelVideoCapability(domain, modelKey)
	if videoCap == nil || !videoCap.SupportsDynamicRangeHDR(resolution) {
		return ""
	}
	return dr
}

func effectiveVideoRatioOperation(profile *modelcatalog.VideoCapabilityConfig, op string, hasMediaRefs bool) string {
	if trimmed := strings.TrimSpace(op); trimmed != "" {
		return trimmed
	}
	if hasMediaRefs {
		return ""
	}
	if profile != nil && strings.TrimSpace(profile.DefaultOperation) != "" {
		return strings.TrimSpace(profile.DefaultOperation)
	}
	return "text_to_video"
}

func videoRefsContainMedia(graph generationDependencyGraph, refs []string, externalAssets []ExternalAssetTargetRef) bool {
	if len(externalAssets) > 0 {
		return true
	}
	for _, refID := range refs {
		refMeta := dependencyMetadata(graph.nodes[refID])
		if dependencyString(refMeta, "workflowKind") == "character" {
			return true
		}
		switch graph.label(refID) {
		case "角色", "场景", "道具", "图片", "绘图", "视频", "音频":
			return true
		}
	}
	return false
}

func resolvedProposalVideoRatio(domain Domain, modelKey, resolution, operation, raw string, hasMediaRefs bool) string {
	videoCap := modelVideoCapability(domain, modelKey)
	return videoCap.SanitizeVideoRatio(raw, resolution, effectiveVideoRatioOperation(videoCap, operation, hasMediaRefs))
}

func normalizeVideoGenerationControls(controls *modelcatalog.VideoGenerationControlsCapability, raw any) (map[string]any, bool) {
	return controls.ProjectControls(raw, true)
}

func reconcileCanvasVideoTarget(domain Domain, modelKey string, refs []string, externalAssets []ExternalAssetTargetRef, graph generationDependencyGraph, nodeMeta map[string]any, parameters map[string]string, metadata map[string]any) (map[string]any, error) {
	if strings.TrimSpace(dependencyString(nodeMeta, "videoDraftTaskId")) != "" {
		return metadata, nil
	}
	var rawVideoProfile, videoProfile *modelcatalog.VideoCapabilityConfig
	declared := false
	chID, modelID := modelcatalog.SplitModelKey(modelKey)
	managedBeefTV := strings.EqualFold(strings.TrimSpace(chID), "beeftv")
	if reader, ok := domain.(ModelCatalogReader); ok && reader != nil {
		if catalog, err := reader.AgentModelCatalog(); err == nil && catalog != nil {
			if foundChID, foundModel, found := findEstimateModel(catalog, modelKey); found {
				if foundModel.ManagedBeefTV != nil {
					managedBeefTV = *foundModel.ManagedBeefTV
				} else {
					managedBeefTV = strings.EqualFold(strings.TrimSpace(foundChID), "beeftv")
				}
				if capCfg := estimateCapability(foundModel.CapabilityConfig); capCfg != nil && capCfg.Video != nil {
					rawVideoProfile = capCfg.Video
					declared = foundModel.CapabilityDeclared == nil || *foundModel.CapabilityDeclared
					if declared || slices.Contains(capCfg.Video.Operations, "reference_to_video") {
						videoProfile = capCfg.Video
					}
				}
			} else if len(catalog.Channels) > 0 {
				managedBeefTV = false
			}
		}
	}
	var contract providerpreset.VideoContract
	hasContract := false
	if managedBeefTV {
		if routeContract, ok := providerpreset.BeefTVVideoContract(modelID); ok {
			contract, hasContract = routeContract, true
		}
	}
	middleFrameSupport := resolveVideoMiddleFrameSupport(rawVideoProfile, declared)
	droppedMiddleFrameID := ""
	if middleFrameSupport == "unsupported" {
		droppedMiddleFrameID = parameters["videoMiddleFrameNodeId"]
		delete(parameters, "videoMiddleFrameNodeId")
		delete(metadata, "videoMiddleFrameTime")
	}
	if resolveVideoReferenceOrderSupport(rawVideoProfile, declared) == "unsupported" {
		delete(metadata, "videoReferenceOrder")
	}
	switch resolveVideoControlsSupport(rawVideoProfile, declared) {
	case "unsupported":
		delete(metadata, "videoH3Options")
	case "supported":
		if metadata != nil {
			if rawControls, present := metadata["videoH3Options"]; present {
				if normalized, ok := normalizeVideoGenerationControls(rawVideoProfile.Controls, rawControls); ok {
					metadata["videoH3Options"] = normalized
				} else {
					delete(metadata, "videoH3Options")
				}
			}
		}
	}
	scenePreset := strings.ToLower(strings.TrimSpace(parameters["videoScenePreset"]))
	if scenePreset == "" && metadata != nil {
		if rawPreset, ok := metadata["videoScenePreset"].(string); ok {
			scenePreset = strings.ToLower(strings.TrimSpace(rawPreset))
		}
	}
	if scenePreset == "" || scenePreset == "none" || (rawVideoProfile != nil && !rawVideoProfile.SupportsScenePreset(scenePreset)) {
		delete(parameters, "videoScenePreset")
		delete(metadata, "videoScenePreset")
	} else {
		parameters["videoScenePreset"] = scenePreset
		if metadata != nil {
			metadata["videoScenePreset"] = scenePreset
		}
	}
	dynamicRange := strings.ToLower(strings.TrimSpace(parameters["videoDynamicRange"]))
	if dynamicRange == "" && metadata != nil {
		if rawDR, ok := metadata["videoDynamicRange"].(string); ok {
			dynamicRange = strings.ToLower(strings.TrimSpace(rawDR))
		}
	}
	effectiveRes := strings.TrimSpace(parameters["vquality"])
	if dynamicRange != "hdr" || rawVideoProfile == nil || !rawVideoProfile.SupportsDynamicRangeHDR(effectiveRes) {
		delete(parameters, "videoDynamicRange")
		delete(metadata, "videoDynamicRange")
	} else {
		parameters["videoDynamicRange"] = "hdr"
		if metadata != nil {
			metadata["videoDynamicRange"] = "hdr"
		}
	}
	sanitizeVideoRatio := func(op string) {
		rawSize := strings.TrimSpace(parameters["size"])
		if rawSize == "" {
			return
		}
		sanitized := rawVideoProfile.SanitizeVideoRatio(rawSize, effectiveRes, op)
		if sanitized != rawSize {
			parameters["size"] = sanitized
			if metadata != nil {
				metadata["size"] = sanitized
			}
		}
	}
	storedOp := strings.TrimSpace(dependencyString(nodeMeta, "videoEditOperation"))
	if storedOp != "" && !slices.Contains([]string{"text_to_video", "image_to_video", "audio_to_video", "reference_to_video"}, storedOp) {
		sanitizeVideoRatio(storedOp)
		return metadata, nil
	}
	var imageCount, characterCount, videoCount, audioCount int
	directImageRefIDs := make([]string, 0, len(refs))
	for _, refID := range refs {
		refMeta := dependencyMetadata(graph.nodes[refID])
		if dependencyString(refMeta, "workflowKind") == "character" {
			characterCount++
			continue
		}
		switch graph.label(refID) {
		case "角色", "场景", "道具":
			characterCount++
		case "图片", "绘图":
			imageCount++
			directImageRefIDs = append(directImageRefIDs, refID)
		case "视频":
			videoCount++
		case "音频":
			audioCount++
		}
	}
	for _, ext := range externalAssets {
		switch ext.Kind {
		case "image":
			imageCount++
		case "video":
			videoCount++
		case "audio":
			audioCount++
		}
	}
	visualCount := imageCount + characterCount
	supportsRefVideo := videoProfile != nil && slices.Contains(videoProfile.Operations, "reference_to_video")
	supportsImageVideo := videoProfile == nil || slices.Contains(videoProfile.Operations, "image_to_video")
	supportsAudioVideo := videoProfile != nil && slices.Contains(videoProfile.Operations, "audio_to_video")
	contractFrameMaxImages := 0
	if videoProfile == nil && hasContract && !declared {
		if maxImg, ok := contract.MaxReferences["image"]; ok {
			contractFrameMaxImages = min(2, maxImg)
		}
	}
	frameMaxImages, frameMaxAudios := modelcatalog.VideoFrameLimits(videoProfile, declared)
	if videoProfile == nil && contractFrameMaxImages > 0 {
		frameMaxImages = contractFrameMaxImages
	}
	audioMaxAudios := modelcatalog.VideoAudioMaxAudios(videoProfile)
	if declared && !supportsRefVideo {
		if err := validateDeclaredFrameOnlyReferences(visualCount, videoCount, audioCount, supportsImageVideo, supportsAudioVideo, frameMaxImages, frameMaxAudios, audioMaxAudios); err != nil {
			return nil, err
		}
	}
	if frameMaxImages < 2 && (declared || hasContract) {
		delete(parameters, "videoEndFrameNodeId")
	}
	hasMiddleFrame := middleFrameSupport == "supported" && parameters["videoMiddleFrameNodeId"] != ""
	hasExplicitFrame := parameters["videoStartFrameNodeId"] != "" || parameters["videoEndFrameNodeId"] != "" || parameters["videoMiddleFrameNodeId"] != ""
	nextOp := modelcatalog.ResolveVideoOperation(videoProfile, modelcatalog.VideoOperationInput{
		StoredOperation:  storedOp,
		ImageCount:       imageCount,
		CharacterCount:   characterCount,
		VideoCount:       videoCount,
		AudioCount:       audioCount,
		HasExplicitFrame: hasExplicitFrame,
		HasMiddleFrame:   hasMiddleFrame,
		Declared:         declared,
		ReconcileStored:  true,
		FrameMaxImages:   contractFrameMaxImages,
	})
	if nextOp != "" && nextOp != storedOp {
		if metadata == nil {
			metadata = map[string]any{}
		}
		metadata["videoEditOperation"] = nextOp
	}
	effectiveOp := effectiveVideoRatioOperation(rawVideoProfile, func() string {
		if nextOp != "" {
			return nextOp
		}
		return storedOp
	}(), visualCount+videoCount+audioCount > 0)
	sanitizeVideoRatio(effectiveOp)
	if (nextOp == "image_to_video" || (nextOp == "" && supportsImageVideo)) && hasExplicitFrame && (declared || hasContract) {
		boundFrames := map[string]bool{}
		for _, key := range []string{"videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId"} {
			if id := strings.TrimSpace(parameters[key]); id != "" {
				boundFrames[id] = true
			}
		}
		extraVisual := 0
		for _, id := range directImageRefIDs {
			if !boundFrames[id] && (droppedMiddleFrameID == "" || id != droppedMiddleFrameID) {
				extraVisual++
			}
		}
		for _, ext := range externalAssets {
			if ext.Kind == "image" {
				extraVisual++
			}
		}
		if characterCount > 0 || extraVisual > 0 {
			if supportsRefVideo {
				return nil, InvalidArg("video_frame_reference_conflict", "当前视频节点为首尾帧模式（image_to_video）且已显式指定首/尾帧，但还连接了未绑定为首/尾帧的多余参考图；请断开多余参考连线、将其设为 videoEndFrameNodeId，或改用 videoEditOperation=reference_to_video")
			}
			return nil, InvalidArg("video_frame_reference_conflict", "当前视频节点为首尾帧模式（image_to_video）且已显式指定首/尾帧，但还连接了未绑定为首/尾帧的多余参考图；请断开多余参考连线或将其绑定为首/尾帧")
		}
	}
	if nextOp == "image_to_video" && !hasExplicitFrame && videoCount == 0 && characterCount == 0 && len(directImageRefIDs) > 0 && len(directImageRefIDs) == imageCount && len(directImageRefIDs) <= frameMaxImages && audioCount <= frameMaxAudios {
		parameters["videoStartFrameNodeId"] = directImageRefIDs[0]
		if frameMaxImages >= 2 && len(directImageRefIDs) == 2 {
			parameters["videoEndFrameNodeId"] = directImageRefIDs[1]
		}
	}
	if nextOp == "reference_to_video" && (middleFrameSupport == "unsupported" || nextOp != storedOp) && middleFrameSupport != "supported" {
		delete(parameters, "videoStartFrameNodeId")
		delete(parameters, "videoEndFrameNodeId")
		delete(parameters, "videoMiddleFrameNodeId")
		delete(metadata, "videoMiddleFrameTime")
	}
	return metadata, nil
}

func validateDeclaredFrameOnlyReferences(visualCount, videoCount, audioCount int, supportsImageVideo, supportsAudioVideo bool, frameMaxImages, frameMaxAudios, audioMaxAudios int) error {
	if videoCount > 0 {
		return InvalidArg("video_reference_video_unsupported", "当前视频模型不支持参考视频")
	}
	if visualCount > 0 {
		if !supportsImageVideo {
			return InvalidArg("video_reference_image_limit", "当前视频模型不支持参考图")
		}
		if visualCount > frameMaxImages {
			return InvalidArg("video_reference_image_limit", fmt.Sprintf("当前视频模型最多支持 %d 张首尾帧参考图", frameMaxImages))
		}
		if audioCount > frameMaxAudios {
			if frameMaxAudios == 0 {
				return InvalidArg("video_reference_audio_limit", "当前视频模型图生视频不支持参考音频")
			}
			return InvalidArg("video_reference_audio_limit", fmt.Sprintf("当前视频模型最多支持 %d 段参考音频", frameMaxAudios))
		}
		return nil
	}
	if audioCount > 0 {
		if !supportsAudioVideo || audioMaxAudios == 0 {
			return InvalidArg("video_reference_audio_limit", "当前视频模型不支持仅用音频生成视频")
		}
		if audioCount > audioMaxAudios {
			return InvalidArg("video_reference_audio_limit", fmt.Sprintf("当前视频模型最多支持 %d 段参考音频", audioMaxAudios))
		}
	}
	return nil
}

func buildProposalTargetParams(domain Domain, modelKey string, meta map[string]any, hasMediaRefs bool) map[string]string {
	paramsMap := map[string]string{}
	for _, key := range []string{"size", "quality", "outputFormat", "count", "transparentBackground", "seedreamMode", "seedreamOptimize", "seedreamOutputFormat", "seedreamWatermark", "mjRaw", "mjQuality", "mjStylize", "mjChaos", "mjNo", "mjStyleCode", "seconds", "vquality", "generateAudio", "draft", "videoDraftTaskId", "watermark", "returnLastFrame", "videoWebSearch", "videoScenePreset", "videoDynamicRange", "videoEditOperation", "videoTranslationTargetLanguage", "videoTranslationDialogueEnhancement", "audioVoice", "audioEmotion", "audioFormat", "audioSampleRate", "audioOperation", "audioMusicMode", "audioLyrics", "audioLyricsNodeId", "audioIsInstrumental", "audioLyricsOptimizer", "audioGender", "audioDuration", "audioStyles", "audioStart", "audioEnd", "audioSpeed", "audioPitch", "audioVolume", "audioInstructions", "audioRefText", "audioLanguage", "videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId"} {
		if v, ok := meta[key]; ok && v != nil && fmt.Sprint(v) != "" {
			text := fmt.Sprint(v)
			if key == "videoScenePreset" {
				text = resolvedProposalVideoScenePreset(domain, modelKey, text)
				if text == "" {
					continue
				}
			}
			if key == "videoDynamicRange" {
				text = resolvedProposalVideoDynamicRange(domain, modelKey, dependencyString(meta, "vquality"), text)
				if text == "" {
					continue
				}
			}
			if key == "size" {
				text = resolvedProposalVideoRatio(domain, modelKey, dependencyString(meta, "vquality"), dependencyString(meta, "videoEditOperation"), text, hasMediaRefs)
				if text == "" {
					continue
				}
			}
			if key == "outputFormat" {
				text = strings.ToLower(strings.TrimSpace(text))
			}
			paramsMap[key] = text
		}
	}
	if fixed := modelFixedImageOutputs(domain, modelKey); fixed > 1 && strings.TrimSpace(paramsMap["count"]) == "" {
		paramsMap["count"] = strconv.Itoa(fixed)
	}
	sanitizeAudioParametersForModel(domain, modelKey, paramsMap)
	if h3, ok := meta["videoH3Options"].(map[string]any); ok {
		if mode := dependencyString(h3, "prompt_expansion_mode"); mode != "" {
			paramsMap["promptExpansionMode"] = mode
		}
		if level := dependencyString(h3, "damage_level"); level != "" {
			paramsMap["damageLevel"] = level
		}
		if seed, ok := digestInt64(h3, "seed"); ok {
			paramsMap["seed"] = strconv.FormatInt(seed, 10)
		}
	}
	if midTime, ok := digestFloat64(meta, "videoMiddleFrameTime"); ok {
		paramsMap["videoMiddleFrameTime"] = strconv.FormatFloat(midTime, 'f', -1, 64)
	}
	if maskReg, ok := meta["maskRegion"].(map[string]any); ok {
		if rx, okX := digestFloat64(maskReg, "x"); okX {
			if ry, okY := digestFloat64(maskReg, "y"); okY {
				if rw, okW := digestFloat64(maskReg, "width"); okW {
					if rh, okH := digestFloat64(maskReg, "height"); okH {
						paramsMap["maskRegion"] = fmt.Sprintf("X %d%%-%d%%, Y %d%%-%d%%",
							int(rx*100+0.5), int((rx+rw)*100+0.5),
							int(ry*100+0.5), int((ry+rh)*100+0.5))
					}
				}
			}
		}
	}
	return paramsMap
}
