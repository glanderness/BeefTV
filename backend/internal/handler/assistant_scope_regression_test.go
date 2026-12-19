package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"testing"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/model"
)

func uploadScopeTestPNG(t *testing.T, env *assistantTestEnv, userID, name string) *model.Resource {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	res, err := env.service.UploadResourceFile(userID, name, int64(buf.Len()), "image", 4, 4, 0, bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestProjectCanvasKeepsCanvasAssociatedAssetAccessible(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	db := env.service.Database()
	res := uploadScopeTestPNG(t, env, owner.ID, "canvas-ref.png")
	if err := db.Create(&model.Asset{
		ID: "asset-on-canvas", UserID: owner.ID, Kind: "image", Title: "画布图", Status: "confirmed",
		PayloadJSON: fmt.Sprintf(`{"id":"asset-on-canvas","kind":"image","resourceId":%q,"storageKey":"resource:%s"}`, res.ID, res.ID),
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Asset{
		ID: "asset-unrelated", UserID: owner.ID, Kind: "image", Title: "无关图", Status: "confirmed",
		PayloadJSON: fmt.Sprintf(`{"id":"asset-unrelated","kind":"image","resourceId":%q,"storageKey":"resource:%s"}`, res.ID, res.ID),
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Project{ID: "p1", UserID: owner.ID, Name: "proj", Status: model.ProjectStatusActive}).Error; err != nil {
		t.Fatal(err)
	}
	rev, err := env.canvasRevisionQuiet()
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(map[string]any{
		"id": env.canvasID, "title": "repro", "revision": rev,
		"nodes": []any{
			map[string]any{
				"id": "ref-img", "type": "image", "title": "参考图", "position": map[string]any{"x": 0, "y": 0},
				"metadata": map[string]any{
					"assetId": "asset-on-canvas", "storageKey": "resource:" + res.ID,
					"content": "/api/resources/" + res.ID + "/file", "status": "success",
				},
			},
			map[string]any{
				"id": "empty-ref", "type": "image", "title": "待绑定参考", "position": map[string]any{"x": 0, "y": 200},
				"metadata": map[string]any{},
			},
		},
		"connections": []any{},
	})
	if _, err := env.service.UpsertUserCanvasProject(owner.ID, raw); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", env.canvasID).Update("project_id", "p1").Error; err != nil {
		t.Fatal(err)
	}
	const turnID = "aaaa1111aaaa2222"
	env.beginTurn(t, turnID, app.AssistantTurnInput{PermissionMode: "canvas"})
	rev, err = env.canvasRevisionQuiet()
	if err != nil {
		t.Fatal(err)
	}

	if code, body := env.opsRaw("asset.get", "", turnID, `{"assetId":"asset-on-canvas"}`); code != 200 {
		t.Fatalf("canvas-associated asset.get on project canvas should pass: %d %s", code, body)
	}
	if code, body := env.opsRaw("asset.get", "", turnID, `{"assetId":"asset-unrelated"}`); code != 403 {
		t.Fatalf("unrelated owned asset must stay denied: %d %s", code, body)
	}
	mediaPayload := fmt.Sprintf(`{"canvasId":%q,"assetId":"asset-on-canvas","resourceId":%q}`, env.canvasID, res.ID)
	if code, body := env.opsRaw("media.overview", "", turnID, mediaPayload); code != 200 {
		t.Fatalf("canvas-associated asset media.overview on project canvas should pass: %d %s", code, body)
	}
	bindPayload := fmt.Sprintf(`{"canvasId":%q,"nodeId":"empty-ref","assetId":"asset-on-canvas","expectedRevision":%d}`, env.canvasID, rev)
	if code, body := env.opsRaw("canvas.node.bind_asset", "bind-canvas-asset", turnID, bindPayload); code != 200 {
		t.Fatalf("canvas-associated asset bind_asset on project canvas should pass: %d %s", code, body)
	}
}

func TestContinueTurnKeepsSessionAttachmentAssetScope(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	db := env.service.Database()
	res := uploadScopeTestPNG(t, env, owner.ID, "attachment.png")
	for _, asset := range []model.Asset{
		{ID: "asset-attach", UserID: owner.ID, Kind: "image", Title: "附件图", Status: "confirmed", PayloadJSON: fmt.Sprintf(`{"id":"asset-attach","kind":"image","resourceId":%q,"storageKey":"resource:%s"}`, res.ID, res.ID)},
		{ID: "asset-turn1-only", UserID: owner.ID, Kind: "image", Title: "仅首轮引用", Status: "confirmed", PayloadJSON: fmt.Sprintf(`{"id":"asset-turn1-only","kind":"image","resourceId":%q,"storageKey":"resource:%s"}`, res.ID, res.ID)},
	} {
		if err := db.Create(&asset).Error; err != nil {
			t.Fatal(err)
		}
	}
	rev, err := env.canvasRevisionQuiet()
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(map[string]any{
		"id": env.canvasID, "title": "continue", "revision": rev,
		"nodes": []any{
			map[string]any{
				"id": "empty-ref", "type": "image", "title": "待绑定参考", "position": map[string]any{"x": 0, "y": 200},
				"metadata": map[string]any{},
			},
		},
		"connections": []any{},
	})
	if _, err := env.service.UpsertUserCanvasProject(owner.ID, raw); err != nil {
		t.Fatal(err)
	}

	const session = "durable:88888888-8888-8888-8888-888888888888"
	const turn1 = "bbbb1111bbbb2222"
	const turn2 = "bbbb1111bbbb2223"
	if _, err := env.service.BeginAssistantTurn(owner.ID, env.canvasID, turn1, app.AssistantTurnInput{
		PermissionMode: "canvas",
		AssetIDs:       []string{"asset-attach", "asset-turn1-only"},
		ResourceIDs:    []string{res.ID},
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.service.AssistantTurns().BindDurableSession(owner.ID, turn1, session, false); err != nil {
		t.Fatal(err)
	}
	if err := env.service.FinalizeAssistantTurn(turn1); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.BeginAssistantTurn(owner.ID, env.canvasID, turn2, app.AssistantTurnInput{PermissionMode: "canvas"}); err != nil {
		t.Fatal(err)
	}
	if err := env.service.AssistantTurns().BindDurableSession(owner.ID, turn2, session, false); err != nil {
		t.Fatal(err)
	}
	rev, err = env.canvasRevisionQuiet()
	if err != nil {
		t.Fatal(err)
	}

	if code, body := env.opsRaw("asset.get", "", turn2, `{"assetId":"asset-attach"}`); code != 200 {
		t.Fatalf("continue turn should inherit attachment assetId: %d %s", code, body)
	}
	if code, body := env.opsRaw("asset.get", "", turn2, `{"assetId":"asset-turn1-only"}`); code != 200 {
		t.Fatalf("continue turn should inherit referenced assetId: %d %s", code, body)
	}
	mediaPayload := fmt.Sprintf(`{"canvasId":%q,"assetId":"asset-attach","resourceId":%q}`, env.canvasID, res.ID)
	if code, body := env.opsRaw("media.overview", "", turn2, mediaPayload); code != 200 {
		t.Fatalf("continue turn attachment media.overview should pass: %d %s", code, body)
	}
	bindPayload := fmt.Sprintf(`{"canvasId":%q,"nodeId":"empty-ref","assetId":"asset-attach","expectedRevision":%d}`, env.canvasID, rev)
	if code, body := env.opsRaw("canvas.node.bind_asset", "bind-continued-asset", turn2, bindPayload); code != 200 {
		t.Fatalf("continue turn attachment bind_asset should pass: %d %s", code, body)
	}

	// 新建会话后，首轮仅引用的附件素材不应继续越权可读。
	const turn3 = "bbbb1111bbbb2224"
	if _, err := env.service.BeginAssistantTurn(owner.ID, env.canvasID, turn3, app.AssistantTurnInput{PermissionMode: "canvas"}); err != nil {
		t.Fatal(err)
	}
	if err := env.service.AssistantTurns().BindDurableSession(owner.ID, turn3, "durable:99999999-9999-9999-9999-999999999999", false); err != nil {
		t.Fatal(err)
	}
	if code, body := env.opsRaw("asset.get", "", turn3, `{"assetId":"asset-turn1-only"}`); code != 403 {
		t.Fatalf("new session must not inherit prior session assets: %d %s", code, body)
	}
}
