package operations

import (
	"encoding/json"
	"os"
	"sort"
	"strings"
	"testing"
)

// plumbingOpsWithoutManifestMention 仅放行极少数底层 CRUD / 管道辅助操作（如任务轮询、删边、底层网关），
// 其余所有新增面向用户的能力操作都必须在 DefaultNamespaces() 对应命名空间 Instructions 中声明，
// 确保内置助手与外部 MCP 共享同一份完整能力清单，杜绝“加了功能但助手不知道”。
var plumbingOpsWithoutManifestMention = map[string]bool{
	"business.call":                true,
	"business.list":                true,
	"canvas.create":                true,
	"canvas.document.commit":       true,
	"canvas.edge.create":           true,
	"canvas.edge.delete":           true,
	"canvas.generation.regenerate": true,
	"canvas.generation.submit":     true,
	"canvas.node.bind_asset":       true,
	"canvas.node.delete":           true,
	"canvas.node.move":             true,
	"canvas.node.update":           true,
	"canvas.nodes.create":          true,
	"canvas.project.export":        true,
	"canvas.script.row.remove":     true,
	"canvas.script.rows.append":    true,
	"canvas.search":                true,
	"canvas.task.bind":             true,
	"canvas.timeline.render":       true,
	"canvas.timeline.update":       true,
	"generation.estimate":          true,
	"media.inspect":                true,
	"plugin.market.search":         true,
	"skill.file":                   true,
	"skill.market.file":            true,
	"skill.market.get":             true,
	"skill.market.search":          true,
	"skill.publish.status":         true,
	"skill.script.run":             true,
	"task.cancel":                  true,
	"task.get":                     true,
	"task.wait":                    true,
}

func opCoveredInNamespaceInstructions(opID, instructions string) bool {
	if strings.Contains(instructions, opID) {
		return true
	}
	parts := strings.Split(opID, ".")
	if len(parts) >= 2 {
		tail := parts[len(parts)-1]
		// 仅允许同一命名前缀已出现在说明里时使用短尾名（例如 canvas.video.split_shots / extract_frames 或 workspace.cloud_sync.status / push / pull）
		prefix := strings.Join(parts[:len(parts)-1], ".")
		if strings.Contains(instructions, prefix+".") && strings.Contains(instructions, tail) {
			return true
		}
	}
	return false
}

// TestCapabilityManifestSingleSourceContract 强制锁定单一真相来源：
// 1. Go DefaultNamespaces() 同步输出到 agent-host/namespaces.fixture.json（供 Pi 内置助手复用，消除两张皮）；
// 2. 所有面向用户的内置助手操作都必须归入 7 个标准命名空间，且在对应命名空间 Instructions 中有明确导航声明。
func TestCapabilityManifestSingleSourceContract(t *testing.T) {
	namespaces := DefaultNamespaces()
	byName := make(map[string]Namespace, len(namespaces))
	for _, ns := range namespaces {
		if strings.TrimSpace(ns.Name) == "" || strings.TrimSpace(ns.Description) == "" || strings.TrimSpace(ns.Instructions) == "" {
			t.Fatalf("namespace 缺少必填字段: %+v", ns)
		}
		byName[ns.Name] = ns
	}

	raw, err := json.MarshalIndent(namespaces, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	const fixturePath = "../../../agent-host/namespaces.fixture.json"
	if os.Getenv("UPDATE_HOST_POLICY_FIXTURE") == "1" {
		if err := os.WriteFile(fixturePath, append(raw, '\n'), 0644); err != nil {
			t.Fatal(err)
		}
	}
	expected, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("读取 %s 失败（请运行 UPDATE_HOST_POLICY_FIXTURE=1 go test ./internal/operations -run TestCapabilityManifestSingleSourceContract）: %v", fixturePath, err)
	}
	if strings.TrimSpace(string(expected)) != strings.TrimSpace(string(raw)) {
		t.Fatal("agent-host/namespaces.fixture.json 与 backend/internal/operations/namespaces.go 发生漂移；请运行 UPDATE_HOST_POLICY_FIXTURE=1 go test ./internal/operations -run TestCapabilityManifestSingleSourceContract 同步")
	}

	registry := NewRegistry(nil, nil)
	RegisterDefaultOps(registry)

	ids := make([]string, 0, len(registry.ops))
	for id := range registry.ops {
		ids = append(ids, id)
	}
	sort.Strings(ids)

	var undocumented []string
	for _, id := range ids {
		op := registry.ops[id]
		if op.ExternalOnly || len(op.Descriptor().AssistantModes) == 0 {
			continue
		}
		if strings.TrimSpace(op.Summary) == "" {
			t.Errorf("操作 %q 缺少面向助手的 Summary 描述", id)
		}
		cat := CategoryForOp(id)
		ns, ok := byName[cat]
		if !ok {
			t.Errorf("操作 %q 映射到未知命名空间 %q", id, cat)
			continue
		}
		if plumbingOpsWithoutManifestMention[id] {
			continue
		}
		if !opCoveredInNamespaceInstructions(id, ns.Instructions) {
			undocumented = append(undocumented, cat+": "+id)
		}
	}
	if len(undocumented) > 0 {
		t.Fatalf(
			"以下面向助手的能力操作尚未写入 backend/internal/operations/namespaces.go 对应命名空间的 Instructions 能力清单：\n  - %s\n请补齐说明并执行 UPDATE_HOST_POLICY_FIXTURE=1 go test ./internal/operations -run TestCapabilityManifestSingleSourceContract 同步至 agent-host。",
			strings.Join(undocumented, "\n  - "),
		)
	}
}
