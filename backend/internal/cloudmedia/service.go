package cloudmedia

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/transcription"
)

const (
	defaultMaxArtifactBytes = int64(512 << 20)
	maxMPSRequestIDLen      = 96
	playbackJobTimeout      = 15 * time.Minute
)

// SpaceStore is the narrow subset of cloudspace.Service needed by cloudmedia.
type SpaceStore interface {
	ResolveMediaCredential(ctx context.Context, userID, teamID string) (beeftv.Credential, string, error)
	LookupResource(ctx context.Context, userID, resourceID string) (*model.Resource, error)
	LookupReadyByUploadKey(ctx context.Context, userID, uploadKey string) (*model.Resource, error)
	PresignDownloadURL(ctx context.Context, userID, resourceID, mode string) (*model.Resource, string, error)
	BlobHTTPClient() *http.Client
	AdoptRemoteArtifact(ctx context.Context, userID, mediaType, artifactURL, fileName, identity string, maxBytes int64, fallbackW, fallbackH int, fallbackDurMs int64) (*model.Resource, error)
	AdoptRemoteBlob(ctx context.Context, userID, artifactURL, fileName string, maxBytes int64) (string, error)
	AdoptMPSOutputArtifact(ctx context.Context, userID, mediaType, jobID, objectKey, fallbackURL, fileName, identity string, maxBytes int64, fallbackW, fallbackH int, fallbackDurMs int64) (*model.Resource, error)
	AdoptMPSOutputBlob(ctx context.Context, userID, jobID, objectKey, fallbackURL, fileName string, maxBytes int64) (string, error)
	ClaimCloudPlaybackTranscode(ctx context.Context, userID, resourceID string) (*model.Resource, bool, error)
	UpdatePlaybackState(ctx context.Context, userID, resourceID, status, playbackSHA256, errText string) (*model.Resource, error)
	UpdateMediaMetadata(ctx context.Context, userID, resourceID string, width, height int, durationMs int64) (*model.Resource, error)
}

type Options struct {
	Space               SpaceStore
	Client              *Client
	APIClient           *http.Client
	AllowUnsafeTestURLs bool
	MaxArtifactBytes    func() int64
	PollIntervals       []time.Duration
}

// Service adapts ProfileWeb video/audio rendering, editing, playback transcoding,
// and ASR transcription onto PR-W2's Tencent MPS endpoints.
type Service struct {
	space            SpaceStore
	client           *Client
	maxArtifactBytes func() int64

	bgMu     sync.Mutex
	bgCtx    context.Context
	bgCancel context.CancelFunc
	bgWG     sync.WaitGroup
	closed   bool
}

var _ localasset.CloudMediaBackend = (*Service)(nil)

func New(opts Options) *Service {
	client := opts.Client
	if client == nil {
		var cOpts []ClientOption
		if opts.AllowUnsafeTestURLs {
			cOpts = append(cOpts, WithAllowUnsafeTestURLs(true))
		}
		if len(opts.PollIntervals) > 0 {
			cOpts = append(cOpts, WithPollIntervals(opts.PollIntervals...))
		}
		client = NewClient(opts.APIClient, cOpts...)
	}
	bgCtx, bgCancel := context.WithCancel(context.Background())
	return &Service{
		space:            opts.Space,
		client:           client,
		maxArtifactBytes: opts.MaxArtifactBytes,
		bgCtx:            bgCtx,
		bgCancel:         bgCancel,
	}
}

