package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"strings"
	"testing"
)

func TestProjectSearchUsesRealLinksAndRechecksMembership(t *testing.T) {
	svc, db := newProjectAssetLinkTestService(t)
	svc.dataDir = t.TempDir()
	if err := db.AutoMigrate(&model.CanvasProject{}, &model.SystemSetting{}, &model.UserDailyUploadUsage{}, &model.UserUploadReservation{}); err != nil {
		t.Fatal(err)
	}
	for _, p := range []model.Project{{ID: "p1", UserID: "owner", Name: "first", Status: model.ProjectStatusActive}, {ID: "p2", UserID: "owner", Name: "second", Status: model.ProjectStatusActive}, {ID: "foreign", UserID: "other", Name: "secret", Status: model.ProjectStatusActive}} {
		if err := db.Create(&p).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []model.CanvasProject{{ID: "current", UserID: "owner", ProjectID: "p1", Title: "Current", PayloadJSON: `{"id":"current","nodes":[]}`}, {ID: "same", UserID: "owner", ProjectID: "p1", Title: "Same", PayloadJSON: `{"nodes":[]}`}, {ID: "unrelated", UserID: "owner", ProjectID: "p2", Title: "Secret", PayloadJSON: `{"nodes":[]}`}, {ID: "other-owner", UserID: "other", ProjectID: "p1", Title: "Foreign", PayloadJSON: `{"nodes":[]}`}, {ID: "standalone", UserID: "owner", PayloadJSON: `{"nodes":[]}`}} {
		if err := db.Create(&c).Error; err != nil {
			t.Fatal(err)
		}
	}
	var picture bytes.Buffer
	png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 2, 2)))
	resource, err := svc.UploadResourceFile("owner", "picture.png", int64(picture.Len()), "image", 2, 2, 0, bytes.NewReader(picture.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	standaloneDocument := `{"nodes":[{"id":"direct","type":"image","title":"Reference","metadata":{"storageKey":"resource:` + resource.ID + `"}}]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "standalone").Update("payload_json", standaloneDocument).Error; err != nil {
		t.Fatal(err)
	}
	for _, a := range []model.Asset{{ID: "linked", UserID: "owner", Title: "Interview", Kind: "image", PayloadJSON: `{"id":"linked","title":"Interview","kind":"image","resourceId":"` + resource.ID + `"}`}, {ID: "spoof", UserID: "owner", Title: "Secret", Kind: "video", PayloadJSON: `{"id":"spoof","title":"Secret","kind":"video","metadata":{"projectName":"p1","projectIds":["p1"]}}`}, {ID: "foreign-asset", UserID: "other", Title: "Secret", Kind: "video", PayloadJSON: `{"id":"foreign-asset","title":"Secret","kind":"video"}`}} {
		if err := db.Create(&a).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, link := range []model.ProjectAssetLink{{ID: "l1", ProjectID: "p1", AssetID: "linked"}, {ID: "l2", ProjectID: "p1", AssetID: "foreign-asset"}} {
		if err := db.Create(&link).Error; err != nil {
			t.Fatal(err)
		}
	}
	session := svc.BindDomain(nil).(operations.ProjectSearch)
	standalone, err := session.SearchAgentProject("owner", "standalone", "media", "Reference", "image", 1, 1)
	if err != nil {
		t.Fatal(err)
	}
	standaloneRaw, _ := json.Marshal(standalone)
	if !strings.Contains(string(standaloneRaw), "direct") || strings.Contains(string(standaloneRaw), "linked") {
		t.Fatalf("standalone scope %s", standaloneRaw)
	}
	second, err := session.SearchAgentProject("owner", "standalone", "media", "Reference", "image", 2, 1)
	if err != nil {
		t.Fatal(err)
	}
	secondRaw, _ := json.Marshal(second)
	if strings.Contains(string(secondRaw), "direct") {
		t.Fatalf("pagination repeated item %s", secondRaw)
	}
	found, err := session.SearchAgentProject("owner", "current", "media", "", "", 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(found)
	if !strings.Contains(string(raw), "linked") || strings.Contains(string(raw), "Secret") || strings.Contains(string(raw), "foreign") || strings.Contains(string(raw), "projectCounts") {
		t.Fatalf("project leaked/empty %s", raw)
	}
	found, err = session.SearchAgentProject("owner", "current", "canvas", "", "", 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ = json.Marshal(found)
	if !strings.Contains(string(raw), "same") || strings.Contains(string(raw), "unrelated") || strings.Contains(string(raw), "other-owner") {
		t.Fatalf("canvas leakage %s", raw)
	}
	scope := &agentops.AssistantScope{CanvasID: "current", ProjectReference: func(kind, id string) error { return svc.ValidateAgentProjectReference("owner", "current", kind, id) }}
	registry := operations.NewRegistry(svc, operations.NewStore(db))
	operations.RegisterDefaultOps(registry)
	run := func(op string, params any) (operations.Result, error) {
		raw, _ := json.Marshal(params)
		return registry.Execute(operations.Request{UserID: "owner", Op: op, Params: raw, Caller: operations.AssistantCaller(scope, false)})
	}
	overview, err := run("media.overview", map[string]any{"canvasId": "current", "assetId": "linked"})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(overview.Result)
	var media operations.MediaResult
	if err := json.Unmarshal(encoded, &media); err != nil {
		t.Fatal(err)
	}
	if media.Source.Version == "" {
		t.Fatalf("missing actual source version %+v", overview)
	}
	if _, err := run("media.inspect", map[string]any{"canvasId": "current", "assetId": "linked", "expectedVersion": media.Source.Version}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"spoof", "foreign-asset"} {
		if _, err := run("asset.get", map[string]any{"assetId": id}); err == nil {
			t.Fatalf("unauthorized %s", id)
		}
	}
	if err := db.Where("id = ?", "l1").Delete(&model.ProjectAssetLink{}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := run("media.inspect", map[string]any{"canvasId": "current", "assetId": "linked", "expectedVersion": media.Source.Version}); err == nil {
		t.Fatal("revoked search result still readable")
	}
	db.Create(&model.ProjectAssetLink{ID: "l3", ProjectID: "p1", AssetID: "linked"})
	db.Model(&model.CanvasProject{}).Where("id = ?", "current").Update("project_id", "p2")
	if _, err := run("asset.get", map[string]any{"assetId": "linked"}); err == nil {
		t.Fatal("project switch preserved old search authorization")
	}
	if err := svc.ValidateAgentProjectReference("owner", "standalone", "asset", "linked"); err == nil {
		t.Fatal("standalone expanded library")
	}
	// 同回合内新生成并绑定到独立画布节点的自有素材，即使不在回合初 AssetIDs 快照里也应允许按 assetId 审片；
	// 但未绑定到该画布的自有素材或他人素材仍必须拒绝。
	boundAsset := model.Asset{
		ID:          "bound-in-turn",
		UserID:      "owner",
		Title:       "Bound Result",
		Kind:        "image",
		PayloadJSON: `{"id":"bound-in-turn","title":"Bound Result","kind":"image","resourceId":"` + resource.ID + `"}`,
	}
	if err := db.Create(&boundAsset).Error; err != nil {
		t.Fatal(err)
	}
	boundDoc := `{"nodes":[{"id":"direct","type":"image","title":"Reference","metadata":{"assetId":"bound-in-turn","storageKey":"resource:` + resource.ID + `"}},{"id":"spoof-foreign","type":"image","title":"Spoof","metadata":{"assetId":"foreign-asset","storageKey":"resource:` + resource.ID + `"}}]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "standalone").Update("payload_json", boundDoc).Error; err != nil {
		t.Fatal(err)
	}
	standaloneScope := &agentops.AssistantScope{
		CanvasID: "standalone",
		ProjectReference: func(kind, id string) error {
			return svc.ValidateAgentProjectReference("owner", "standalone", kind, id)
		},
	}
	runStandalone := func(op string, params any) (operations.Result, error) {
		raw, _ := json.Marshal(params)
		return registry.Execute(operations.Request{UserID: "owner", Op: op, Params: raw, Caller: operations.AssistantCaller(standaloneScope, false)})
	}
	if _, err := runStandalone("media.overview", map[string]any{"canvasId": "standalone", "assetId": " bound-in-turn "}); err != nil {
		t.Fatalf("same-turn bound asset on standalone canvas should be readable by assetId: %v", err)
	}
	if _, err := runStandalone("asset.get", map[string]any{"assetId": "bound-in-turn"}); err != nil {
		t.Fatalf("same-turn bound asset on standalone canvas should pass asset.get: %v", err)
	}
	if _, err := runStandalone("media.overview", map[string]any{"canvasId": "standalone", "assetId": "linked"}); err == nil {
		t.Fatal("unbound owner asset on standalone canvas must remain denied")
	}
	if _, err := runStandalone("media.overview", map[string]any{"canvasId": "standalone", "assetId": "foreign-asset"}); err == nil {
		t.Fatal("foreign asset must remain denied even if its assetId appears in canvas payload")
	}
	// 项目画布撤回项目链接后：画布仍引用的素材按画布范围继续可读（与 nodeId/resourceId 口径一致）；
	// 画布也不再引用时才按 ProjectAssetLink 撤回拒绝。
	projectDocWithLinked := `{"id":"current","nodes":[{"id":"n-linked","type":"image","title":"Linked","metadata":{"assetId":"linked","storageKey":"resource:` + resource.ID + `"}}]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "current").Updates(map[string]any{"project_id": "p1", "payload_json": projectDocWithLinked}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Where("project_id = ? AND asset_id = ?", "p1", "linked").Delete(&model.ProjectAssetLink{}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := run("media.overview", map[string]any{"canvasId": "current", "assetId": "linked"}); err != nil {
		t.Fatalf("canvas-referenced asset must stay readable after project link removal: %v", err)
	}
	if _, err := run("asset.get", map[string]any{"assetId": "linked"}); err != nil {
		t.Fatalf("canvas-referenced asset.get must stay readable after project link removal: %v", err)
	}
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "current").Update("payload_json", `{"id":"current","nodes":[]}`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := run("media.overview", map[string]any{"canvasId": "current", "assetId": "linked"}); err == nil {
		t.Fatal("revoked project link must be denied once canvas no longer references the asset")
	}
	if _, err := run("asset.get", map[string]any{"assetId": "linked"}); err == nil {
		t.Fatal("revoked project link asset.get must be denied once canvas no longer references the asset")
	}
	db.Create(&model.ProjectAssetLink{ID: "l4", ProjectID: "p1", AssetID: "linked"})
	page, err := svc.CanvasService().UserAssetsPage("owner", 1, 20, canvas.UserAssetPageFilter{ProjectID: "p1"})
	if err != nil || len(page.Assets) != 1 || len(page.ProjectCounts) != 0 {
		t.Fatalf("scoped filter=%+v err=%v", page, err)
	}
}

func TestMultiEpisodeWorkspaceProjectSharesEntitiesAndCanvases(t *testing.T) {
	svc, ep1ID, _ := newAssistantTurnService(t)
	db := svc.repo.DB()
	entityAsset := model.Asset{
		ID:          "entity-linwan",
		UserID:      "local",
		Title:       "林晚",
		Kind:        "entity",
		Category:    "character",
		PayloadJSON: `{"id":"entity-linwan","kind":"entity","category":"character","title":"林晚","data":{"definition":{"appearance":"冷白皮凤眼"}}}`,
	}
	if err := db.Create(&entityAsset).Error; err != nil {
		t.Fatal(err)
	}
	var keyframePNG bytes.Buffer
	png.Encode(&keyframePNG, image.NewRGBA(image.Rect(0, 0, 2, 2)))
	ep1Res, err := svc.UploadResourceFile("local", "ep1-keyframe.png", int64(keyframePNG.Len()), "image", 2, 2, 0, bytes.NewReader(keyframePNG.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	ep1Payload := `{"id":"` + ep1ID + `","workspaceProjectId":"` + ep1ID + `","nodes":[{"id":"n-linwan","type":"text","title":"林晚","metadata":{"characterAssetId":"entity-linwan"}},{"id":"n-ep1-stale","type":"image","title":"雨夜当铺已删旧稿","metadata":{"storageKey":"resource:deleted-ep1-res"}},{"id":"n-ep1-keyframe","type":"image","title":"雨夜当铺首帧","metadata":{"storageKey":"resource:` + ep1Res.ID + `"}}]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", ep1ID).Updates(map[string]any{"title": "雨夜当铺", "payload_json": ep1Payload}).Error; err != nil {
		t.Fatal(err)
	}
	ep2 := model.CanvasProject{
		ID:          "series-ep2",
		UserID:      "local",
		Title:       "第2集 · 当不起的时间",
		Revision:    1,
		PayloadJSON: `{"id":"series-ep2","workspaceProjectId":"` + ep1ID + `","nodes":[]}`,
	}
	unrelated := model.CanvasProject{
		ID:          "unrelated-series",
		UserID:      "local",
		Title:       "别的作品",
		Revision:    1,
		PayloadJSON: `{"id":"unrelated-series","nodes":[{"id":"n-other","type":"text","title":"路人","metadata":{"characterAssetId":"entity-other"}}]}`,
	}
	dangling := model.CanvasProject{
		ID:          "dangling-group-ep",
		UserID:      "local",
		Title:       "悬空分组画布",
		Revision:    1,
		PayloadJSON: `{"id":"dangling-group-ep","workspaceProjectId":"missing-root-id","nodes":[]}`,
	}
	otherEntity := model.Asset{
		ID:          "entity-other",
		UserID:      "local",
		Title:       "路人",
		Kind:        "entity",
		Category:    "character",
		PayloadJSON: `{"id":"entity-other","kind":"entity","category":"character","title":"路人","data":{"definition":{}}}`,
	}
	for _, row := range []any{&ep2, &unrelated, &dangling, &otherEntity} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	registry := operations.NewRegistry(svc, operations.NewStore(db))
	operations.RegisterDefaultOps(registry)
	ep2Scope := &agentops.AssistantScope{
		CanvasID: "series-ep2",
		ProjectReference: func(kind, id string) error {
			return svc.ValidateAgentProjectReference("local", "series-ep2", kind, id)
		},
	}
	runEp2 := func(op, opID string, params any) (operations.Result, error) {
		raw, _ := json.Marshal(params)
		return registry.Execute(operations.Request{UserID: "local", Op: op, OpID: opID, Params: raw, Caller: operations.AssistantCaller(ep2Scope, false)})
	}
	if _, err := runEp2("asset.get", "", map[string]any{"assetId": "entity-linwan"}); err != nil {
		t.Fatalf("ep2 must read sibling ep1 entity card via asset.get: %v", err)
	}
	if _, err := runEp2("canvas.get", "", map[string]any{"canvasId": ep1ID}); err != nil {
		t.Fatalf("ep2 must read sibling ep1 canvas via canvas.get: %v", err)
	}
	canvasSearch, err := runEp2("project.canvas.search", "", map[string]any{"canvasId": "series-ep2", "query": "雨夜当铺"})
	canvasSearchRaw, _ := json.Marshal(canvasSearch.Result)
	if err != nil || !strings.Contains(string(canvasSearchRaw), ep1ID) {
		t.Fatalf("project.canvas.search must find sibling episode by canvasTitle: data=%s err=%v", canvasSearchRaw, err)
	}
	mediaSearch, err := runEp2("project.media.search", "", map[string]any{"canvasId": "series-ep2", "query": "雨夜当铺"})
	mediaSearchRaw, _ := json.Marshal(mediaSearch.Result)
	if err != nil || !strings.Contains(string(mediaSearchRaw), "n-ep1-keyframe") || strings.Contains(string(mediaSearchRaw), "n-ep1-stale") {
		t.Fatalf("project.media.search must skip stale sibling resource and return ready sibling media node: data=%s err=%v", mediaSearchRaw, err)
	}
	// Current episode media is scanned BEFORE earlier siblings so 1000+ nodes in ep1 never starve ep2.
	var bulkNodes strings.Builder
	bulkNodes.WriteString(`{"id":"` + ep1ID + `","workspaceProjectId":"` + ep1ID + `","nodes":[`)
	for i := 0; i < 1005; i++ {
		if i > 0 {
			bulkNodes.WriteByte(',')
		}
		bulkNodes.WriteString(`{"id":"filler","type":"text","title":"filler"}`)
	}
	bulkNodes.WriteString(`]}`)
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", ep1ID).Update("payload_json", bulkNodes.String()).Error; err != nil {
		t.Fatal(err)
	}
	ep2WithOwnMedia := `{"id":"series-ep2","workspaceProjectId":"` + ep1ID + `","nodes":[{"id":"n-ep2-hero","type":"image","title":"第2集当前镜头","metadata":{"storageKey":"resource:` + ep1Res.ID + `"}}]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "series-ep2").Update("payload_json", ep2WithOwnMedia).Error; err != nil {
		t.Fatal(err)
	}
	ep2MediaSearch, err := runEp2("project.media.search", "", map[string]any{"canvasId": "series-ep2", "query": "第2集当前镜头"})
	ep2MediaRaw, _ := json.Marshal(ep2MediaSearch.Result)
	if err != nil || !strings.Contains(string(ep2MediaRaw), "n-ep2-hero") {
		t.Fatalf("current episode media must not be starved by 1000+ nodes in earlier sibling: data=%s err=%v", ep2MediaRaw, err)
	}
	// Restore ep1 payload for subsequent asset.entity.upsert / isolation checks.
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", ep1ID).Update("payload_json", ep1Payload).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := runEp2("asset.entity.upsert", "ep2-place-linwan", map[string]any{
		"id":               "entity-linwan",
		"canvasId":         "series-ep2",
		"expectedRevision": 1,
		"placeOnCanvas":    true,
	}); err != nil {
		t.Fatalf("ep2 must place sibling ep1 entity card onto ep2 canvas: %v", err)
	}
	if _, err := runEp2("canvas.get", "", map[string]any{"canvasId": "unrelated-series"}); err == nil {
		t.Fatal("ep2 must NOT read unrelated standalone canvas")
	}
	if _, err := runEp2("asset.get", "", map[string]any{"assetId": "entity-other"}); err == nil {
		t.Fatal("ep2 must NOT read entity card bound only to unrelated project")
	}
	if err := svc.ValidateAgentProjectReference("local", "dangling-group-ep", "canvas", ep1ID); err == nil {
		t.Fatal("canvas with dangling/unowned workspaceProjectId must not access other canvases")
	}
}

func TestAssistantMediaResourceScopeAuthorizesCanvasAndEntityResourcesWithoutLeakingOthers(t *testing.T) {
	svc, db := newProjectAssetLinkTestService(t)
	svc.dataDir = t.TempDir()
	if err := db.AutoMigrate(&model.CanvasProject{}, &model.Project{}, &model.SystemSetting{}, &model.UserDailyUploadUsage{}, &model.UserUploadReservation{}); err != nil {
		t.Fatal(err)
	}
	uploadPNG := func(owner, name string) *model.Resource {
		t.Helper()
		var buf bytes.Buffer
		_ = png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 2, 2)))
		res, err := svc.UploadResourceFile(owner, name, int64(buf.Len()), "image", 2, 2, 0, bytes.NewReader(buf.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	resCover := uploadPNG("owner", "cover.png")
	resRep2 := uploadPNG("owner", "rep2.png")
	resAttached := uploadPNG("owner", "attached.png")
	resProject := uploadPNG("owner", "project.png")
	resUnrelated := uploadPNG("owner", "unrelated.png")
	resForeign := uploadPNG("other", "foreign.png")

	for _, p := range []model.Project{{ID: "p1", UserID: "owner", Name: "proj1", Status: model.ProjectStatusActive}} {
		if err := db.Create(&p).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, a := range []model.Asset{
		{
			ID: "ent-hero", UserID: "owner", Title: "林晚", Kind: "entity", Category: "character",
			PayloadJSON: `{"id":"ent-hero","kind":"entity","category":"character","title":"林晚","data":{"representations":[{"role":"primary","resourceId":"` + resCover.ID + `"},{"role":"turnaround_sheet","resourceId":"` + resRep2.ID + `"}]}}`,
		},
		{
			ID: "asset-attached", UserID: "owner", Title: "对话引用图", Kind: "image",
			PayloadJSON: `{"id":"asset-attached","kind":"image","resourceId":"` + resAttached.ID + `"}`,
		},
		{
			ID: "asset-proj", UserID: "owner", Title: "项目图", Kind: "image",
			PayloadJSON: `{"id":"asset-proj","kind":"image","resourceId":"` + resProject.ID + `"}`,
		},
		{
			ID: "asset-unrelated", UserID: "owner", Title: "无关素材", Kind: "image",
			PayloadJSON: `{"id":"asset-unrelated","kind":"image","resourceId":"` + resUnrelated.ID + `"}`,
		},
	} {
		if err := db.Create(&a).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Create(&model.ProjectAssetLink{ID: "link-p1", ProjectID: "p1", AssetID: "asset-proj"}).Error; err != nil {
		t.Fatal(err)
	}
	standaloneDoc := `{"id":"c-standalone","nodes":[{"id":"char-node","type":"text","title":"林晚","metadata":{"workflowKind":"character","characterAssetId":"ent-hero","characterCoverUrl":"/api/resources/` + resCover.ID + `/file"}}]}`
	for _, c := range []model.CanvasProject{
		{ID: "c-standalone", UserID: "owner", Title: "Standalone", PayloadJSON: standaloneDoc},
		{ID: "c-proj", UserID: "owner", ProjectID: "p1", Title: "ProjCanvas", PayloadJSON: `{"id":"c-proj","nodes":[]}`},
	} {
		if err := db.Create(&c).Error; err != nil {
			t.Fatal(err)
		}
	}

	registry := operations.NewRegistry(svc, operations.NewStore(db))
	operations.RegisterDefaultOps(registry)
	runWithScope := func(scope *agentops.AssistantScope, op string, params any) error {
		raw, _ := json.Marshal(params)
		_, err := registry.Execute(operations.Request{UserID: "owner", Op: op, Params: raw, Caller: operations.AssistantCaller(scope, false)})
		return err
	}

	standaloneScope := &agentops.AssistantScope{
		CanvasID: "c-standalone",
		AssetIDs: map[string]bool{"asset-attached": true},
		ProjectReference: func(kind, id string) error {
			return operations.ValidateProjectOrAssetReference(func(k, refID string) error {
				return svc.ValidateAgentProjectReference("owner", "c-standalone", k, refID)
			}, svc.BindDomain(nil), "owner", []string{"asset-attached"}, kind, id)
		},
	}
	// Cover on canvas node, secondary representation inside linked entity asset, and turn-attached library asset resource ALL succeed.
	for _, rid := range []string{resCover.ID, resRep2.ID, resAttached.ID} {
		if err := runWithScope(standaloneScope, "media.overview", map[string]any{"canvasId": "c-standalone", "resourceId": rid}); err != nil {
			t.Fatalf("expected authorized resourceId %s to pass media.overview: %v", rid, err)
		}
	}
	// Unrelated owned resource and foreign resource stay denied.
	for _, rid := range []string{resUnrelated.ID, resProject.ID, resForeign.ID} {
		if err := runWithScope(standaloneScope, "media.overview", map[string]any{"canvasId": "c-standalone", "resourceId": rid}); err == nil {
			t.Fatalf("unauthorized resourceId %s must remain denied", rid)
		}
	}
	// Formal project canvas allows project-linked asset's resource, then revokes immediately on unlink —
	// even when a real ScopeForHost turn opened on a canvas carrying that entity card's characterAssetId!
	if err := db.AutoMigrate(&model.AssistantTurn{}, &model.AssistantContinuation{}, &model.AssistantSkillContext{}, &model.AgentOpRecord{}, &model.CanvasDrawing{}, &model.Task{}, &model.TaskLog{}, &model.Result{}, &model.TaskTextDelta{}, &model.ApiCallLog{}); err != nil {
		t.Fatal(err)
	}
	resProjRep2 := uploadPNG("owner", "proj-rep2.png")
	if err := db.Create(&model.Asset{
		ID: "ent-proj", UserID: "owner", Title: "项目主体", Kind: "entity", Category: "character",
		PayloadJSON: `{"id":"ent-proj","kind":"entity","category":"character","title":"项目主体","data":{"representations":[{"role":"primary","resourceId":"` + resProject.ID + `"},{"role":"turnaround_sheet","resourceId":"` + resProjRep2.ID + `"}]}}`,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ProjectAssetLink{ID: "link-ent-proj", ProjectID: "p1", AssetID: "ent-proj"}).Error; err != nil {
		t.Fatal(err)
	}
	projDocWithEnt := `{"id":"c-proj","nodes":[{"id":"n-ent-proj","type":"text","title":"项目主体","metadata":{"workflowKind":"character","characterAssetId":"ent-proj","characterCoverUrl":"/api/resources/` + resProject.ID + `/file"}}]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "c-proj").Update("payload_json", projDocWithEnt).Error; err != nil {
		t.Fatal(err)
	}
	const turnID = "aabbccddeeff112233445566"
	if _, err := svc.BeginAssistantTurn("owner", "c-proj", turnID, AssistantTurnInput{PermissionMode: "canvas"}); err != nil {
		t.Fatal(err)
	}
	hostScope, ok, err := svc.AssistantTurns().ScopeForHost("owner", turnID)
	if err != nil || !ok {
		t.Fatalf("ScopeForHost failed: ok=%v err=%v", ok, err)
	}
	projScope := &agentops.AssistantScope{
		PermissionMode: hostScope.PermissionMode,
		CanvasID:       hostScope.CanvasID,
		AssetIDs:       agentops.IDSet(hostScope.ReferencedAssetIDs),
		ProjectReference: func(kind, id string) error {
			return operations.ValidateProjectOrAssetReference(func(k, refID string) error {
				return svc.ValidateAgentProjectReference("owner", hostScope.CanvasID, k, refID)
			}, svc.BindDomain(svc.Database()), "owner", hostScope.ReferencedAssetIDs, kind, id)
		},
	}
	if err := runWithScope(projScope, "asset.get", map[string]any{"assetId": "ent-proj"}); err != nil {
		t.Fatalf("project-linked entity asset.get should pass: %v", err)
	}
	if err := runWithScope(projScope, "media.overview", map[string]any{"canvasId": "c-proj", "assetId": "ent-proj", "resourceId": resProjRep2.ID}); err != nil {
		t.Fatalf("project-linked entity assetId+resourceId should pass media.overview: %v", err)
	}
	if err := runWithScope(projScope, "media.overview", map[string]any{"canvasId": "c-proj", "resourceId": resProjRep2.ID}); err != nil {
		t.Fatalf("project-linked entity secondary rep resourceId should pass media.overview: %v", err)
	}
	if err := db.Where("id = ?", "link-ent-proj").Delete(&model.ProjectAssetLink{}).Error; err != nil {
		t.Fatal(err)
	}
	// 画布主体卡仍引用该素材时按画布范围继续可读（与画布媒体节点一致）；画布也不再引用才拒绝。
	if err := runWithScope(projScope, "asset.get", map[string]any{"assetId": "ent-proj"}); err != nil {
		t.Fatalf("canvas-referenced entity asset.get should remain readable: %v", err)
	}
	if err := runWithScope(projScope, "media.overview", map[string]any{"canvasId": "c-proj", "assetId": "ent-proj", "resourceId": resProjRep2.ID}); err != nil {
		t.Fatalf("canvas-referenced entity assetId+resourceId should remain readable: %v", err)
	}
	if err := runWithScope(projScope, "media.overview", map[string]any{"canvasId": "c-proj", "resourceId": resProjRep2.ID}); err != nil {
		t.Fatalf("canvas-referenced entity secondary rep should remain readable: %v", err)
	}
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "c-proj").Update("payload_json", `{"id":"c-proj","nodes":[]}`).Error; err != nil {
		t.Fatal(err)
	}
	if err := runWithScope(projScope, "asset.get", map[string]any{"assetId": "ent-proj"}); err == nil {
		t.Fatal("revoked project entity asset.get must be denied once canvas no longer references it")
	}
	if err := runWithScope(projScope, "media.overview", map[string]any{"canvasId": "c-proj", "assetId": "ent-proj", "resourceId": resProjRep2.ID}); err == nil {
		t.Fatal("revoked project entity assetId+resourceId must be denied once canvas no longer references it")
	}
	if err := runWithScope(projScope, "media.overview", map[string]any{"canvasId": "c-proj", "resourceId": resProjRep2.ID}); err == nil {
		t.Fatal("revoked project entity secondary rep must be denied once canvas no longer references it")
	}

	// Real UI drawing node (drawingId only, preview stored in CanvasDrawing table) works via both nodeId and resourceId.
	resDrawPreview := uploadPNG("owner", "real-drawing-preview.png")
	if _, err := svc.UpsertUserCanvasDrawing("owner", "c-standalone", "draw-real-1", json.RawMessage(`{"engine":"excalidraw","revision":0,"shapeCount":3,"previewResourceId":"`+resDrawPreview.ID+`","snapshot":{"elements":[]}}`)); err != nil {
		t.Fatalf("UpsertUserCanvasDrawing failed: %v", err)
	}
	standaloneWithDrawing := `{"id":"c-standalone","nodes":[{"id":"char-node","type":"text","title":"林晚","metadata":{"workflowKind":"character","characterAssetId":"ent-hero","characterCoverUrl":"/api/resources/` + resCover.ID + `/file"}},{"id":"draw-node","type":"drawing","title":"构图草图","metadata":{"drawingId":"draw-real-1","drawingEngine":"excalidraw","drawingShapeCount":3}}]}`
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "c-standalone").Update("payload_json", standaloneWithDrawing).Error; err != nil {
		t.Fatal(err)
	}
	if err := runWithScope(standaloneScope, "media.overview", map[string]any{"canvasId": "c-standalone", "nodeId": "draw-node"}); err != nil {
		t.Fatalf("real UI drawing nodeId should pass media.overview: %v", err)
	}
	if err := runWithScope(standaloneScope, "media.overview", map[string]any{"canvasId": "c-standalone", "resourceId": resDrawPreview.ID}); err != nil {
		t.Fatalf("real UI drawing preview resourceId should pass media.overview: %v", err)
	}
}
