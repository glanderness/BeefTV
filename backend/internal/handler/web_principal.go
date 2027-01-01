package handler

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"path"
	"strings"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/webauth"
	"infinite-canvas/backend/internal/workspace"

	"github.com/gin-gonic/gin"
)

const (
	webModeGinKey        = "canvas.web.mode"
	webPrincipalGinKey   = "canvas.web.principal"
	agentHostTokenHeader = "X-Beeftv-Agent-Token"
	webRuntimeAuthHeader = "X-Beeftv-Runtime-Auth"
)

type WebPrincipal struct {
	User                *model.User
	Session             *webauth.AuthenticatedSession
	RawSessionToken     string
	Credential          beeftv.Credential
	EffectiveTeamID     string
	TenantKey           string
	IsAgentHostCallback bool
}

// MarkWebMode marks the Gin request as running inside ProfileWeb.
func MarkWebMode() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Set(webModeGinKey, true)
		c.Next()
	}
}

func IsWebModeRequest(c *gin.Context) bool {
	if c == nil {
		return false
	}
	v, ok := c.Get(webModeGinKey)
	if ok {
		b, _ := v.(bool)
		return b
	}
	if deps, okDeps := runtimeDependencies(c); okDeps && deps.WebMode {
		return true
	}
	return false
}

func WithWebPrincipal(c *gin.Context, p *WebPrincipal) {
	if c == nil || p == nil {
		return
	}
	c.Set(webPrincipalGinKey, p)
	c.Set(webModeGinKey, true)
}

func WebPrincipalFromContext(c *gin.Context) (*WebPrincipal, bool) {
	if c == nil {
		return nil, false
	}
	val, exists := c.Get(webPrincipalGinKey)
	if !exists {
		return nil, false
	}
	p, ok := val.(*WebPrincipal)
	return p, ok && p != nil && p.User != nil
}

func IsVerifiedWebAgentHostCallback(c *gin.Context) bool {
	p, ok := WebPrincipalFromContext(c)
	return ok && p.IsAgentHostCallback
}

func allowWebAuthenticatedRequest(c *gin.Context) bool {
	if IsWebModeRequest(c) {
		_, ok := WebPrincipalFromContext(c)
		return ok
	}
	return isLoopbackRequest(c.Request)
}

func allowAssistantRuntimeOrigin(c *gin.Context) bool {
	if IsWebModeRequest(c) {
		return IsVerifiedWebAgentHostCallback(c)
	}
	return isLoopbackRequest(c.Request)
}

