package bootstrap

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestWebRequestPrefersEnglishByHostAndOrigin(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cases := []struct {
		name           string
		host           string
		forwardedHost  string
		explicitLocale string
		acceptLanguage string
		beefTVOrigin   string
		want           bool
	}{
		{name: "app.beeftv.ai host", host: "app.beeftv.ai", beefTVOrigin: "https://beeftv.cn", want: true},
		{name: "forwarded app.beeftv.ai", host: "127.0.0.1:18090", forwardedHost: "app.beeftv.ai", beefTVOrigin: "https://beeftv.cn", want: true},
		{name: "web.beeftv.cn host overrides global origin", host: "web.beeftv.cn", beefTVOrigin: "https://api.beeftv.ai", want: false},
		{name: "explicit en overrides domestic host", host: "web.beeftv.cn", explicitLocale: "en", beefTVOrigin: "https://beeftv.cn", want: true},
		{name: "explicit zh-CN overrides global host", host: "app.beeftv.ai", explicitLocale: "zh-CN", beefTVOrigin: "https://api.beeftv.ai", want: false},
		{name: "invalid explicit locale falls back to host", host: "web.beeftv.cn", explicitLocale: "fr-FR", beefTVOrigin: "https://beeftv.cn", want: false},
		{name: "global origin fallback", host: "127.0.0.1:18090", beefTVOrigin: "https://api.beeftv.ai", want: true},
		{name: "accept-language english", host: "localhost:18090", acceptLanguage: "en-US,en;q=0.9,zh-CN;q=0.8", beefTVOrigin: "", want: true},
		{name: "accept-language chinese", host: "localhost:18090", acceptLanguage: "zh-CN,zh;q=0.9,en;q=0.8", beefTVOrigin: "", want: false},
		{name: "domestic default", host: "web.beeftv.cn", acceptLanguage: "en-US", beefTVOrigin: "https://beeftv.cn", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			req := httptest.NewRequest(http.MethodGet, "https://"+tc.host+"/api/status", nil)
			req.Host = tc.host
			if tc.forwardedHost != "" {
				req.Header.Set("X-Forwarded-Host", tc.forwardedHost)
			}
			if tc.explicitLocale != "" {
				req.Header.Set("X-BeefTV-Locale", tc.explicitLocale)
			}
			if tc.acceptLanguage != "" {
				req.Header.Set("Accept-Language", tc.acceptLanguage)
			}
			c.Request = req
			if got := webRequestPrefersEnglish(c, tc.beefTVOrigin); got != tc.want {
				t.Fatalf("webRequestPrefersEnglish() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestWebCORSMiddlewareLocalizesForbiddenMessage(t *testing.T) {
	gin.SetMode(gin.TestMode)
	allowed := map[string]struct{}{"https://app.beeftv.ai": {}}

	r := gin.New()
	r.Use(webCORSMiddleware(allowed, false, "https://api.beeftv.ai"))
	r.GET("/api/ping", func(c *gin.Context) { c.JSON(200, gin.H{"ok": true}) })

	// English host
	reqEN := httptest.NewRequest(http.MethodGet, "https://app.beeftv.ai/api/ping", nil)
	reqEN.Header.Set("Origin", "https://evil.example")
	wEN := httptest.NewRecorder()
	r.ServeHTTP(wEN, reqEN)
	if wEN.Code != http.StatusForbidden || !strings.Contains(wEN.Body.String(), "Cross-origin request is not allowed") {
		t.Fatalf("expected English CORS message, got %d %s", wEN.Code, wEN.Body.String())
	}

	// Chinese host
	reqZH := httptest.NewRequest(http.MethodGet, "https://web.beeftv.cn/api/ping", nil)
	reqZH.Header.Set("Origin", "https://evil.example")
	wZH := httptest.NewRecorder()
	r.ServeHTTP(wZH, reqZH)
	if wZH.Code != http.StatusForbidden || !strings.Contains(wZH.Body.String(), "不允许的跨域来源") {
		t.Fatalf("expected Chinese CORS message, got %d %s", wZH.Code, wZH.Body.String())
	}

	// Preflight allows explicit UI locale header
	preflight := httptest.NewRequest(http.MethodOptions, "https://app.beeftv.ai/api/ping", nil)
	preflight.Header.Set("Origin", "https://app.beeftv.ai")
	preflight.Header.Set("Access-Control-Request-Method", http.MethodPost)
	preflight.Header.Set("Access-Control-Request-Headers", "content-type, x-beeftv-locale")
	wPre := httptest.NewRecorder()
	r.ServeHTTP(wPre, preflight)
	if wPre.Code != http.StatusNoContent || !strings.Contains(strings.ToLower(wPre.Header().Get("Access-Control-Allow-Headers")), "x-beeftv-locale") {
		t.Fatalf("expected web CORS preflight to allow X-BeefTV-Locale, got %d headers=%q", wPre.Code, wPre.Header().Get("Access-Control-Allow-Headers"))
	}
}
