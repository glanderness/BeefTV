package asset

import (
	"context"

	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/transcription"
)

// CloudMediaPricing describes overage CNY-per-minute pricing returned by beeftv.cn.
type CloudMediaPricing struct {
	ComposeStandardCNYPerMin float64 `json:"compose_standard_cny_per_min"`
	ComposeTopSpeedCNYPerMin float64 `json:"compose_top_speed_cny_per_min"`
	EditCNYPerMin            float64 `json:"edit_cny_per_min"`
	TranscribeCNYPerMin      float64 `json:"transcribe_cny_per_min"`
}

// CloudMediaQuota mirrors GET /v1/beeftv/media/quota for UI and assistant tools.
type CloudMediaQuota struct {
	Eligible                 bool              `json:"eligible"`
	PlanCode                 string            `json:"plan_code"`
	PlanName                 string            `json:"plan_name"`
	PlanStatus               string            `json:"plan_status"`
	SpaceType                string            `json:"space_type"`
	TeamID                   string            `json:"team_id,omitempty"`
	UsageMonth               string            `json:"usage_month"`
	IncludedMinutesLimit     float64           `json:"included_minutes_limit"`
	IncludedMinutesUsed      float64           `json:"included_minutes_used"`
	IncludedMinutesRemaining float64           `json:"included_minutes_remaining"`
	OverageMinutesUsed       float64           `json:"overage_minutes_used"`
	Pricing                  CloudMediaPricing `json:"pricing"`
}

// CloudMediaBackend routes heavy/local video/audio operations to Tencent Cloud
// MPS via beeftv.cn when ProfileWeb Cloud-Space mode is active.
type CloudMediaBackend interface {
	GetQuota(ctx context.Context, userID string) (*CloudMediaQuota, error)
	ComposeTimeline(ctx context.Context, userID, requestID, existingJobID, artifactIdentity string, plan *editing.Plan, onJobAccepted func(jobID string) error, onProgress func(stage string, percent int) error) (*model.Resource, error)
	TranscribeResource(ctx context.Context, userID, resourceID, language, requestID, existingJobID string, onJobAccepted func(jobID string) error, onProgress func(stage string, percent int) error) (transcription.Result, error)
	ExtractVideoAudioOnly(ctx context.Context, userID, resourceID, requestID, existingJobID, artifactIdentity string, onJobAccepted func(jobID string) error, onProgress func(stage string, percent int) error) (*model.Resource, error)
	SeparateVideoAudio(ctx context.Context, userID, resourceID string, idempotencyKey string) (*SeparateVideoAudioResult, error)
	AddVideoLabel(ctx context.Context, userID, resourceID string, opts mediatools.VideoLabelOptions, idempotencyKey string) (*DerivedVideoResult, error)
	TrimVideo(ctx context.Context, userID, resourceID string, req TrimVideoRequest, idempotencyKey string) (*TrimVideoResult, error)
	MergeVideos(ctx context.Context, userID string, req MergeVideosRequest, idempotencyKey string) (*DerivedVideoResult, error)
	SplitVideoShots(ctx context.Context, userID, resourceID string, opts mediatools.VideoShotSplitOptions, idempotencyKey string) (*SplitVideoShotsResult, error)
	PreparePlayback(ctx context.Context, userID, resourceID string) (*model.Resource, error)
	ProbeMediaMetadata(ctx context.Context, userID, resourceID string) (*model.Resource, error)
}