// Close cancels in-flight background playback transcodes and waits for them to settle.
func (s *Service) Close(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.bgMu.Lock()
	s.closed = true
	if s.bgCancel != nil {
		s.bgCancel()
	}
	s.bgMu.Unlock()

	done := make(chan struct{})
	go func() {
		s.bgWG.Wait()
		close(done)
	}()
	if ctx == nil {
		<-done
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Service) artifactLimit() int64 {
	if s != nil && s.maxArtifactBytes != nil {
		if limit := s.maxArtifactBytes(); limit > 0 {
			return limit
		}
	}
	return defaultMaxArtifactBytes
}

func asAppError(err error, target **kernel.AppError) bool {
	return errors.As(err, target)
}

// detachedAdoptContext preserves caller auth & Studio team space across
// post-job artifact adoption without aborting if the upstream op context expires
// right after MPS finishes and bills the job.
func detachedAdoptContext(ctx context.Context, cred beeftv.Credential) (context.Context, context.CancelFunc) {
	base := context.Background()
	if ctx != nil {
		base = context.WithoutCancel(ctx)
	}
	return context.WithTimeout(beeftv.WithRequestCredential(base, cred), 5*time.Minute)
}

func boundedRequestID(prefix, key string) string {
	full := strings.TrimSpace(prefix) + strings.TrimSpace(key)
	if len(full) <= maxMPSRequestIDLen {
		return full
	}
	sum := sha256.Sum256([]byte(key))
	hexDigest := hex.EncodeToString(sum[:])
	maxHex := maxMPSRequestIDLen - len(prefix)
	if maxHex < 16 {
		return hexDigest[:min(len(hexDigest), maxMPSRequestIDLen)]
	}
	return prefix + hexDigest[:min(len(hexDigest), maxHex)]
}

func durationPtrSeconds(ms int64) *float64 {
	if ms <= 0 {
		return nil
	}
	sec := roundMPSFloat(float64(ms) / 1000.0)
	if sec <= 0 {
		return nil
	}
	return &sec
}

func scopedCloudKey(userID, op, fingerprint, idempotencyKey string, refs ...string) string {
	trimmed := strings.TrimSpace(idempotencyKey)
	if trimmed == "" {
		return ""
	}
	parts := make([]string, 0, len(refs)+5)
	parts = append(parts, "cloud-media-v1", strings.TrimSpace(userID), op, fingerprint, trimmed)
	parts = append(parts, refs...)
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(sum[:])
}

func (s *Service) requireReadyCloudVideo(ctx context.Context, userID, resourceID string) (*model.Resource, error) {
	if s == nil || s.space == nil {
		return nil, kernel.NewAppError(http.StatusServiceUnavailable, "云端媒体处理服务尚未启用")
	}
	res, err := s.space.LookupResource(ctx, userID, resourceID)
	if err != nil {
		return nil, err
	}
	if res == nil || res.Status != model.ResourceStatusReady {
		return nil, kernel.BadAuthRequest("输入视频素材不存在或尚未上传完成")
	}
	if localasset.NormalizeKind(res.Kind, res.MimeType) != "video" {
		return nil, kernel.BadAuthRequest("仅支持对视频素材执行此操作")
	}
	if len(strings.TrimSpace(res.ETag)) != 64 {
		return nil, kernel.BadAuthRequest("视频素材缺少有效云端内容校验值")
	}
	return res, nil
}

func (s *Service) GetQuota(ctx context.Context, userID string) (*localasset.CloudMediaQuota, error) {
	if s == nil || s.space == nil || s.client == nil {
		return nil, kernel.NewAppError(http.StatusServiceUnavailable, "云端媒体处理服务尚未启用")
	}
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	return s.client.GetQuota(ctx, cred)
}

func (s *Service) ComposeTimeline(
	ctx context.Context,
	userID, requestID, existingJobID, artifactIdentity string,
	plan *editing.Plan,
	onJobAccepted func(jobID string) error,
	onProgress func(stage string, percent int) error,
) (*model.Resource, error) {
	if s == nil || s.space == nil || s.client == nil {
		return nil, kernel.NewAppError(http.StatusServiceUnavailable, "云端媒体处理服务尚未启用")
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

	jobID := strings.TrimSpace(existingJobID)
	if jobID == "" {
		if plan == nil {
			return nil, kernel.BadAuthRequest("缺少有效的时间线渲染计划")
		}
		shaBySource := make(map[string]string)
		for _, srcID := range plan.VisualSourceIDs() {
			res, lookupErr := s.space.LookupResource(ctx, userID, srcID)
			if lookupErr != nil || res == nil || res.Status != model.ResourceStatusReady {
				return nil, kernel.BadAuthRequest("时间线引用的素材不存在或尚未就绪")
			}
			sha := strings.ToLower(strings.TrimSpace(res.ETag))
			if len(sha) != 64 {
				return nil, kernel.BadAuthRequest("时间线引用的素材缺少有效云端内容校验值")
			}
			shaBySource[srcID] = sha
		}
		req, transErr := TranslateTimelinePlan(plan, shaBySource, boundedRequestID("render-", requestID), cred.ActiveTeamID, QualityStandard)
		if transErr != nil {
			return nil, transErr
		}
		if onProgress != nil {
			if pErr := onProgress("提交云端合成任务…", 10); pErr != nil {
				return nil, pErr
			}
		}
		job, submitErr := s.client.SubmitCompose(ctx, cred, req)
		if submitErr != nil {
			return nil, submitErr
		}
		jobID = strings.TrimSpace(job.JobID)
		if onJobAccepted != nil {
			if accErr := onJobAccepted(jobID); accErr != nil {
				return nil, accErr
			}
		}
	}

	finished, err := s.client.WaitForJob(ctx, cred, jobID, func(_ string, progress int64) error {
		if onProgress == nil {
			return nil
		}
		scaled := 15 + int(progress)*70/100
		if scaled < 15 {
			scaled = 15
		}
		if scaled > 85 {
			scaled = 85
		}
		return onProgress("云端合成渲染中…", scaled)
	})
	if err != nil {
		return nil, err
	}
	if len(finished.Outputs) == 0 || (strings.TrimSpace(finished.Outputs[0].ObjectKey) == "" && strings.TrimSpace(finished.Outputs[0].DownloadURL) == "") {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端合成未返回可下载的视频产物")
	}
	if onProgress != nil {
		if pErr := onProgress("保存云端成片…", 88); pErr != nil {
			return nil, pErr
		}
	}
	var outW, outH int
	var durMs int64
	if plan != nil {
		outW, outH, durMs = plan.Output.Width, plan.Output.Height, plan.DurationMs
	}
	if finished.ActualMinutes > 0 && durMs <= 0 {
		durMs = int64(finished.ActualMinutes * 60000)
	}
	adoptCtx, cancelAdopt := detachedAdoptContext(ctx, cred)
	defer cancelAdopt()
	return s.space.AdoptMPSOutputArtifact(
		adoptCtx,
		userID,
		"video",
		finished.JobID,
		finished.Outputs[0].ObjectKey,
		finished.Outputs[0].DownloadURL,
		"timeline-render.mp4",
		artifactIdentity,
		s.artifactLimit(),
		outW,
		outH,
		durMs,
	)
}

func (s *Service) TranscribeResource(
	ctx context.Context,
	userID, resourceID, language, requestID, existingJobID string,
	onJobAccepted func(jobID string) error,
	onProgress func(stage string, percent int) error,
) (transcription.Result, error) {
	if s == nil || s.space == nil || s.client == nil {
		return transcription.Result{}, kernel.NewAppError(http.StatusServiceUnavailable, "云端语音转写服务尚未启用")
	}
	cred, _, err := s.space.ResolveMediaCredential(ctx, userID, "")
	if err != nil {
		return transcription.Result{}, err
	}
	res, err := s.space.LookupResource(ctx, userID, resourceID)
	if err != nil || res == nil || res.Status != model.ResourceStatusReady {
		return transcription.Result{}, kernel.BadAuthRequest("待转写素材不存在或尚未上传完成")
	}
	if !transcription.IsTranscribableMIME(res.MimeType) {
		return transcription.Result{}, kernel.BadAuthRequest("仅支持音视频文件转写")
	}
	sha := strings.ToLower(strings.TrimSpace(res.ETag))
	if len(sha) != 64 {
		return transcription.Result{}, kernel.BadAuthRequest("待转写素材缺少有效云端内容校验值")
	}

	jobID := strings.TrimSpace(existingJobID)
	lang := strings.TrimSpace(language)
	if lang == "" || strings.EqualFold(lang, "auto") {
		lang = "zh_en"
	}
	if jobID == "" {
		if onProgress != nil {
			if pErr := onProgress("提交云端语音转写…", 15); pErr != nil {
				return transcription.Result{}, pErr
			}
		}
		job, submitErr := s.client.SubmitTranscribe(ctx, cred, TranscribeRequest{
			RequestID:       boundedRequestID("asr-", requestID),
			TeamID:          cred.ActiveTeamID,
			SHA256:          sha,
			Language:        lang,
			Format:          "srt",
			DurationSeconds: durationPtrSeconds(res.DurationMs),
			OutputName:      "transcript",
		})
		if submitErr != nil {
			return transcription.Result{}, submitErr
		}
		jobID = strings.TrimSpace(job.JobID)
		if onJobAccepted != nil {
			if accErr := onJobAccepted(jobID); accErr != nil {
				return transcription.Result{}, accErr
			}
		}
	}

	finished, err := s.client.WaitForJob(ctx, cred, jobID, func(_ string, progress int64) error {
		if onProgress == nil {
			return nil
		}
		pct := 20 + int(progress)*70/100
		if pct < 20 {
			pct = 20
		}
		if pct > 90 {
			pct = 90
		}
		return onProgress("云端语音转写中…", pct)
	})
	if err != nil {
		return transcription.Result{}, err
	}
	if finished.Transcript == nil {
		return transcription.Result{}, kernel.NewAppError(http.StatusBadGateway, "云端转写未返回字幕内容")
	}
	segments := make([]transcription.Segment, 0, len(finished.Transcript.Segments))
	for _, seg := range finished.Transcript.Segments {
		if strings.TrimSpace(seg.Text) == "" {
			continue
		}
		segments = append(segments, transcription.Segment{
			StartMs: seg.StartMs,
			EndMs:   seg.EndMs,
			Text:    seg.Text,
		})
	}
	srt := finished.Transcript.SRT
	if strings.TrimSpace(srt) == "" && len(segments) > 0 {
		srt = transcription.BuildSRT(segments)
	}
	resolvedLang := strings.TrimSpace(finished.Transcript.Language)
	if resolvedLang == "" {
		resolvedLang = lang
	}
	return transcription.Result{
		Segments:                segments,
		WordTimestampsAvailable: false,
		SRT:                     srt,
		Language:                resolvedLang,
	}, nil
}
