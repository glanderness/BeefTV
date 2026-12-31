package operations

import (
	"context"
	"strings"
	"time"
)

// RemoteMediaInspectEvidence mirrors the evidence option passed to media.overview.
type RemoteMediaInspectEvidence struct {
	StartMs int64
	EndMs   int64
	Modes   []string
	Checks  bool
}

// RemoteMediaInspectRequest asks an optional remote cloud media backend (e.g.
// same-region SCF FFmpeg worker) to inspect a cloud-stored audio/video asset
// without downloading media bytes or running local ffprobe/ffmpeg.
type RemoteMediaInspectRequest struct {
	CanvasID        string
	NodeID          string
	AssetID         string
	ResourceID      string
	Operation       string
	ExpectedVersion string
	StartMs         int64
	EndMs           int64
	Mode            string
	DetectScenes    bool
	SceneThreshold  *float64
	SilenceNoiseDB  *float64
	SilenceMinMs    *int
	Evidence        *RemoteMediaInspectEvidence
}

// RemoteMediaInspector is optional: returns handled=true when the resource was
// inspected remotely; handled=false falls through cleanly to local inspection.
type RemoteMediaInspector interface {
	InspectRemoteMedia(ctx context.Context, userID string, req RemoteMediaInspectRequest) (MediaResult, bool, error)
}

func tryInspectRemoteMedia(
	opCtx *Context,
	operation string,
	args mediaArgs,
	resourceID, mimeType, kind string,
	isImage bool,
) (MediaResult, bool, error) {
	if isImage {
		return MediaResult{}, false, nil
	}
	lowerMime := strings.ToLower(strings.TrimSpace(mimeType))
	isAudioOrVideo := strings.HasPrefix(lowerMime, "video/") ||
		strings.HasPrefix(lowerMime, "audio/") ||
		strings.EqualFold(strings.TrimSpace(kind), "video") ||
		strings.EqualFold(strings.TrimSpace(kind), "audio")
	if !isAudioOrVideo {
		return MediaResult{}, false, nil
	}
	inspector, ok := opCtx.Domain.(RemoteMediaInspector)
	if !ok || inspector == nil {
		if provider, hasProvider := opCtx.Domain.(interface{ CloudMedia() any }); hasProvider && provider != nil {
			inspector, ok = provider.CloudMedia().(RemoteMediaInspector)
		}
	}
	if !ok || inspector == nil {
		return MediaResult{}, false, nil
	}
	var remoteEv *RemoteMediaInspectEvidence
	if args.Evidence != nil {
		remoteEv = &RemoteMediaInspectEvidence{
			StartMs: *args.Evidence.StartMs,
			EndMs:   *args.Evidence.EndMs,
			Modes:   append([]string(nil), args.Evidence.Modes...),
			Checks:  args.Evidence.Checks,
		}
	}
	remoteCtx, remoteCancel := context.WithTimeout(opCtx.Context, 120*time.Second)
	defer remoteCancel()
	result, handled, remoteErr := inspector.InspectRemoteMedia(remoteCtx, opCtx.UserID, RemoteMediaInspectRequest{
		CanvasID:        args.CanvasID,
		NodeID:          args.NodeID,
		AssetID:         args.AssetID,
		ResourceID:      resourceID,
		Operation:       operation,
		ExpectedVersion: args.ExpectedVersion,
		StartMs:         args.StartMs,
		EndMs:           args.EndMs,
		Mode:            args.Mode,
		DetectScenes:    args.DetectScenes,
		SceneThreshold:  args.SceneThreshold,
		SilenceNoiseDB:  args.SilenceNoiseDB,
		SilenceMinMs:    args.SilenceMinMs,
		Evidence:        remoteEv,
	})
	if remoteErr != nil {
		return MediaResult{}, true, remoteErr
	}
	if !handled {
		return MediaResult{}, false, nil
	}
	if operation == "media.overview" {
		attachMediaReviewAvailability(opCtx, &result)
	}
	return result, true, nil
}
