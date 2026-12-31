package agentops_test

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/operations"
)

// 内置助手的范围裁决：当前画布可读写，显式引用/画布关联的素材与任务只读，
// 额外画布只读，跨画布写一律拒绝。模型自报的参数无法越过这里。
func TestAssistantScopeAllowsOnlyVerifiedResources(t *testing.T) {
	scope := &agentops.AssistantScope{
		CanvasID:    "canvas-a",
		AssetIDs:    map[string]bool{"asset-ref": true},
		CanvasIDs:   map[string]bool{"canvas-b": true},
		ResourceIDs: map[string]bool{"res-doc": true},
		TaskIDs:     map[string]bool{"task-1": true},
	}
	cases := []struct {
		name       string
		op         string
		params     string
		denied     bool
		wantCode   operations.Code
		wantReason string
	}{
		{"当前画布可读", "canvas.get", `{"canvasId":"canvas-a"}`, false, "", ""},
		{"显式引用的画布可读", "canvas.get", `{"canvasId":"canvas-b"}`, false, "", ""},
		{"未引用的画布不可读", "canvas.get", `{"canvasId":"canvas-c"}`, true, "", ""},
		{"当前画布批量节点可读", "canvas.nodes.get", `{"canvasId":"canvas-a","nodeIds":["n1"]}`, false, "", ""},
		{"显式引用的画布批量节点可读", "canvas.nodes.get", `{"canvasId":"canvas-b","nodeIds":["n1"]}`, false, "", ""},
		{"未引用的画布批量节点不可读", "canvas.nodes.get", `{"canvasId":"canvas-c","nodeIds":["n1"]}`, true, "", ""},
		{"当前画布可写", "canvas.nodes.create", `{"canvasId":"canvas-a"}`, false, "", ""},
		{"额外画布不可写", "canvas.nodes.create", `{"canvasId":"canvas-b"}`, true, "", ""},
		{"当前画布视图控制可用", "canvas.ui.control", `{"canvasId":"canvas-a","action":"fit_view"}`, false, "", ""},
		{"额外画布视图控制被拒", "canvas.ui.control", `{"canvasId":"canvas-b","action":"fit_view"}`, true, "", ""},
		{"当前画布超分可用", "canvas.media.upscale", `{"canvasId":"canvas-a","nodeId":"n1"}`, false, "", ""},
		{"额外画布超分被拒", "canvas.media.upscale", `{"canvasId":"canvas-b","nodeId":"n1"}`, true, "", ""},
		{"当前画布智能擦除可用", "canvas.video.smart_erase", `{"canvasId":"canvas-a","nodeId":"n1"}`, false, "", ""},
		{"额外画布智能擦除被拒", "canvas.video.smart_erase", `{"canvasId":"canvas-b","nodeId":"n1"}`, true, "", ""},
		{"当前画布视频合规标识可用", "canvas.video.add_label", `{"canvasId":"canvas-a","nodeId":"n1"}`, false, "", ""},
		{"额外画布视频合规标识被拒", "canvas.video.add_label", `{"canvasId":"canvas-b","nodeId":"n1"}`, true, "", ""},
		{"当前画布过程证明视频可用", "canvas.video.proof_reel", `{"canvasId":"canvas-a"}`, false, "", ""},
		{"额外画布过程证明视频被拒", "canvas.video.proof_reel", `{"canvasId":"canvas-b"}`, true, "", ""},
		{"当前画布可批量配置", "canvas.nodes.configure", `{"canvasId":"canvas-a"}`, false, "", ""},
		{"额外画布不可批量配置", "canvas.nodes.configure", `{"canvasId":"canvas-b"}`, true, "", ""},
		{"当前分镜可追加", "canvas.script.rows.append", `{"canvasId":"canvas-a"}`, false, "", ""},
		{"额外分镜不可追加", "canvas.script.rows.append", `{"canvasId":"canvas-b"}`, true, "", ""},
		{"当前 3D 片场可检视", "director.stage.inspect", `{"canvasId":"canvas-a","nodeId":"dir-1"}`, false, "", ""},
		{"额外画布可检视 3D 片场", "director.stage.inspect", `{"canvasId":"canvas-b","nodeId":"dir-1"}`, false, "", ""},
		{"未引用画布的 3D 片场不可检视", "director.stage.inspect", `{"canvasId":"canvas-c","nodeId":"dir-1"}`, true, "", ""},
		{"当前画布可生成 3D 道具", "director.prop.generate_3d", `{"canvasId":"canvas-a","nodeId":"dir-1","expectedRevision":1}`, false, "", ""},
		{"额外画布不可生成 3D 道具", "director.prop.generate_3d", `{"canvasId":"canvas-b","nodeId":"dir-1","expectedRevision":1}`, true, "", ""},
		{"额外分镜不可修改", "canvas.script.row.update", `{"canvasId":"canvas-b"}`, true, "", ""},
		{"额外分镜不可删除", "canvas.script.row.remove", `{"canvasId":"canvas-b"}`, true, "", ""},
		{"当前时间线可写", "canvas.timeline.update", `{"canvasId":"canvas-a"}`, false, "", ""},
		{"额外时间线不可写", "canvas.timeline.update", `{"canvasId":"canvas-b"}`, true, "", ""},
		{"引用素材可读", "asset.get", `{"assetId":"asset-ref"}`, false, "", ""},
		{"未引用素材不可读", "asset.get", `{"assetId":"asset-other"}`, true, "", ""},
		{"当前节点媒体可检查", "media.overview", `{"canvasId":"canvas-a","nodeId":"node-a"}`, false, "", ""},
		{"关联素材媒体可检查", "media.check", `{"canvasId":"canvas-a","assetId":"asset-ref"}`, false, "", ""},
		{"附带资源媒体可检查", "media.overview", `{"canvasId":"canvas-a","resourceId":"res-doc"}`, false, "", ""},
		{"未附带资源媒体不可检查", "media.overview", `{"canvasId":"canvas-a","resourceId":"res-other"}`, true, "", ""},
		{"未引用媒体不可检查", "media.inspect", `{"canvasId":"canvas-a","assetId":"asset-other"}`, true, "", ""},
		{"额外画布媒体不可检查", "media.overview", `{"canvasId":"canvas-b","nodeId":"node-b"}`, true, "", ""},
		{"当前节点可委托审片", "media.review", `{"canvasId":"canvas-a","nodeId":"node-a"}`, false, "", ""},
		{"关联素材可委托审片", "media.review", `{"canvasId":"canvas-a","assetId":"asset-ref"}`, false, "", ""},
		{"附带资源可委托审片", "media.review", `{"canvasId":"canvas-a","resourceId":"res-doc"}`, false, "", ""},
		{"未附带资源不可委托审片", "media.review", `{"canvasId":"canvas-a","resourceId":"res-other"}`, true, "", ""},
		{"未引用素材不可委托审片", "media.review", `{"canvasId":"canvas-a","assetId":"asset-other"}`, true, "", ""},
		{"额外画布不可委托审片", "media.review", `{"canvasId":"canvas-b","nodeId":"node-b"}`, true, "", ""},
		{"审片来源不可歧义", "media.review", `{"canvasId":"canvas-a","nodeId":"node-a","assetId":"asset-ref"}`, true, agentops.CodeInvalidArgument, "invalid_media_target"},
		{"审片来源不可缺失", "media.review", `{"canvasId":"canvas-a"}`, true, "", ""},
		{"当前节点可免费本地转写", "media.transcribe", `{"canvasId":"canvas-a","nodeId":"node-a"}`, false, "", ""},
		{"关联素材可免费本地转写", "media.transcribe", `{"canvasId":"canvas-a","assetId":"asset-ref"}`, false, "", ""},
		{"未引用素材不可转写", "media.transcribe", `{"canvasId":"canvas-a","assetId":"asset-other"}`, true, "", ""},
		{"额外画布不可转写", "media.transcribe", `{"canvasId":"canvas-b","nodeId":"node-b"}`, true, "", ""},
		{"关联任务可读", "task.get", `{"taskId":"task-1"}`, false, "", ""},
		{"无关任务不可读", "task.get", `{"taskId":"task-2"}`, true, "", ""},
		{"关联任务可取消", "task.cancel", `{"taskId":"task-1"}`, false, "", ""},
		{"无关任务不可取消", "task.cancel", `{"taskId":"task-2"}`, true, "", ""},
		{"关联任务可等待", "task.wait", `{"taskIds":["task-1"]}`, false, "", ""},
		{"含无关任务不可等待", "task.wait", `{"taskIds":["task-1","task-2"]}`, true, "", ""},
		{"附带文件可读", "file.read", `{"resourceId":"res-doc"}`, false, "", ""},
		{"未附带文件不可读", "file.read", `{"resourceId":"res-other"}`, true, "", ""},
		{"当前画布允许原地重做提议校验", "canvas.generation.regenerate", `{"canvasId":"canvas-a","nodeIds":["n1"]}`, false, "", ""},
		{"额外画布不可原地重做", "canvas.generation.regenerate", `{"canvasId":"canvas-b","nodeIds":["n1"]}`, true, "", ""},
		{"画布模式素材库只读列表可用", "asset.list", `{}`, false, "", ""},
		{"画布模式画布搜索可用", "canvas.search", `{}`, false, "", ""},
		{"画布模式费用估算可用", "generation.estimate", `{"targets":[{"modelKey":"k","kind":"image"}]}`, false, "", ""},
		{"整页文档提交不可用", "canvas.document.commit", `{"canvasId":"canvas-a"}`, true, "", ""},
		{"画布模式新建画布不可用", "canvas.create", `{"title":"x"}`, true, "", ""},
		{"画布模式底层接口列举不可用", "business.list", `{}`, true, "", ""},
		{"画布模式底层接口调用不可用", "business.call", `{"tool":"business_get_assets"}`, true, "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := scope.Allows(registeredScopeOp(t, tc.op), json.RawMessage(tc.params))
			if tc.denied {
				if err == nil {
					t.Fatal("越界调用必须被拒绝")
				}
				wantCode := tc.wantCode
				if wantCode == "" {
					wantCode = agentops.CodePermissionDenied
				}
				wantReason := tc.wantReason
				if wantReason == "" {
					wantReason = "scope_denied"
				}
				if opErr := agentops.AsError(err); opErr.Code != wantCode || opErr.Reason != wantReason {
					t.Fatalf("拒绝原因应为 %s/%s，得到 %v", wantCode, wantReason, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("范围内的调用不应被拒绝: %v", err)
			}
		})
	}
}

func registeredScopeOp(t *testing.T, id string) *agentops.Op {
	t.Helper()
	registry := operations.NewRegistry(nil, nil)
	operations.RegisterDefaultOps(registry)
	descriptor, ok := registry.Descriptor(id)
	if !ok {
		t.Fatalf("unregistered operation %s", id)
	}
	op := &agentops.Op{ID: id, ReadOnly: descriptor.ReadOnly, Scope: descriptor.Scope}
	hasReadOnly := false
	hasFullAccess := false
	for _, mode := range descriptor.AssistantModes {
		if mode == "canvas" {
			op.AssistantCanvas = true
		}
		if mode == "read-only" {
			hasReadOnly = true
		}
		if mode == "full-access" {
			hasFullAccess = true
		}
	}
	if len(descriptor.AssistantModes) == 0 && descriptor.Scope != operations.ScopeConversation {
		op.ExternalOnly = true
	}
	if len(descriptor.AssistantModes) == 1 && hasFullAccess && !op.AssistantCanvas && !hasReadOnly {
		op.FullAccessOnly = true
	}
	if descriptor.ReadOnly && !hasReadOnly && !op.FullAccessOnly {
		op.AssistantProposal = true
	}
	return op
}

// 没有绑定画布的空范围（宿主在回合之外做能力发现时）不允许执行任何操作。
func TestEmptyAssistantScopeDeniesExecution(t *testing.T) {
	scope := &agentops.AssistantScope{}
	if err := scope.Allows(&agentops.Op{ID: "canvas.get"}, json.RawMessage(`{"canvasId":"canvas-a"}`)); err == nil {
		t.Fatal("空范围不应允许任何执行")
	}
}

// 能力发现的可见集合是真实过滤：不因调用方是助手就暴露工作区级操作。
func TestAssistantVisibleSetExcludesWorkspaceWideOps(t *testing.T) {
	registry := agentops.NewRegistry(nil, nil)
	agentops.RegisterDefaultOps(registry)
	visible := map[string]bool{}
	for _, descriptor := range registry.List(agentops.AssistantCaller(&agentops.AssistantScope{}, false)) {
		visible[descriptor.ID] = true
	}
	for _, id := range []string{"canvas.get", "canvas.node.update", "canvas.nodes.create", "canvas.edge.create",
		"canvas.generation.submit", "canvas.generation.regenerate", "canvas.task.bind", "asset.get", "asset.list", "canvas.search", "generation.estimate", "task.get", "task.cancel", "file.read"} {
		if !visible[id] {
			t.Fatalf("助手应能看到 %s: %v", id, visible)
		}
	}
	for _, id := range []string{"canvas.create", "canvas.document.commit", "canvas.generation.propose", "conversation.message.attach", "business.list", "business.call"} {
		if visible[id] {
			t.Fatalf("工作区级、整页写或仅外部操作 %s 不应暴露给 canvas 模式助手", id)
		}
	}
	// 外部客户端（不带助手范围）仍然能看到完整工作区能力，但不重复暴露仅给内置助手的 business.list/call。
	full := registry.List(agentops.Caller{})
	if len(full) <= len(visible) {
		t.Fatalf("外部客户端应看到完整能力集: %d <= %d", len(full), len(visible))
	}
	foundWait := false
	for _, descriptor := range full {
		if descriptor.ID == "task.wait" {
			foundWait = true
		}
		if descriptor.ID == "business.list" || descriptor.ID == "business.call" {
			t.Fatalf("外部客户端不应重复暴露内置助手专用操作 %s", descriptor.ID)
		}
	}
	if !foundWait {
		t.Fatalf("外部客户端应能看到 task.wait: %v", visible)
	}
}

// full-access 模式可以看到 canvas.create、business.list 和 business.call；canvas/read-only 看不到。
func TestFullAccessAssistantSeesCreateAndBusinessGateway(t *testing.T) {
	registry := agentops.NewRegistry(nil, nil)
	agentops.RegisterDefaultOps(registry)
	for _, mode := range []string{"canvas", "read-only"} {
		for _, descriptor := range registry.List(agentops.AssistantCaller(&agentops.AssistantScope{PermissionMode: mode}, false)) {
			if descriptor.ID == "canvas.create" || descriptor.ID == "business.list" || descriptor.ID == "business.call" {
				t.Fatalf("%s 模式不应看到 %s", mode, descriptor.ID)
			}
		}
	}
	fullVisible := map[string]bool{}
	for _, descriptor := range registry.List(agentops.AssistantCaller(&agentops.AssistantScope{PermissionMode: "full-access"}, false)) {
		fullVisible[descriptor.ID] = true
	}
	for _, id := range []string{"canvas.create", "business.list", "business.call", "file.read", "task.cancel", "task.wait", "canvas.generation.submit", "canvas.generation.regenerate"} {
		if !fullVisible[id] {
			t.Fatalf("full-access 模式应能看到 %s", id)
		}
	}
	if fullVisible["canvas.generation.propose"] {
		t.Fatal("full-access 内置助手不应再暴露 canvas.generation.propose")
	}
}

func TestNilAssistantScopeDoesNotFilterCatalog(t *testing.T) {
	registry := agentops.NewRegistry(nil, nil)
	agentops.RegisterDefaultOps(registry)
	var typedNil *agentops.AssistantScope
	listed := registry.List(agentops.Caller{Kind: agentops.CallerManual, Scope: typedNil})
	if len(listed) != 126 {
		t.Fatalf("空指针范围不应收窄目录，得到 %d", len(listed))
	}
	empty := registry.List(agentops.AssistantCaller(&agentops.AssistantScope{}, false))
	if len(empty) != 114 {
		t.Fatalf("空助手范围应只露出助手集合，得到 %d", len(empty))
	}
	if got := registry.List(agentops.AssistantCaller(nil, false)); len(got) != 0 {
		t.Fatalf("助手缺少范围时能力发现必须为空，得到 %d", len(got))
	}
}

func TestReferenceBindingCatalogPermissionModes(t *testing.T) {
	registry := agentops.NewRegistry(nil, nil)
	agentops.RegisterDefaultOps(registry)
	for mode, want := range map[string]int{"read-only": 50, "canvas": 114, "full-access": 119} {
		descriptors := registry.List(agentops.AssistantCaller(&agentops.AssistantScope{PermissionMode: mode}, false))
		if len(descriptors) != want {
			t.Fatalf("%s catalog=%d want=%d", mode, len(descriptors), want)
		}
		bound := false
		assetOrganize := false
		splitShots := false
		cloudSyncStatus := false
		cloudSyncPush := false
		storageInspect := false
		storageCleanup := false
		diagnose := false
		for _, d := range descriptors {
			if d.ID == "asset.organize" {
				assetOrganize = true
			}
			if d.ID == "canvas.node.bind_asset" {
				bound = true
			}
			if d.ID == "canvas.video.split_shots" {
				splitShots = true
			}
			if d.ID == "workspace.cloud_sync.status" {
				cloudSyncStatus = true
			}
			if d.ID == "workspace.cloud_sync.push" {
				cloudSyncPush = true
			}
			if d.ID == "workspace.storage.inspect" {
				storageInspect = true
			}
			if d.ID == "workspace.storage.cleanup" {
				storageCleanup = true
			}
			if d.ID == "workspace.diagnose" {
				diagnose = true
			}
		}
		if bound != (mode != "read-only") {
			t.Fatalf("%s binding visibility=%v", mode, bound)
		}
		if assetOrganize != (mode != "read-only") {
			t.Fatalf("%s asset.organize visibility=%v", mode, assetOrganize)
		}
		if splitShots != (mode != "read-only") {
			t.Fatalf("%s canvas.video.split_shots visibility=%v", mode, splitShots)
		}
		if !cloudSyncStatus {
			t.Fatalf("%s should expose read-only workspace.cloud_sync.status", mode)
		}
		if cloudSyncPush != (mode != "read-only") {
			t.Fatalf("%s workspace.cloud_sync.push visibility=%v", mode, cloudSyncPush)
		}
		if !storageInspect {
			t.Fatalf("%s should expose read-only workspace.storage.inspect", mode)
		}
		if storageCleanup != (mode != "read-only") {
			t.Fatalf("%s workspace.storage.cleanup visibility=%v", mode, storageCleanup)
		}
		if !diagnose {
			t.Fatalf("%s should expose read-only workspace.diagnose", mode)
		}
	}

	canvasScope := &agentops.AssistantScope{PermissionMode: "canvas", CanvasID: "c-current"}
	fullScope := &agentops.AssistantScope{PermissionMode: "full-access", CanvasID: "c-current"}
	pushOp := &operations.Op{ID: "workspace.cloud_sync.push", AssistantCanvas: true, NoTurnCanvas: true, Scope: operations.ScopeWorkspaceRead}
	if err := canvasScope.Allows(pushOp, json.RawMessage(`{}`)); err != nil {
		t.Fatalf("canvas mode should allow omitted canvasId cloud_sync.push: %v", err)
	}
	if err := canvasScope.Allows(pushOp, json.RawMessage(`{"canvasId":"c-current"}`)); err != nil {
		t.Fatalf("canvas mode should allow same-canvas cloud_sync.push: %v", err)
	}
	if err := canvasScope.Allows(pushOp, json.RawMessage(`{"canvasId":"c-other"}`)); err == nil {
		t.Fatalf("canvas mode must deny cross-canvas cloud_sync.push")
	}
	if err := fullScope.Allows(pushOp, json.RawMessage(`{"canvasId":"c-other"}`)); err != nil {
		t.Fatalf("full-access mode should allow cross-canvas cloud_sync.push: %v", err)
	}
	return
}

func TestReadOnlyModeAllowsLocalTranscribeAndDeniesCloudTranscribe(t *testing.T) {
	scope := &agentops.AssistantScope{
		CanvasID:       "canvas-a",
		PermissionMode: "read-only",
		AssetIDs:       map[string]bool{"asset-ref": true},
	}
	op := registeredScopeOp(t, "media.transcribe")
	if err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","assetId":"asset-ref"}`)); err != nil {
		t.Fatalf("read-only 模式应允许免费本地转写: %v", err)
	}
	err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","assetId":"asset-ref","model":"whisper-1"}`))
	if err == nil {
		t.Fatal("read-only 模式必须拒绝付费云端转写")
	}
	if opErr := agentops.AsError(err); opErr.Code != agentops.CodePermissionDenied || opErr.Reason != "scope_denied" {
		t.Fatalf("拒绝原因应为 permission_denied/scope_denied，得到 %v", err)
	}
}

