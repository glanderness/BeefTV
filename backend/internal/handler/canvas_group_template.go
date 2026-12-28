package handler

import (
	"errors"
	"net/http"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/operations"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func failGroupTemplateError(c *gin.Context, err error) {
	var opErr *operations.Error
	if errors.As(err, &opErr) {
		status := http.StatusBadRequest
		if opErr.Code == "not_found" || opErr.Code == "region_not_found" {
			status = http.StatusNotFound
		}
		c.JSON(status, gin.H{"code": status, "data": nil, "msg": opErr.Message, "reason": opErr.Code})
		return
	}
	failService(c, err)
}

type canvasGroupTemplateDBProvider interface {
	Database() *gorm.DB
}

// RegisterCanvasGroupTemplateRoutes 注册用户级跨项目画布分组模板 CRUD 路由。
func RegisterCanvasGroupTemplateRoutes(r *gin.RouterGroup, owners workspaceOwners, dbProvider canvasGroupTemplateDBProvider) {
	if r == nil {
		return
	}
	resolveDB := func(c *gin.Context) (*gorm.DB, bool) {
		if isNilService(dbProvider) {
			failService(c, kernel.NewAppError(http.StatusServiceUnavailable, "分组模板服务尚未就绪"))
			return nil, false
		}
		db := dbProvider.Database()
		if db == nil {
			failService(c, kernel.NewAppError(http.StatusServiceUnavailable, "分组模板服务尚未就绪"))
			return nil, false
		}
		return db, true
	}
	r.GET("/canvas-group-templates", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		db, okDB := resolveDB(c)
		if !okDB {
			return
		}
		items, err := operations.ListCanvasGroupTemplates(db, user.ID)
		if err != nil {
			failGroupTemplateError(c, err)
			return
		}
		ok(c, gin.H{
			"templates":        items,
			"builtinTemplates": operations.BuiltinCanvasGroupTemplates(),
		})
	})

	r.POST("/canvas-group-templates", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		db, okDB := resolveDB(c)
		if !okDB {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 768<<10)
		var req operations.CanvasGroupTemplate
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		saved, err := operations.UpsertCanvasGroupTemplate(db, user.ID, req)
		if err != nil {
			failGroupTemplateError(c, err)
			return
		}
		ok(c, gin.H{"template": saved})
	})

	r.PATCH("/canvas-group-templates/:id", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		db, okDB := resolveDB(c)
		if !okDB {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req struct {
			Title       *string  `json:"title"`
			Description *string  `json:"description"`
			Tags        []string `json:"tags"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		updated, err := operations.UpdateCanvasGroupTemplateMeta(db, user.ID, c.Param("id"), req.Title, req.Description, req.Tags)
		if err != nil {
			failGroupTemplateError(c, err)
			return
		}
		ok(c, gin.H{"template": updated})
	})

	r.DELETE("/canvas-group-templates/:id", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		db, okDB := resolveDB(c)
		if !okDB {
			return
		}
		if err := operations.DeleteCanvasGroupTemplate(db, user.ID, c.Param("id")); err != nil {
			failGroupTemplateError(c, err)
			return
		}
		ok(c, gin.H{"ok": true})
	})
}
