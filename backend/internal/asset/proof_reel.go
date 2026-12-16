package asset

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/mediatools"
)

// ProofReelSourceInput identifies one owned image/video resource included in a proof reel.
type ProofReelSourceInput struct {
	Kind       string `json:"kind"` // "image" or "video"
	ResourceID string `json:"resourceId"`
}

func (s *Service) BuildProofReel(
	ctx context.Context,
	userID string,
	sources []ProofReelSourceInput,
	opts mediatools.ProofReelOptions,
	idempotencyKey string,
) (*DerivedVideoResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(sources) == 0 {
		return nil, kernel.BadAuthRequest("至少需要 1 个已就绪的图片或视频节点才能生成制作过程证明视频")
	}
	if len(sources) > mediatools.MaxProofReelStages {
		return nil, kernel.BadAuthRequest(fmt.Sprintf("单次最多收录 %d 个制作过程节点", mediatools.MaxProofReelStages))
	}
	normalized, err := mediatools.NormalizeProofReelOptions(opts)
	if err != nil {
		return nil, kernel.BadAuthRequest(err.Error())
	}
	if s != nil && s.cloud != nil {
		return nil, kernel.Forbidden("网页版暂不支持本地合成制作过程证明视频，请在桌面端执行")
	}

	stages := make([]mediatools.ProofReelStage, 0, len(sources))
	cleanups := make([]func(), 0, len(sources))
	defer func() {
		for _, fn := range cleanups {
			fn()
		}
	}()
	fingerprintParts := make([]string, 0, len(sources)+4)
	fingerprintParts = append(
		fingerprintParts,
		strconv.Itoa(normalized.TargetDurationSec),
		normalized.AspectRatio,
		normalized.LabelText,
	)

	for _, src := range sources {
		kind := strings.ToLower(strings.TrimSpace(src.Kind))
		if kind != "image" && kind != "video" {
			return nil, kernel.BadAuthRequest("制作过程证明视频仅支持 image 或 video 素材")
		}
		mismatch := "素材类型与节点类型不匹配"
		res, filePath, cleanup, openErr := s.openLocalMediaSource(userID, strings.TrimSpace(src.ResourceID), kind, mismatch)
		if openErr != nil {
			return nil, openErr
		}
		cleanups = append(cleanups, cleanup)
		stages = append(stages, mediatools.ProofReelStage{
			Kind: kind,
			Path: filePath,
		})
		fingerprintParts = append(fingerprintParts, res.ID+":"+res.ObjectKey+":"+res.ETag)
	}

	runCtx, cancel := context.WithTimeout(ctx, videoDeriveTimeout)
	defer cancel()

	workDir, err := s.makeDeriveTempDir()
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(workDir)

	derived, err := mediatools.BuildProofReel(runCtx, stages, workDir, normalized)
	if err != nil {
		return nil, mapVideoDeriveError(ctx, runCtx, err)
	}

	baseKey := scopedProofReelBaseKey(userID, strings.Join(fingerprintParts, "|"), idempotencyKey)
	var itemIdentity string
	if baseKey != "" {
		itemIdentity = baseKey + ":proof-reel"
	}
	stored, err := s.storeDerivedBatch(runCtx, userID, baseKey, []derivedOutputSpec{
		{
			kind:       "video",
			fileName:   derived.FileName,
			mimeType:   derived.Mime,
			size:       derived.Size,
			width:      derived.Width,
			height:     derived.Height,
			durationMs: derived.DurationMs,
			path:       derived.Path,
			identity:   itemIdentity,
		},
	})
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return nil, mapVideoDeriveError(ctx, runCtx, err)
		}
		return nil, err
	}
	return &DerivedVideoResult{
		Video:      *stored[0],
		DurationMs: derived.DurationMs,
	}, nil
}

func scopedProofReelBaseKey(userID, requestFingerprint, clientKey string) string {
	trimmed := strings.TrimSpace(clientKey)
	if trimmed == "" {
		return ""
	}
	raw := strings.Join([]string{
		"proof-reel-v1",
		strings.TrimSpace(userID),
		requestFingerprint,
		trimmed,
	}, "\x00")
	digest := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(digest[:])
}
