package operations_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func seedOrganizeTestAsset(t *testing.T, h *harness, payload map[string]any) {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.UpsertUserAsset(h.userID, raw); err != nil {
		t.Fatal(err)
	}
}

func seedOrganizeTestResource(t *testing.T, h *harness, userID, resourceID string) {
	t.Helper()
	res := model.Resource{
		ID:       resourceID,
		UserID:   userID,
		Kind:     "image",
		MimeType: "image/png",
		Size:     1024,
		Width:    100,
		Height:   100,
		Status:   model.ResourceStatusReady,
	}
	if err := h.service.Database().Create(&res).Error; err != nil {
		t.Fatal(err)
	}
}

func TestAssetOrganizeOperations(t *testing.T) {
	h := newHarness(t)
	seedOrganizeTestResource(t, h, h.userID, "res-org-1")
	seedOrganizeTestResource(t, h, h.userID, "res-org-2")

	seedOrganizeTestAsset(t, h, map[string]any{
		"id":       "org-img-1",
		"kind":     "image",
		"category": "material",
		"title":    "夜景女一草图",
		"coverUrl": "",
		"tags":     []string{"夜景"},
		"source":   "生成任务",
		"metadata": map[string]any{"generationEffectKey": "eff-org-1"},
		"data":     map[string]any{"dataUrl": "", "storageKey": "resource:res-org-1", "width": 100, "height": 100, "bytes": 10, "mimeType": "image/png"},
	})
	seedOrganizeTestAsset(t, h, map[string]any{
		"id":       "org-img-2",
		"kind":     "image",
		"category": "material",
		"title":    "机甲盔甲参考",
		"coverUrl": "",
		"tags":     []string{},
		"source":   "manual",
		"data":     map[string]any{"dataUrl": "", "storageKey": "resource:res-org-2", "width": 100, "height": 100, "bytes": 10, "mimeType": "image/png"},
	})

	// 1. Read-only assistant cannot invoke asset.organize.
	roCaller := operations.AssistantCaller(&agentops.AssistantScope{PermissionMode: "read-only", CanvasID: h.canvasID}, false)
	if _, err := h.execute(t, roCaller, "asset.organize", "org-ro-1", map[string]any{"action": "list_folders"}); err == nil {
		t.Fatal("expected read-only assistant to be denied asset.organize")
	}

	// 2. Canvas assistant can create folder and list folders.
	canvasCaller := operations.AssistantCaller(&agentops.AssistantScope{PermissionMode: "canvas", CanvasID: h.canvasID}, false)
	createdRes, err := h.execute(t, canvasCaller, "asset.organize", "org-create-folder-1", map[string]any{
		"action":     "create_folder",
		"folderName": "主角参考",
	})
	if err != nil {
		t.Fatalf("create_folder failed: %v", err)
	}
	createdBytes, _ := json.Marshal(createdRes.Result)
	var createdMap struct {
		Folder struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"folder"`
	}
	if err := json.Unmarshal(createdBytes, &createdMap); err != nil || createdMap.Folder.ID == "" {
		t.Fatalf("expected created folder with id, got %s (%v)", string(createdBytes), err)
	}
	folderID := createdMap.Folder.ID

	listRes, err := h.execute(t, canvasCaller, "asset.organize", "org-list-1", map[string]any{
		"action": "list_folders",
	})
	if err != nil {
		t.Fatalf("list_folders failed: %v", err)
	}
	rawList, _ := json.Marshal(listRes.Result)
	if !strings.Contains(string(rawList), "主角参考") {
		t.Fatalf("expected listed folders to contain created folder, got %s", string(rawList))
	}

	// 3. Batch organize into existing folder by folderName + category + tags + saveToLibrary.
	orgRes, err := h.execute(t, canvasCaller, "asset.organize", "org-batch-1", map[string]any{
		"assetIds":      []string{"org-img-1", "org-img-2"},
		"folderName":    "主角参考",
		"category":      "character",
		"tags":          []string{"主角", "定妆"},
		"saveToLibrary": true,
	})
	if err != nil {
		t.Fatalf("organize batch failed: %v", err)
	}
	orgMap := orgRes.Result.(map[string]any)
	if orgMap["folderId"] != folderID {
		t.Fatalf("expected folderId=%s, got %v", folderID, orgMap["folderId"])
	}

	raw1, err := h.service.UserAsset(h.userID, "org-img-1")
	if err != nil {
		t.Fatal(err)
	}
	var doc1 map[string]any
	if err := json.Unmarshal(raw1, &doc1); err != nil {
		t.Fatal(err)
	}
	if doc1["folderId"] != folderID || doc1["category"] != "character" {
		t.Fatalf("expected folderId=%s and category=character, got folderId=%v category=%v", folderID, doc1["folderId"], doc1["category"])
	}
	meta1, _ := doc1["metadata"].(map[string]any)
	if saved, _ := meta1["savedToLibrary"].(bool); !saved {
		t.Fatalf("expected metadata.savedToLibrary=true, got %#v", meta1)
	}
	tags1, _ := doc1["tags"].([]any)
	if len(tags1) != 3 {
		t.Fatalf("expected appended 3 tags (夜景+主角+定妆), got %#v", tags1)
	}

	// 4. Auto-create missing folder, overwrite tags, rename single asset.
	autoRes, err := h.execute(t, canvasCaller, "asset.organize", "org-single-1", map[string]any{
		"assetIds":              []string{"org-img-2"},
		"folderName":            "道具甲胄",
		"createFolderIfMissing": true,
		"category":              "prop",
		"title":                 "银甲参考图",
		"tags":                  []string{"战甲"},
		"appendTags":            false,
	})
	if err != nil {
		t.Fatalf("auto-create folder organize failed: %v", err)
	}
	autoMap := autoRes.Result.(map[string]any)
	if autoMap["createdFolder"] == nil {
		t.Fatalf("expected createdFolder in result, got %#v", autoMap)
	}

	raw2, err := h.service.UserAsset(h.userID, "org-img-2")
	if err != nil {
		t.Fatal(err)
	}
	var doc2 map[string]any
	if err := json.Unmarshal(raw2, &doc2); err != nil {
		t.Fatal(err)
	}
	if doc2["title"] != "银甲参考图" || doc2["category"] != "prop" {
		t.Fatalf("unexpected doc2 title/category: %#v", doc2)
	}
	tags2, _ := doc2["tags"].([]any)
	if len(tags2) != 1 || tags2[0] != "战甲" {
		t.Fatalf("expected overwritten tag 战甲, got %#v", tags2)
	}

	// 5. Move back to uncategorized using folderId="".
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-uncat-1", map[string]any{
		"assetIds": []string{"org-img-2"},
		"folderId": "",
	}); err != nil {
		t.Fatalf("uncategorize organize failed: %v", err)
	}
	raw2Uncat, err := h.service.UserAsset(h.userID, "org-img-2")
	if err != nil {
		t.Fatal(err)
	}
	var doc2Uncat map[string]any
	if err := json.Unmarshal(raw2Uncat, &doc2Uncat); err != nil {
		t.Fatal(err)
	}
	if fid, _ := doc2Uncat["folderId"].(string); fid != "" {
		t.Fatalf("expected uncategorized folderId='', got %q", fid)
	}

	// 6. Locked entity card cannot have title/category overwritten via asset.organize.
	if _, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "org-lock-entity-1", map[string]any{
		"category":   "character",
		"title":      "定稿女主",
		"definition": map[string]any{"role": "主角"},
		"locked":     true,
	}); err != nil {
		t.Fatalf("seed locked entity failed: %v", err)
	}
	listAfter, err := h.execute(t, canvasCaller, "asset.list", "", map[string]any{"kind": "entity"})
	if err != nil {
		t.Fatal(err)
	}
	pageBytes, _ := json.Marshal(listAfter.Result)
	var page struct {
		Assets []struct {
			ID string `json:"id"`
		} `json:"assets"`
	}
	if err := json.Unmarshal(pageBytes, &page); err != nil || len(page.Assets) == 0 {
		t.Fatalf("failed to load seeded entity card: %v %s", err, string(pageBytes))
	}
	lockedID := page.Assets[0].ID
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-locked-title-1", map[string]any{
		"assetIds": []string{lockedID},
		"title":    "私自改名",
	}); err == nil {
		t.Fatal("expected locked entity card title mutation via asset.organize to fail")
	}

	// Unlocked entity card also rejects title/category mutation via asset.organize so version stays monotonic.
	if _, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "org-unlock-entity-1", map[string]any{
		"id":         "entity-org-unlocked",
		"category":   "character",
		"title":      "未锁定女主",
		"definition": map[string]any{"role": "主角"},
		"locked":     false,
	}); err != nil {
		t.Fatalf("seed unlocked entity failed: %v", err)
	}
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-unlocked-title-1", map[string]any{
		"assetIds": []string{"entity-org-unlocked"},
		"title":    "绕过改名",
	}); err == nil {
		t.Fatal("expected unlocked entity card title mutation via asset.organize to fail")
	}
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-unlocked-cat-1", map[string]any{
		"assetIds": []string{"entity-org-unlocked"},
		"category": "material",
	}); err == nil {
		t.Fatal("expected entity card category mutation to material via asset.organize to fail")
	}
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-unlocked-tags-1", map[string]any{
		"assetIds": []string{"entity-org-unlocked"},
		"tags":     []string{"可归档"},
	}); err != nil {
		t.Fatalf("expected entity card filing tags via asset.organize to succeed: %v", err)
	}

	// 7. Foreign asset belonging to another user is rejected.
	if err := h.service.Database().Create(&model.Workspace{ID: "other-user", Name: "其他工作区"}).Error; err != nil {
		t.Fatal(err)
	}
	seedOrganizeTestResource(t, h, "other-user", "res-org-foreign")
	otherRaw, _ := json.Marshal(map[string]any{
		"id":       "foreign-asset-1",
		"kind":     "image",
		"category": "material",
		"title":    "他人素材",
		"coverUrl": "",
		"tags":     []string{},
		"data":     map[string]any{"dataUrl": "", "storageKey": "resource:res-org-foreign", "width": 100, "height": 100, "bytes": 10, "mimeType": "image/png"},
	})
	if _, err := h.service.UpsertUserAsset("other-user", otherRaw); err != nil {
		t.Fatal(err)
	}
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-foreign-1", map[string]any{
		"assetIds": []string{"foreign-asset-1"},
		"tags":     []string{"越权"},
	}); err == nil {
		t.Fatal("expected foreign asset to be rejected")
	}

	// 8. Project-versioned character rejects metadata overwrite via asset.organize, while allowing folderId move.
	seedOrganizeTestAsset(t, h, map[string]any{
		"id":               "org-versioned-entity-1",
		"kind":             "entity",
		"category":         "character",
		"primaryVersionId": "ver-1",
		"title":            "分集固定女主",
		"coverUrl":         "",
		"tags":             []string{},
		"data":             map[string]any{"version": 1, "definition": map[string]any{"role": "女主"}},
	})
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-ver-meta-1", map[string]any{
		"assetIds": []string{"org-versioned-entity-1"},
		"tags":     []string{"篡改"},
	}); err == nil {
		t.Fatal("expected project-versioned character metadata mutation via asset.organize to fail")
	}
	if _, err := h.execute(t, canvasCaller, "asset.organize", "org-ver-move-1", map[string]any{
		"assetIds":   []string{"org-versioned-entity-1"},
		"folderName": "主角参考",
	}); err != nil {
		t.Fatalf("expected project-versioned character folder move to succeed: %v", err)
	}
}
