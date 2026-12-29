package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

// 结算与归属的边界回归：
// 1. 回执查询失败绝不能被当成「这一轮没有改动」——否则轮前文档会被清空、撤销失效；
// 2. 重复结算不能清掉已撤销/已结算的证据；
// 3. 没有推进版本的幂等写入（例如重复连线）不算这一轮的改动；
// 4. 只有 open 且属于同一用户的回合才能被内置宿主读取范围。

func TestFinalizeKeepsSnapshotWhenReceiptQueryFails(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "turns.db")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Workspace{ID: "local", Name: "本地工作区"}).Error; err != nil {
		t.Fatal(err)
	}
	service := NewLocal(repository.New(db), dir)
	doc := map[string]any{"id": "canvas-1", "title": "撤销回归", "revision": 0,
		"nodes":       []any{map[string]any{"id": "n1", "type": "text", "title": "原节点", "position": map[string]any{"x": 0, "y": 0}}},
		"connections": []any{}}
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpsertUserCanvasProject("local", encoded); err != nil {
		t.Fatal(err)
	}
	canvasID := "canvas-1"
	turnID := "1100110011001100"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	after := appendNode(t, service, canvasID, "n2")
	recordTurnReceipt(t, service, turnID, "op-create-n2", "canvas.nodes.create",
		map[string]any{"canvasId": canvasID, "revision": after, "created": []any{map[string]any{"id": "n2", "title": "n2"}}})

	sqlDB, err := service.Database().DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatal(err)
	}
	if err := service.FinalizeAssistantTurn(turnID); err == nil {
		t.Fatal("回执查询失败时结算必须返回错误，而不是静默当成没有改动")
	}
	reopenedDB, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	reopened := NewLocal(repository.New(reopenedDB), dir)
	record, readErr := reopened.AssistantTurns().Load(turnID)
	if readErr != nil {
		t.Fatalf("轮记录必须保留: %v", readErr)
	}
	if record.State != assistantTurnStateOpen {
		t.Fatalf("查询失败后不应把回合标成已结算，得到 %q", record.State)
	}
	var row model.AssistantTurn
	if err := reopened.Database().Where("turn_id = ?", turnID).First(&row).Error; err != nil {
		t.Fatal(err)
	}
	if row.Document != "" {
		t.Fatalf("新回合不应保存整画布快照，得到 %d 字节", len(row.Document))
	}
	if record.Change != nil {
		t.Fatal("查询失败时不应写入不完整的变更摘要")
	}
}

func TestFinalizeKeepsSnapshotWithoutReceiptDatabase(t *testing.T) {
	service, canvasID, _ := newAssistantTurnService(t)
	turnID := "7700770077007700"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	record, err := service.AssistantTurns().Load(turnID)
	if err != nil {
		t.Fatal(err)
	}
	writeLegacyTurnFixture(t, service.dataDir, record)
	withoutRepository := &Service{dataDir: service.dataDir}
	if err := withoutRepository.FinalizeAssistantTurn(turnID); err == nil {
		t.Fatal("missing receipt database must fail settlement")
	}
	record, err = service.AssistantTurns().Load(turnID)
	var row model.AssistantTurn
	rowErr := service.Database().Where("turn_id = ?", turnID).First(&row).Error
	if err != nil || rowErr != nil || record.State != assistantTurnStateOpen || row.Document != "" {
		t.Fatalf("unavailable receipts must keep turn open without snapshot: %+v, %v, %v", record, err, rowErr)
	}
	if _, err := service.AssistantTurns().ChangeFromReceipts(assistantTurnRecord{}); err == nil {
		t.Fatal("missing turn identity must fail receipt lookup")
	}
}

