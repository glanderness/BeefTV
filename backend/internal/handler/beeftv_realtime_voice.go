package handler

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
)

func registerBeefTVRealtimeVoiceRoutes(r *gin.RouterGroup, connections beefTVConnections) {
	r.GET("/beeftv/realtime/voice/status", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-realtime-voice-status", 60, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		status, err := connection.RealtimeVoiceStatus(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, status)
	})

	r.POST("/beeftv/realtime/voice/token", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if _, err := workspaceForLocalRequest(c, connections); err != nil {
			fail(c, http.StatusUnauthorized, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-realtime-voice-token", 10, time.Minute) {
			return
		}
		connection, err := requestBeefTV(c, connections)
		if err != nil {
			failService(c, err)
			return
		}
		token, err := connection.CreateRealtimeVoiceToken(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, token)
	})
}
