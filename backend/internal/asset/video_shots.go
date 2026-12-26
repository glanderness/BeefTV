package asset

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
)

const videoShotSplitTimeout = 180 * time.Second

type SplitVideoShotResource struct {
	ShotNumber        int             `json:"shotNumber"`
	StartMs           int64           `json:"startMs"`
	EndMs             int64           `json:"endMs"`
	DurationMs        int64           `json:"durationMs"`
	KeyframeTimeMs    int64           `json:"keyframeTimeMs"`
	EndKeyframeTimeMs int64           `json:"endKeyframeTimeMs,omitempty"`
	Video             *model.Resource `json:"video,omitempty"`
	Keyframe          *model.Resource `json:"keyframe,omitempty"`
	EndKeyframe       *model.Resource `json:"endKeyframe,omitempty"`
}

type SplitVideoShotsResult struct {
	DurationMs    int64                    `json:"durationMs"`
	DetectionMode string                   `json:"detectionMode"`
	RawCutCount   int                      `json:"rawCutCount"`
	CutsMs        []int64                  `json:"cutsMs"`
	Shots         []SplitVideoShotResource `json:"shots"`
}

// SplitVideoShots runs local FFmpeg scene-cut detection (or explicit cuts) and persists
// the resulting video sub-clips and/or representative keyframes as owned workspace resources.
func (s *Service) SplitVideoShots(ctx context.Context, userID, resourceID string, opts mediatools.VideoShotSplitOptions, idempotencyKey string) (*SplitVideoShotsResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	normalized, err := mediatools.NormalizeVideoShotSplitOptions(opts)
	if err != nil {
		return nil, kernel.BadAuthRequest(err.Error())
	}
	if s != nil && s.cloud != nil {
		if s.cloudMedia == nil {
			return nil, kernel.NewAppError(503, "网页版云端媒体处理服务未配置")
		}
		return s.cloudMedia.SplitVideoShots(ctx, userID, resourceID, normalized, idempotencyKey)
	}
	srcResource, srcFile, cleanupSrc, err := s.openLocalVideoSource(userID, resourceID)
	if err != nil {
		return nil, err
	}
	defer cleanupSrc()

	runCtx, cancel := context.WithTimeout(ctx, videoShotSplitTimeout)
	defer cancel()

	workDir, err := s.makeDeriveTempDir()
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(workDir)

	split, err := mediatools.SplitVideoShots(runCtx, srcFile, workDir, normalized)
	if err != nil {
		return nil, mapVideoDeriveError(ctx, runCtx, err)
	}

	baseKey := scopedDeriveBaseKey(userID, srcResource, "video-split-shots", videoShotSplitFingerprint(normalized), idempotencyKey)
	specs := make([]derivedOutputSpec, 0, len(split.Shots)*2)
	type slotMapping struct {
		shotIdx int
		kind    string // "video" | "keyframe" | "end_keyframe"
		specIdx int
	}
	mappings := make([]slotMapping, 0, len(split.Shots)*3)
	for i, shot := range split.Shots {
		if shot.Video != nil {
			var identity string
			if baseKey != "" {
				identity = fmt.Sprintf("%s:shot:%d:video:%d-%d", baseKey, shot.ShotNumber, shot.StartMs, shot.EndMs)
			}
			mappings = append(mappings, slotMapping{shotIdx: i, kind: "video", specIdx: len(specs)})
			specs = append(specs, derivedOutputSpec{
				kind:       "video",
				fileName:   shot.Video.FileName,
				mimeType:   shot.Video.Mime,
				size:       shot.Video.Size,
				width:      shot.Video.Width,
				height:     shot.Video.Height,
				durationMs: shot.Video.DurationMs,
				path:       shot.Video.Path,
				identity:   identity,
			})
		}
		if shot.Keyframe != nil {
			var identity string
			if baseKey != "" {
				identity = fmt.Sprintf("%s:shot:%d:keyframe:%d", baseKey, shot.ShotNumber, shot.Keyframe.TimeMs)
			}
			mappings = append(mappings, slotMapping{shotIdx: i, kind: "keyframe", specIdx: len(specs)})
			specs = append(specs, derivedOutputSpec{
				kind:     "image",
				fileName: fmt.Sprintf("shot-%02d-keyframe-%dms.png", shot.ShotNumber, shot.Keyframe.TimeMs),
				mimeType: shot.Keyframe.Mime,
				size:     shot.Keyframe.Size,
				width:    shot.Keyframe.Width,
				height:   shot.Keyframe.Height,
				path:     shot.Keyframe.Path,
				identity: identity,
			})
		}
		if shot.EndKeyframe != nil {
			var identity string
			if baseKey != "" {
				identity = fmt.Sprintf("%s:shot:%d:end_keyframe:%d", baseKey, shot.ShotNumber, shot.EndKeyframe.TimeMs)
			}
			mappings = append(mappings, slotMapping{shotIdx: i, kind: "end_keyframe", specIdx: len(specs)})
			specs = append(specs, derivedOutputSpec{
				kind:     "image",
				fileName: fmt.Sprintf("shot-%02d-end-keyframe-%dms.png", shot.ShotNumber, shot.EndKeyframe.TimeMs),
				mimeType: shot.EndKeyframe.Mime,
				size:     shot.EndKeyframe.Size,
				width:    shot.EndKeyframe.Width,
				height:   shot.EndKeyframe.Height,
				path:     shot.EndKeyframe.Path,
				identity: identity,
			})
		}
	}

	var stored []*model.Resource
	if len(specs) > 0 {
		stored, err = s.storeDerivedBatch(runCtx, userID, baseKey, specs)
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				return nil, mapVideoDeriveError(ctx, runCtx, err)
			}
			return nil, err
		}
	}

	outShots := make([]SplitVideoShotResource, len(split.Shots))
	for i, shot := range split.Shots {
		outShots[i] = SplitVideoShotResource{
			ShotNumber:        shot.ShotNumber,
			StartMs:           shot.StartMs,
			EndMs:             shot.EndMs,
			DurationMs:        shot.DurationMs,
			KeyframeTimeMs:    shot.KeyframeTimeMs,
			EndKeyframeTimeMs: shot.EndKeyframeTimeMs,
		}
	}
	for _, m := range mappings {
		res := *stored[m.specIdx]
		switch m.kind {
		case "video":
			outShots[m.shotIdx].Video = &res
		case "end_keyframe":
			outShots[m.shotIdx].EndKeyframe = &res
		default:
			outShots[m.shotIdx].Keyframe = &res
		}
	}

	return &SplitVideoShotsResult{
		DurationMs:    split.DurationMs,
		DetectionMode: split.DetectionMode,
		RawCutCount:   split.RawCutCount,
		CutsMs:        split.CutsMs,
		Shots:         outShots,
	}, nil
}

func videoShotSplitFingerprint(opts mediatools.VideoShotSplitOptions) string {
	cutParts := make([]string, len(opts.CutsMs))
	for i, c := range opts.CutsMs {
		cutParts[i] = strconv.FormatInt(c, 10)
	}
	return fmt.Sprintf("th=%.3f|min=%d|max=%d|v=%t|k=%t|e=%t|cuts=%s",
		opts.SceneThreshold, opts.MinShotMs, opts.MaxShots,
		opts.CreateVideoClips, opts.CreateKeyframes, opts.ExtractEndFrames, strings.Join(cutParts, ","))
}
