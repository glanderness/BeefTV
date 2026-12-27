package beeftv

import (
	"context"
	"errors"
	"io"
	"net"
	"net/url"
	"strings"
	"time"
)

func (c *MediaClient) Wait(ctx context.Context, ref, kind string, legacy bool) (map[string]any, error) {
	return c.wait(ctx, ref, kind, legacy, false)
}

// Collect 与 Wait 相同，但 BeefTV 查不到这个编号时立即返回 404，交给调用方处理。
// 只给恢复路径用：那时原请求早已发出。刚发出请求时查不到可能是请求还在路上，
// 所以生成过程仍用 Wait。
func (c *MediaClient) Collect(ctx context.Context, ref, kind string, legacy bool) (map[string]any, error) {
	return c.wait(ctx, ref, kind, legacy, true)
}

var (
	mediaPollInterval              = 2500 * time.Millisecond
	mediaReconcilePollInterval     = 10 * time.Second
	mediaWaitMaxBackoff            = 30 * time.Second
	mediaWaitMaxNotFoundMisses     = 6
	mediaWaitMaxNonTransientErrors = 6
	mediaWaitAuthSwitchGrace       = 2 * time.Second
	mediaWaitAuthPendingMax        = 2 * time.Minute
)

func isTransientMediaQueryError(err error) bool {
	if err == nil {
		return false
	}
	var httpErr *MediaHTTPError
	if errors.As(err, &httpErr) {
		return !IsDefiniteMediaRejection(err)
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return urlErr.Err != nil && !errors.Is(urlErr.Err, context.Canceled)
	}
	return false
}

func mediaWaitDelay(consecutiveMissing, consecutiveErrors int) time.Duration {
	base := mediaPollInterval
	if base <= 0 {
		base = 2500 * time.Millisecond
	}
	misses := max(consecutiveMissing, consecutiveErrors)
	if misses <= 1 {
		return base
	}
	delay := base * time.Duration(1<<min(misses-1, 4))
	if mediaWaitMaxBackoff > 0 && delay > mediaWaitMaxBackoff {
		return mediaWaitMaxBackoff
	}
	return delay
}

func mediaWaitDelayForTask(task MediaTask, err error, consecutiveMissing, consecutiveErrors int) time.Duration {
	if err == nil && task.Status == "unknown" && (task.ReconcilePending || task.ReconcileDeadline != nil) {
		if mediaPollInterval >= time.Second && mediaReconcilePollInterval > mediaPollInterval {
			return mediaReconcilePollInterval
		}
	}
	return mediaWaitDelay(consecutiveMissing, consecutiveErrors)
}