func TestAssistantScopeMediaResourceViaProjectReferenceDoesNotWidenFileReadOrAssetCheck(t *testing.T) {
	scope := &agentops.AssistantScope{
		CanvasID:    "canvas-a",
		AssetIDs:    map[string]bool{"asset-ok": true},
		ResourceIDs: map[string]bool{"res-chat": true},
		ProjectReference: func(kind, id string) error {
			if kind == "resource" && id == "res-entity-rep" {
				return nil
			}
			return operations.PermissionDenied("scope_denied", "not linked")
		},
	}
	for _, opID := range []string{"media.overview", "media.inspect", "media.check", "media.review", "media.analyze_facts", "media.transcribe"} {
		op := registeredScopeOp(t, opID)
		if err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","resourceId":"res-entity-rep"}`)); err != nil {
			t.Fatalf("%s should allow project-verified resourceId: %v", opID, err)
		}
		if err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","resourceId":"res-unrelated"}`)); err == nil {
			t.Fatalf("%s must deny unverified resourceId", opID)
		}
		if err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","assetId":"asset-forbidden","resourceId":"res-entity-rep"}`)); err == nil {
			t.Fatalf("%s must not bypass unauthorized assetId when resourceId is also provided", opID)
		}
		if err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","nodeId":"n1","assetId":"asset-ok"}`)); err == nil {
			t.Fatalf("%s must still deny ambiguous nodeId+assetId", opID)
		}
	}
	// file.read MUST stay strictly scoped to chat-attached s.ResourceIDs, never widened by ProjectReference("resource").
	fileReadOp := registeredScopeOp(t, "file.read")
	if err := scope.Allows(fileReadOp, json.RawMessage(`{"resourceId":"res-entity-rep"}`)); err == nil {
		t.Fatal("file.read must remain denied for resources only authorized via ProjectReference")
	}
	if err := scope.Allows(fileReadOp, json.RawMessage(`{"resourceId":"res-chat"}`)); err != nil {
		t.Fatalf("file.read should still allow chat-attached resourceId: %v", err)
	}
}

