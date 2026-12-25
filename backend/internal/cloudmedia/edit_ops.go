package cloudmedia

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"path"
	"strings"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
)

func (s *Service) runEditAndWait(
	ctx context.Context,
	cred beeftv.Credential,
	req EditRequest,
	existingJobID string,
	onJobAccepted func(string) error,
	onProgress func(string, int) error,
) (*JobResponse, error) {
	jobID := strings.TrimSpace(existingJobID)
	if jobID == "" {
		job, err := s.client.SubmitEdit(ctx, cred, req)
		if err != nil {
			return nil, err
		}
		jobID = strings.TrimSpace(job.JobID)
		if onJobAccepted != nil {
			if accErr := onJobAccepted(jobID); accErr != nil {
				return nil, accErr
			}
		}
	}
	return s.client.WaitForJob(ctx, cred, jobID, func(_ string, p int64) error {
		if onProgress == nil {
			return nil
		}
		pct := 20 + int(p)*65/100
		return onProgress("云端媒体处理中…", min(85, max(20, pct)))
	})
}

func pickSeparateOutputs(outputs []OutputBlob) (audioBlob, videoBlob *OutputBlob) {
	for i := range outputs {
		item := &outputs[i]
		mime := strings.ToLower(strings.TrimSpace(item.MimeType))
		key := strings.ToLower(strings.TrimSpace(item.ObjectKey))
		switch {
		case strings.HasPrefix(mime, "audio/") || strings.HasSuffix(key, ".mp3") || strings.HasSuffix(key, ".aac") || strings.HasSuffix(key, ".m4a") || strings.HasSuffix(key, ".wav"):
			if audioBlob == nil {
				audioBlob = item
			}
		case strings.HasPrefix(mime, "video/") || strings.HasSuffix(key, ".mp4") || strings.HasSuffix(key, ".mov"):
			if videoBlob == nil {
				videoBlob = item
			}
		}
	}
	return audioBlob, videoBlob
}