// WebAuthMiddleware authenticates browser sessions (`beeftv_web_session` cookie)
// and internal multi-tenant `agent-host` callbacks (`X-Beeftv-Agent-Token` +
// `X-Beeftv-Web-Session-Token`), enforces CSRF same-origin rules and web
// entitlement gates, and binds per-request workspace & BeefTV credentials onto ctx.
func WebAuthMiddleware(svc *webauth.Service, agentHostToken, dataDir string) gin.HandlerFunc {
	allowedOrigins := map[string]struct{}{}
	beefOrigin := beeftv.ProductionOrigin
	allowLoopbackHTTP := false
	if svc != nil {
		cfg := svc.Config()
		allowedOrigins = cfg.AllowedOriginSet()
		beefOrigin = cfg.BeefTVOrigin
		allowLoopbackHTTP = cfg.AllowLoopbackHTTP
	}

	return func(c *gin.Context) {
		c.Set(webModeGinKey, true)
		cleanPath := path.Clean("/" + strings.TrimSpace(c.Request.URL.Path))

		// 1. Verified internal agent-host -> Go callbacks (/api/ops*, /api/assistant/runtime/*).
		if strings.TrimSpace(c.GetHeader(agentHostTokenHeader)) != "" && isAgentHostCallbackPath(cleanPath) {
			if agentHostToken == "" || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(c.GetHeader(agentHostTokenHeader))), []byte(agentHostToken)) != 1 {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "invalid_agent_token", "msg": "助手宿主凭据无效"})
				return
			}
			rawSess := strings.TrimSpace(c.GetHeader(assistantruntime.ForwardWebSessionTokenHeader))
			hdrUserID := strings.TrimSpace(c.GetHeader(assistantruntime.ForwardUserIDHeader))
			if rawSess == "" || hdrUserID == "" {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "missing_tenant_session", "msg": "缺少多租户会话转发凭据"})
				return
			}
			auth, err := svc.AuthenticateCallbackToken(c.Request.Context(), rawSess)
			if err != nil || auth.UserID != hdrUserID {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "invalid_tenant_session", "msg": "租户会话校验失败或已失效"})
				return
			}
			if !auth.View.WebAccessEnabled {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "web_membership_required", "msg": webauth.ErrWebMembershipRequired.Error()})
				return
			}
			teamHeader := strings.TrimSpace(c.GetHeader(assistantruntime.ForwardTeamIDHeader))
			if teamHeader == "" {
				teamHeader = strings.TrimSpace(c.GetHeader(webauth.TeamIDHeader))
			}
			effTeamID, teamErr := svc.ResolveEffectiveTeamID(auth, teamHeader)
			if teamErr != nil {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "sync_team_access_denied", "msg": teamErr.Error()})
				return
			}
			bindAuthenticatedWebRequest(c, auth, rawSess, beefOrigin, effTeamID, dataDir, true)
			c.Next()
			return
		}

		// 2. CSRF origin validation on all state-changing browser requests.
		if isMutatingHTTPMethod(c.Request.Method) && !isExemptCSRFPath(cleanPath) {
			if reason, msg, okOrigin := validateBrowserMutationOrigin(c.Request, allowedOrigins, allowLoopbackHTTP); !okOrigin {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": reason, "msg": msg})
				return
			}
		}

		// 3. Try authenticating browser cookie if present.
		rawCookie, _ := c.Cookie(webauth.SessionCookieName)
		rawCookie = strings.TrimSpace(rawCookie)
		isPublic := isWebPublicRoute(c.Request.Method, cleanPath)

		if rawCookie == "" {
			if isPublic {
				c.Next()
				return
			}
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"code": http.StatusUnauthorized, "reason": "unauthenticated", "msg": "请先登录 BeefTV 账号"})
			return
		}

		auth, authErr := svc.AuthenticateSession(c.Request.Context(), rawCookie, false)
		if authErr != nil {
			if isPublic {
				c.Next()
				return
			}
			if errors.Is(authErr, webauth.ErrWebBetaInviteOnly) {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "web_beta_invite_only", "msg": authErr.Error()})
				return
			}
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"code": http.StatusUnauthorized, "reason": "unauthenticated", "msg": "登录会话已失效，请重新登录"})
			return
		}

		effTeamID, teamErr := svc.ResolveEffectiveTeamID(auth, c.GetHeader(webauth.TeamIDHeader))
		if teamErr != nil {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "sync_team_access_denied", "msg": teamErr.Error()})
			return
		}

		// 4. Web entitlement gate (accounts without web access can inspect/upgrade via upgrade allowlist only).
		if !auth.View.WebAccessEnabled && !isPublic && !isWebFreeUpgradeAllowlisted(cleanPath) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"code":    http.StatusForbidden,
				"reason":  "web_membership_required",
				"msg":     webauth.ErrWebMembershipRequired.Error(),
				"plan":    auth.View.PlanCode,
				"upgrade": true,
			})
			return
		}

		bindAuthenticatedWebRequest(c, auth, rawCookie, beefOrigin, effTeamID, dataDir, false)
		c.Next()
	}
}

func bindAuthenticatedWebRequest(
	c *gin.Context,
	auth *webauth.AuthenticatedSession,
	rawToken string,
	beefOrigin string,
	effectiveTeamID string,
	dataDir string,
	isAgentHost bool,
) {
	user := &model.User{
		ID:          auth.UserID,
		Username:    auth.View.Username,
		DisplayName: auth.View.DisplayName,
		Role:        model.UserRoleUser,
		Status:      model.UserStatusActive,
	}
	cred := beeftv.Credential{
		APIKey:       auth.AccessToken,
		BaseURL:      strings.TrimRight(strings.TrimSpace(beefOrigin), "/"),
		AccountID:    auth.UserID,
		AccountEmail: auth.View.AccountEmail,
		TokenID:      webauth.CredentialTokenID(auth.TokenID, auth.UserID),
		ActiveTeamID: effectiveTeamID,
	}
	tenantKey := webauth.EffectiveTenantKey(auth.UserID, effectiveTeamID)
	WithWebPrincipal(c, &WebPrincipal{
		User:                user,
		Session:             auth,
		RawSessionToken:     rawToken,
		Credential:          cred,
		EffectiveTeamID:     effectiveTeamID,
		TenantKey:           tenantKey,
		IsAgentHostCallback: isAgentHost,
	})
	c.Set(workspaceContextKey, workspace.Context{
		ID:      auth.UserID,
		DataDir: dataDir,
	})
	ctx := beeftv.WithRequestCredential(c.Request.Context(), cred)
	ctx = assistantruntime.WithTenantForwardContext(ctx, assistantruntime.TenantForwardContext{
		TenantKey:       tenantKey,
		UserID:          auth.UserID,
		TeamID:          effectiveTeamID,
		WebSessionToken: rawToken,
	})
	c.Request = c.Request.WithContext(ctx)
}

