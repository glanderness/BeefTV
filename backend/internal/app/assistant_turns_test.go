package app

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

// 按轮撤销用真实 SQLite 与真实画布写入验证：撤销必须是「写回旧文档的新版本」，
// 而不是把 revision 回退（回退会让页面的外部版本刷新看不见这次变化）。
func newAssistantTurnService(t *testing.T) (*Service, string, int64) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "turns.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("打开临时库失败: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("迁移失败: %v", err)
	}
	if err := db.Create(&model.Workspace{ID: "local", Name: "本地工作区"}).Error; err != nil {
		t.Fatalf("创建工作区失败: %v", err)
	}
	service := NewLocal(repository.New(db), t.TempDir())
	doc := map[string]any{"id": "canvas-1", "title": "撤销回归", "revision": 0,
		"nodes":       []any{map[string]any{"id": "n1", "type": "text", "title": "原节点", "position": map[string]any{"x": 0, "y": 0}}},
		"connections": []any{}}
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpsertUserCanvasProject("local", encoded); err != nil {
		t.Fatalf("写入初始画布失败: %v", err)
	}
	return service, "canvas-1", canvasRevisionOf(t, service, "canvas-1")
}

func canvasRevisionOf(t *testing.T, service *Service, canvasID string) int64 {
	t.Helper()
	raw, err := service.UserCanvasProject("local", canvasID)
	if err != nil {
		t.Fatalf("读取画布失败: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	return assistantDocRevision(doc)
}

// 模拟一轮助手写入：加一个节点并推进 revision。
func appendNode(t *testing.T, service *Service, canvasID, nodeID string) int64 {
	t.Helper()
	raw, err := service.UserCanvasProject("local", canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	nodes, _ := doc["nodes"].([]any)
	doc["nodes"] = append(nodes, map[string]any{"id": nodeID, "type": "text", "title": nodeID,
		"position": map[string]any{"x": 10, "y": 10}})
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	summary, err := service.UpsertUserCanvasProject("local", encoded)
	if err != nil {
		t.Fatalf("写入画布失败: %v", err)
	}
	return summary.Revision
}

func nodeIDs(t *testing.T, service *Service, canvasID string) []string {
	t.Helper()
	raw, err := service.UserCanvasProject("local", canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Nodes []struct {
			ID string `json:"id"`
		} `json:"nodes"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	out := make([]string, 0, len(doc.Nodes))
	for _, node := range doc.Nodes {
		out = append(out, node.ID)
	}
	return out
}

// recordTurnReceipt 落一条带回合归属的操作回执。
//
// app 包内测试仍不直接 import agentops：回执重建规则在这里用仓储记录覆盖，
// 真实注册表与事务入口在 assistant_turns_operations_test.go。
// 操作核已迁到 operations，不再反向依赖 app。
func recordTurnReceipt(t *testing.T, service *Service, turnID, opID, op string, payload map[string]any) {
	t.Helper()
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	record := model.AgentOpRecord{UserID: "local", OpID: opID, Op: op, Status: "succeeded",
		ResultJSON: string(encoded), TurnID: turnID}
	if err := service.Database().Create(&record).Error; err != nil {
		t.Fatal(err)
	}
}

func settleTurn(t *testing.T, service *Service, turnID string) {
	t.Helper()
	if err := service.FinalizeAssistantTurn(turnID); err != nil {
		t.Fatalf("结算回合失败: %v", err)
	}
}

func TestAssistantTurnsOrInitDoesNotAssignLazyField(t *testing.T) {
	service := &Service{dataDir: t.TempDir()}
	first := service.assistantTurnsOrInit()
	if first == nil {
		t.Fatal("literal service must still construct a domain fallback")
	}
	if service.assistantTurns != nil {
		t.Fatal("lazy fallback must not assign a shared mutable field")
	}
	second := service.assistantTurnsOrInit()
	if second == nil || second == first {
		t.Fatal("stateless fallback must return a fresh instance")
	}
}
