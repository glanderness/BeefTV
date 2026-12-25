package cloudmedia

import (
	"context"
	"net/http"
	"strings"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/playback"
)

func (s *Service) ProbeMediaMetadata(ctx context.Context, userID, resourceID string) (*model.Resource, error) {
	if s == nil || s.space == nil {
		return nil, kernel.NewAppError(http.StatusServiceUnavailable, "云端媒体服务未配置")
	}
	res, err := s.space.LookupResource(ctx, userID, resourceID)
	if err != nil || res == nil {
		return res, err
	}
	if res.Status != model.ResourceStatusReady || localasset.NormalizeKind(res.Kind, res.MimeType) != "video" {
		return res, nil
	}
	if res.Width > 0 && res.Height > 0 && res.DurationMs > 0 {
		return res, nil
	}
	_, signedURL, err := s.space.PresignDownloadURL(ctx, userID, resourceID, "inline")
	if err != nil {
		return res, nil
	}
	w, h, durMs, _, probeErr := ProbeRemoteVideo(ctx, s.space.BlobHTTPClient(), signedURL, res.Size)
	if probeErr != nil || (w <= 0 && h <= 0 && durMs <= 0) {
		return res, nil
	}
	updated, err := s.space.UpdateMediaMetadata(ctx, userID, resourceID, w, h, durMs)
	if err != nil {
		return res, err
	}
	return updated, nil
}

func (s *Service) PreparePlayback(ctx context.Context, userID, resourceID string) (*model.Resource, error) {
	if s == nil || s.space == nil || s.client == nil {
		return nil, kernel.NewAppError(http.StatusServiceUnavailable, "云端播放转码服务未启用")
	}
	res, err := s.space.LookupResource(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	if res == nil || res.Status != model.ResourceStatusReady || localasset.NormalizeKind(res.Kind, res.MimeType) != "video" {
		return res, nil
	}
	if res.PlaybackStatus == model.PlaybackStatusReady && strings.TrimSpace(res.PlaybackObjectKey) != "" {
		return res, nil
	}
	_, signedURL, err := s.space.PresignDownloadURL(ctx, userID, resourceID, "inline")
	if err != nil {
		return nil, err
	}
	w, h, durMs, codec, probeErr := ProbeRemoteVideo(ctx, s.space.BlobHTTPClient(), signedURL, res.Size)
	if probeErr == nil && (w > 0 || h > 0 || durMs > 0) {
		if updated, uErr := s.space.UpdateMediaMetadata(ctx, userID, resourceID, w, h, durMs); uErr == nil && updated != nil {
			res = updated
		}
	}
	lowerMime := strings.ToLower(strings.TrimSpace(res.MimeType))
	needsTranscode := codec == playback.CodecH265 || codec == playback.CodecMPEG4 ||
		(lowerMime != "" && lowerMime != "video/mp4")
	if !needsTranscode {
		return s.space.UpdatePlaybackState(ctx, userID, resourceID, model.PlaybackStatusNone, "", "")
	}
	// Resolve credential BEFORE detaching from request context so Studio team
	// space and auth remain bound even after the HTTP POST finishes.
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	claimed, okClaimed, err := s.space.ClaimCloudPlaybackTranscode(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	if !okClaimed {
		return claimed, nil
	}

	s.bgMu.Lock()
	if s.closed {
		s.bgMu.Unlock()
		closedCtx := beeftv.WithRequestCredential(context.Background(), cred)
		return s.space.UpdatePlaybackState(closedCtx, userID, resourceID, model.PlaybackStatusNone, "", "")
	}
	s.bgWG.Add(1)
	s.bgMu.Unlock()

	go func(resCopy model.Resource, userCred beeftv.Credential) {
		defer s.bgWG.Done()
		runCtx, cancel := context.WithTimeout(s.bgCtx, playbackJobTimeout)
		defer cancel()
		runCtx = beeftv.WithRequestCredential(runCtx, userCred)
		// Preserve Studio team credential without inheriting runCtx cancellation
		// so Close()/timeout can still reset or record playback state.
		stateCtx := beeftv.WithRequestCredential(context.Background(), userCred)

		reqID := boundedRequestID("pb-", resCopy.ID+":"+strings.ToLower(strings.TrimSpace(resCopy.ETag)))
		finished, runErr := s.runEditAndWait(runCtx, userCred, EditRequest{
			RequestID:       reqID,
			TeamID:          userCred.ActiveTeamID,
			Operation:       OpTranscodePlayback,
			OutputName:      "playback",
			Container:       "mp4",
			SHA256:          strings.ToLower(strings.TrimSpace(resCopy.ETag)),
			DurationSeconds: durationPtrSeconds(resCopy.DurationMs),
			Width:           resCopy.Width,
			Height:          resCopy.Height,
		}, "", nil, nil)
		if runErr != nil {
			if runCtx.Err() != nil {
				_, _ = s.space.UpdatePlaybackState(stateCtx, userID, resCopy.ID, model.PlaybackStatusNone, "", "")
				return
			}
			_, _ = s.space.UpdatePlaybackState(stateCtx, userID, resCopy.ID, model.PlaybackStatusFailed, "", runErr.Error())
			return
		}
		if len(finished.Outputs) == 0 || (strings.TrimSpace(finished.Outputs[0].ObjectKey) == "" && strings.TrimSpace(finished.Outputs[0].DownloadURL) == "") {
			_, _ = s.space.UpdatePlaybackState(stateCtx, userID, resCopy.ID, model.PlaybackStatusFailed, "", "云端转码未返回输出文件")
			return
		}
		pbSHA, adoptErr := s.space.AdoptMPSOutputBlob(runCtx, userID, finished.JobID, finished.Outputs[0].ObjectKey, finished.Outputs[0].DownloadURL, "playback-h264.mp4", s.artifactLimit())
		if adoptErr != nil {
			if runCtx.Err() != nil {
				_, _ = s.space.UpdatePlaybackState(stateCtx, userID, resCopy.ID, model.PlaybackStatusNone, "", "")
				return
			}
			_, _ = s.space.UpdatePlaybackState(stateCtx, userID, resCopy.ID, model.PlaybackStatusFailed, "", adoptErr.Error())
			return
		}
		_, _ = s.space.UpdatePlaybackState(stateCtx, userID, resCopy.ID, model.PlaybackStatusReady, pbSHA, "")
	}(*claimed, cred)

	return claimed, nil
}
