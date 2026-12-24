package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/operations"

	"github.com/gin-gonic/gin"
)

func failTimelineDraftError(c *gin.Context, err error) {
	var opErr *operations.Error
	if errors.As(err, &opErr) {
		status := http.StatusBadRequest
		switch opErr.Code {
		case operations.CodePermissionDenied:
			status = http.StatusForbidden
		case operations.CodeNotFound:
			status = http.StatusNotFound
		case operations.CodeUnsupported:
			status = http.StatusServiceUnavailable
		case operations.CodePreconditionFailed:
			if opErr.Reason == "web_mode_disabled" {
				status = http.StatusForbidden
			} else if opErr.Reason == "service_unavailable" || opErr.Reason == "resource_store_unavailable" {
				status = http.StatusServiceUnavailable
			} else {
				status = http.StatusPreconditionFailed
			}
		case operations.CodeInternal:
			status = http.StatusInternalServerError
		}
		c.JSON(status, gin.H{"code": status, "data": nil, "msg": opErr.Message, "reason": opErr.Reason})
		return
	}
	failService(c, err)
}

// RegisterTimelineDraftRoutes 注册桌面端剪映专业版 / CapCut 草稿检测与导出接口。
func RegisterTimelineDraftRoutes(
	r *gin.RouterGroup,
	owners workspaceOwners,
	dbProvider canvasGroupTemplateDBProvider,
	canvasSvc *canvas.Service,
	resourceSvc *asset.Service,
) {
	if r == nil {
		return
	}
	r.GET("/timeline/draft-targets", func(c *gin.Context) {
		if IsWebModeRequest(c) {
			c.JSON(http.StatusForbidden, gin.H{
				"code":   http.StatusForbidden,
				"reason": "web_mode_disabled",
				"msg":    "网页版不支持检测或写入本机剪映 / CapCut 草稿目录，请使用桌面客户端或导出通用剪辑工程包 ZIP",
			})
			return
		}
		if _, err := currentUser(c, owners); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"targets": editing.DetectAllDraftTargets(), "webModeDisabled": false})
	})

	r.POST("/canvases/:id/timeline/export-draft", func(c *gin.Context) {
		if IsWebModeRequest(c) {
			c.JSON(http.StatusForbidden, gin.H{
				"code":   http.StatusForbidden,
				"reason": "web_mode_disabled",
				"msg":    "网页版不支持直接写入本机剪映 / CapCut 草稿目录，请使用桌面客户端或导出通用剪辑工程包 ZIP",
			})
			return
		}
		if !requireTrustedDesktopWritePrincipal(c, "草稿导出只能由当前桌面界面发起") {
			return
		}
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		if isNilService(dbProvider) || dbProvider.Database() == nil || isNilService(canvasSvc) || isNilService(resourceSvc) {
			fail(c, http.StatusServiceUnavailable, fmt.Errorf("草稿导出服务尚未就绪"))
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<20)
		var req struct {
			App       string           `json:"app"`
			DraftRoot string           `json:"draftRoot"`
			Title     string           `json:"title"`
			Timeline  *editing.Project `json:"timeline"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		appKind, err := editing.NormalizeDraftAppKind(req.App)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		safeRoot := strings.TrimSpace(req.DraftRoot)
		if safeRoot != "" {
			validated, rootErr := editing.ValidateUserHomeDraftRoot(safeRoot)
			if rootErr != nil {
				c.JSON(http.StatusBadRequest, gin.H{
					"code":   http.StatusBadRequest,
					"data":   nil,
					"reason": "invalid_draft_root",
					"msg":    rootErr.Error(),
				})
				return
			}
			safeRoot = validated
		}
		res, err := operations.ExportCanvasTimelineDraftDirect(
			user.ID,
			c.Param("id"),
			appKind,
			safeRoot,
			req.Title,
			req.Timeline,
			dbProvider.Database(),
			canvasSvc,
			resourceSvc,
		)
		if err != nil {
			failTimelineDraftError(c, err)
			return
		}
		ok(c, res)
	})
}