func TestAssistantScopeEnforcesCompareWithTargetsOnMediaReview(t *testing.T) {
	scope := &agentops.AssistantScope{
		PermissionMode: "canvas",
		CanvasID:       "canvas-a",
		AssetIDs:       map[string]bool{"asset-ok": true},
		ResourceIDs:    map[string]bool{"res-chat": true},
		ProjectReference: func(kind, id string) error {
			if (kind == "asset" && id == "asset-proj") || (kind == "resource" && id == "res-proj") {
				return nil
			}
			return operations.PermissionDenied("scope_denied", "not linked")
		},
	}
	reviewOp := registeredScopeOp(t, "media.review")

	allowedPayloads := []string{
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"nodeId":"hero-card","mode":"image"}]}`,
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"assetId":"asset-ok","mode":"video"},{"resourceId":"res-chat","mode":"image"}]}`,
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"assetId":"asset-proj","mode":"video"},{"resourceId":"res-proj","mode":"image"}]}`,
	}
	for _, raw := range allowedPayloads {
		if err := scope.Allows(reviewOp, json.RawMessage(raw)); err != nil {
			t.Fatalf("expected allowed compareWith payload %s, got %v", raw, err)
		}
	}

	deniedPayloads := []string{
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"resourceId":"res-other-canvas","mode":"image"}]}`,
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"assetId":"asset-other-project","mode":"video"}]}`,
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"nodeId":"hero-card","assetId":"asset-ok","mode":"image"}]}`,
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"mode":"image"}]}`,
		`{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"nodeId":"hero-card","mode":"image"},{"resourceId":"res-forbidden","mode":"image"}]}`,
	}
	for _, raw := range deniedPayloads {
		err := scope.Allows(reviewOp, json.RawMessage(raw))
		if err == nil {
			t.Fatalf("expected denied compareWith payload %s", raw)
		}
		if raw == `{"canvasId":"canvas-a","nodeId":"shot-1","compareWith":[{"nodeId":"hero-card","assetId":"asset-ok","mode":"image"}]}` {
			if opErr := agentops.AsError(err); opErr.Reason != "invalid_media_target" {
				t.Fatalf("expected invalid_media_target for conflicting compareWith target, got %v", err)
			}
		}
	}
}

func TestAssistantScopeGeneratedVideoOverviewThenReview(t *testing.T) {
	scope := &agentops.AssistantScope{
		PermissionMode:   "canvas",
		CanvasID:         "canvas-a",
		AssetIDs:         map[string]bool{"asset-img-1": true, "asset-vid-1": true},
		MediaResourceIDs: map[string]bool{"res-vid-1": true},
	}
	overviewOp := registeredScopeOp(t, "media.overview")
	reviewOp := registeredScopeOp(t, "media.review")
	for _, payload := range []string{
		`{"canvasId":"canvas-a","nodeId":"node-vid-1"}`,
		`{"canvasId":"canvas-a","assetId":"asset-vid-1"}`,
		`{"canvasId":"canvas-a","resourceId":"res-vid-1"}`,
	} {
		if err := scope.Allows(overviewOp, json.RawMessage(payload)); err != nil {
			t.Fatalf("media.overview should allow %s: %v", payload, err)
		}
		if err := scope.Allows(reviewOp, json.RawMessage(payload)); err != nil {
			t.Fatalf("media.review should allow %s: %v", payload, err)
		}
	}
	if err := scope.Allows(reviewOp, json.RawMessage(`{"canvasId":"canvas-a","nodeId":"node-vid-1","compareWith":[{"nodeId":"node-img-1","mode":"image"}]}`)); err != nil {
		t.Fatalf("media.review compareWith nodeId should succeed: %v", err)
	}
	if err := scope.Allows(reviewOp, json.RawMessage(`{"canvasId":"canvas-a","nodeId":"node-vid-1","assetId":"asset-vid-1"}`)); err == nil {
		t.Fatal("media.review with both nodeId and assetId must fail")
	} else if opErr := agentops.AsError(err); opErr.Code != agentops.CodeInvalidArgument || opErr.Reason != "invalid_media_target" {
		t.Fatalf("expected invalid_argument/invalid_media_target, got %v", err)
	}
}

func TestAssistantScopeMediaResourceIDsAllowMediaButNotFileRead(t *testing.T) {
	scope := &agentops.AssistantScope{
		PermissionMode:   "canvas",
		CanvasID:         "canvas-a",
		ResourceIDs:      map[string]bool{"res-chat": true},
		MediaResourceIDs: map[string]bool{"res-stem": true},
	}
	for _, opID := range []string{"media.overview", "media.inspect", "media.check", "media.review", "media.transcribe"} {
		op := registeredScopeOp(t, opID)
		if err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","resourceId":"res-stem"}`)); err != nil {
			t.Fatalf("%s should allow MediaResourceIDs resource: %v", opID, err)
		}
		if err := scope.Allows(op, json.RawMessage(`{"canvasId":"canvas-a","resourceId":"res-unrelated"}`)); err == nil {
			t.Fatalf("%s must deny unrelated resource", opID)
		}
	}
	fileReadOp := registeredScopeOp(t, "file.read")
	if err := scope.Allows(fileReadOp, json.RawMessage(`{"resourceId":"res-stem"}`)); err == nil {
		t.Fatal("file.read must remain denied for resources only in MediaResourceIDs")
	}
	if err := scope.Allows(fileReadOp, json.RawMessage(`{"resourceId":"res-chat"}`)); err != nil {
		t.Fatalf("file.read should still allow chat-attached ResourceIDs: %v", err)
	}
}
