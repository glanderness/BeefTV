package handler

import (
	"infinite-canvas/backend/internal/platform"

	"github.com/gin-gonic/gin"
)

// featureGates resolves the caller and the workspace feature switches.
type featureGates interface {
	workspaceOwners
	FeatureAvailability() (*platform.PublicFeatureAvailability, error)
	RequireFeature(feature string) error
}

func applyWebFeatureFlags(setting *platform.PublicFeatureAvailability) *platform.PublicFeatureAvailability {
	if setting == nil {
		setting = &platform.PublicFeatureAvailability{}
	}
	copyVal := *setting
	copyVal.CustomChannelsEnabled = false
	copyVal.PluginCenterEnabled = false
	copyVal.ShortDramaEnabled = false
	copyVal.TimelineTranscriptionEnabled = true
	copyVal.CloudMediaEnabled = true
	return &copyVal
}

func RegisterDesktopFeatureAvailabilityRoutes(r *gin.RouterGroup, gates featureGates) {
	r.GET("/features", func(c *gin.Context) {
		if !IsWebModeRequest(c) {
			if _, err := currentUser(c, gates); err != nil {
				failService(c, err)
				return
			}
		}
		setting, err := gates.FeatureAvailability()
		if err != nil {
			failService(c, err)
			return
		}
		if IsWebModeRequest(c) {
			setting = applyWebFeatureFlags(setting)
		}
		ok(c, gin.H{"features": setting})
	})

}

// 功能守卫先解析本地工作区身份，再判断功能开放状态。
func RequireFeature(gates featureGates, feature string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if _, err := currentUser(c, gates); err != nil {
			failService(c, err)
			c.Abort()
			return
		}
		if err := gates.RequireFeature(feature); err != nil {
			failService(c, err)
			c.Abort()
			return
		}
		c.Next()
	}
}
