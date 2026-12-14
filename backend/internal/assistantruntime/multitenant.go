package assistantruntime

import (
	"context"
	"net/http"
	"strings"
)

const (
	TenantKeyHeader             = "X-Beeftv-Tenant-Key"
	ForwardUserIDHeader         = "X-Beeftv-User-Id"
	ForwardTeamIDHeader         = "X-Beeftv-Team-Id"
	ForwardWebSessionTokenHeader = "X-Beeftv-Web-Session-Token"
)

type TenantForwardContext struct {
	TenantKey       string
	UserID          string
	TeamID          string
	WebSessionToken string
}

type tenantForwardContextKey struct{}

// WithTenantForwardContext binds per-request multi-tenant identity headers onto ctx
// so Host.NewChildRequest forwards them to multi-tenant agent-host without globals.
func WithTenantForwardContext(ctx context.Context, forward TenantForwardContext) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	forward.TenantKey = strings.TrimSpace(forward.TenantKey)
	forward.UserID = strings.TrimSpace(forward.UserID)
	forward.TeamID = strings.TrimSpace(forward.TeamID)
	forward.WebSessionToken = strings.TrimSpace(forward.WebSessionToken)
	return context.WithValue(ctx, tenantForwardContextKey{}, forward)
}

// TenantForwardContextFromContext extracts per-request tenant forwarding metadata.
func TenantForwardContextFromContext(ctx context.Context) (TenantForwardContext, bool) {
	if ctx == nil {
		return TenantForwardContext{}, false
	}
	v, ok := ctx.Value(tenantForwardContextKey{}).(TenantForwardContext)
	if !ok || strings.TrimSpace(v.TenantKey) == "" {
		return TenantForwardContext{}, false
	}
	return v, true
}

func applyTenantForwardHeaders(req *http.Request, forward TenantForwardContext) {
	if req == nil {
		return
	}
	if tk := strings.TrimSpace(forward.TenantKey); tk != "" {
		req.Header.Set(TenantKeyHeader, tk)
	}
	if uid := strings.TrimSpace(forward.UserID); uid != "" {
		req.Header.Set(ForwardUserIDHeader, uid)
	}
	if tid := strings.TrimSpace(forward.TeamID); tid != "" {
		req.Header.Set(ForwardTeamIDHeader, tid)
	}
	if tok := strings.TrimSpace(forward.WebSessionToken); tok != "" {
		req.Header.Set(ForwardWebSessionTokenHeader, tok)
	}
}
