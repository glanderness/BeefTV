package app_test

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

// External test package exercises the real operation store without an app ->
// agentops import cycle. No fabricated successful operation records.
type turnOperations struct {
	s *app.Service
	r *agentops.Registry
}

func newTurnOperations(t *testing.T) *turnOperations {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "turn.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Workspace{ID: "local", Name: "local"}).Error; err != nil {
		t.Fatal(err)
	}
	s := app.NewLocal(repository.New(db), t.TempDir())
	if _, err := s.UpsertUserCanvasProject("local", json.RawMessage(`{"id":"c","title":"original","revision":0,"nodes":[{"id":"S","type":"text","title":"original"}],"connections":[]}`)); err != nil {
		t.Fatal(err)
	}
	r := agentops.NewRegistry(s, agentops.NewStore(db))
	agentops.RegisterDefaultOps(r)
	return &turnOperations{s, r}
}

func (h *turnOperations) document(t *testing.T) map[string]any {
	t.Helper()
	raw, err := h.s.UserCanvasProject("local", "c")
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

func (h *turnOperations) run(t *testing.T, op, id string, turnID string, params map[string]any) agentops.Result {
	t.Helper()
	params["canvasId"] = "c"
	params["expectedRevision"] = h.document(t)["revision"]
	raw, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	// 回合归属走真实入口：回执在业务写入的同一个事务里落库。
	result, err := h.r.Execute(agentops.Request{UserID: "local", Op: op, OpID: id, TurnID: turnID, Params: raw})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

// 多写回合：两次真实写入后结算，变更摘要来自回执且不再保存整画布快照。
func TestAssistantTurnVerifiedSequentialOperations(t *testing.T) {
	h := newTurnOperations(t)
	before, err := h.s.BeginAssistantTurn("local", "c", "aabbcc", app.AssistantTurnInput{})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"first", "second"} {
		h.run(t, "canvas.nodes.create", id, "aabbcc", map[string]any{"nodes": []any{map[string]any{"title": id, "type": "text"}}})
	}
	if err := h.s.FinalizeAssistantTurn("aabbcc"); err != nil {
		t.Fatal(err)
	}
	state, err := h.s.ReadAssistantTurnHistoryState("local", "c", "aabbcc")
	if err != nil || state == nil || state.Change == nil {
		t.Fatalf("expected durable receipt change, got %+v err=%v", state, err)
	}
	if state.Change.RevisionBefore != before || state.Change.RevisionAfter != before+2 || len(state.Change.CreatedNodeIDs) != 2 {
		t.Fatalf("unexpected sequential change summary: %+v", state.Change)
	}
	var row model.AssistantTurn
	if err := h.s.Database().Where("turn_id = ?", "aabbcc").First(&row).Error; err != nil {
		t.Fatal(err)
	}
	if row.Document != "" || row.CanvasSnapshotsJSON != "" {
		t.Fatalf("expected empty snapshot columns, got doc=%d snaps=%d", len(row.Document), len(row.CanvasSnapshotsJSON))
	}
}

// 没有结算也能从回执读回变更摘要：模拟后端在回合中途退出。
func TestAssistantTurnHistoryRecoversWhenSettlementNeverRan(t *testing.T) {
	h := newTurnOperations(t)
	before, err := h.s.BeginAssistantTurn("local", "c", "00112233aabbccdd", app.AssistantTurnInput{})
	if err != nil {
		t.Fatal(err)
	}
	h.run(t, "canvas.nodes.create", "recovered", "00112233aabbccdd",
		map[string]any{"nodes": []any{map[string]any{"title": "恢复", "type": "text"}}})
	// 刻意不调用 FinalizeAssistantTurn：历史查询必须从回执重建这一轮的改动。
	state, err := h.s.ReadAssistantTurnHistoryState("local", "c", "00112233aabbccdd")
	if err != nil || state == nil || state.Change == nil {
		t.Fatalf("unsettled turn must still project durable receipts: %+v err=%v", state, err)
	}
	if state.Change.RevisionAfter <= before || len(state.Change.CreatedNodeIDs) != 1 {
		t.Fatalf("unexpected recovered change summary: %+v", state.Change)
	}
}
