package cloudmedia

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

const (
	mediaAPIPathPrefix      = "/v1/beeftv/media"
	defaultAPITimeout       = 45 * time.Second
	maxAPIResponseBodyBytes = 16 << 20
	maxConsecutivePollErrs  = 5
)

// Client speaks the remote /v1/beeftv/media/* JSON API exposed by PR-W2.
type Client struct {
	httpClient          *http.Client
	allowUnsafeTestURLs bool
	pollIntervals       []time.Duration
}

// ClientOption customizes HTTP transport or test polling cadence.
type ClientOption func(*Client)

// WithAllowUnsafeTestURLs permits loopback HTTP origins in tests.
func WithAllowUnsafeTestURLs(allow bool) ClientOption {
	return func(c *Client) {
		c.allowUnsafeTestURLs = allow
	}
}

// WithPollIntervals overrides the default polling backoff schedule (1s->2s->3s->5s).
func WithPollIntervals(intervals ...time.Duration) ClientOption {
	return func(c *Client) {
		if len(intervals) > 0 {
			c.pollIntervals = append([]time.Duration(nil), intervals...)
		}
	}
}

// NewClient constructs an outbound-validated /v1/beeftv/media HTTP client.
func NewClient(httpClient *http.Client, opts ...ClientOption) *Client {
	if httpClient == nil {
		httpClient = outbound.OutboundHTTPClient(defaultAPITimeout)
		httpClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}
	}
	c := &Client{
		httpClient:    httpClient,
		pollIntervals: []time.Duration{time.Second, 2 * time.Second, 3 * time.Second, 5 * time.Second},
	}
	for _, opt := range opts {
		if opt != nil {
			opt(c)
		}
	}
	return c
}

type apiEnvelope struct {
	Success bool            `json:"success"`
	Code    json.RawMessage `json:"code"`
	Message string          `json:"message"`
	Msg     string          `json:"msg"`
	Data    json.RawMessage `json:"data"`
}

func (e apiEnvelope) errorCode() string {
	raw := bytes.TrimSpace(e.Code)
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return strings.TrimSpace(s)
	}
	return strings.Trim(string(raw), `"`)
}

func (e apiEnvelope) errorMessage(fallback string) string {
	if m := strings.TrimSpace(e.Message); m != "" {
		return m
	}
	if m := strings.TrimSpace(e.Msg); m != "" {
		return m
	}
	return fallback
}

func (c *Client) normalizeMediaBaseURL(origin string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(origin), "/")
	if trimmed == "" {
		return "", cloudsync.ErrNotConnected()
	}
	if c == nil || !c.allowUnsafeTestURLs {
		if _, err := outbound.ValidateOutboundURL(trimmed); err != nil {
			return "", kernel.BadAuthRequest("云端媒体服务地址无效或不可用")
		}
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return "", kernel.NewAppError(http.StatusBadRequest, "云端媒体服务地址无效")
	}
	p := strings.TrimRight(parsed.Path, "/")
	if strings.HasSuffix(strings.ToLower(p), "/v1") {
		p = p[:len(p)-3]
	}
	parsed.Path = p + mediaAPIPathPrefix
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return strings.TrimRight(parsed.String(), "/"), nil
}

func (c *Client) doJSON(ctx context.Context, cred beeftv.Credential, method, relPath string, reqBody any, out any) error {
	if ctx == nil {
		ctx = context.Background()
	}
	base, err := c.normalizeMediaBaseURL(cred.BaseURL)
	if err != nil {
		return err
	}
	if strings.TrimSpace(cred.APIKey) == "" {
		return cloudsync.ErrNotConnected()
	}
	var bodyReader io.Reader
	if reqBody != nil {
		rawBody, marshalErr := json.Marshal(reqBody)
		if marshalErr != nil {
			return fmt.Errorf("编码云端媒体请求失败: %w", marshalErr)
		}
		bodyReader = bytes.NewReader(rawBody)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+relPath, bodyReader)
	if err != nil {
		return fmt.Errorf("构造云端媒体请求失败: %w", err)
	}
	outbound.ApplyDefaultOutboundHeaders(req)
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(cred.APIKey))
	req.Header.Set("Accept", "application/json")
	if teamID := strings.TrimSpace(cred.ActiveTeamID); teamID != "" {
		req.Header.Set(beeftv.TeamIDHeader, teamID)
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return &kernel.AppError{
			Status:  http.StatusBadGateway,
			Code:    http.StatusBadGateway,
			Reason:  "media_network_error",
			Message: "无法连接云端媒体处理服务，请稍后重试",
			Cause:   err,
		}
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAPIResponseBodyBytes+1))
	if err != nil {
		return &kernel.AppError{
			Status:  http.StatusBadGateway,
			Code:    http.StatusBadGateway,
			Reason:  "media_network_error",
			Message: "读取云端媒体服务响应失败，请重试",
			Cause:   err,
		}
	}
	if int64(len(raw)) > maxAPIResponseBodyBytes {
		return kernel.NewAppError(http.StatusBadGateway, "云端媒体服务响应体积超出限制")
	}

	var env apiEnvelope
	parseErr := json.Unmarshal(raw, &env)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || (parseErr == nil && !env.Success) {
		return mapMediaAPIError(resp.StatusCode, env, parseErr)
	}
	if parseErr != nil {
		return kernel.NewAppError(http.StatusBadGateway, "云端媒体服务返回了无效响应")
	}
	if out != nil && len(bytes.TrimSpace(env.Data)) > 0 && !bytes.Equal(bytes.TrimSpace(env.Data), []byte("null")) {
		if err := json.Unmarshal(env.Data, out); err != nil {
			return fmt.Errorf("解析云端媒体响应失败: %w", err)
		}
	}
	return nil
}