func (s *Service) ExtractVideoAudioOnly(
	ctx context.Context,
	userID, resourceID, requestID, existingJobID, artifactIdentity string,
	onJobAccepted func(jobID string) error,
	onProgress func(stage string, percent int) error,
) (*model.Resource, error) {
	src, err := s.requireReadyCloudVideo(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	if cleanID := strings.TrimSpace(artifactIdentity); cleanID != "" {
		if uk := localasset.NormalizedUploadKey([]string{cleanID}); uk != nil {
			if existing, err := s.space.LookupReadyByUploadKey(ctx, userID, *uk); err == nil && existing != nil {
				return existing, nil
			}
		}
	}
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	finished, err := s.runEditAndWait(ctx, cred, EditRequest{
		RequestID:       boundedRequestID("cmaud-", requestID),
		TeamID:          cred.ActiveTeamID,
		Operation:       OpSeparateAudio,
		OutputName:      "separated",
		Container:       "mp4",
		SHA256:          strings.ToLower(strings.TrimSpace(src.ETag)),
		DurationSeconds: durationPtrSeconds(src.DurationMs),
	}, existingJobID, onJobAccepted, onProgress)
	if err != nil {
		return nil, err
	}
	audioBlob, _ := pickSeparateOutputs(finished.Outputs)
	if audioBlob == nil || (strings.TrimSpace(audioBlob.ObjectKey) == "" && strings.TrimSpace(audioBlob.DownloadURL) == "") {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端音画分离未返回音频文件")
	}
	durMs := src.DurationMs
	if durMs <= 0 && finished.ActualMinutes > 0 {
		durMs = int64(finished.ActualMinutes * 60000)
	}
	adoptCtx, cancelAdopt := detachedAdoptContext(ctx, cred)
	defer cancelAdopt()
	return s.space.AdoptMPSOutputArtifact(adoptCtx, userID, "audio", finished.JobID, audioBlob.ObjectKey, audioBlob.DownloadURL, "extracted-audio.mp3", artifactIdentity, s.artifactLimit(), 0, 0, durMs)
}

func (s *Service) SeparateVideoAudio(ctx context.Context, userID, resourceID string, idempotencyKey string) (*localasset.SeparateVideoAudioResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	src, err := s.requireReadyCloudVideo(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	baseKey := scopedCloudKey(userID, "separate-audio", "full", idempotencyKey, src.ID, src.ETag)
	var audioIDKey, mutedIDKey string
	if baseKey != "" {
		audioIDKey = baseKey + ":audio"
		mutedIDKey = baseKey + ":muted-video"
		var aRes, vRes *model.Resource
		if uk := localasset.NormalizedUploadKey([]string{audioIDKey}); uk != nil {
			aRes, _ = s.space.LookupReadyByUploadKey(ctx, userID, *uk)
		}
		if uk := localasset.NormalizedUploadKey([]string{mutedIDKey}); uk != nil {
			vRes, _ = s.space.LookupReadyByUploadKey(ctx, userID, *uk)
		}
		if aRes != nil && vRes != nil {
			return &localasset.SeparateVideoAudioResult{Audio: *aRes, MutedVideo: *vRes, DurationMs: src.DurationMs}, nil
		}
	}
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	reqID := ""
	if baseKey != "" {
		reqID = boundedRequestID("sep-", baseKey)
	}
	finished, err := s.runEditAndWait(ctx, cred, EditRequest{
		RequestID:       reqID,
		TeamID:          cred.ActiveTeamID,
		Operation:       OpSeparateAudio,
		OutputName:      "separated",
		Container:       "mp4",
		SHA256:          strings.ToLower(strings.TrimSpace(src.ETag)),
		DurationSeconds: durationPtrSeconds(src.DurationMs),
	}, "", nil, nil)
	if err != nil {
		return nil, err
	}
	audioBlob, videoBlob := pickSeparateOutputs(finished.Outputs)
	if audioBlob == nil || videoBlob == nil {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端音画分离输出不完整")
	}
	durMs := src.DurationMs
	if durMs <= 0 && finished.ActualMinutes > 0 {
		durMs = int64(finished.ActualMinutes * 60000)
	}
	adoptCtx, cancelAdopt := detachedAdoptContext(ctx, cred)
	defer cancelAdopt()
	audioRes, err := s.space.AdoptMPSOutputArtifact(adoptCtx, userID, "audio", finished.JobID, audioBlob.ObjectKey, audioBlob.DownloadURL, "separated-audio.mp3", audioIDKey, s.artifactLimit(), 0, 0, durMs)
	if err != nil {
		return nil, err
	}
	videoRes, err := s.space.AdoptMPSOutputArtifact(adoptCtx, userID, "video", finished.JobID, videoBlob.ObjectKey, videoBlob.DownloadURL, "separated-muted.mp4", mutedIDKey, s.artifactLimit(), src.Width, src.Height, durMs)
	if err != nil {
		return nil, err
	}
	return &localasset.SeparateVideoAudioResult{
		Audio:      *audioRes,
		MutedVideo: *videoRes,
		DurationMs: durMs,
	}, nil
}

func (s *Service) AddVideoLabel(ctx context.Context, userID, resourceID string, opts mediatools.VideoLabelOptions, idempotencyKey string) (*localasset.DerivedVideoResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if p := strings.ToLower(strings.TrimSpace(opts.Position)); p != "" && p != mediatools.DefaultVideoLabelPosition {
		return nil, kernel.BadAuthRequest("网页版云端合规标识当前仅支持默认角标位置与样式（请省略自定义 position/style/opacity/scale，或在桌面端使用）")
	}
	if st := strings.ToLower(strings.TrimSpace(opts.Style)); st != "" && st != mediatools.DefaultVideoLabelStyle {
		return nil, kernel.BadAuthRequest("网页版云端合规标识当前仅支持默认角标位置与样式（请省略自定义 position/style/opacity/scale，或在桌面端使用）")
	}
	if opts.Opacity > 0 && math.Abs(opts.Opacity-mediatools.DefaultVideoLabelOpacity) > 1e-6 {
		return nil, kernel.BadAuthRequest("网页版云端合规标识当前仅支持默认角标位置与样式（请省略自定义 position/style/opacity/scale，或在桌面端使用）")
	}
	if sc := strings.ToLower(strings.TrimSpace(opts.Scale)); sc != "" && sc != mediatools.DefaultVideoLabelScale {
		return nil, kernel.BadAuthRequest("网页版云端合规标识当前仅支持默认角标位置与样式（请省略自定义 position/style/opacity/scale，或在桌面端使用）")
	}
	normalized, err := mediatools.NormalizeVideoLabelOptions(opts)
	if err != nil {
		return nil, kernel.BadAuthRequest(err.Error())
	}
	src, err := s.requireReadyCloudVideo(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	// Hash only fields actually honored by PR-W2 MPS label compose.
	fp := normalized.Text
	baseKey := scopedCloudKey(userID, "add-label", fp, idempotencyKey, src.ID, src.ETag)
	var itemIDKey string
	if baseKey != "" {
		itemIDKey = baseKey + ":video"
		if uk := localasset.NormalizedUploadKey([]string{itemIDKey}); uk != nil {
			if existing, err := s.space.LookupReadyByUploadKey(ctx, userID, *uk); err == nil && existing != nil {
				return &localasset.DerivedVideoResult{Video: *existing, DurationMs: existing.DurationMs}, nil
			}
		}
	}
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	reqID := ""
	if baseKey != "" {
		reqID = boundedRequestID("lbl-", baseKey)
	}
	finished, err := s.runEditAndWait(ctx, cred, EditRequest{
		RequestID:       reqID,
		TeamID:          cred.ActiveTeamID,
		Operation:       OpLabel,
		OutputName:      "labeled",
		Container:       "mp4",
		SHA256:          strings.ToLower(strings.TrimSpace(src.ETag)),
		DurationSeconds: durationPtrSeconds(src.DurationMs),
		Width:           src.Width,
		Height:          src.Height,
		LabelText:       normalized.Text,
	}, "", nil, nil)
	if err != nil {
		return nil, err
	}
	if len(finished.Outputs) == 0 || (strings.TrimSpace(finished.Outputs[0].ObjectKey) == "" && strings.TrimSpace(finished.Outputs[0].DownloadURL) == "") {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端视频标识任务未返回输出文件")
	}
	adoptCtx, cancelAdopt := detachedAdoptContext(ctx, cred)
	defer cancelAdopt()
	res, err := s.space.AdoptMPSOutputArtifact(adoptCtx, userID, "video", finished.JobID, finished.Outputs[0].ObjectKey, finished.Outputs[0].DownloadURL, "video-labeled.mp4", itemIDKey, s.artifactLimit(), src.Width, src.Height, src.DurationMs)
	if err != nil {
		return nil, err
	}
	return &localasset.DerivedVideoResult{Video: *res, DurationMs: res.DurationMs}, nil
}

func (s *Service) TrimVideo(ctx context.Context, userID, resourceID string, req localasset.TrimVideoRequest, idempotencyKey string) (*localasset.TrimVideoResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(req.Ranges) == 0 {
		return nil, kernel.BadAuthRequest("请至少指定一个视频片段")
	}
	if len(req.Ranges) > mediatools.MaxTrimSegments {
		return nil, kernel.BadAuthRequest(fmt.Sprintf("单次最多切分 %d 个视频片段", mediatools.MaxTrimSegments))
	}
	parts := make([]string, len(req.Ranges))
	segs := make([]TrimSegment, len(req.Ranges))
	for i, r := range req.Ranges {
		if r.StartMs < 0 || r.EndMs <= r.StartMs {
			return nil, kernel.BadAuthRequest("片段结束时间必须晚于开始时间")
		}
		parts[i] = fmt.Sprintf("%d-%d", r.StartMs, r.EndMs)
		segs[i] = TrimSegment{
			StartTime:  roundMPSFloat(float64(r.StartMs) / 1000.0),
			EndTime:    roundMPSFloat(float64(r.EndMs) / 1000.0),
			OutputName: fmt.Sprintf("seg_%02d", i+1),
		}
	}
	src, err := s.requireReadyCloudVideo(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	baseKey := scopedCloudKey(userID, "trim", "ranges:"+strings.Join(parts, ","), idempotencyKey, src.ID, src.ETag)
	if baseKey != "" {
		cached := make([]model.Resource, 0, len(req.Ranges))
		allCached := true
		for i := range req.Ranges {
			if uk := localasset.NormalizedUploadKey([]string{fmt.Sprintf("%s:segment:%d", baseKey, i)}); uk != nil {
				if existing, err := s.space.LookupReadyByUploadKey(ctx, userID, *uk); err == nil && existing != nil {
					cached = append(cached, *existing)
					continue
				}
			}
			allCached = false
			break
		}
		if allCached && len(cached) == len(req.Ranges) {
			return &localasset.TrimVideoResult{Videos: cached, DurationMs: src.DurationMs}, nil
		}
	}

	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	reqID := ""
	if baseKey != "" {
		reqID = boundedRequestID("trim-", baseKey)
	}
	finished, err := s.runEditAndWait(ctx, cred, EditRequest{
		RequestID:  reqID,
		TeamID:     cred.ActiveTeamID,
		Operation:  OpTrimBatch,
		OutputName: "trim",
		Container:  "mp4",
		SHA256:     strings.ToLower(strings.TrimSpace(src.ETag)),
		Segments:   segs,
	}, "", nil, nil)
	if err != nil {
		return nil, err
	}
	if len(finished.Outputs) != len(segs) {
		return nil, kernel.NewAppError(http.StatusBadGateway, fmt.Sprintf("云端剪辑返回片段数（%d）与请求数（%d）不一致", len(finished.Outputs), len(segs)))
	}
	byName := make(map[string]OutputBlob, len(finished.Outputs))
	for _, out := range finished.Outputs {
		base := strings.TrimSuffix(path.Base(out.ObjectKey), path.Ext(out.ObjectKey))
		byName[base] = out
	}

	adoptCtx, cancelAdopt := detachedAdoptContext(ctx, cred)
	defer cancelAdopt()
	videos := make([]model.Resource, 0, len(segs))
	for i, seg := range segs {
		blob, found := byName[seg.OutputName]
		if !found {
			blob = finished.Outputs[i]
		}
		var identity string
		if baseKey != "" {
			identity = fmt.Sprintf("%s:segment:%d", baseKey, i)
		}
		segDurMs := req.Ranges[i].EndMs - req.Ranges[i].StartMs
		res, err := s.space.AdoptMPSOutputArtifact(adoptCtx, userID, "video", finished.JobID, blob.ObjectKey, blob.DownloadURL, seg.OutputName+".mp4", identity, s.artifactLimit(), src.Width, src.Height, segDurMs)
		if err != nil {
			return nil, err
		}
		videos = append(videos, *res)
	}
	return &localasset.TrimVideoResult{Videos: videos, DurationMs: src.DurationMs}, nil
}

func (s *Service) MergeVideos(ctx context.Context, userID string, req localasset.MergeVideosRequest, idempotencyKey string) (*localasset.DerivedVideoResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(req.ResourceIDs) < 2 {
		return nil, kernel.BadAuthRequest("至少选择 2 个视频才能合并")
	}
	if len(req.ResourceIDs) > mediatools.MaxMergeVideos {
		return nil, kernel.BadAuthRequest(fmt.Sprintf("单次最多合并 %d 段视频", mediatools.MaxMergeVideos))
	}
	sources := make([]*model.Resource, 0, len(req.ResourceIDs))
	clips := make([]MergeClip, 0, len(req.ResourceIDs))
	refs := make([]string, 0, len(req.ResourceIDs)*2)
	var totalDurMs int64
	for _, rawID := range req.ResourceIDs {
		id := strings.TrimSpace(rawID)
		if id == "" {
			return nil, kernel.BadAuthRequest("合并视频列表中包含无效的资源 ID")
		}
		res, err := s.requireReadyCloudVideo(ctx, userID, id)
		if err != nil {
			return nil, err
		}
		sources = append(sources, res)
		refs = append(refs, res.ID, res.ETag)
		if res.DurationMs > 0 {
			totalDurMs += res.DurationMs
		}
		clips = append(clips, MergeClip{
			SHA256:          strings.ToLower(strings.TrimSpace(res.ETag)),
			DurationSeconds: durationPtrSeconds(res.DurationMs),
		})
	}
	baseKey := scopedCloudKey(userID, "merge", "clips", idempotencyKey, refs...)
	var itemIDKey string
	if baseKey != "" {
		itemIDKey = baseKey + ":video"
		if uk := localasset.NormalizedUploadKey([]string{itemIDKey}); uk != nil {
			if existing, err := s.space.LookupReadyByUploadKey(ctx, userID, *uk); err == nil && existing != nil {
				return &localasset.DerivedVideoResult{Video: *existing, DurationMs: existing.DurationMs}, nil
			}
		}
	}
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	reqID := ""
	if baseKey != "" {
		reqID = boundedRequestID("mrg-", baseKey)
	}
	finished, err := s.runEditAndWait(ctx, cred, EditRequest{
		RequestID:  reqID,
		TeamID:     cred.ActiveTeamID,
		Operation:  OpMerge,
		OutputName: "merged",
		Container:  "mp4",
		Clips:      clips,
	}, "", nil, nil)
	if err != nil {
		return nil, err
	}
	if len(finished.Outputs) == 0 || (strings.TrimSpace(finished.Outputs[0].ObjectKey) == "" && strings.TrimSpace(finished.Outputs[0].DownloadURL) == "") {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端视频合并未返回输出文件")
	}
	if totalDurMs <= 0 && finished.ActualMinutes > 0 {
		totalDurMs = int64(finished.ActualMinutes * 60000)
	}
	adoptCtx, cancelAdopt := detachedAdoptContext(ctx, cred)
	defer cancelAdopt()
	res, err := s.space.AdoptMPSOutputArtifact(adoptCtx, userID, "video", finished.JobID, finished.Outputs[0].ObjectKey, finished.Outputs[0].DownloadURL, "merged-video.mp4", itemIDKey, s.artifactLimit(), sources[0].Width, sources[0].Height, totalDurMs)
	if err != nil {
		return nil, err
	}
	return &localasset.DerivedVideoResult{Video: *res, DurationMs: res.DurationMs}, nil
}

func (s *Service) SplitVideoShots(ctx context.Context, userID, resourceID string, opts mediatools.VideoShotSplitOptions, idempotencyKey string) (*localasset.SplitVideoShotsResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	normalized, err := mediatools.NormalizeVideoShotSplitOptions(opts)
	if err != nil {
		return nil, kernel.BadAuthRequest(err.Error())
	}
	if len(normalized.CutsMs) == 0 {
		return nil, kernel.BadAuthRequest("网页版云端拆镜需要显式提供切点 cutsMs")
	}
	if !normalized.CreateVideoClips {
		return nil, kernel.BadAuthRequest("网页版拆镜仅抽帧时请在浏览器画布直接截取关键帧，或开启 createVideoClips 切分子视频")
	}
	src, err := s.requireReadyCloudVideo(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	if src.DurationMs <= 0 {
		if probed, pErr := s.ProbeMediaMetadata(ctx, userID, resourceID); pErr == nil && probed != nil && probed.DurationMs > 0 {
			src = probed
		}
	}
	if src.DurationMs <= 0 {
		return nil, kernel.BadAuthRequest("无法获取视频总时长，请等待视频探测完成后重试")
	}
	if src.DurationMs > mediatools.MaxVideoShotBreakdownDurationMs {
		return nil, kernel.BadAuthRequest("拆镜视频时长不能超过 5 分钟")
	}
	ranges, usedCuts := mediatools.MergeSceneCutsToShots(normalized.CutsMs, src.DurationMs, normalized.MinShotMs, normalized.MaxShots)
	if len(ranges) == 0 {
		return nil, kernel.BadAuthRequest("根据给定切点未能拆出有效镜头片段")
	}
	trimRanges := make([]mediatools.VideoTrimRange, len(ranges))
	for i, rg := range ranges {
		trimRanges[i] = mediatools.VideoTrimRange{StartMs: rg.StartMs, EndMs: rg.EndMs}
	}
	trimmed, err := s.TrimVideo(ctx, userID, resourceID, localasset.TrimVideoRequest{Ranges: trimRanges}, idempotencyKey)
	if err != nil {
		return nil, err
	}
	shots := make([]localasset.SplitVideoShotResource, len(ranges))
	for i, rg := range ranges {
		var vid *model.Resource
		if i < len(trimmed.Videos) {
			copyRes := trimmed.Videos[i]
			vid = &copyRes
		}
		shots[i] = localasset.SplitVideoShotResource{
			ShotNumber:     rg.ShotNumber,
			StartMs:        rg.StartMs,
			EndMs:          rg.EndMs,
			DurationMs:     rg.DurationMs,
			KeyframeTimeMs: rg.KeyframeTimeMs,
			Video:          vid,
		}
	}
	return &localasset.SplitVideoShotsResult{
		DurationMs:    src.DurationMs,
		DetectionMode: "explicit",
		RawCutCount:   len(normalized.CutsMs),
		CutsMs:        usedCuts,
		Shots:         shots,
	}, nil
}