func TestFinalizeIsIdempotentAndPreservesEvidence(t *testing.T) {
	service, canvasID, _ := newAssistantTurnService(t)
	turnID := "2200220022002200"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	after := appendNode(t, service, canvasID, "n2")
	recordTurnReceipt(t, service, turnID, "op-create-n2", "canvas.nodes.create",
		map[string]any{"canvasId": canvasID, "revision": after, "created": []any{map[string]any{"id": "n2", "title": "n2"}}})
	settleTurn(t, service, turnID)

	first, err := service.AssistantTurns().Load(turnID)
	if err != nil {
		t.Fatal(err)
	}
	var row model.AssistantTurn
	if err := service.Database().Where("turn_id = ?", turnID).First(&row).Error; err != nil {
		t.Fatal(err)
	}
	if first.Change == nil || row.Document != "" {
		t.Fatalf("首次结算应留下变更摘要且不存整画布快照: %+v", first)
	}
	// 重复结算必须幂等：不能把已经确认的变更摘要清掉。
	settleTurn(t, service, turnID)
	second, err := service.AssistantTurns().Load(turnID)
	if err != nil {
		t.Fatal(err)
	}
	if second.Change == nil || second.State != assistantTurnStateSettled {
		t.Fatalf("重复结算清掉了已确认证据: %+v", second)
	}
	// 历史行已标记 undone 时，重复结算也不能抹掉「已撤销」标记。
	if err := service.Database().Model(&model.AssistantTurn{}).Where("turn_id = ?", turnID).Update("undone", true).Error; err != nil {
		t.Fatal(err)
	}
	settleTurn(t, service, turnID)
	third, err := service.AssistantTurns().Load(turnID)
	if err != nil {
		t.Fatal(err)
	}
	if !third.Undone {
		t.Fatalf("已撤销证据被重复结算清掉: %+v", third)
	}
}

func TestFinalizeIgnoresIdempotentWriteThatDidNotAdvanceRevision(t *testing.T) {
	service, canvasID, before := newAssistantTurnService(t)
	turnID := "3300330033003300"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	// 重复连线：领域原样返回，revision 没有推进。它不能被算成本轮新建了连线。
	recordTurnReceipt(t, service, turnID, "op-duplicate-edge", "canvas.edge.create",
		map[string]any{"canvasId": canvasID, "revision": before, "created": false, "edgeId": "e-existing"})
	settleTurn(t, service, turnID)

	record, err := service.AssistantTurns().Load(turnID)
	if err != nil {
		t.Fatal(err)
	}
	if record.Change != nil {
		t.Fatalf("没有推进版本的幂等写入不应产生变更摘要: %+v", record.Change)
	}
}

func TestFinalizeDeduplicatesIdempotentReplayOnSameRevision(t *testing.T) {
	service, canvasID, before := newAssistantTurnService(t)
	turnID := "6600660066006600"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	first := appendNode(t, service, canvasID, "n2")
	second := appendNode(t, service, canvasID, "n3")
	recordTurnReceipt(t, service, turnID, "op-create-n2", "canvas.nodes.create",
		map[string]any{"canvasId": canvasID, "revision": first, "created": []any{map[string]any{"id": "n2", "title": "n2"}}})
	recordTurnReceipt(t, service, turnID, "op-create-n3", "canvas.nodes.create",
		map[string]any{"canvasId": canvasID, "revision": second, "created": []any{map[string]any{"id": "n3", "title": "n3"}}})
	// 第二次写入之后又做了一次重复连线：同一版本上原样返回，不能被记成第二次改动。
	recordTurnReceipt(t, service, turnID, "op-duplicate-edge", "canvas.edge.create",
		map[string]any{"canvasId": canvasID, "revision": second, "created": false, "edgeId": "e-existing"})
	settleTurn(t, service, turnID)

	record, err := service.AssistantTurns().Load(turnID)
	if err != nil {
		t.Fatal(err)
	}
	if record.Change == nil {
		t.Fatal("这一轮确实推进了版本，应有变更摘要")
	}
	if len(record.Change.OperationIDs) != 2 {
		t.Fatalf("同一版本的幂等重放不应产生第二条回执: %v", record.Change.OperationIDs)
	}
	if record.Change.RevisionBefore != before || record.Change.RevisionAfter != second {
		t.Fatalf("变更区间应为 (%d, %d]，得到 (%d, %d]", before, second,
			record.Change.RevisionBefore, record.Change.RevisionAfter)
	}
}

func TestVerifyOpenAssistantTurnInTxRejectsSettledRound(t *testing.T) {
	service, canvasID, _ := newAssistantTurnService(t)
	turnID := "aabbccddeeff0011"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	if err := service.Database().Transaction(func(tx *gorm.DB) error {
		return service.VerifyOpenAssistantTurnInTx(tx, "local", turnID, canvasID)
	}); err != nil {
		t.Fatalf("open turn must verify inside tx: %v", err)
	}
	settleTurn(t, service, turnID)
	err := service.Database().Transaction(func(tx *gorm.DB) error {
		return service.VerifyOpenAssistantTurnInTx(tx, "local", turnID, canvasID)
	})
	if err == nil {
		t.Fatal("settled turn must not verify as open inside operation tx")
	}
}