func mapMediaAPIError(status int, env apiEnvelope, parseErr error) error {
	code := ""
	msg := ""
	if parseErr == nil {
		code = env.errorCode()
		msg = env.errorMessage("")
	}
	if status < 400 || status > 599 {
		status = http.StatusBadGateway
	}
	if msg == "" {
		msg = fmt.Sprintf("云端媒体处理失败（HTTP %d）", status)
	}
	reason := kernel.ErrorReason(code)
	if reason == "" {
		reason = kernel.ReasonForStatus(status)
	}
	return &kernel.AppError{
		Status:  status,
		Code:    status,
		Reason:  reason,
		Message: msg,
	}
}

func (c *Client) SubmitCompose(ctx context.Context, cred beeftv.Credential, req ComposeRequest) (*JobResponse, error) {
	req.TeamID = strings.TrimSpace(cred.ActiveTeamID)
	var out JobResponse
	if err := c.doJSON(ctx, cred, http.MethodPost, "/compose", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) SubmitEdit(ctx context.Context, cred beeftv.Credential, req EditRequest) (*JobResponse, error) {
	req.TeamID = strings.TrimSpace(cred.ActiveTeamID)
	var out JobResponse
	if err := c.doJSON(ctx, cred, http.MethodPost, "/edit", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) SubmitTranscribe(ctx context.Context, cred beeftv.Credential, req TranscribeRequest) (*JobResponse, error) {
	req.TeamID = strings.TrimSpace(cred.ActiveTeamID)
	var out JobResponse
	if err := c.doJSON(ctx, cred, http.MethodPost, "/transcribe", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) GetJob(ctx context.Context, cred beeftv.Credential, jobID string) (*JobResponse, error) {
	var out JobResponse
	if err := c.doJSON(ctx, cred, http.MethodGet, "/jobs/"+url.PathEscape(strings.TrimSpace(jobID)), nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) GetQuota(ctx context.Context, cred beeftv.Credential) (*localasset.CloudMediaQuota, error) {
	var out localasset.CloudMediaQuota
	if err := c.doJSON(ctx, cred, http.MethodGet, "/quota", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func isRetryablePollError(err error) bool {
	if err == nil {
		return false
	}
	var appErr *kernel.AppError
	if ok := asAppError(err, &appErr); ok && appErr != nil {
		return appErr.Status == http.StatusTooManyRequests || appErr.Status >= 500
	}
	return false
}

// WaitForJob polls GET /v1/beeftv/media/jobs/:job_id until the MPS job reaches a
// terminal state, tolerating transient 5xx/network glitches and honoring ctx cancellation.
func (c *Client) WaitForJob(ctx context.Context, cred beeftv.Credential, jobID string, onProgress func(status string, progress int64) error) (*JobResponse, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	cleanID := strings.TrimSpace(jobID)
	if cleanID == "" {
		return nil, kernel.BadAuthRequest("缺少云端媒体任务编号")
	}
	intervals := c.pollIntervals
	if len(intervals) == 0 {
		intervals = []time.Duration{time.Second, 2 * time.Second, 3 * time.Second, 5 * time.Second}
	}
	step := 0
	consecutiveErrs := 0

	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		job, err := c.GetJob(ctx, cred, cleanID)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if isRetryablePollError(err) && consecutiveErrs < maxConsecutivePollErrs {
				consecutiveErrs++
				delay := intervals[min(step, len(intervals)-1)]
				if err := sleepWithContext(ctx, delay); err != nil {
					return nil, err
				}
				continue
			}
			return nil, err
		}
		consecutiveErrs = 0
		switch strings.ToLower(strings.TrimSpace(job.Status)) {
		case JobStatusSucceeded:
			if strings.TrimSpace(job.JobID) == "" {
				job.JobID = cleanID
			}
			if onProgress != nil {
				if pErr := onProgress(job.Status, 100); pErr != nil {
					return nil, pErr
				}
			}
			return job, nil
		case JobStatusFailed:
			msg := strings.TrimSpace(job.ErrorMessage)
			if msg == "" {
				msg = "云端媒体处理失败"
			}
			reason := kernel.ErrorReason(strings.TrimSpace(job.ErrorCode))
			if reason == "" {
				reason = "mps_job_failed"
			}
			return nil, &kernel.AppError{
				Status:  http.StatusBadGateway,
				Code:    http.StatusBadGateway,
				Reason:  reason,
				Message: msg,
			}
		default:
			if onProgress != nil {
				if pErr := onProgress(job.Status, job.Progress); pErr != nil {
					return nil, pErr
				}
			}
		}
		delay := intervals[min(step, len(intervals)-1)]
		step++
		if err := sleepWithContext(ctx, delay); err != nil {
			return nil, err
		}
	}
}

func sleepWithContext(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