func isAgentHostCallbackPath(path string) bool {
	return path == "/api/ops" ||
		strings.HasPrefix(path, "/api/ops/") ||
		strings.HasPrefix(path, "/api/assistant/runtime/")
}

func isWebPublicRoute(method, path string) bool {
	switch path {
	case "/api/health/live", "/api/health/startup", "/api/health/ready", "/api/health",
		"/api/system/version", "/api/features", "/api/workspace/bootstrap",
		"/api/web-auth/login", "/api/web-auth/callback", "/api/web-auth/me",
		"/api/web-auth/methods", "/api/web-auth/direct-login":
		return true
	}
	if method == http.MethodPost && path == "/api/web-auth/logout" {
		return true
	}
	if method == http.MethodGet && path == "/api/openapi.yaml" {
		return true
	}
	if method == http.MethodGet && path == "/api/beeftv/showcase" {
		return true
	}
	if method == http.MethodGet && strings.HasPrefix(path, "/api/public/appearance") {
		return true
	}
	return false
}

func isWebFreeUpgradeAllowlisted(path string) bool {
	return strings.HasPrefix(path, "/api/web-auth/") ||
		strings.HasPrefix(path, "/api/beeftv/membership") ||
		strings.HasPrefix(path, "/api/beeftv/connection/topup") ||
		path == "/api/beeftv/connection"
}

func isExemptCSRFPath(_ string) bool {
	return false
}

