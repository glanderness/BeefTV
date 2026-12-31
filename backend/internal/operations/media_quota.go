package operations

import (
	"encoding/json"
	"strings"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/model"
)

func registerMediaQuotaOp(r *Registry) {
	r.Register(Op{
		ID:              "media.quota",
		Category:        "media",
		ReadOnly:        true,
		AssistantCanvas: true,
		Scope:           ScopeWorkspaceRead,
		Summary:         "查询当前空间本月云端媒体处理赠送分钟数额度、已用时长与超额费率",
		Params:          json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{}}`),
		Handler:         opMediaQuota,
	})
}

func opMediaQuota(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct{}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	provider, ok := ctx.MediaDeriver.(interface {
		CloudMedia() localasset.CloudMediaBackend
	})
	if !ok || provider == nil || provider.CloudMedia() == nil {
		return map[string]any{
			"available": false,
			"mode":      "desktop",
			"reason":    "desktop_local_media",
			"message":   "当前处于桌面端模式，本地渲染、剪辑、拆分与转写默认在本机免费执行，无需查询云端媒体配额",
		}, nil
	}
	quota, err := provider.CloudMedia().GetQuota(ctx.Context, ctx.UserID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return map[string]any{
		"available": true,
		"mode":      "cloud",
		"quota":     quota,
	}, nil
}

func webCloudMediaTargetDigest(opName, canvasID, targetKey string) string {
	return ComputeApprovalTargetDigest(strings.TrimSpace(opName), canvasID, nil, map[string]any{
		"target": strings.TrimSpace(targetKey),
	})
}

// acquireWebCloudMediaPermit enforces ProductionMandate / single-call owner
// approval when an assistant executes a paid Tencent MPS operation in ProfileWeb.
func acquireWebCloudMediaPermit(ctx *Context, canvasID, opName, targetKey string) (*paidSyncPermit, error) {
	if !IsWebMode() || ctx == nil || ctx.Caller.Kind != CallerAssistant {
		return nil, nil
	}
	if ctx.DB() == nil {
		return nil, PreconditionFailed("approval_required", "网页版云端媒体处理需要用户批准或有效制作预算包授权", map[string]any{
			"kind":   model.MandateKindCloudMedia,
			"reason": "no_active_mandate",
		})
	}
	return acquirePaidSyncPermit(ctx, canvasID, model.MandateKindCloudMedia, opName, webCloudMediaTargetDigest(opName, canvasID, targetKey))
}
