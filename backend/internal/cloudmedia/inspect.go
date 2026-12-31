package cloudmedia

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

const inspectAPITimeout = 120 * time.Second

// InspectEvidenceSpec mirrors the evidence option passed to POST /v1/beeftv/media/inspect.
type InspectEvidenceSpec struct {
	StartMs int64    `json:"start_ms"`
	EndMs   int64    `json:"end_ms"`
	Modes   []string `json:"modes"`
	Checks  bool     `json:"checks,omitempty"`
}

// InspectRequest is sent to POST /v1/beeftv/media/inspect.
type InspectRequest struct {
	TeamID         string               `json:"team_id,omitempty"`
	SHA256         string               `json:"sha256"`
	Operation      string               `json:"operation"`
	StartMs        int64                `json:"start_ms,omitempty"`
	EndMs          int64                `json:"end_ms,omitempty"`
	Mode           string               `json:"mode,omitempty"`
	DetectScenes   bool                 `json:"detect_scenes,omitempty"`
	SceneThreshold *float64             `json:"scene_threshold,omitempty"`
	SilenceNoiseDB *float64             `json:"silence_noise_db,omitempty"`
	SilenceMinMs   *int                 `json:"silence_min_ms,omitempty"`
	Evidence       *InspectEvidenceSpec `json:"evidence,omitempty"`
}

type InspectInterval struct {
	StartMs int64 `json:"start_ms"`
	EndMs   int64 `json:"end_ms"`
}

type InspectPart struct {
	Type          string `json:"type"`
	MimeType      string `json:"mime_type"`
	Data          string `json:"data"`
	SHA256        string `json:"sha256"`
	StartMs       int64  `json:"start_ms"`
	EndMs         int64  `json:"end_ms"`
	TimestampKind string `json:"timestamp_kind,omitempty"`
}

type InspectSilenceMeta struct {
	NoiseDB           float64 `json:"noise_db"`
	MinimumDurationMs int64   `json:"minimum_duration_ms"`
	TimestampKind     string  `json:"timestamp_kind"`
}

type InspectSceneMeta struct {
	Threshold     float64 `json:"threshold"`
	TimestampKind string  `json:"timestamp_kind"`
}

// InspectResult mirrors the JSON payload returned by POST /v1/beeftv/media/inspect.
type InspectResult struct {
	DurationMs       int64               `json:"duration_ms"`
	HasVideo         bool                `json:"has_video"`
	HasAudio         bool                `json:"has_audio"`
	StartMs          int64               `json:"start_ms"`
	EndMs            int64               `json:"end_ms"`
	Width            int                 `json:"width,omitempty"`
	Height           int                 `json:"height,omitempty"`
	Content          []InspectPart       `json:"content,omitempty"`
	BlackIntervals   []InspectInterval   `json:"black_intervals,omitempty"`
	FreezeIntervals  []InspectInterval   `json:"freeze_intervals,omitempty"`
	SilenceIntervals []InspectInterval   `json:"silence_intervals,omitempty"`
	SilenceDetection *InspectSilenceMeta `json:"silence_detection,omitempty"`
	SceneCutsMs      []int64             `json:"scene_cuts_ms,omitempty"`
	SceneDetection   *InspectSceneMeta   `json:"scene_detection,omitempty"`
	MeanDB           *float64            `json:"mean_db,omitempty"`
	PeakDB           *float64            `json:"peak_db,omitempty"`
	LoudnessLUFS     *float64            `json:"loudness_lufs,omitempty"`
	TruePeakDBFS     *float64            `json:"true_peak_dbfs,omitempty"`
	Evidence         []string            `json:"evidence,omitempty"`
	Note             string              `json:"note,omitempty"`
}

func (c *Client) inspectHTTPClient() *http.Client {
	if c == nil || c.httpClient == nil {
		return nil
	}
	if c.httpClient.Timeout >= inspectAPITimeout || c.httpClient.Timeout == 0 {
		return c.httpClient
	}
	cloned := *c.httpClient
	cloned.Timeout = inspectAPITimeout
	return &cloned
}

// Inspect invokes the synchronous cloud media inspection endpoint with a 120s
// timeout while preserving transport and redirect settings from c.httpClient.
func (c *Client) Inspect(ctx context.Context, cred beeftv.Credential, req InspectRequest) (*InspectResult, error) {
	req.TeamID = strings.TrimSpace(cred.ActiveTeamID)
	req.SHA256 = strings.ToLower(strings.TrimSpace(req.SHA256))
	inspectCli := c.inspectHTTPClient()
	helper := c
	if inspectCli != c.httpClient {
		copied := *c
		copied.httpClient = inspectCli
		helper = &copied
	}
	var out InspectResult
	if err := helper.doJSON(ctx, cred, http.MethodPost, "/inspect", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func isHexSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
			return false
		}
	}
	return true
}

func mapInspectError(err error) error {
	var appErr *kernel.AppError
	if !errors.As(err, &appErr) || appErr == nil {
		return operations.PreconditionFailed("media_probe_failed", "云端媒体检查失败，请稍后重试", nil)
	}
	reason := strings.TrimSpace(string(appErr.Reason))
	msg := strings.TrimSpace(appErr.Message)
	if msg == "" {
		msg = "云端媒体检查失败，请稍后重试"
	}
	switch appErr.Status {
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return operations.InvalidArg(reason, msg)
	case http.StatusConflict:
		return operations.Conflict(reason, msg, nil)
	case http.StatusNotFound:
		return operations.NotFound(reason, msg)
	default:
		return operations.PreconditionFailed(reason, msg, nil)
	}
}

