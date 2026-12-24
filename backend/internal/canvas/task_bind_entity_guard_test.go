package canvas

import (
	"encoding/json"
	"testing"
	"time"

	"infinite-canvas/backend/internal/model"
)

func TestReconcileCanvasMediaIgnoresEntityAssetsAndHealsPollutedNodes(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	db := svc.repo.DB()
	now := time.Now().UTC()

	entityPayload := `{"id":"entity-hero","kind":"entity","category":"character","title":"主角","coverUrl":"/api/resources/res-shared/file","data":{"version":1,"definition":{},"representations":[{"id":"rep-1","role":"primary","resourceId":"res-shared","storageKey":"resource:res-shared","url":"/api/resources/res-shared/file"}]}}`
	if err := db.Create(&model.Asset{
		ID:          "entity-hero",
		UserID:      "owner",
		Kind:        "entity",
		Category:    "character",
		Title:       "主角",
		PayloadJSON: entityPayload,
		CreatedAt:   now,
		UpdatedAt:   now,
	}).Error; err != nil {
		t.Fatal(err)
	}

	if got := assetPrimaryResourceID(entityPayload); got != "" {
		t.Fatalf("assetPrimaryResourceID(entity) = %q, want empty", got)
	}

	doc := map[string]any{
		"nodes": []any{
			map[string]any{
				"id":   "img-unbound",
				"type": "image",
				"metadata": map[string]any{
					"storageKey": "resource:res-shared",
					"content":    "/api/resources/res-shared/file",
				},
			},
			map[string]any{
				"id":   "img-polluted",
				"type": "image",
				"metadata": map[string]any{
					"assetId":    "entity-hero",
					"storageKey": "resource:res-shared",
					"content":    "/api/resources/res-shared/file",
					"imageHistory": []any{
						map[string]any{
							"id":         "h-1",
							"assetId":    "entity-hero",
							"storageKey": "resource:res-shared",
						},
					},
				},
			},
		},
	}

	svc.reconcileBoundCanvasDocMediaAssets("owner", doc, "")

	nodes := canvasDocNodes(doc)
	unboundMeta := nodeMetadata(nodes[0].(map[string]any))
	if got := nodeString(unboundMeta, "assetId"); got != "" {
		t.Fatalf("unbound image node got polluted with %q", got)
	}
	pollutedMeta := nodeMetadata(nodes[1].(map[string]any))
	if got := nodeString(pollutedMeta, "assetId"); got != "" {
		t.Fatalf("polluted image node should be cleared when no media asset exists, got %q", got)
	}
	hist := pollutedMeta["imageHistory"].([]any)[0].(map[string]any)
	if got := nodeString(hist, "assetId"); got != "" {
		t.Fatalf("polluted imageHistory entry should be cleared, got %q", got)
	}

	// Now add a real single-file image asset for res-shared and verify both nodes bind to it.
	imgPayload := `{"id":"img-asset-1","kind":"image","category":"material","title":"定妆原图","coverUrl":"/api/resources/res-shared/file","data":{"dataUrl":"/api/resources/res-shared/file","storageKey":"resource:res-shared","width":10,"height":10,"bytes":1,"mimeType":"image/png"}}`
	if err := db.Create(&model.Asset{
		ID:          "img-asset-1",
		UserID:      "owner",
		Kind:        "image",
		Category:    "material",
		Title:       "定妆原图",
		PayloadJSON: imgPayload,
		CreatedAt:   now,
		UpdatedAt:   now,
	}).Error; err != nil {
		t.Fatal(err)
	}
	pollutedNode := nodes[1].(map[string]any)
	pollutedNode["metadata"].(map[string]any)["assetId"] = "entity-hero"
	pollutedNode["metadata"].(map[string]any)["imageHistory"].([]any)[0].(map[string]any)["assetId"] = "entity-hero"

	svc.reconcileBoundCanvasDocMediaAssets("owner", doc, "")
	nodes = canvasDocNodes(doc)
	unboundMeta = nodeMetadata(nodes[0].(map[string]any))
	pollutedMeta = nodeMetadata(nodes[1].(map[string]any))
	hist = pollutedMeta["imageHistory"].([]any)[0].(map[string]any)
	if got := nodeString(unboundMeta, "assetId"); got != "img-asset-1" {
		t.Fatalf("unbound image node assetId = %q, want img-asset-1", got)
	}
	if got := nodeString(pollutedMeta, "assetId"); got != "img-asset-1" {
		t.Fatalf("polluted image node assetId = %q, want img-asset-1", got)
	}
	if got := nodeString(hist, "assetId"); got != "img-asset-1" {
		t.Fatalf("polluted imageHistory assetId = %q, want img-asset-1", got)
	}

	if _, err := json.Marshal(doc); err != nil {
		t.Fatal(err)
	}
}
