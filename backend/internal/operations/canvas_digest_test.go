package operations

import (
	"encoding/json"
	"slices"
	"testing"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
)

type digestProbeDomain struct {
	unusedDomain
	doc      json.RawMessage
	drawings []canvas.CanvasDrawingDocument
	assets   map[string]*model.Asset
}

func (d digestProbeDomain) UserCanvasProject(_, _ string) (json.RawMessage, error) {
	return d.doc, nil
}
func (d digestProbeDomain) OwnedAsset(_, id string) (*model.Asset, error) {
	if a, ok := d.assets[id]; ok {
		return a, nil
	}
	return nil, NotFound("asset_not_found", "missing")
}
func (d digestProbeDomain) UserCanvasDrawing(_, _, drawingID string) (canvas.CanvasDrawingDocument, error) {
	for _, item := range d.drawings {
		if item.DrawingID == drawingID {
			return item, nil
		}
	}
	return canvas.CanvasDrawingDocument{}, NotFound("drawing_not_found", "missing")
}
func (d digestProbeDomain) UserCanvasDrawings(_, _ string) ([]canvas.CanvasDrawingDocument, error) {
	return d.drawings, nil
}

func TestCanvasDigestSurfacesEntityStatusAndSpecializedNodeMedia(t *testing.T) {
	rawDoc := json.RawMessage(`{
		"id": "c-digest",
		"title": "全节点摘要校验",
		"revision": 7,
		"nodes": [
			{
				"id": "char-1",
				"type": "text",
				"title": "林晚",
				"metadata": {
					"workflowKind": "character",
					"entityCategory": "character",
					"characterAssetId": "ent-linwan",
					"characterVisualStatus": "ready",
					"entityRepresentationCount": 2,
					"characterVoiceStatus": "ready",
					"characterVoiceName": "温柔女声",
					"characterCoverUrl": "/api/resources/res-char-cover/file",
					"entityLocked": true
				}
			},
			{
				"id": "conv-1",
				"type": "media-conversion",
				"title": "深度图",
				"metadata": {
					"mediaConversion": {
						"operation": "depth",
						"status": "completed",
						"outputKind": "image",
						"resultStorageKey": "resource:res-depth-1"
					}
				}
			},
			{
				"id": "conv-stale",
				"type": "media-conversion",
				"title": "过期线稿",
				"metadata": {
					"storageKey": "resource:res-old-stale",
					"mediaConversion": {
						"operation": "lineart",
						"status": "stale",
						"outputKind": "image",
						"resultStorageKey": "resource:res-old-stale"
					}
				}
			},
			{
				"id": "draw-1",
				"type": "drawing",
				"title": "构图草图",
				"metadata": {
					"drawingId": "d-real-1",
					"drawingEngine": "excalidraw",
					"drawingShapeCount": 9
				}
			},
			{
				"id": "draw-empty",
				"type": "drawing",
				"title": "空白草图",
				"metadata": {
					"drawingId": "d-empty",
					"drawingEngine": "sketch"
				}
			},
			{
				"id": "ext-url-img",
				"type": "image",
				"title": "纯外链图",
				"metadata": {
					"content": "https://example.com/external.png"
				}
			},
			{
				"id": "ext-storage-img",
				"type": "image",
				"title": "外链 storageKey 图",
				"metadata": {
					"storageKey": "https://example.com/storage-external.png"
				}
			},
			{
				"id": "ext-char",
				"type": "text",
				"title": "外链角色卡",
				"metadata": {
					"workflowKind": "character",
					"characterCoverUrl": "https://example.com/char-cover.png"
				}
			},
			{
				"id": "ext-draw",
				"type": "drawing",
				"title": "外链画板预览",
				"metadata": {
					"drawingPreviewUrl": "https://example.com/drawing-preview.png"
				}
			},
			{
				"id": "ext-conv",
				"type": "media-conversion",
				"title": "外链转换结果",
				"metadata": {
					"mediaConversion": {
						"operation": "depth",
						"status": "completed",
						"outputKind": "image",
						"resultStorageKey": "https://example.com/depth-external.png"
					}
				}
			},
			{
				"id": "conv-ext-fallback",
				"type": "media-conversion",
				"title": "外链转换回退本地资源",
				"metadata": {
					"storageKey": "resource:res-conv-local",
					"mediaConversion": {
						"operation": "depth",
						"status": "completed",
						"outputKind": "image",
						"resultStorageKey": "https://example.com/depth-external.png"
					}
				}
			},
			{
				"id": "char-mixed-cover",
				"type": "text",
				"title": "外链封面但有本地主图",
				"metadata": {
					"workflowKind": "character",
					"characterAssetId": "ent-linwan",
					"characterCoverUrl": "https://example.com/old-cover.png"
				}
			},
			{
				"id": "bt-1",
				"type": "batch-table",
				"title": "换装批量表",
				"metadata": {
					"batchTable": {
						"operation": "try_on",
						"rows": [{"id": "r1"}, {"id": "r2"}]
					}
				}
			},
			{
				"id": "dir-1",
				"type": "director",
				"title": "雨夜片场",
				"metadata": {
					"directorCoverUrl": "/api/resources/res-dir-cover/file",
					"directorStage": {
						"activeShotId": "s1",
						"stage": {"kind": "street_alley"},
						"cast": [{"id": "a1"}],
						"shots": [{"id": "s1"}]
					}
				}
			}
		],
		"connections": []
	}`)

	dom := digestProbeDomain{
		doc: rawDoc,
		drawings: []canvas.CanvasDrawingDocument{{
			DrawingID:         "d-real-1",
			PreviewResourceID: "res-draw-preview",
			Render:            &canvas.CanvasDrawingRender{ResourceID: "res-draw-render"},
		}},
		assets: map[string]*model.Asset{
			"ent-linwan": {
				ID: "ent-linwan", UserID: "owner", Kind: "entity", Category: "character", Title: "林晚",
				PayloadJSON: `{"id":"ent-linwan","kind":"entity","category":"character","title":"林晚","data":{"representations":[{"role":"primary","resourceId":"res-char-cover"},{"role":"turnaround_sheet","resourceId":"res-char-sheet"}]}}`,
			},
		},
	}
	out, err := opCanvasDigest(&Context{UserID: "owner", Domain: dom}, json.RawMessage(`{"canvasId":"c-digest"}`))
	if err != nil {
		t.Fatalf("opCanvasDigest failed: %v", err)
	}
	res := out.(map[string]any)
	nodes := res["nodes"].([]map[string]any)
	byID := map[string]map[string]any{}
	for _, n := range nodes {
		byID[n["id"].(string)] = n
	}

	char := byID["char-1"]
	repIDs, _ := char["representationResourceIds"].([]string)
	if char["workflowKind"] != "character" || char["characterVisualStatus"] != "ready" || char["entityRepresentationCount"] != int64(2) ||
		char["characterVoiceStatus"] != "ready" || char["characterVoiceName"] != "温柔女声" ||
		char["hasMedia"] != true || char["resourceId"] != "res-char-cover" ||
		!slices.Equal(repIDs, []string{"res-char-cover", "res-char-sheet"}) {
		t.Fatalf("unexpected character digest entry: %+v", char)
	}

	conv := byID["conv-1"]
	if conv["hasMedia"] != true || conv["resourceId"] != "res-depth-1" || conv["mediaConversion"] == nil {
		t.Fatalf("unexpected media-conversion digest entry: %+v", conv)
	}
	convStale := byID["conv-stale"]
	if convStale["hasMedia"] == true {
		t.Fatalf("stale media-conversion must not report hasMedia=true: %+v", convStale)
	}

	// Real UI drawing node (drawingId only) resolves canonical render resource from CanvasDrawingReader.
	draw := byID["draw-1"]
	if draw["hasMedia"] != true || draw["resourceId"] != "res-draw-render" || draw["drawingId"] != "d-real-1" || draw["drawingEngine"] != "excalidraw" || draw["drawingShapeCount"] != int64(9) {
		t.Fatalf("unexpected drawing digest entry: %+v", draw)
	}
	drawEmpty := byID["draw-empty"]
	if drawEmpty["hasMedia"] != false || drawEmpty["drawingId"] != "d-empty" {
		t.Fatalf("blank drawing must report hasMedia=false and drawingId: %+v", drawEmpty)
	}
	for _, extID := range []string{"ext-url-img", "ext-storage-img", "ext-char", "ext-draw", "ext-conv"} {
		extNode := byID[extID]
		if extNode["hasMedia"] != false || extNode["mediaSource"] != "external_url" {
			t.Fatalf("%s must report hasMedia=false + mediaSource=external_url: %+v", extID, extNode)
		}
	}
	convFallback := byID["conv-ext-fallback"]
	if convFallback["hasMedia"] != true || convFallback["resourceId"] != "res-conv-local" || convFallback["mediaSource"] != nil {
		t.Fatalf("media-conversion with external resultStorageKey and canonical storageKey must resolve cleanly: %+v", convFallback)
	}
	charMixed := byID["char-mixed-cover"]
	if charMixed["hasMedia"] != true || charMixed["resourceId"] != "res-char-cover" || charMixed["mediaSource"] != nil {
		t.Fatalf("entity card with external cover + canonical reps must clear stale mediaSource: %+v", charMixed)
	}

	bt := byID["bt-1"]
	if bt["batchOperation"] != "try_on" || bt["batchRowCount"] != 2 {
		t.Fatalf("unexpected batch-table digest entry: %+v", bt)
	}

	dir := byID["dir-1"]
	ds, _ := dir["directorSummary"].(map[string]any)
	if ds == nil || ds["hasCover"] != true {
		t.Fatalf("unexpected director digest entry: %+v", dir)
	}
}