func isMutatingHTTPMethod(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

func validateBrowserMutationOrigin(r *http.Request, allowed map[string]struct{}, allowLoopbackHTTP bool) (string, string, bool) {
	secSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")))
	if secSite == "cross-site" {
		return "csrf_origin_forbidden", "拒绝跨站写请求", false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin != "" {
		norm, err := webauth.NormalizeWebOrigin(origin, allowLoopbackHTTP)
		if err != nil {
			return "csrf_origin_forbidden", "请求来源不在白名单内", false
		}
		if _, ok := allowed[norm]; !ok {
			return "csrf_origin_forbidden", "请求来源不在白名单内", false
		}
		return "", "", true
	}
	ref := strings.TrimSpace(r.Header.Get("Referer"))
	if ref != "" {
		parsed, err := url.Parse(ref)
		if err == nil && parsed.Scheme != "" && parsed.Host != "" {
			norm, nErr := webauth.NormalizeWebOrigin(parsed.Scheme+"://"+parsed.Host, allowLoopbackHTTP)
			if nErr == nil {
				if _, ok := allowed[norm]; ok {
					return "", "", true
				}
			}
		}
		return "csrf_origin_forbidden", "Referer 来源不在白名单内", false
	}
	// If neither Origin nor Referer is present, allow only strict SameSite Sec-Fetch-Site.
	if secSite == "same-origin" {
		return "", "", true
	}
	return "csrf_origin_forbidden", "写请求缺少同源校验头 Origin", false
}

func resolveCatalogModelAPI(endpoints []string) string {
	for _, ep := range endpoints {
		lower := strings.ToLower(strings.TrimSpace(ep))
		switch {
		case strings.Contains(lower, "openai-response") || lower == "responses":
			return "openai-responses"
		case strings.Contains(lower, "anthropic"):
			return "anthropic-messages"
		}
	}
	return "openai-completions"
}

func buildWebRuntimeAuthPayloadForUser(ctx context.Context, beef *beeftv.Service, userID string, cred beeftv.Credential, requestedModel string) map[string]any {
	if beef != nil && strings.TrimSpace(cred.APIKey) != "" {
		if _, has := beeftv.RequestCredentialFromContext(ctx); !has {
			ctx = beeftv.WithRequestCredential(ctx, cred)
		}
	}
	modelID := beeftv.DefaultManagedAssistantModel
	modelExplicit := false
	if beef != nil {
		modelID, modelExplicit = beef.ResolveWebAssistantModelID(ctx, userID, requestedModel)
	} else {
		trimmed := strings.TrimSpace(requestedModel)
		if prefix, rest, hasSep := strings.Cut(trimmed, "::"); hasSep {
			cleanPrefix := strings.TrimSpace(prefix)
			if cleanPrefix == "" || cleanPrefix == beeftv.ChannelID || cleanPrefix == "beeftv-official" {
				trimmed = strings.TrimSpace(rest)
			}
		}
		if trimmed != "" {
			modelID = trimmed
			modelExplicit = true
		}
	}
	modelAPI := "openai-completions"
	var inputModalities, reasoningEfforts []string
	var catalogModels []map[string]any
	if beef != nil {
		if m, found := beef.LookupWebModel(ctx, modelID); found && m != nil {
			modelAPI = resolveCatalogModelAPI(m.SupportedEndpointTypes)
			inputModalities = m.InputModalities
			reasoningEfforts = m.ReasoningEfforts
		}
		if !modelExplicit {
			if models, _, err := beef.WebCatalogModels(ctx, "", ""); err == nil && len(models) > 0 {
				catalogModels = make([]map[string]any, 0, len(models))
				for _, m := range models {
					id := strings.TrimSpace(m.ID)
					if id == "" {
						continue
					}
					item := map[string]any{
						"modelId":  id,
						"modelApi": resolveCatalogModelAPI(m.SupportedEndpointTypes),
					}
					if len(m.InputModalities) > 0 {
						item["inputModalities"] = m.InputModalities
					}
					if len(m.ReasoningEfforts) > 0 {
						item["reasoningEfforts"] = m.ReasoningEfforts
					}
					catalogModels = append(catalogModels, item)
				}
			}
		}
	}
	headers := map[string]string{}
	if strings.TrimSpace(cred.ActiveTeamID) != "" {
		headers[webauth.TeamIDHeader] = cred.ActiveTeamID
	}
	out := map[string]any{
		"modelId":       modelID,
		"modelApi":      modelAPI,
		"modelExplicit": modelExplicit,
		"baseUrl":       beeftv.TokenBaseURL(cred.BaseURL),
		"isRawBaseUrl":  false,
		"apiKey":        cred.APIKey,
		"headers":       headers,
	}
	if len(inputModalities) > 0 {
		out["inputModalities"] = inputModalities
	}
	if len(reasoningEfforts) > 0 {
		out["reasoningEfforts"] = reasoningEfforts
	}
	if len(catalogModels) > 0 {
		out["catalogModels"] = catalogModels
	}
	return out
}

func BuildWebSignalAuthResolver(authSvc *webauth.Service, beef *beeftv.Service) func(ctx context.Context, userID, teamID string) (assistantruntime.SignalAuthPayload, error) {
	return func(ctx context.Context, userID, teamID string) (assistantruntime.SignalAuthPayload, error) {
		if authSvc == nil {
			return assistantruntime.SignalAuthPayload{}, errors.New("webauth unavailable")
		}
		ta, err := authSvc.ResolveActiveTenantAuth(ctx, userID, teamID)
		if err != nil {
			return assistantruntime.SignalAuthPayload{}, err
		}
		opsHeaders := map[string]string{
			assistantruntime.ForwardUserIDHeader:          ta.UserID,
			assistantruntime.ForwardWebSessionTokenHeader: ta.CallbackToken,
		}
		if strings.TrimSpace(ta.TeamID) != "" {
			opsHeaders[assistantruntime.ForwardTeamIDHeader] = ta.TeamID
		}
		return assistantruntime.SignalAuthPayload{
			TenantForward: assistantruntime.TenantForwardContext{
				TenantKey:       ta.TenantKey,
				UserID:          ta.UserID,
				TeamID:          ta.TeamID,
				WebSessionToken: ta.CallbackToken,
			},
			RuntimeAuth:       buildWebRuntimeAuthPayloadForUser(ctx, beef, ta.UserID, ta.Credential, ""),
			OpsForwardHeaders: opsHeaders,
		}, nil
	}
}

// buildWebAssistantTurnEnvelope strips any client-supplied runtimeAuth/opsForwardHeaders
// and injects authoritative server-computed tenant credentials + forwarding headers.
func buildWebAssistantTurnEnvelope(c *gin.Context, body []byte) ([]byte, error) {
	if !IsWebModeRequest(c) {
		return body, nil
	}
	principal, ok := WebPrincipalFromContext(c)
	if !ok {
		return nil, errors.New("未认证的网页版用户不能提交助手请求")
	}
	var payload map[string]any
	if len(strings.TrimSpace(string(body))) == 0 {
		payload = map[string]any{}
	} else if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	delete(payload, "runtimeAuth")
	delete(payload, "opsForwardHeaders")

	modelID, _ := payload["model"].(string)
	if prefix, _, hasSep := strings.Cut(strings.TrimSpace(modelID), "::"); hasSep {
		cleanPrefix := strings.TrimSpace(prefix)
		if cleanPrefix != "" && cleanPrefix != beeftv.ChannelID && cleanPrefix != "beeftv-official" {
			return nil, &app.AppError{
				Status:  http.StatusForbidden,
				Code:    http.StatusForbidden,
				Reason:  app.ErrorReason("web_mode_disabled"),
				Message: "网页版助手仅支持使用 BeefTV 官方模型",
			}
		}
	}
	var beef *beeftv.Service
	if deps, okDeps := runtimeDependencies(c); okDeps {
		beef = deps.BeefTV
	}
	payload["runtimeAuth"] = buildWebRuntimeAuthPayloadForUser(c.Request.Context(), beef, principal.User.ID, principal.Credential, modelID)
	opsHeaders := map[string]string{
		"X-Beeftv-User-Id":           principal.User.ID,
		"X-Beeftv-Web-Session-Token": principal.RawSessionToken,
	}
	if strings.TrimSpace(principal.EffectiveTeamID) != "" {
		opsHeaders["X-Beeftv-Team-Id"] = principal.EffectiveTeamID
	}
	if locale := beeftv.LocaleFromContext(c.Request.Context()); locale != "" {
		opsHeaders[beeftv.LocaleHeader] = locale
	}
	payload["opsForwardHeaders"] = opsHeaders
	return json.Marshal(payload)
}

func attachWebRuntimeAuthHeader(c *gin.Context, req *http.Request) {
	if !IsWebModeRequest(c) || req == nil {
		return
	}
	principal, ok := WebPrincipalFromContext(c)
	if !ok || principal.User == nil {
		return
	}
	if req.Header.Get(assistantruntime.ForwardUserIDHeader) == "" && strings.TrimSpace(principal.User.ID) != "" {
		req.Header.Set(assistantruntime.ForwardUserIDHeader, principal.User.ID)
	}
	if req.Header.Get(assistantruntime.ForwardTeamIDHeader) == "" && strings.TrimSpace(principal.EffectiveTeamID) != "" {
		req.Header.Set(assistantruntime.ForwardTeamIDHeader, principal.EffectiveTeamID)
	}
	if req.Header.Get(assistantruntime.ForwardWebSessionTokenHeader) == "" && strings.TrimSpace(principal.RawSessionToken) != "" {
		req.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, principal.RawSessionToken)
	}
	if req.Header.Get(beeftv.LocaleHeader) == "" {
		if locale := beeftv.LocaleFromContext(c.Request.Context()); locale != "" {
			req.Header.Set(beeftv.LocaleHeader, locale)
		}
	}
	var beef *beeftv.Service
	if deps, okDeps := runtimeDependencies(c); okDeps {
		beef = deps.BeefTV
	}
	authPayload := buildWebRuntimeAuthPayloadForUser(c.Request.Context(), beef, principal.User.ID, principal.Credential, "")
	if len(authPayload) == 0 {
		return
	}
	raw, err := json.Marshal(authPayload)
	if err != nil || len(raw) == 0 || len(raw) > 48<<10 {
		return
	}
	req.Header.Set(webRuntimeAuthHeader, base64.StdEncoding.EncodeToString(raw))
}

func WebPrincipalContextError(err error) int {
	return webauth.HTTPStatusForError(err)
}
