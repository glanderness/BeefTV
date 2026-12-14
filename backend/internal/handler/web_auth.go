package handler

import (
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/webauth"

	"github.com/gin-gonic/gin"
)

func RegisterWebAuthRoutes(r *gin.RouterGroup, svc *webauth.Service) {
	if r == nil || svc == nil {
		return
	}
	cfg := svc.Config()
	cookieSecure := cfg.EffectiveCookieSecure()
	sessionMaxAge := int(cfg.SessionTTL.Seconds())
	if sessionMaxAge <= 0 {
		sessionMaxAge = int((7 * 24 * time.Hour).Seconds())
	}

	setTxCookie := func(c *gin.Context, val string, maxAge int) {
		http.SetCookie(c.Writer, &http.Cookie{
			Name:     webauth.OAuthTxCookieName,
			Value:    val,
			Path:     "/api/web-auth",
			MaxAge:   maxAge,
			HttpOnly: true,
			Secure:   cookieSecure,
			SameSite: http.SameSiteLaxMode,
		})
	}
	setSessionCookie := func(c *gin.Context, val string, maxAge int) {
		http.SetCookie(c.Writer, &http.Cookie{
			Name:     webauth.SessionCookieName,
			Value:    val,
			Path:     "/",
			MaxAge:   maxAge,
			HttpOnly: true,
			Secure:   cookieSecure,
			SameSite: http.SameSiteLaxMode,
		})
	}

	startLogin := func(c *gin.Context, redirectMode bool) {
		returnTo := strings.TrimSpace(c.Query("returnTo"))
		if !redirectMode && c.Request.Body != nil {
			var body struct {
				ReturnTo string `json:"returnTo"`
			}
			if c.ShouldBindJSON(&body) == nil && strings.TrimSpace(body.ReturnTo) != "" {
				returnTo = body.ReturnTo
			}
		}
		res, err := svc.StartLogin(c.Request.Context(), returnTo)
		if err != nil {
			failService(c, kernel.WrapAppError(http.StatusInternalServerError, "发起 BeefTV 登录失败", err))
			return
		}
		setTxCookie(c, res.TxToken, 600)
		if redirectMode {
			c.Redirect(http.StatusFound, res.AuthorizeURL)
			return
		}
		ok(c, gin.H{
			"authorizeUrl": res.AuthorizeURL,
			"state":        res.State,
		})
	}

	r.GET("/web-auth/login", func(c *gin.Context) {
		startLogin(c, true)
	})
	r.POST("/web-auth/login", func(c *gin.Context) {
		startLogin(c, false)
	})

	completeCallback := func(c *gin.Context, redirectMode bool) {
		code := strings.TrimSpace(c.Query("code"))
		state := strings.TrimSpace(c.Query("state"))
		if !redirectMode {
			var body struct {
				Code  string `json:"code"`
				State string `json:"state"`
			}
			if c.ShouldBindJSON(&body) == nil {
				if strings.TrimSpace(body.Code) != "" {
					code = strings.TrimSpace(body.Code)
				}
				if strings.TrimSpace(body.State) != "" {
					state = strings.TrimSpace(body.State)
				}
			}
		}
		txToken, _ := c.Cookie(webauth.OAuthTxCookieName)
		setTxCookie(c, "", -1)

		sessionToken, auth, err := svc.CompleteCallback(c.Request.Context(), code, state, txToken)
		if err != nil {
			status := WebPrincipalContextError(err)
			reason := "oauth_callback_failed"
			switch {
			case errors.Is(err, webauth.ErrWebMembershipRequired):
				reason = "web_membership_required"
			case errors.Is(err, webauth.ErrWebInvalidGrant):
				reason = "invalid_grant"
			case errors.Is(err, webauth.ErrOAuthStateInvalid):
				reason = "invalid_state"
			case errors.Is(err, webauth.ErrWebUserDisabled):
				reason = "user_disabled"
			}
			if redirectMode {
				target := "/?auth_error=" + url.QueryEscape(reason)
				c.Redirect(http.StatusFound, target)
				return
			}
			c.JSON(status, gin.H{"code": status, "reason": reason, "msg": err.Error()})
			return
		}
		setSessionCookie(c, sessionToken, sessionMaxAge)
		if redirectMode {
			c.Redirect(http.StatusFound, webauth.SanitizeReturnTo(auth.ReturnTo))
			return
		}
		ok(c, gin.H{
			"authenticated": true,
			"session":       auth.View,
		})
	}

	r.GET("/web-auth/callback", func(c *gin.Context) {
		completeCallback(c, true)
	})
	r.POST("/web-auth/callback", func(c *gin.Context) {
		completeCallback(c, false)
	})

	r.POST("/web-auth/logout", func(c *gin.Context) {
		rawToken, _ := c.Cookie(webauth.SessionCookieName)
		if err := svc.Logout(c.Request.Context(), rawToken); err != nil {
			failService(c, kernel.WrapAppError(http.StatusBadGateway, "退出登录失败", err))
			return
		}
		setSessionCookie(c, "", -1)
		ok(c, gin.H{"loggedOut": true})
	})

	r.GET("/web-auth/me", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		rawToken, _ := c.Cookie(webauth.SessionCookieName)
		if strings.TrimSpace(rawToken) == "" {
			ok(c, gin.H{"authenticated": false})
			return
		}
		forceRefresh := c.Query("refresh") == "1"
		auth, err := svc.AuthenticateSession(c.Request.Context(), rawToken, forceRefresh)
		if err != nil {
			if errors.Is(err, webauth.ErrSessionNotFound) || errors.Is(err, webauth.ErrWebUnauthorized) {
				setSessionCookie(c, "", -1)
				ok(c, gin.H{"authenticated": false})
				return
			}
			status := WebPrincipalContextError(err)
			c.JSON(status, gin.H{"code": status, "reason": "auth_refresh_failed", "msg": err.Error()})
			return
		}
		ok(c, gin.H{
			"authenticated": true,
			"session":       auth.View,
		})
	})

	r.PUT("/web-auth/active-space", func(c *gin.Context) {
		principal, exists := WebPrincipalFromContext(c)
		if !exists {
			c.JSON(http.StatusUnauthorized, gin.H{"code": http.StatusUnauthorized, "reason": "unauthenticated", "msg": "请先登录"})
			return
		}
		var req struct {
			TeamID string `json:"teamId"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("空间参数格式无效"))
			return
		}
		view, err := svc.SetActiveSpace(c.Request.Context(), principal.RawSessionToken, req.TeamID)
		if err != nil {
			status := WebPrincipalContextError(err)
			c.JSON(status, gin.H{"code": status, "reason": "sync_team_access_denied", "msg": err.Error()})
			return
		}
		ok(c, gin.H{"session": view})
	})
}
