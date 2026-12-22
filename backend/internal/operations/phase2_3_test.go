package operations_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestExternalGenerationGuardrails(t *testing.T) {
	h := newHarness(t)
	db := h.service.Database()

	// Default guardrail allows external calls with zero caps.
	def := operations.GetExternalGenerationGuardrail(db)
	if def.Mode != operations.ExternalGuardrailModeAllow || def.MaxPerCallCNY != 0 || def.DailyBudgetCNY != 0 {
		t.Fatalf("unexpected default guardrail: %+v", def)
	}

	// Set propose_only -> CheckExternalGenerationGuardrail must reject directly.
	if _, err := operations.SetExternalGenerationGuardrail(db, operations.ExternalGenerationGuardrail{
		Mode: operations.ExternalGuardrailModePropose,
	}); err != nil {
		t.Fatalf("set propose_only failed: %v", err)
	}
	_, err := operations.CheckExternalGenerationGuardrail(db, h.service.BindDomain(db), h.userID, map[string]map[string]any{}, []operations.GenerationTarget{
		{NodeID: "n1", Kind: "image", ModelKey: "beeftv::seedream-4.0"},
	}, time.Now())
	if err == nil || !strings.Contains(err.Error(), "canvas.generation.propose") {
		t.Fatalf("expected propose_only rejection, got %v", err)
	}

	// Set budget cap with unknown-price model -> must fail-closed (external_budget_price_unknown).
	if _, err := operations.SetExternalGenerationGuardrail(db, operations.ExternalGenerationGuardrail{
		Mode:          operations.ExternalGuardrailModeAllow,
		MaxPerCallCNY: 5.0,
	}); err != nil {
		t.Fatalf("set cap failed: %v", err)
	}
	_, err = operations.CheckExternalGenerationGuardrail(db, h.service.BindDomain(db), h.userID, map[string]map[string]any{}, []operations.GenerationTarget{
		{NodeID: "n1", Kind: "image", ModelKey: "custom::unpriced-model"},
	}, time.Now())
	if err == nil {
		t.Fatal("expected fail-closed error for unpriced model when cap is enabled")
	}
	if opErr(t, err).Reason != "external_budget_price_unknown" {
		t.Fatalf("expected external_budget_price_unknown, got %+v", opErr(t, err))
	}

	// Corrupt guardrail JSON must fail closed to propose_only instead of silently allowing.
	if err := db.Model(&model.SystemSetting{}).Where("key = ?", "external_mcp_generation_guardrail").Update("value_json", "{not-json").Error; err != nil {
		t.Fatal(err)
	}
	if corruptCfg := operations.GetExternalGenerationGuardrail(db); corruptCfg.Mode != operations.ExternalGuardrailModePropose {
		t.Fatalf("corrupt guardrail JSON must fail closed to propose_only, got %+v", corruptCfg)
	}
	if err := operations.CheckExternalBusinessPaidGuardrail(db); err == nil || opErr(t, err).Reason != "external_generation_propose_only" {
		t.Fatalf("business paid guardrail should reject under corrupt/propose_only, got %v", err)
	}

	// Set cap with allow mode -> business paid guardrail fails closed (external_budget_price_unknown).
	if _, err := operations.SetExternalGenerationGuardrail(db, operations.ExternalGenerationGuardrail{
		Mode:          operations.ExternalGuardrailModeAllow,
		MaxPerCallCNY: 5.0,
	}); err != nil {
		t.Fatalf("set cap failed: %v", err)
	}
	if err := operations.CheckExternalBusinessPaidGuardrail(db); err == nil || opErr(t, err).Reason != "external_budget_price_unknown" {
		t.Fatalf("business paid guardrail should fail closed when cap enabled, got %v", err)
	}

	// TodayExternalEstimatedSpendCNY sums only today's succeeded external submissions.
	now := time.Now()
	if err := db.Create(&model.AgentOpRecord{
		UserID:     h.userID,
		OpID:       "ext-op-1",
		Op:         "canvas.generation.submit",
		CallerKind: string(operations.CallerExternal),
		Status:     "succeeded",
		ResultJSON: `{"taskIds":["t1"],"estimatedCny":1.25}`,
		CreatedAt:  now,
		UpdatedAt:  now,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.AgentOpRecord{
		UserID:     h.userID,
		OpID:       "ext-op-2",
		Op:         "canvas.generation.regenerate",
		CallerKind: string(operations.CallerExternal),
		Status:     "succeeded",
		ResultJSON: `{"taskIds":["t2"],"estimatedCny":0.75}`,
		CreatedAt:  now,
		UpdatedAt:  now,
	}).Error; err != nil {
		t.Fatal(err)
	}
	spent := operations.TodayExternalEstimatedSpendCNY(db, h.userID, now)
	if spent != 2.0 {
		t.Fatalf("expected today external spend 2.0, got %v", spent)
	}
}

func TestLegacyAutoBudgetOrderOwnershipInvariant(t *testing.T) {
	// Historical server-issued auto-budget orders are owner-confirmed ONLY for assistant caller orders.
	assistantOrder := operations.GenerationOrder{
		CallerKind: operations.CallerAssistant,
		Status:     operations.GenerationOrderSubmitted,
		ApprovedBy: operations.ApprovedByAutoBudget,
	}
	if !assistantOrder.IsOwnerConfirmed() {
		t.Fatal("assistant auto-budget order must satisfy IsOwnerConfirmed for historical continuations")
	}
	externalSpoof := operations.GenerationOrder{
		CallerKind: operations.CallerExternal,
		Status:     operations.GenerationOrderSubmitted,
		ApprovedBy: operations.ApprovedByAutoBudget,
	}
	if externalSpoof.IsOwnerConfirmed() {
		t.Fatal("external caller order must never satisfy IsOwnerConfirmed via auto-budget")
	}
}

func TestCreativeBibleOpsAndCanvasGetDigest(t *testing.T) {
	h := newHarness(t)

	// Before any bible exists, canvas.get must omit creativeBibleDigest.
	beforeRaw, err := h.execute(t, h.assistant(), "canvas.get", "", map[string]any{"canvasId": h.canvasID})
	if err != nil {
		t.Fatalf("canvas.get before bible failed: %v", err)
	}
	beforeMap, _ := beforeRaw.Result.(map[string]any)
	if _, exists := beforeMap["creativeBibleDigest"]; exists {
		t.Fatalf("canvas.get should omit creativeBibleDigest when empty, got %+v", beforeMap["creativeBibleDigest"])
	}

	// Update bible via unified operation (shared by built-in assistant & external MCP).
	updated, err := h.execute(t, h.assistant(), "project.bible.update", "bible-update-1", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": 0,
		"title":            "山海纪行",
		"visualStyle":      "国风工笔水墨融合电影光影",
		"taboos":           "禁止出现现代建筑与英文招牌",
		"characters": []map[string]any{
			{"name": "青禾", "appearance": "黑发束冠，眉目清冷", "wardrobe": "青白交领长衫"},
		},
	})
	if err != nil {
		t.Fatalf("project.bible.update failed: %v", err)
	}
	encoded, _ := json.Marshal(updated.Result)
	if !strings.Contains(string(encoded), "山海纪行") || !strings.Contains(string(encoded), "青禾") {
		t.Fatalf("unexpected project.bible.update result: %s", encoded)
	}

	// Built-in assistant in default canvas mode MUST be able to call project.bible.get on current canvas,
	// and MUST be denied on a foreign canvas or bare projectId.
	assistantGot, err := h.execute(t, h.assistant(), "project.bible.get", "", map[string]any{"canvasId": h.canvasID})
	if err != nil {
		t.Fatalf("assistant project.bible.get failed: %v", err)
	}
	assistantEncoded, _ := json.Marshal(assistantGot.Result)
	if !strings.Contains(string(assistantEncoded), "山海纪行") || !strings.Contains(string(assistantEncoded), "青禾") {
		t.Fatalf("assistant did not read shared bible: %s", assistantEncoded)
	}
	if _, err := h.execute(t, h.assistant(), "project.bible.get", "", map[string]any{"canvasId": "foreign-canvas"}); err == nil {
		t.Fatal("assistant project.bible.get on foreign canvas should be denied")
	}

	// External caller can read the exact same bible via project.bible.get.
	got, err := h.execute(t, operations.ExternalCaller(false), "project.bible.get", "", map[string]any{"canvasId": h.canvasID})
	if err != nil {
		t.Fatalf("external project.bible.get failed: %v", err)
	}
	gotEncoded, _ := json.Marshal(got.Result)
	if !strings.Contains(string(gotEncoded), "国风工笔水墨") || !strings.Contains(string(gotEncoded), "禁止出现现代建筑") {
		t.Fatalf("external caller did not read shared bible: %s", gotEncoded)
	}

	// Now canvas.get automatically includes compact creativeBibleDigest for studio-digest injection.
	afterRaw, err := h.execute(t, h.assistant(), "canvas.get", "", map[string]any{"canvasId": h.canvasID})
	if err != nil {
		t.Fatalf("canvas.get after bible failed: %v", err)
	}
	afterMap, _ := afterRaw.Result.(map[string]any)
	digest, _ := afterMap["creativeBibleDigest"].(string)
	if !strings.Contains(digest, "山海纪行") || !strings.Contains(digest, "青禾") {
		t.Fatalf("expected creativeBibleDigest in canvas.get, got %q", digest)
	}
}

