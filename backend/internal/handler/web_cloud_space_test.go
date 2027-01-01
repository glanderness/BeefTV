package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudspace"
	"infinite-canvas/backend/internal/model"
)

func TestWebCloudSpaceTrashPurgeRoute(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var calledPath, calledMethod string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calledMethod = r.Method
		calledPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data": map[string]any{
				"purged_canvases": 3,
				"freed_blobs":     5,
				"freed_bytes":     2048,
				"used_bytes":      1024,
				"quota_bytes":     10240,
			},
		})
	}))
	defer upstream.Close()

	btSvc, err := beeftv.NewWebService(beeftv.WebOptions{Origin: upstream.URL})
	if err != nil {
		t.Fatalf("beeftv.NewWebService: %v", err)
	}
	defer btSvc.Close()
	btSvc.SetWebCredentialResolver(func(_ context.Context, userID, _ string) (beeftv.Credential, error) {
		return beeftv.Credential{
			BaseURL:   upstream.URL,
			APIKey:    "sk-test-trash",
			AccountID: userID,
		}, nil
	})

	spaceSvc := cloudspace.New(cloudspace.Options{
		BeefTV:              btSvc,
		DeviceName:          "test-web",
		AllowUnsafeTestURLs: true,
	})
	r := gin.New()
	api := r.Group("/api")
	api.Use(func(c *gin.Context) {
		if uid := c.GetHeader("X-Test-User"); uid != "" {
			c.Set(webPrincipalGinKey, &WebPrincipal{
				User: &model.User{ID: uid},
				Credential: beeftv.Credential{
					BaseURL:   upstream.URL,
					APIKey:    "sk-test-trash",
					AccountID: uid,
				},
			})
			c.Request = c.Request.WithContext(btSvc.WithResolvedUserCredential(c.Request.Context(), uid, ""))
		}
		c.Next()
	})
	registerWebCloudSpaceRoutes(api, spaceSvc, nil, nil, nil)

	// Unauthenticated -> 401
	req401 := httptest.NewRequest(http.MethodPost, "/api/cloud-space/trash/purge", nil)
	rec401 := httptest.NewRecorder()
	r.ServeHTTP(rec401, req401)
	if rec401.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d body=%s", rec401.Code, rec401.Body.String())
	}

	// Authenticated -> 200 and forwards POST /v1/beeftv/sync/trash/purge
	req200 := httptest.NewRequest(http.MethodPost, "/api/cloud-space/trash/purge", nil)
	req200.Header.Set("X-Test-User", "u1")
	rec200 := httptest.NewRecorder()
	r.ServeHTTP(rec200, req200)
	if rec200.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d body=%s", rec200.Code, rec200.Body.String())
	}
	if calledMethod != http.MethodPost || calledPath != "/v1/beeftv/sync/trash/purge" {
		t.Fatalf("unexpected upstream call: %s %s", calledMethod, calledPath)
	}
	var env struct {
		Data struct {
			Result struct {
				PurgedCanvases int   `json:"purged_canvases"`
				FreedBytes     int64 `json:"freed_bytes"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec200.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if env.Data.Result.PurgedCanvases != 3 || env.Data.Result.FreedBytes != 2048 {
		t.Fatalf("unexpected result: %+v", env.Data.Result)
	}
}
