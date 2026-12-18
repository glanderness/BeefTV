package operations

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/canvas"
)

type digestProbeDomain struct {
	unusedDomain
	doc      json.RawMessage
	drawings []canvas.CanvasDrawingDocument
}

func (d digestProbeDomain) UserCanvasProject(_, _ string) (json.RawMessage, error) {
	return d.doc, nil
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
	if char["workflowKind"] != "character" || char["characterVisualStatus"] != "ready" || char["entityRepresentationCount"] != int64(2) ||
		char["characterVoiceStatus"] != "ready" || char["characterVoiceName"] != "温柔女声" ||
		char["hasMedia"] != true || char["resourceId"] != "res-char-cover" {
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
	if draw["hasMedia"] != true || draw["resourceId"] != "res-draw-render" || draw["drawingEngine"] != "excalidraw" || draw["drawingShapeCount"] != int64(9) {
		t.Fatalf("unexpected drawing digest entry: %+v", draw)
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