func TestSingleTrackMandateScopeOptOutAndApprovalSnapshot(t *testing.T) {
	h := newHarness(t)
	db := h.service.Database()
	// 1) Opt-out on a brand-new canvas persists a revoked marker so hasPriorMandate=true across sibling sessions.
	if operations.HasPriorMandateInTx(db, h.userID, h.canvasID, "session-a") {
		t.Fatal("fresh canvas should report hasPriorMandate=false")
	}
	if err := db.Transaction(func(tx *gorm.DB) error {
		return operations.OptOutCanvasDefaultMandateInTx(tx, h.userID, h.canvasID, "ui")
	}); err != nil {
		t.Fatalf("OptOutCanvasDefaultMandateInTx failed: %v", err)
	}
	if !operations.HasPriorMandateInTx(db, h.userID, h.canvasID, "session-b") {
		t.Fatal("opt-out on canvas must keep hasPriorMandate=true for sibling/new sessions")
	}

	// 2) Active mandate created on session-a is still found from session-b on the same canvas.
	var created *model.AssistantProductionMandate
	if err := db.Transaction(func(tx *gorm.DB) error {
		m, err := operations.CreateProductionMandateInTx(tx, h.userID, operations.CreateProductionMandateInput{
			CanvasID:     h.canvasID,
			SessionID:    "session-a",
			MaxAmountCNY: 50,
			ApprovedBy:   "ui",
		})
		if err != nil {
			return err
		}
		created = m
		return nil
	}); err != nil {
		t.Fatalf("CreateProductionMandateInTx failed: %v", err)
	}
	activeInSibling, err := operations.FindActiveMandateInTx(db, h.userID, h.canvasID, "session-b", time.Now().UTC())
	if err != nil || activeInSibling == nil || activeInSibling.ID != created.ID {
		t.Fatalf("expected active mandate %s visible from session-b, got %+v err=%v", created.ID, activeInSibling, err)
	}

	// 2b) Creating a new mandate from session-b revokes session-a's active mandate so only ONE active mandate remains per canvas.
	var second *model.AssistantProductionMandate
	if err := db.Transaction(func(tx *gorm.DB) error {
		m, err := operations.CreateProductionMandateInTx(tx, h.userID, operations.CreateProductionMandateInput{
			CanvasID:     h.canvasID,
			SessionID:    "session-b",
			MaxAmountCNY: 80,
			ApprovedBy:   "ui",
		})
		if err != nil {
			return err
		}
		second = m
		return nil
	}); err != nil {
		t.Fatalf("second CreateProductionMandateInTx failed: %v", err)
	}
	var activeCount int64
	if err := db.Model(&model.AssistantProductionMandate{}).
		Where("user_id = ? AND canvas_id = ? AND status = ?", h.userID, h.canvasID, model.MandateStatusActive).
		Count(&activeCount).Error; err != nil || activeCount != 1 {
		t.Fatalf("expected exactly 1 active mandate on canvas, got %d err=%v", activeCount, err)
	}
	var firstReloaded model.AssistantProductionMandate
	if err := db.First(&firstReloaded, "id = ?", created.ID).Error; err != nil || firstReloaded.Status != model.MandateStatusRevoked {
		t.Fatalf("expected first mandate %s revoked, got %s err=%v", created.ID, firstReloaded.Status, err)
	}
	activeInA, err := operations.FindActiveMandateInTx(db, h.userID, h.canvasID, "session-a", time.Now().UTC())
	if err != nil || activeInA == nil || activeInA.ID != second.ID {
		t.Fatalf("expected session-a to see second mandate %s, got %+v err=%v", second.ID, activeInA, err)
	}

	// 3) Target digest binds full GenerationTarget snapshot (prompt/model/count/refs).
	baseTarget := operations.GenerationTarget{
		NodeID:   "n1",
		Kind:     "image",
		ModelKey: "beeftv::img-a",
		Prompt:   "a cat on a roof",
	}
	d1 := operations.ComputeGenerationTargetsApprovalDigest("canvas.generation.submit", h.canvasID, []operations.GenerationTarget{baseTarget})
	changedPrompt := baseTarget
	changedPrompt.Prompt = "a dog on a roof"
	d2 := operations.ComputeGenerationTargetsApprovalDigest("canvas.generation.submit", h.canvasID, []operations.GenerationTarget{changedPrompt})
	if d1 == d2 {
		t.Fatal("target digest must change when prompt changes")
	}
	changedModel := baseTarget
	changedModel.ModelKey = "beeftv::img-b"
	d3 := operations.ComputeGenerationTargetsApprovalDigest("canvas.generation.submit", h.canvasID, []operations.GenerationTarget{changedModel})
	if d1 == d3 {
		t.Fatal("target digest must change when modelKey changes")
	}

	// 4) ToolApprovalRecord hydrates top-level targets from details.targets on read.
	rec := operations.ToolApprovalRecord{
		ProposalID: "ap-targets-roundtrip",
		CanvasID:   h.canvasID,
		ToolName:   "canvas_generation_submit",
		OpName:     "canvas.generation.submit",
		NodeIDs:    []string{"n1"},
		Status:     operations.ToolApprovalStatusPending,
		Details: map[string]any{
			"targets": []map[string]any{{"nodeId": "n1", "title": "首帧 1", "kind": "image", "model": "img-a"}},
		},
	}
	if err := db.Transaction(func(tx *gorm.DB) error {
		return operations.UpsertToolApprovalInTx(tx, h.userID, rec)
	}); err != nil {
		t.Fatalf("UpsertToolApprovalInTx failed: %v", err)
	}
	loaded, err := operations.LookupToolApprovalInTx(db, h.userID, rec.ProposalID)
	if err != nil || loaded == nil || len(loaded.Targets) != 1 || loaded.Targets[0].Title != "首帧 1" || loaded.Targets[0].Model != "img-a" {
		t.Fatalf("expected hydrated top-level targets on approval lookup, got %+v err=%v", loaded, err)
	}
}