// InspectRemoteMedia implements operations.RemoteMediaInspector so Web Edition
// executes media.overview / media.check / media.inspect / media.review against
// same-region Tencent Cloud SCF without local ffprobe/ffmpeg or BWH media downloads.
func (s *Service) InspectRemoteMedia(ctx context.Context, userID string, req operations.RemoteMediaInspectRequest) (operations.MediaResult, bool, error) {
	if s == nil || s.space == nil || s.client == nil {
		return operations.MediaResult{}, false, nil
	}
	res, err := s.space.LookupResource(ctx, userID, req.ResourceID)
	if err != nil {
		return operations.MediaResult{}, true, mapInspectError(err)
	}
	if res == nil || res.Status != model.ResourceStatusReady {
		return operations.MediaResult{}, true, operations.PreconditionFailed("media_not_ready", "输入素材尚未上传完成", nil)
	}
	sha := strings.ToLower(strings.TrimSpace(res.ETag))
	if !isHexSHA256(sha) {
		return operations.MediaResult{}, true, operations.PreconditionFailed("media_version_missing", "素材缺少有效云端内容校验值", nil)
	}
	expectedVer := strings.TrimSpace(req.ExpectedVersion)
	if req.Operation != "media.overview" && expectedVer != "" && !strings.EqualFold(expectedVer, sha) {
		return operations.MediaResult{}, true, operations.Conflict(
			"stale_media_version",
			"素材内容已变化，请将 expectedVersion 设为 details.currentVersion（或省略 expectedVersion）后重试；如需先确认最新素材内容，可重新读取 media.overview",
			map[string]any{"currentVersion": sha},
		)
	}
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return operations.MediaResult{}, true, mapInspectError(err)
	}

	var evSpec *InspectEvidenceSpec
	if req.Evidence != nil {
		evSpec = &InspectEvidenceSpec{
			StartMs: req.Evidence.StartMs,
			EndMs:   req.Evidence.EndMs,
			Modes:   append([]string(nil), req.Evidence.Modes...),
			Checks:  req.Evidence.Checks,
		}
	}
	remoteRes, err := s.client.Inspect(ctx, cred, InspectRequest{
		SHA256:         sha,
		Operation:      req.Operation,
		StartMs:        req.StartMs,
		EndMs:          req.EndMs,
		Mode:           req.Mode,
		DetectScenes:   req.DetectScenes,
		SceneThreshold: req.SceneThreshold,
		SilenceNoiseDB: req.SilenceNoiseDB,
		SilenceMinMs:   req.SilenceMinMs,
		Evidence:       evSpec,
	})
	if err != nil {
		return operations.MediaResult{}, true, mapInspectError(err)
	}
	if remoteRes == nil {
		return operations.MediaResult{}, true, operations.PreconditionFailed("media_probe_failed", "云端媒体检查未返回结果", nil)
	}

	out := operations.MediaResult{
		Source: operations.MediaSource{
			CanvasID:   req.CanvasID,
			NodeID:     req.NodeID,
			AssetID:    req.AssetID,
			ResourceID: req.ResourceID,
			Version:    sha,
			StartMs:    remoteRes.StartMs,
			EndMs:      remoteRes.EndMs,
		},
		DurationMs:   remoteRes.DurationMs,
		HasVideo:     remoteRes.HasVideo,
		HasAudio:     remoteRes.HasAudio,
		Content:      make([]operations.MediaPart, 0, len(remoteRes.Content)),
		SceneCutsMs:  remoteRes.SceneCutsMs,
		MeanDB:       remoteRes.MeanDB,
		PeakDB:       remoteRes.PeakDB,
		LoudnessLUFS: remoteRes.LoudnessLUFS,
		TruePeakDBFS: remoteRes.TruePeakDBFS,
		Evidence:     remoteRes.Evidence,
		Note:         remoteRes.Note,
	}
	for _, iv := range remoteRes.BlackIntervals {
		out.BlackIntervals = append(out.BlackIntervals, operations.MediaInterval{StartMs: iv.StartMs, EndMs: iv.EndMs})
	}
	for _, iv := range remoteRes.FreezeIntervals {
		out.FreezeIntervals = append(out.FreezeIntervals, operations.MediaInterval{StartMs: iv.StartMs, EndMs: iv.EndMs})
	}
	for _, iv := range remoteRes.SilenceIntervals {
		out.SilenceIntervals = append(out.SilenceIntervals, operations.MediaInterval{StartMs: iv.StartMs, EndMs: iv.EndMs})
	}
	if remoteRes.SilenceDetection != nil {
		out.SilenceDetection = &operations.MediaSilenceDetection{
			NoiseDB:           remoteRes.SilenceDetection.NoiseDB,
			MinimumDurationMs: remoteRes.SilenceDetection.MinimumDurationMs,
			TimestampKind:     remoteRes.SilenceDetection.TimestampKind,
		}
	}
	if remoteRes.SceneDetection != nil {
		out.SceneDetection = &operations.MediaSceneDetection{
			Threshold:     remoteRes.SceneDetection.Threshold,
			TimestampKind: remoteRes.SceneDetection.TimestampKind,
		}
	}
	for _, p := range remoteRes.Content {
		out.Content = append(out.Content, operations.MediaPart{
			Type:     p.Type,
			MimeType: p.MimeType,
			Data:     p.Data,
			SHA256:   p.SHA256,
			Source: operations.MediaSource{
				CanvasID:      req.CanvasID,
				NodeID:        req.NodeID,
				AssetID:       req.AssetID,
				ResourceID:    req.ResourceID,
				Version:       sha,
				StartMs:       p.StartMs,
				EndMs:         p.EndMs,
				TimestampKind: p.TimestampKind,
			},
		})
	}
	return out, true, nil
}

var _ operations.RemoteMediaInspector = (*Service)(nil)