func (c *MediaClient) wait(ctx context.Context, ref, kind string, legacy, stopWhenMissing bool) (map[string]any, error) {
	startedAt := time.Now()
	consecutiveMissing := 0
	consecutiveErrors := 0
	consecutiveNonTransientErrors := 0
	for {
		task, err := c.Query(ctx, ref, kind)
		if err == nil {
			consecutiveMissing = 0
			consecutiveErrors = 0
			consecutiveNonTransientErrors = 0
			switch task.Status {
			case "completed":
				return c.Result(ctx, task, legacy)
			case "failed":
				return nil, task.failure()
			}
		} else if IsMediaTaskNotFound(err) {
			consecutiveMissing++
			consecutiveErrors = 0
			consecutiveNonTransientErrors = 0
			if stopWhenMissing || (mediaWaitMaxNotFoundMisses > 0 && consecutiveMissing >= mediaWaitMaxNotFoundMisses) {
				return nil, err
			}
		} else if IsMediaTaskAuthError(err) {
			consecutiveNonTransientErrors = 0
			if c.refreshOnAuthRejection(ctx) {
				consecutiveErrors = 0
				consecutiveMissing = 0
				continue
			}
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			var authErr *MediaTaskAuthError
			if c.AuthAccountHint != nil && errors.As(err, &authErr) {
				authErr.TaskAccountEmail, authErr.CurrentAccountEmail = c.AuthAccountHint(ctx)
			}
			return nil, err
		} else {
			consecutiveErrors++
			consecutiveMissing = 0
			if isTransientMediaQueryError(err) {
				consecutiveNonTransientErrors = 0
			} else {
				consecutiveNonTransientErrors++
				if mediaWaitMaxNonTransientErrors > 0 && consecutiveNonTransientErrors >= mediaWaitMaxNonTransientErrors {
					return nil, err
				}
			}
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if c.Poll != nil {
			if err = c.Poll(ctx); err != nil {
				return nil, err
			}
		} else {
			delay := mediaWaitDelayForTask(task, err, consecutiveMissing, consecutiveErrors)
			if err == nil && consecutiveMissing == 0 && consecutiveErrors == 0 && mediaPollInterval >= time.Second {
				elapsed := time.Since(startedAt)
				if elapsed >= 10*time.Minute && delay < 20*time.Second {
					delay = 20 * time.Second
				} else if elapsed >= 2*time.Minute && delay < 10*time.Second {
					delay = 10 * time.Second
				}
			}
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
		}
	}
}

func normalizeManagedOrigin(raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	return strings.TrimSuffix(trimmed, "/v1")
}

func (c *MediaClient) refreshOnAuthRejection(ctx context.Context) bool {
	if c.RefreshCredential == nil {
		return false
	}
	deadline := time.Now().Add(mediaWaitAuthPendingMax)
	switchGraceUsed := false
	for {
		nextBase, nextKey, status := c.RefreshCredential(ctx, c.BaseURL, c.APIKey)
		switch status {
		case CredentialRefreshUpdated:
			sameKey := nextKey == c.APIKey
			sameBase := nextBase == "" || strings.EqualFold(normalizeManagedOrigin(nextBase), normalizeManagedOrigin(c.BaseURL))
			if nextKey == "" || (sameKey && sameBase) {
				return false
			}
			if nextBase != "" {
				c.BaseURL = nextBase
			}
			c.APIKey = nextKey
			return true
		case CredentialRefreshPending:
			switchGraceUsed = true
			if !time.Now().Before(deadline) || ctx.Err() != nil {
				return false
			}
			if !c.waitAuthRefreshStep(ctx, mediaPollInterval) {
				return false
			}
		default:
			if switchGraceUsed || mediaWaitAuthSwitchGrace <= 0 || ctx.Err() != nil {
				return false
			}
			switchGraceUsed = true
			if !c.waitAuthRefreshStep(ctx, mediaWaitAuthSwitchGrace) {
				return false
			}
		}
	}
}

func (c *MediaClient) waitAuthRefreshStep(ctx context.Context, wait time.Duration) bool {
	if wait <= 0 {
		wait = 2500 * time.Millisecond
	}
	timer := time.NewTimer(wait)
	select {
	case <-ctx.Done():
		timer.Stop()
		return false
	case <-timer.C:
		if c.Poll != nil {
			return c.Poll(ctx) == nil
		}
		return true
	}
}

func (t MediaTask) failure() error {
	var billingState string
	if t.BillingState != nil {
		billingState = strings.TrimSpace(*t.BillingState)
	}
	var usageState string
	if t.UsageState != nil {
		usageState = strings.TrimSpace(*t.UsageState)
	}
	var chargedQuota *int64
	if t.ChargedQuota != nil {
		value := *t.ChargedQuota
		chargedQuota = &value
	}
	if t.Error != nil {
		err := *t.Error
		if err.TaskID == "" {
			err.TaskID = t.TaskID
		}
		err.BillingState = billingState
		err.UsageState = usageState
		err.ChargedQuota = chargedQuota
		return &err
	}
	return &MediaTaskError{
		Code:         "media_task_failed",
		Category:     "upstream",
		TaskID:       t.TaskID,
		Message:      "媒体生成失败，请保留原任务查询结算",
		BillingState: billingState,
		UsageState:   usageState,
		ChargedQuota: chargedQuota,
	}
}
