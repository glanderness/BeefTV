package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestFetchShowcaseCatalogCachesAndFallsBackGracefully(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/beeftv/showcase" {
			http.NotFound(w, r)
			return
		}
		n := hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data": map[string]any{
				"revision":   "rev-1",
				"categories": []string{"爆款复刻"},
				"cases": []map[string]any{
					{
						"id":                "case-live-1",
						"slug":              "case-live-1-community",
						"category":          "爆款复刻",
						"source":            "community",
						"author":            map[string]any{"handle": "director_lin", "displayName": "林导", "avatarUrl": "https://cdn.example.com/lin.png"},
						"kind":               "workflow_template",
						"mode":               "prompt_direct",
						"title":              "服务端动态案例",
						"subtitle":           "热更新测试",
						"durationLabel":      "15s",
						"aspect":             "9:16",
						"coverVariant":       "viral-swap",
						"posterUrl":          "/showcase/viral-character-swap.webp",
						"previewVideoUrl":    "https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1/viral-character-swap.mp4",
						"templateBundleUrl":  "https://beeftv.cn/api/templates/case-live-1.json",
						"defaultImageModel":  "gpt-image-2.6",
						"defaultVideoModel":  "minimax-h3-beeftv",
						"featuredModels":     []string{"minimax-h3-beeftv"},
						"seedReferenceVideo": false,
						"hasAudio":           true,
						"workflowSummary":    "零素材直出试样",
						"starterAssets":      []map[string]any{{"kind": "image", "label": "示例主角图", "url": "https://cdn.example.com/hero.png", "role": "主角参考图"}},
						"skillId":            "viral-video-clone",
						"slotPlaceholder":   "【替换】",
						"promptTemplate":    "请替换【替换】",
						"replacementHints":  []map[string]any{{"id": "h1", "label": "试试1", "value": "角色1"}},
					},
					{
						"id":              "invalid-missing-video",
						"title":           "Broken",
						"previewVideoUrl": "",
					},
				},
				"hit": n,
			},
		})
	}))
	defer srv.Close()

	now := time.Date(2026, 12, 15, 13, 0, 0, 0, time.UTC)
	svc, err := New(Options{
		DataDir:    t.TempDir(),
		Origin:     srv.URL,
		HTTPClient: srv.Client(),
		Now:        func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("New service failed: %v", err)
	}
	defer svc.Close()

	res1 := svc.FetchShowcaseCatalog(context.Background(), false)
	if res1.Source != "server" || len(res1.Cases) != 1 || res1.Cases[0].ID != "case-live-1" {
		t.Fatalf("unexpected first result: %+v", res1)
	}
	gotCase := res1.Cases[0]
	if gotCase.Slug != "case-live-1-community" || gotCase.Source != "community" || gotCase.Kind != "workflow_template" ||
		gotCase.Mode != "prompt_direct" || gotCase.WorkflowSummary != "零素材直出试样" ||
		gotCase.SeedReferenceVideo == nil || *gotCase.SeedReferenceVideo ||
		gotCase.HasAudio == nil || !*gotCase.HasAudio ||
		len(gotCase.FeaturedModels) != 1 || len(gotCase.StarterAssets) != 1 ||
		gotCase.TemplateBundleURL != "https://beeftv.cn/api/templates/case-live-1.json" ||
		gotCase.Author == nil || gotCase.Author.Handle != "director_lin" || gotCase.Author.DisplayName != "林导" {
		t.Fatalf("community ecosystem fields lost in proxy: %+v", gotCase)
	}
	if hits.Load() != 1 {
		t.Fatalf("expected 1 upstream hit, got %d", hits.Load())
	}

	// Second call within 60s should serve from cache without hitting server again.
	res2 := svc.FetchShowcaseCatalog(context.Background(), false)
	if hits.Load() != 1 || len(res2.Cases) != 1 {
		t.Fatalf("expected cache hit, hits=%d", hits.Load())
	}
	if res2.Cases[0].Author == nil || res2.Cases[0].Author.Handle != "director_lin" || res2.Cases[0].TemplateBundleURL == "" || len(res2.Cases[0].StarterAssets) != 1 || res2.Cases[0].Mode != "prompt_direct" {
		t.Fatalf("community ecosystem fields lost in cache clone: %+v", res2.Cases[0])
	}

	// Force refresh hits upstream again.
	_ = svc.FetchShowcaseCatalog(context.Background(), true)
	if hits.Load() != 2 {
		t.Fatalf("expected force refresh to hit upstream, hits=%d", hits.Load())
	}

	// Offline upstream returns graceful offline result when no cache exists.
	srv.Close()
	svcCold, err := New(Options{
		DataDir:    t.TempDir(),
		Origin:     srv.URL,
		HTTPClient: srv.Client(),
	})
	if err != nil {
		t.Fatalf("New cold service failed: %v", err)
	}
	defer svcCold.Close()
	resOffline := svcCold.FetchShowcaseCatalog(context.Background(), false)
	if resOffline.Source != "offline" || len(resOffline.Cases) != 0 {
		t.Fatalf("expected empty offline fallback, got %+v", resOffline)
	}
}
