package handler

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/transcription"

	"github.com/gin-gonic/gin"
)

type beeftvAccountActivityAdapter struct {
	svc beefTVConnections
}

func (a beeftvAccountActivityAdapter) AccountActivity(ctx context.Context, tab string, page, pageSize int) (beeftv.AccountActivityView, error) {
	if isNilService(a.svc) {
		return beeftv.AccountActivityView{}, operations.Unsupported("account_activity_unavailable", "当前运行环境尚未连接 BeefTV 账户，无法查询余额与消费明细")
	}
	conn := a.svc.BeefTV()
	if conn == nil {
		return beeftv.AccountActivityView{}, operations.Unsupported("account_activity_unavailable", "当前运行环境尚未连接 BeefTV 账户，无法查询余额与消费明细")
	}
	return conn.AccountActivity(ctx, tab, page, pageSize)
}

// beefTVConnections resolves the local workspace and the managed connection.
// A nil connection is still reported as not initialized.
type beefTVConnections interface {
	IsLocalMode() bool
	BeefTV() *beeftv.Service
}

func RegisterBeefTVConnectionRoutes(r *gin.RouterGroup, connections beefTVConnections) {
	r.POST("/beeftv/connection/models", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-models", 30, time.Minute) {
			return
		}
		allowDisconnected := c.Query("allowDisconnected") == "1"
		if !allowDisconnected && c.Request.Body != nil {
			var body struct {
				AllowDisconnected bool `json:"allowDisconnected"`
			}
			if c.ShouldBindJSON(&body) == nil && body.AllowDisconnected {
				allowDisconnected = true
			}
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			if allowDisconnected {
				ok(c, gin.H{"models": []any{}, "localWhisperConfigured": transcription.LocalWhisperConfigured()})
				return
			}
			failService(c, err)
			return
		}
		models, err := connection.RefreshCatalog(c.Request.Context())
		if err != nil {
			if allowDisconnected && connection.Status().State != beeftv.StateConnected {
				ok(c, gin.H{"models": []any{}, "localWhisperConfigured": transcription.LocalWhisperConfigured()})
				return
			}
			failService(c, kernel.BadAuthRequest(err.Error()))
			return
		}
		ok(c, gin.H{"models": models, "localWhisperConfigured": transcription.LocalWhisperConfigured()})
	})
	r.POST("/beeftv/connection/sync", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-sync", 60, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		if IsWebModeRequest(c) {
			if principal, okWeb := WebPrincipalFromContext(c); okWeb {
				ok(c, webConnectionSummary(connection, principal))
				return
			}
		}
		summary, _ := connection.SyncCatalogIfNeeded(c.Request.Context(), beeftv.CatalogSyncOptions{
			Cooldown: beeftv.DefaultFocusSyncCooldown,
		})
		ok(c, summary)
	})
	r.GET("/beeftv/connection", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		if c.Query("refresh") == "1" {
			if !enforceRateLimit(c, "beeftv-balance", 30, time.Minute) {
				return
			}
			summary, refreshErr := connection.RefreshBalance(c.Request.Context())
			if refreshErr != nil {
				failService(c, refreshErr)
				return
			}
			ok(c, summary)
			return
		}
		if IsWebModeRequest(c) {
			if principal, okWeb := WebPrincipalFromContext(c); okWeb {
				ok(c, webConnectionSummary(connection, principal))
				return
			}
		}
		ok(c, connection.Status())
	})
	r.GET("/beeftv/connection/topup/info", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-topup-info", 60, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		info, err := connection.TopUpInfo(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, info)
	})
	r.GET("/beeftv/connection/activity", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-activity", 60, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		page, _ := strconv.Atoi(c.Query("page"))
		rawPageSize := c.Query("pageSize")
		if rawPageSize == "" {
			rawPageSize = c.Query("page_size")
		}
		pageSize, _ := strconv.Atoi(rawPageSize)
		activity, err := connection.AccountActivity(c.Request.Context(), c.Query("tab"), page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, activity)
	})
	r.POST("/beeftv/connection/topup/checkout", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-topup-checkout", 20, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		var req beeftv.TopUpCheckoutInput
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("充值参数格式无效"))
			return
		}
		result, err := connection.StartTopUpCheckout(c.Request.Context(), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.GET("/beeftv/connection/topup/status", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-topup-status", 120, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		tradeNo := c.Query("tradeNo")
		if tradeNo == "" {
			tradeNo = c.Query("trade_no")
		}
		result, err := connection.GetTopUpStatus(c.Request.Context(), tradeNo)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/beeftv/connection/topup/reconcile", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-topup-reconcile", 60, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			TradeNo string `json:"tradeNo"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("充值订单号格式无效"))
			return
		}
		result, err := connection.ReconcileTopUp(c.Request.Context(), req.TradeNo)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/beeftv/connection/topup/close-window", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			TradeNo string `json:"tradeNo"`
		}
		if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
			failService(c, kernel.BadAuthRequest("充值订单号格式无效"))
			return
		}
		tradeNo := strings.TrimSpace(req.TradeNo)
		if tradeNo == "" {
			ok(c, gin.H{"closed": false})
			return
		}
		ok(c, gin.H{"closed": connection.CloseCheckoutWindow(tradeNo)})
	})
	r.POST("/beeftv/connection/start", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-start", 10, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		summary, err := connection.Start(c.Request.Context())
		if err != nil && summary.State == "" {
			failService(c, kernel.BadAuthRequest(err.Error()))
			return
		}
		ok(c, summary)
	})
	r.POST("/beeftv/connection/partner-login", func(c *gin.Context) {
		if !isLoopbackRequest(c.Request) {
			failService(c, kernel.Forbidden("合作方票据登录仅允许本机请求"))
			return
		}
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if IsWebModeRequest(c) {
			failService(c, kernel.Forbidden("网页版不支持合作方票据登录"))
			return
		}
		if !enforceRateLimit(c, "beeftv-partner-login", 20, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req beeftv.PartnerTicketInput
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("合作方登录参数格式无效"))
			return
		}
		summary, err := connection.PartnerLogin(c.Request.Context(), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, summary)
	})
	r.POST("/beeftv/connection/cancel", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		summary, err := connection.Cancel(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, summary)
	})
	r.POST("/beeftv/connection/disconnect", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		summary, err := connection.Disconnect(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, summary)
	})
	r.PUT("/beeftv/connection/active-space", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-active-space", 60, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			TeamID string `json:"teamId"`
		}
		if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
			failService(c, kernel.BadAuthRequest("空间切换参数格式无效"))
			return
		}
		if dependencies, okDeps := runtimeDependencies(c); okDeps && dependencies.WebAuth != nil {
			if principal, okWeb := WebPrincipalFromContext(c); okWeb {
				view, setErr := dependencies.WebAuth.SetActiveSpace(c.Request.Context(), principal.RawSessionToken, req.TeamID)
				if setErr != nil {
					status := WebPrincipalContextError(setErr)
					c.JSON(status, gin.H{"code": status, "reason": "sync_team_access_denied", "msg": setErr.Error()})
					return
				}
				principal.EffectiveTeamID = view.ActiveTeamID
				principal.Session.View = view
				ok(c, webConnectionSummary(connection, principal))
				return
			}
		}
		summary, err := connection.SetActiveSpace(c.Request.Context(), req.TeamID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, summary)
	})
	r.POST("/beeftv/connection/open-wallet", func(c *gin.Context) {
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		if err := connection.OpenWallet(); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"opened": true})
	})
	showcasePublicLimiter := newDirectLoginRateLimiter(60, time.Minute)
	r.GET("/beeftv/showcase", func(c *gin.Context) {
		isWeb := IsWebModeRequest(c)
		if !isWeb {
			if _, err := workspaceForLocalRequest(c, connections); err != nil {
				fail(c, http.StatusUnauthorized, err)
				return
			}
			if !enforceRateLimit(c, "beeftv-showcase", 60, time.Minute) {
				return
			}
		} else if !showcasePublicLimiter.Allow(directLoginPeerIP(c), time.Now()) {
			c.JSON(http.StatusTooManyRequests, gin.H{
				"code":   http.StatusTooManyRequests,
				"reason": "rate_limited",
				"msg":    "请求过于频繁，请稍后再试",
			})
			return
		}
		principal, hasWebPrincipal := WebPrincipalFromContext(c)
		force := c.Query("refresh") == "1" && (!isWeb || (hasWebPrincipal && principal != nil && principal.Session != nil && principal.Session.View.WebAccessEnabled))
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			ok(c, beeftv.ShowcaseCatalogResult{Source: "offline", Cases: []beeftv.ShowcaseCase{}})
			return
		}
		ok(c, connection.FetchShowcaseCatalog(c.Request.Context(), force))
	})
	registerBeefTVMembershipRoutes(r, connections)
	registerBeefTVRealtimeVoiceRoutes(r, connections)
}

func requestBeefTV(c *gin.Context, connections beefTVConnections) (*beeftv.Service, error) {
	if dependencies, ok := runtimeDependencies(c); ok && dependencies.BeefTV != nil {
		return dependencies.BeefTV, nil
	}
	if connections != nil {
		if connection := connections.BeefTV(); connection != nil {
			return connection, nil
		}
	}
	return nil, errors.New("企业连接服务尚未初始化")
}

func webConnectionSummary(connection *beeftv.Service, principal *WebPrincipal) beeftv.Summary {
	v := principal.Session.View
	teams := make([]beeftv.TeamSpaceSummary, 0, len(v.Spaces))
	for _, sp := range v.Spaces {
		if strings.TrimSpace(sp.TeamID) == "" {
			continue
		}
		teams = append(teams, beeftv.TeamSpaceSummary{
			ID:               sp.TeamID,
			Name:             sp.Name,
			Status:           "active",
			Role:             sp.Role,
			MemberStatus:     "active",
			PlanCode:         sp.PlanCode,
			MembershipActive: sp.CanWrite,
		})
	}
	return connection.WebSummary(v.BeefTVUserID, v.Username, v.DisplayName, v.AccountEmail, principal.EffectiveTeamID, teams)
}
