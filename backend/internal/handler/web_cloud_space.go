package handler

import (
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudspace"
	"infinite-canvas/backend/internal/cloudsync"
)

func registerWebCloudSpaceRoutes(r *gin.RouterGroup, space *cloudspace.Service, cloudMedia asset.CloudMediaBackend, beefTV *beeftv.Service, policies runtimePolicies) {
	if r == nil || space == nil {
		return
	}

	requirePrincipal := func(c *gin.Context) (*WebPrincipal, bool) {
		p, okPrincipal := WebPrincipalFromContext(c)
		if !okPrincipal || p == nil || p.User == nil {
			fail(c, http.StatusUnauthorized, app.BadAuthRequest("请先登录 BeefTV 账号"))
			return nil, false
		}
		return p, true
	}

	r.POST("/resources/cloud/presign-upload", func(c *gin.Context) {
		p, okPrincipal := requirePrincipal(c)
		if !okPrincipal {
			return
		}
		var maxUploadMB int64
		if policies != nil {
			policy, available := loadRuntimePolicy(c, policies)
			if !available || !enforcePolicyRateLimit(c, policy, "resources-upload:"+p.User.ID, policy.Request.ResourceUploadPerMinute, time.Minute) {
				return
			}
			maxUploadMB = int64(policy.Resource.ResourceUploadMB)
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10)
		var req cloudspace.BrowserPresignRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("上传预签名参数格式错误"))
			return
		}
		if maxUploadMB > 0 && req.SizeBytes > maxUploadMB<<20 {
			fail(c, http.StatusBadRequest, fmt.Errorf("单个上传文件必须小于 %dMB", maxUploadMB))
			return
		}
		resp, err := space.PresignBrowserUpload(c.Request.Context(), p.User.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, resp)
	})

	r.POST("/resources/cloud/confirm", func(c *gin.Context) {
		p, okPrincipal := requirePrincipal(c)
		if !okPrincipal {
			return
		}
		if policies != nil {
			policy, available := loadRuntimePolicy(c, policies)
			if !available || !enforcePolicyRateLimit(c, policy, "resources-upload:"+p.User.ID, policy.Request.ResourceUploadPerMinute, time.Minute) {
				return
			}
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		var req struct {
			ResourceID string `json:"resourceId"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("确认参数格式错误"))
			return
		}
		res, err := space.ConfirmBrowserUpload(c.Request.Context(), p.User.ID, req.ResourceID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"resource": res})
	})

	r.GET("/web/preferences", func(c *gin.Context) {
		p, okPrincipal := requirePrincipal(c)
		if !okPrincipal {
			return
		}
		view, err := space.GetPreferences(c.Request.Context(), p.User.ID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, view)
	})

	r.PUT("/web/preferences", func(c *gin.Context) {
		p, okPrincipal := requirePrincipal(c)
		if !okPrincipal {
			return
		}
		if policies != nil {
			policy, available := loadRuntimePolicy(c, policies)
			if !available || !enforcePolicyRateLimit(c, policy, "canvas-write:"+p.User.ID, policy.Request.CanvasWritePerMinute, time.Minute) {
				return
			}
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
		var req struct {
			BaseRevision int64                            `json:"baseRevision"`
			Force        bool                             `json:"force"`
			Preferences  cloudsync.SafePreferencesPayload `json:"preferences"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("偏好设置格式错误"))
			return
		}
		view, err := space.PutPreferences(c.Request.Context(), p.User.ID, req.BaseRevision, req.Force, req.Preferences)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, view)
	})

	r.GET("/cloud-space/status", func(c *gin.Context) {
		p, okPrincipal := requirePrincipal(c)
		if !okPrincipal {
			return
		}
		status, err := space.Status(c.Request.Context(), p.User.ID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"status": status})
	})

	r.POST("/cloud-space/trash/purge", func(c *gin.Context) {
		p, okPrincipal := requirePrincipal(c)
		if !okPrincipal {
			return
		}
		if policies != nil {
			policy, available := loadRuntimePolicy(c, policies)
			if !available || !enforcePolicyRateLimit(c, policy, "canvas-write:"+p.User.ID, policy.Request.CanvasWritePerMinute, time.Minute) {
				return
			}
		}
		result, err := space.PurgeTrash(c.Request.Context(), p.User.ID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"result": result})
	})

	if cloudMedia != nil {
		r.GET("/web/media/quota", func(c *gin.Context) {
			p, okPrincipal := requirePrincipal(c)
			if !okPrincipal {
				return
			}
			quota, err := cloudMedia.GetQuota(c.Request.Context(), p.User.ID)
			if err != nil {
				failService(c, err)
				return
			}
			ok(c, gin.H{"quota": quota})
		})
	}

	if beefTV != nil {
		r.GET("/web/model-config", func(c *gin.Context) {
			p, okPrincipal := requirePrincipal(c)
			if !okPrincipal {
				return
			}
			cfg, err := beefTV.BuildWebModelConfigForUser(c.Request.Context(), p.User.ID)
			if err != nil {
				failService(c, err)
				return
			}
			ok(c, gin.H{"config": cfg, "revision": 1, "health": "ready", "source": "beeftv-web"})
		})
	}
}
