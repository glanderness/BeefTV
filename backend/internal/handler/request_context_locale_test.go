package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/beeftv"

	"github.com/gin-gonic/gin"
)

func TestRequestCorrelationMiddlewareExtractsExplicitLocale(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(RequestCorrelationMiddleware())
	var captured string
	router.GET("/probe", func(c *gin.Context) {
		captured = beeftv.LocaleFromContext(c.Request.Context())
		c.Status(http.StatusNoContent)
	})

	cases := []struct {
		header string
		want   string
	}{
		{header: "en", want: "en"},
		{header: "en-US", want: "en"},
		{header: "zh-CN", want: "zh-CN"},
		{header: "fr-FR", want: ""},
		{header: "", want: ""},
	}
	for _, tc := range cases {
		captured = "unset"
		req := httptest.NewRequest(http.MethodGet, "/probe", nil)
		if tc.header != "" {
			req.Header.Set(beeftv.LocaleHeader, tc.header)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != http.StatusNoContent {
			t.Fatalf("header=%q status=%d, want 204", tc.header, w.Code)
		}
		if captured != tc.want {
			t.Fatalf("header=%q locale=%q, want %q", tc.header, captured, tc.want)
		}
	}
}