func TestAssistantTurnScopeRequiresOpenOwnedTurn(t *testing.T) {
	service, canvasID, _ := newAssistantTurnService(t)
	turnID := "4400440044004400"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	scope, ok, err := service.AssistantTurns().ScopeForHost("local", turnID)
	if err != nil || !ok {
		t.Fatalf("开启中的回合应可读范围: ok=%v err=%v", ok, err)
	}
	if scope.CanvasID != canvasID {
		t.Fatalf("范围里的画布应为 %s，得到 %s", canvasID, scope.CanvasID)
	}
	if _, ok, _ := service.AssistantTurns().ScopeForHost("other-user", turnID); ok {
		t.Fatal("其他用户不应读到这一轮的范围")
	}
	settleTurn(t, service, turnID)
	if _, ok, _ := service.AssistantTurns().ScopeForHost("local", turnID); ok {
		t.Fatal("已结算的回合不应再接受写入归属")
	}
	if _, ok, _ := service.AssistantTurns().ScopeForHost("local", "not-a-turn"); ok {
		t.Fatal("未知回合不应给出范围")
	}
}

func TestCanvasAssociatedReferencesUseExistingParsers(t *testing.T) {
	// 画布关联的素材沿用既有媒体引用解析（resource:<id> + assetId），任务取生成批次的 taskId。
	// 这里直接验证解析本身：带未就绪资源引用的画布不会被领域写入口接受，所以不能靠 Upsert 造样本。
	raw, err := json.Marshal(map[string]any{
		"id": "canvas-1", "revision": 5,
		"nodes": []any{
			map[string]any{"id": "n1", "type": "image", "title": "镜头",
				"metadata": map[string]any{"assetId": "asset-1", "storageKey": "resource:res-1",
					"generationBatch": map[string]any{"taskId": "task-1",
						"agentGenerationContinuation": map[string]any{"taskId": "task-2"}}}},
			map[string]any{"id": "n2", "type": "text", "title": "旁白", "metadata": map[string]any{"assetId": "asset-ignored"}},
		},
		"connections": []any{},
	})
	if err != nil {
		t.Fatal(err)
	}
	assets, tasks := assistantturns.AssociatedReferences(raw)
	if !containsAll(assets, "asset-1") {
		t.Fatalf("素材关联应复用媒体引用解析: %v", assets)
	}
	if containsAll(assets, "asset-ignored") {
		t.Fatalf("没有真实资源引用的 assetId 不应被当成关联素材: %v", assets)
	}
	if !containsAll(tasks, "task-1", "task-2") {
		t.Fatalf("任务关联应包含生成批次与续跑任务: %v", tasks)
	}
}

func TestBeginAssistantTurnPersistsVerifiedReferences(t *testing.T) {
	service, canvasID, _ := newAssistantTurnService(t)
	turnID := "5500550055005500"
	if _, err := service.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{
		SelectedNodeIDs: []string{"n1"}, AssetIDs: []string{"asset-explicit"}, CanvasIDs: []string{"canvas-ref"},
	}); err != nil {
		t.Fatal(err)
	}
	scope, ok, err := service.AssistantTurns().ScopeForHost("local", turnID)
	if err != nil || !ok {
		t.Fatalf("开启中的回合应可读范围: ok=%v err=%v", ok, err)
	}
	if !containsAll(scope.AssetIDs, "asset-explicit") {
		t.Fatalf("显式素材引用应进入范围: %v", scope.AssetIDs)
	}
	if !containsAll(scope.CanvasIDs, "canvas-ref") {
		t.Fatalf("额外画布引用应进入范围: %v", scope.CanvasIDs)
	}
}

func writeLegacyTurnFixture(t *testing.T, dataDir string, record assistantTurnRecord) {
	t.Helper()
	dir := filepath.Join(dataDir, "assistant-turns")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(map[string]any{
		"turnId": record.TurnID, "userId": record.UserID, "canvasId": record.CanvasID,
		"revisionBefore": record.RevisionBefore, "createdAt": record.CreatedAt.UTC().Format("2006-01-02T15:04:05.000000000Z"),
		"state": record.State, "selectedNodeIds": record.SelectedNodeIDs,
		"referencedAssetIds": record.ReferencedAssetIDs, "referencedCanvasIds": record.ReferencedCanvasIDs,
		"associatedAssetIds": record.AssociatedAssetIDs, "associatedTaskIds": record.AssociatedTaskIDs,
		"undone": record.Undone, "change": record.Change, "document": "",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, record.TurnID+".json"), body, 0o600); err != nil {
		t.Fatal(err)
	}
}

func containsAll(values []string, want ...string) bool {
	set := map[string]bool{}
	for _, value := range values {
		set[value] = true
	}
	for _, item := range want {
		if !set[item] {
			return false
		}
	}
	return true
}
