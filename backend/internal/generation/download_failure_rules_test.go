package generation_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

func TestDownloadFailuresPreserveSpecificCategories(t *testing.T) {
	cases := []struct {
		name     string
		cause    error
		category generation.FailureCategory
		contains string
	}{
		{
			name:     "download 404 stays download_failed instead of model_missing",
			cause:    &outbound.HTTPStatusError{StatusCode: 404, Message: "远程资源下载失败：404 Not Found"},
			category: generation.CategoryDownloadFailed,
			contains: "生成结果下载失败",
		},
		{
			name:     "download 502 keeps provider_unavailable",
			cause:    &outbound.HTTPStatusError{StatusCode: 502, Message: "远程资源下载失败：502 Bad Gateway"},
			category: generation.CategoryProviderUnavailable,
			contains: "不要重新生成",
		},
		{
			name:     "download 401 keeps auth",
			cause:    &outbound.HTTPStatusError{StatusCode: 401, Message: "远程资源下载失败：401 Unauthorized"},
			category: generation.CategoryAuth,
			contains: "不要重新生成",
		},
		{
			name:     "download timeout keeps timeout",
			cause:    context.DeadlineExceeded,
			category: generation.CategoryTimeout,
			contains: "不要立即重新提交",
		},
		{
			name:     "download 429 keeps throttled",
			cause:    &outbound.HTTPStatusError{StatusCode: 429, Message: "远程资源下载失败：429 Too Many Requests"},
			category: generation.CategoryThrottled,
			contains: "不要重新生成",
		},
		{
			name:     "download 413 keeps input_too_large with retrieval guidance",
			cause:    &outbound.HTTPStatusError{StatusCode: 413, Message: "远程资源下载失败：413 Request Entity Too Large"},
			category: generation.CategoryInputTooLarge,
			contains: "不要重新生成",
		},
		{
			name:     "download inaccessible result keeps input_inaccessible",
			cause:    generation.RequestPreparationError{Cause: generation.PreparationUserError{Category: generation.CategoryInputInaccessible, Reason: "本地素材文件无法读取", Action: "请重新导入素材后重试"}},
			category: generation.CategoryInputInaccessible,
			contains: "继续取回原结果",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			failure := generation.ClassifyTaskFailure(generation.VideoDownloadError{TaskID: "task-download-1", Cause: tc.cause})
			if failure.Category != tc.category {
				t.Fatalf("category = %s, want %s (failure=%+v)", failure.Category, tc.category, failure)
			}
			if !failure.Uncertain || !failure.BlocksAutomaticRetry() {
				t.Fatalf("download failure must stay uncertain and block automatic retry: %+v", failure)
			}
			if failure.TaskID != "task-download-1" {
				t.Fatalf("task id = %q", failure.TaskID)
			}
			if message := failure.UserMessage(); !strings.Contains(message, tc.contains) {
				t.Fatalf("user message = %q, want %q", message, tc.contains)
			}
		})
	}
}

func TestRawOutboundDownloadStatusDoesNotBecomeModelMissing(t *testing.T) {
	failure := generation.ClassifyError(&outbound.HTTPStatusError{StatusCode: 404, Message: "远程资源下载失败：404 Not Found"})
	if failure.Category != generation.CategoryDownloadFailed || !failure.Uncertain {
		t.Fatalf("404 download status = %+v, want uncertain download_failed", failure)
	}
	serverFailure := generation.ClassifyError(&outbound.HTTPStatusError{StatusCode: 503, Message: "远程资源下载失败：503 Service Unavailable"})
	if serverFailure.Category != generation.CategoryProviderUnavailable {
		t.Fatalf("503 download status = %+v, want provider_unavailable", serverFailure)
	}
}

func TestDownloadErrorWrappingAppErrorStaysDownloadFailure(t *testing.T) {
	cause := &kernel.AppError{Status: 502, Code: 502, Reason: kernel.ReasonBadGateway, Message: outbound.ResumableConnectionDropMessage, Retryable: true}
	failure := generation.ClassifyTaskFailure(generation.VideoDownloadError{TaskID: "task-drop-1", Cause: cause})
	if failure.Category != generation.CategoryDownloadFailed || !failure.Uncertain || failure.TaskID != "task-drop-1" {
		t.Fatalf("connection drop app error = %+v, want uncertain download_failed with task id", failure)
	}
}

func TestManagedMediaHTTPDownloadStatusDoesNotLeakModelMissingCopy(t *testing.T) {
	for _, status := range []int{404, 402, 410} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			cause := &beeftv.MediaHTTPError{StatusCode: status, TaskError: beeftv.MediaTaskError{Message: "远程资源下载失败"}}
			failure := generation.ClassifyTaskFailure(generation.VideoDownloadError{TaskID: "task-managed-download", Cause: cause})
			if failure.Category != generation.CategoryDownloadFailed || !failure.Uncertain || failure.TaskID != "task-managed-download" {
				t.Fatalf("managed %d download = %+v, want uncertain download_failed with task id", status, failure)
			}
			msg := failure.UserMessage()
			if strings.Contains(msg, "模型或接口不可用") || strings.Contains(msg, "检查模型名称") || strings.Contains(msg, "额度") {
				t.Fatalf("managed %d download leaks unrelated copy: %q", status, msg)
			}
			if !strings.Contains(msg, "生成结果下载失败") {
				t.Fatalf("managed %d download message = %q, want 生成结果下载失败", status, msg)
			}
		})
	}
}
