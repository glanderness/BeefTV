package operations

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/pricing"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/taskbinding"
)

func openMandateTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := database.Open(database.Config{DataDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.ConfigurePool(db); err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return db
}

type mandateCanvasDomain struct {
	tx            *gorm.DB
	doc           map[string]any
	catalog       *modelcatalog.CatalogResponse
	estimateFn    func(ctx context.Context, req beeftv.PricingEstimateRequest) (beeftv.PricingEstimateResponse, error)
	admittedTasks int
	mu            sync.Mutex
}

func (d *mandateCanvasDomain) BindDomain(tx *gorm.DB) Domain {
	return &mandateCanvasDomain{tx: tx, doc: d.doc, catalog: d.catalog, estimateFn: d.estimateFn}
}

func (d *mandateCanvasDomain) VerifyOpenAssistantTurnInTx(tx *gorm.DB, userID, turnID, canvasID string) error {
	var row model.AssistantTurn
	if err := tx.First(&row, "turn_id = ? AND user_id = ? AND canvas_id = ?", turnID, userID, canvasID).Error; err != nil {
		return PreconditionFailed("turn_not_open", "回合未打开", nil)
	}
	if row.State != "open" {
		return PreconditionFailed("turn_not_open", "回合已结束", nil)
	}
	return nil
}

func (d *mandateCanvasDomain) UserCanvasProject(_ string, _ string) (json.RawMessage, error) {
	raw, err := json.Marshal(d.doc)
	return raw, err
}

func (d *mandateCanvasDomain) ResolveAssistantGenerationModel(kind, selected string) (AssistantGenerationModel, error) {
	key := selected
	if key == "" {
		key = "beeftv::img-fixed"
	}
	return AssistantGenerationModel{Display: key, ModelKey: key, Revision: 1}, nil
}

func (d *mandateCanvasDomain) AgentModelCatalog() (*modelcatalog.CatalogResponse, error) {
	return d.catalog, nil
}

func (d *mandateCanvasDomain) EstimateServerPricing(ctx context.Context, req beeftv.PricingEstimateRequest) (beeftv.PricingEstimateResponse, error) {
	if d.estimateFn != nil {
		return d.estimateFn(ctx, req)
	}
	items := make([]pricing.Estimate, len(req.Targets))
	for i, target := range req.Targets {
		_, m, found := findEstimateModel(d.catalog, beeftv.ChannelID+"::"+target.Model)
		if !found {
			items[i] = pricing.Unknown("找不到这个模型，暂无价格")
			continue
		}
		items[i] = pricing.QuoteSimple(m.Pricing, pricing.Target{
			Model: target.Model,
			Kind:  target.Kind,
			Count: target.Count,
		})
	}
	return beeftv.PricingEstimateResponse{Items: items, Summary: pricing.Summarize(items)}, nil
}

func (d *mandateCanvasDomain) SubmitExternalGeneration(userID, operationID, canvasID string, targets []GenerationTarget, _ bool) (any, error) {
	taskIDs := make([]string, 0, len(targets))
	nodeIDs := make([]string, 0, len(targets))
	for i, target := range targets {
		taskID := fmt.Sprintf("task-%s-%d", target.NodeID, i)
		opKey := fmt.Sprintf("mandate-op-%s-%s", operationID, target.NodeID)
		task := model.Task{
			ID:                taskID,
			UserID:            userID,
			ProjectID:         canvasID,
			Type:              "canvas_" + target.Kind,
			Prompt:            target.Prompt,
			Status:            model.TaskStatusQueued,
			ClientOperationID: &opKey,
		}
		if err := d.tx.Create(&task).Error; err != nil {
			return nil, err
		}
		taskIDs = append(taskIDs, taskID)
		nodeIDs = append(nodeIDs, target.NodeID)
	}
	return map[string]any{
		"canvasId": canvasID,
		"taskIds":  taskIDs,
		"nodeIds":  nodeIDs,
		"status":   "submitted",
	}, nil
}

func (d *mandateCanvasDomain) RecordGenerationOrder(userID string, order GenerationOrder) error {
	return UpsertGenerationOrderInTx(d.tx, userID, order)
}

func (d *mandateCanvasDomain) LookupGenerationOrder(userID, proposalID string) (*GenerationOrder, error) {
	return LookupGenerationOrderInTx(d.tx, userID, proposalID)
}

// Unused Domain methods for test fixture.
func (d *mandateCanvasDomain) UserCanvasProjectsPage(string, int, int, string, string, string) (canvas.CanvasLibraryPage, error) {
	return canvas.CanvasLibraryPage{}, nil
}
func (d *mandateCanvasDomain) UserAssetsPage(string, int, int, canvas.UserAssetPageFilter) (canvas.UserAssetPage, error) {
	return canvas.UserAssetPage{}, nil
}
func (d *mandateCanvasDomain) UserAsset(string, string) (json.RawMessage, error) { return nil, nil }
func (d *mandateCanvasDomain) Task(string, string) (*model.Task, error)          { return nil, nil }
func (d *mandateCanvasDomain) CreateUserCanvasNodes(string, string, []canvas.NodeDraft, int64) (canvas.UserDataSummary, []canvas.CreatedNode, error) {
	return canvas.UserDataSummary{}, nil, nil
}
func (d *mandateCanvasDomain) PrepareUserCanvasStoryboard(string, string, string, canvas.StoryboardPreparation, int64) (canvas.UserDataSummary, canvas.StoryboardPreparationResult, error) {
	return canvas.UserDataSummary{}, canvas.StoryboardPreparationResult{}, nil
}
func (d *mandateCanvasDomain) UpdateUserCanvasNodeFields(string, string, string, map[string]any, int64) (canvas.UserDataSummary, error) {
	return canvas.UserDataSummary{}, nil
}
func (d *mandateCanvasDomain) AppendUserCanvasStoryboardRows(string, string, string, []canvas.StoryboardRowDraft, int64) (canvas.UserDataSummary, []canvas.StoryboardRowIdentity, error) {
	return canvas.UserDataSummary{}, nil, nil
}
func (d *mandateCanvasDomain) UpdateUserCanvasStoryboardRows(string, string, string, []canvas.StoryboardRowPatch, int64) (canvas.UserDataSummary, canvas.StoryboardRowUpdate, error) {
	return canvas.UserDataSummary{}, canvas.StoryboardRowUpdate{}, nil
}
func (d *mandateCanvasDomain) RemoveUserCanvasStoryboardRows(string, string, string, []string, int64) (canvas.UserDataSummary, int, error) {
	return canvas.UserDataSummary{}, 0, nil
}
func (d *mandateCanvasDomain) ConnectUserCanvasNodesAtRevision(string, string, string, string, int64) (canvas.UserDataSummary, error) {
	return canvas.UserDataSummary{}, nil
}
func (d *mandateCanvasDomain) CommitUserCanvasDocument(string, string, int64, json.RawMessage) (canvas.UserDataSummary, json.RawMessage, error) {
	return canvas.UserDataSummary{}, nil, nil
}
func (d *mandateCanvasDomain) PatchUserCanvasDocument(string, string, canvas.DocumentPatch) (canvas.DocumentPatchResult, error) {
	return canvas.DocumentPatchResult{}, nil
}
func (d *mandateCanvasDomain) WorkspaceTask(string, string) (*model.Task, error) { return nil, nil }
func (d *mandateCanvasDomain) GenerationOutputs(string) ([]localtask.CanonicalOutput, error) {
	return nil, nil
}
func (d *mandateCanvasDomain) OwnedReadyResource(string, string) (*model.Resource, error) {
	return nil, nil
}
func (d *mandateCanvasDomain) OwnedAsset(string, string) (*model.Asset, error) { return nil, nil }
func (d *mandateCanvasDomain) BindExistingCanvasNode(string, canvas.TaskOutputBind) (canvas.TaskOutputBindResult, error) {
	return canvas.TaskOutputBindResult{}, nil
}
func (d *mandateCanvasDomain) UserConversation(string, string) (taskbinding.ConversationView, error) {
	return taskbinding.ConversationView{}, nil
}
func (d *mandateCanvasDomain) AttachConversationMessage(string, taskbinding.MessageAttachInput) (taskbinding.ConversationView, error) {
	return taskbinding.ConversationView{}, nil
}

func makeMandateTestCatalog(t *testing.T) *modelcatalog.CatalogResponse {
	t.Helper()
	resp := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{
		{
			ID: "beeftv",
			Models: []modelcatalog.PublicChannelModel{
				{
					ID:         "img-fixed",
					ModelKey:   "img-fixed",
					Capability: "image",
					Pricing:    priceRow(t, `{"mode":"per_request","per_request_cny":2.5,"display_kind":"image"}`),
				},
			},
		},
		{
			ID: "byok",
			Models: []modelcatalog.PublicChannelModel{
				{
					ID:         "img-unquoted",
					ModelKey:   "img-unquoted",
					Capability: "image",
					Pricing:    nil,
				},
			},
		},
	})
	return &resp
}

func makeMandateCanvasDoc(nodeCount int, modelKey string) map[string]any {
	nodes := make([]any, 0, nodeCount)
	for i := 1; i <= nodeCount; i++ {
		nodes = append(nodes, map[string]any{
			"id":    fmt.Sprintf("shot-%d", i),
			"type":  "image",
			"title": fmt.Sprintf("镜头 %d", i),
			"metadata": map[string]any{
				"model":  modelKey,
				"prompt": fmt.Sprintf("赛博朋克雨夜镜头 %d", i),
			},
		})
	}
	return map[string]any{
		"id":          "canvas-1",
		"revision":    1,
		"nodes":       nodes,
		"connections": []any{},
	}
}

func TestProductionMandate6ShotAutoExecutionAndBudgetExhaustion(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, sessionID, turnID := "u1", "canvas-1", "durable:00000000-0000-0000-0000-000000000001", "turn-1"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, DurableSessionID: sessionID, State: "open",
	}).Error; err != nil {
		t.Fatal(err)
	}
	// Each shot costs ¥2.50 -> 6 shots = ¥15.00; mandate cap = ¥15.00 -> 6 succeed, 7th requires approval.
	mandate, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:     canvasID,
		SessionID:    sessionID,
		MaxAmountCNY: 15.0,
		AllowedKinds: []string{model.MandateKindImage, model.MandateKindVideo},
		ApprovedBy:   "ui",
	})
	if err != nil {
		t.Fatal(err)
	}

	binder := &mandateCanvasDomain{doc: makeMandateCanvasDoc(7, "beeftv::img-fixed"), catalog: makeMandateTestCatalog(t)}
	reg := NewRegistry(binder, NewStore(db))
	RegisterDefaultOps(reg)

	for i := 1; i <= 6; i++ {
		params, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{fmt.Sprintf("shot-%d", i)}})
		res, execErr := reg.Execute(Request{
			OpID:   fmt.Sprintf("op-shot-%d", i),
			Op:     "canvas.generation.submit",
			UserID: userID,
			TurnID: turnID,
			Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}},
			Params: params,
		})
		if execErr != nil {
			t.Fatalf("shot %d under active mandate failed: %v", i, execErr)
		}
		resMap, _ := res.Result.(map[string]any)
		if resMap["mandateId"] != mandate.ID {
			t.Fatalf("shot %d expected mandateId=%s, got %+v", i, mandate.ID, resMap)
		}
	}

	// Verify exact accounting: 6 * ¥2.50 = ¥15.00 reserved, status exhausted.
	after6, err := GetProductionMandateInTx(db, userID, mandate.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after6.ReservedAmountCNY != 15.0 || after6.SpentAmountCNY != 0 || after6.Status != model.MandateStatusExhausted {
		t.Fatalf("unexpected mandate state after 6 shots: %+v", after6)
	}

	// 7th shot must pause with approval_required (not bypass or double-charge).
	params7, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"shot-7"}})
	_, err7 := reg.Execute(Request{
		OpID:   "op-shot-7",
		Op:     "canvas.generation.submit",
		UserID: userID,
		TurnID: turnID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}},
		Params: params7,
	})
	if err7 == nil || AsError(err7).Reason != "approval_required" {
		t.Fatalf("expected 7th shot to return approval_required, got %v", err7)
	}
}

func TestProductionMandateParallel4ToolReservationsNoDeadlock(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, sessionID, turnID := "u1", "canvas-1", "durable:00000000-0000-0000-0000-000000000002", "turn-par"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, DurableSessionID: sessionID, State: "open",
	}).Error; err != nil {
		t.Fatal(err)
	}
	mandate, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:     canvasID,
		SessionID:    sessionID,
		MaxAmountCNY: 20.0,
		AllowedKinds: []string{model.MandateKindImage},
		ApprovedBy:   "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	binder := &mandateCanvasDomain{doc: makeMandateCanvasDoc(4, "beeftv::img-fixed"), catalog: makeMandateTestCatalog(t)}
	reg := NewRegistry(binder, NewStore(db))
	RegisterDefaultOps(reg)

	var wg sync.WaitGroup
	errs := make(chan error, 4)
	for i := 1; i <= 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			params, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{fmt.Sprintf("shot-%d", idx)}})
			_, execErr := reg.Execute(Request{
				OpID:   fmt.Sprintf("par-op-%d", idx),
				Op:     "canvas.generation.submit",
				UserID: userID,
				TurnID: turnID,
				Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}},
				Params: params,
			})
			errs <- execErr
		}(i)
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		if e != nil {
			t.Fatalf("parallel tool reservation failed: %v", e)
		}
	}

	got, err := GetProductionMandateInTx(db, userID, mandate.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ReservedAmountCNY != 10.0 || got.SpentAmountCNY != 0 {
		t.Fatalf("expected exact 4 * 2.50 = 10.00 reserved, got %+v", got)
	}
	var resCount int64
	db.Model(&model.AssistantMandateReservation{}).Where("mandate_id = ? AND status = ?", mandate.ID, model.MandateReservationStatusReserved).Count(&resCount)
	if resCount != 4 {
		t.Fatalf("expected 4 reserved rows, got %d", resCount)
	}
}

func TestProductionMandateLifecycleRetrievableNeverReleasesAndOrphanReconciliation(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID := "u1", "canvas-1"
	now := time.Now().UTC()
	mandate, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:     canvasID,
		MaxAmountCNY: 12.0, // 4 items * ¥3.00 = ¥12.00 (exhausts mandate initially)
		AllowedKinds: []string{model.MandateKindImage, model.MandateKindVideo},
		ApprovedBy:   "ui",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Reserve 4 items -> mandate becomes exhausted (reserved=12.0).
	var reservations [4]*model.AssistantMandateReservation
	for i := 0; i < 4; i++ {
		res, _, rErr := ReserveMandateInTx(db, userID, mandate.ID, MandateReserveItem{
			CallID:    fmt.Sprintf("life-call-%d", i),
			TaskID:    fmt.Sprintf("task-life-%d", i),
			Kind:      model.MandateKindVideo,
			AmountCNY: 3.0,
		}, now)
		if rErr != nil {
			t.Fatalf("reserve %d failed: %v", i, rErr)
		}
		reservations[i] = res
	}
	// Also test idempotency: repeating the same (mandate_id, call_id) returns the existing row without double-reserving.
	dup, _, dupErr := ReserveMandateInTx(db, userID, mandate.ID, MandateReserveItem{
		CallID:    "life-call-0",
		Kind:      model.MandateKindVideo,
		AmountCNY: 3.0,
	}, now)
	if dupErr != nil || dup.ID != reservations[0].ID {
		t.Fatalf("idempotent reserve failed: dup=%+v err=%v", dup, dupErr)
	}

	// Task 0: failed + retrievable (has ProviderRequestID, no RecoveryOutcome -> ComputeOutcome Phase=retrievable).
	if err := db.Create(&model.Task{
		ID: "task-life-0", UserID: userID, ProjectID: canvasID, Type: "canvas_video",
		Status: model.TaskStatusFailed, ProviderRequestID: "upstream-req-297",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := ReconcileTaskMandateReservations(db, "task-life-0"); err != nil {
		t.Fatal(err)
	}
	var row0 model.AssistantMandateReservation
	db.First(&row0, "id = ?", reservations[0].ID)
	if row0.Status != model.MandateReservationStatusReserved {
		t.Fatalf("failed+retrievable task MUST keep reservation reserved (#297), got %s", row0.Status)
	}

	// Task 1: succeeded -> must settle reserved -> spent!
	if err := db.Create(&model.Task{
		ID: "task-life-1", UserID: userID, ProjectID: canvasID, Type: "canvas_video",
		Status: model.TaskStatusSucceeded,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := ReconcileTaskMandateReservations(db, "task-life-1"); err != nil {
		t.Fatal(err)
	}
	var row1 model.AssistantMandateReservation
	db.First(&row1, "id = ?", reservations[1].ID)
	if row1.Status != model.MandateReservationStatusSpent {
		t.Fatalf("succeeded task must settle to spent, got %s", row1.Status)
	}

	// Task 2: refunded terminal failure (BeefBillingState = refunded -> ComputeOutcome Regenerate=allowed) -> must release & reactivate mandate!
	noResult := localtask.RecoveryNoResult
	refunded := "refunded"
	if err := db.Create(&model.Task{
		ID: "task-life-2", UserID: userID, ProjectID: canvasID, Type: "canvas_video",
		Status: model.TaskStatusFailed, RecoveryOutcome: &noResult, BeefBillingState: &refunded,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := ReconcileTaskMandateReservations(db, "task-life-2"); err != nil {
		t.Fatal(err)
	}
	// Repeat reconcile to assert idempotency.
	if err := ReconcileTaskMandateReservations(db, "task-life-2"); err != nil {
		t.Fatal(err)
	}
	var row2 model.AssistantMandateReservation
	db.First(&row2, "id = ?", reservations[2].ID)
	if row2.Status != model.MandateReservationStatusReleased {
		t.Fatalf("non-retrievable refunded failed task must release reservation, got %s", row2.Status)
	}

	// Task 3: missing task row (simulated crash between reserve and task admit).
	// Startup reconciliation MUST release Task 3 while keeping Task 0 reserved!
	if err := ReconcileOrphanedMandateReservations(db); err != nil {
		t.Fatal(err)
	}
	var row3 model.AssistantMandateReservation
	db.First(&row3, "id = ?", reservations[3].ID)
	if row3.Status != model.MandateReservationStatusReleased {
		t.Fatalf("orphaned reservation without task row must release on startup, got %s", row3.Status)
	}
	db.First(&row0, "id = ?", reservations[0].ID)
	if row0.Status != model.MandateReservationStatusReserved {
		t.Fatalf("startup reconciliation must NOT release failed+retrievable task 0, got %s", row0.Status)
	}

	got, err := GetProductionMandateInTx(db, userID, mandate.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Task 0 reserved (¥3), Task 1 spent (¥3), Task 2 released, Task 3 released -> remaining ¥6, active!
	if got.SpentAmountCNY != 3.0 || got.ReservedAmountCNY != 3.0 || got.Status != model.MandateStatusActive {
		t.Fatalf("expected spent=3 reserved=3 status=active, got %+v", got)
	}
}

func TestProductionMandateUnquotedBYOKNeverGetsFreePass(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, sessionID, turnID := "u1", "canvas-1", "durable:00000000-0000-0000-0000-000000000003", "turn-byok"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, DurableSessionID: sessionID, State: "open",
	}).Error; err != nil {
		t.Fatal(err)
	}
	// Mandate with ¥100 CNY budget but max_unquoted_count = 0 MUST reject BYOK unquoted model!
	mandate0, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:         canvasID,
		SessionID:        sessionID,
		MaxAmountCNY:     100.0,
		MaxUnquotedCount: 0,
		AllowedKinds:     []string{model.MandateKindImage},
		ApprovedBy:       "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	binder := &mandateCanvasDomain{doc: makeMandateCanvasDoc(2, "byok::img-unquoted"), catalog: makeMandateTestCatalog(t)}
	reg := NewRegistry(binder, NewStore(db))
	RegisterDefaultOps(reg)

	params1, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"shot-1"}})
	_, err1 := reg.Execute(Request{
		OpID: "byok-1", Op: "canvas.generation.submit", UserID: userID, TurnID: turnID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}}, Params: params1,
	})
	if err1 == nil || AsError(err1).Reason != "approval_required" {
		t.Fatalf("BYOK unquoted model must NEVER bypass CNY mandate when max_unquoted_count=0, got %v", err1)
	}

	// Revoke mandate0 and create mandate1 with explicit max_unquoted_count = 1.
	if _, err := RevokeProductionMandateInTx(db, userID, mandate0.ID); err != nil {
		t.Fatal(err)
	}
	mandate1, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:         canvasID,
		SessionID:        sessionID,
		MaxAmountCNY:     100.0,
		MaxUnquotedCount: 1,
		AllowedKinds:     []string{model.MandateKindImage},
		ApprovedBy:       "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reg.Execute(Request{
		OpID: "byok-1-ok", Op: "canvas.generation.submit", UserID: userID, TurnID: turnID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}}, Params: params1,
	}); err != nil {
		t.Fatalf("BYOK with explicit max_unquoted_count=1 should succeed: %v", err)
	}
	// 2nd BYOK call must be blocked once the 1 unquoted slot is consumed!
	params2, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"shot-2"}})
	_, err2 := reg.Execute(Request{
		OpID: "byok-2-blocked", Op: "canvas.generation.submit", UserID: userID, TurnID: turnID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}}, Params: params2,
	})
	if err2 == nil || AsError(err2).Reason != "approval_required" {
		t.Fatalf("2nd BYOK call must fail with approval_required after 1 slot consumed, got %v", err2)
	}
	got, _ := GetProductionMandateInTx(db, userID, mandate1.ID)
	if got.UsedUnquotedCount != 1 {
		t.Fatalf("expected used_unquoted_count=1, got %d", got.UsedUnquotedCount)
	}
}

type failingReviewDomain struct {
	*reviewDomain
	failNext bool
}

func (d *failingReviewDomain) ReviewMedia(ctx context.Context, parts []MediaReviewPart, q string) (MediaReviewObservation, error) {
	if d.failNext {
		d.failNext = false
		return MediaReviewObservation{}, errors.New("upstream_review_timeout")
	}
	return d.reviewDomain.ReviewMedia(ctx, parts, q)
}

func TestProductionMandateMediaReviewRunsWithoutApprovalOrMandate(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, turnID := "owner", "canvas", "turn-review"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, State: "open",
	}).Error; err != nil {
		t.Fatal(err)
	}

	preParams, _ := json.Marshal(map[string]any{"canvasId": canvasID, "mode": "video"})
	preRes, err := EvaluatePaidToolPrecheckInTx(db, nil, userID, ToolPrecheckRequest{
		CanvasID: canvasID, TurnID: turnID, ToolName: "media_review", OpName: "media.review",
		CallID: "call-rev-free", Params: preParams,
	})
	if err != nil || preRes.Decision != "allow" || preRes.Reason != "no_approval_required" {
		t.Fatalf("media.review precheck must allow without approval, got err=%v res=%+v", err, preRes)
	}

	data := nativeMediaFixture(t, true, false)
	sum := sha256.Sum256(data)
	dom := &failingReviewDomain{reviewDomain: &reviewDomain{mediaDomain: &mediaDomain{owner: userID, data: data}}}
	args, _ := json.Marshal(mediaReviewArgs{
		CanvasID: canvasID, NodeID: "node", ExpectedVersion: hex.EncodeToString(sum[:]),
		StartMs: 200, EndMs: 1200, Question: "检查画面动作",
	})
	call := func() (any, error) {
		return runMediaReview(&Context{
			Context: context.Background(),
			UserID:  userID,
			TurnID:  turnID,
			Caller:  Caller{Kind: CallerAssistant},
			Domain:  dom,
			Store:   NewStore(db),
		}, args)
	}

	// Succeeds even with NO active production mandate (token-billed like the main chat model).
	if _, err := call(); err != nil {
		t.Fatalf("media.review must succeed without mandate: %v", err)
	}

	// Also does not consume unquoted slots when a mandate IS active.
	mandate, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:         canvasID,
		MaxAmountCNY:     10.0,
		MaxUnquotedCount: 0,
		ApprovedBy:       "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, err := call(); err != nil {
			t.Fatalf("media.review %d should not be blocked by maxUnquotedCount=0 mandate: %v", i+1, err)
		}
	}
	after, _ := GetProductionMandateInTx(db, userID, mandate.ID)
	if after.UsedUnquotedCount != 0 {
		t.Fatalf("media.review must not consume mandate unquoted slots, got used=%d", after.UsedUnquotedCount)
	}
	if dom.calls != 3 {
		t.Fatalf("expected 3 ReviewMedia calls, got %d", dom.calls)
	}
}

type allowAllScope struct{}

func (allowAllScope) Visible(*Op) bool                  { return true }
func (allowAllScope) Allows(*Op, json.RawMessage) error { return nil }

func TestProductionMandateTriggeringCallDeductedFromNewMandate(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, sessionID, turnID := "u-item1", "c-item1", "durable:00000000-0000-0000-0000-000000000101", "turn-item1"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, DurableSessionID: sessionID,
		State: "open", PermissionMode: "canvas",
	}).Error; err != nil {
		t.Fatal(err)
	}
	catResp := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{{
		ID: "beeftv",
		Models: []modelcatalog.PublicChannelModel{{
			ID: "img-15", ModelKey: "img-15", Capability: "image",
			Pricing: priceRow(t, `{"mode":"per_request","per_request_cny":15.0,"display_kind":"image"}`),
		}},
	}})
	dom := &mandateCanvasDomain{
		doc: map[string]any{
			"id": canvasID, "revision": 1,
			"nodes": []any{map[string]any{
				"id": "shot-1", "type": "image", "title": "昂贵首帧",
				"metadata": map[string]any{"prompt": "shot 1", "model": "beeftv::img-15"},
			}},
		},
		catalog: &catResp,
	}

	// 1. Precheck records pending approval for ¥15 shot.
	preParams, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"shot-1"}})
	preRes, err := EvaluatePaidToolPrecheckInTx(db, dom, userID, ToolPrecheckRequest{
		CanvasID: canvasID, SessionID: sessionID, TurnID: turnID,
		ToolName: "canvas_generation_submit", OpName: "canvas.generation.submit",
		CallID: "call-shot-1", Params: preParams,
	})
	if err != nil || preRes.Decision != "approval_required" || preRes.EstimatedCNY == nil || *preRes.EstimatedCNY != 15.0 {
		t.Fatalf("unexpected precheck result: err=%v res=%+v", err, preRes)
	}

	// 2. Trying to approve with a ¥10 mandate (smaller than the ¥15 triggering call) must fail.
	if _, _, err := DecideToolApprovalInTx(db, userID, preRes.ProposalID, "approve", "ui", "", &CreateProductionMandateInput{
		CanvasID: canvasID, SessionID: sessionID, MaxAmountCNY: 10.0,
	}); err == nil || AsError(err).Reason != "mandate_insufficient_for_call" {
		t.Fatalf("expected mandate_insufficient_for_call, got %v", err)
	}

	// 3. Approve WITH a ¥20 mandate -> triggering ¥15 shot MUST deduct from that new mandate (leaving ¥5, NOT ¥20!).
	_, createdMandate, err := DecideToolApprovalInTx(db, userID, preRes.ProposalID, "approve", "ui", "", &CreateProductionMandateInput{
		CanvasID: canvasID, SessionID: sessionID, MaxAmountCNY: 20.0,
	})
	if err != nil || createdMandate == nil {
		t.Fatalf("approve with ¥20 mandate failed: %v", err)
	}
	reg := NewRegistry(dom, NewStore(db))
	RegisterDefaultOps(reg)
	submitParams, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"shot-1"}})
	if _, err := reg.Execute(Request{
		OpID:   "call-shot-1",
		Op:     "canvas.generation.submit",
		UserID: userID,
		TurnID: turnID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}},
		Params: submitParams,
	}); err != nil {
		t.Fatalf("approved shot execution failed: %v", err)
	}
	after, err := GetProductionMandateInTx(db, userID, createdMandate.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.ReservedAmountCNY != 15.0 || mandateRemainingCNY(after) != 5.0 {
		t.Fatalf("triggering ¥15 shot must deduct from ¥20 mandate (leaving ¥5), got reserved=%.2f remaining=%.2f",
			after.ReservedAmountCNY, mandateRemainingCNY(after))
	}
}

func TestProductionMandateSingleActivePerScope(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, sessionID := "u-item2", "c-item2", "durable:00000000-0000-0000-0000-000000000102"
	m20, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID: canvasID, SessionID: sessionID, MaxAmountCNY: 20.0,
	})
	if err != nil {
		t.Fatal(err)
	}
	m50, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID: canvasID, SessionID: sessionID, MaxAmountCNY: 50.0,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Earlier ¥20 mandate must already be revoked atomically when ¥50 was created.
	oldRow, err := GetProductionMandateInTx(db, userID, m20.ID)
	if err != nil || oldRow.Status != model.MandateStatusRevoked {
		t.Fatalf("expected old ¥20 mandate to be revoked, got err=%v status=%v", err, oldRow)
	}
	// Revoking ¥50 must leave NO active mandate (must NOT resurrect ¥20!).
	if _, err := RevokeProductionMandateInTx(db, userID, m50.ID); err != nil {
		t.Fatal(err)
	}
	active, err := FindActiveMandateInTx(db, userID, canvasID, sessionID, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if active != nil {
		t.Fatalf("expected nil active mandate after revoking ¥50, resurrected %+v", active)
	}
}

func TestProductionMandateVariableAndReserveQuotesReserveCNY(t *testing.T) {
	catResp := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{{
		ID: "beeftv",
		Models: []modelcatalog.PublicChannelModel{
			{
				ID: "vid-reserve", ModelKey: "vid-reserve", Capability: "video",
				Pricing: priceRow(t, `{"mode":"per_request","display_kind":"video","invoice_billing":{"reservation_cny":12.5}}`),
			},
			{
				ID: "vid-approx", ModelKey: "vid-approx", Capability: "video",
				Pricing: priceRow(t, `{"mode":"video_tokens","display_kind":"video","video_official":[{"resolution":"720p","output_per_second_cny":0.8,"input_per_second_cny":0.4}]}`),
			},
			{
				ID: "vid-unbounded", ModelKey: "vid-unbounded", Capability: "video",
				Pricing: priceRow(t, `{"mode":"video_tokens","display_kind":"video","video_token_rates":[{"resolution":"720p","output_cny":46,"input_cny":28}]}`),
			},
		},
	}})
	nodes := map[string]map[string]any{
		"v-res": {"id": "v-res", "type": "video", "title": "预扣视频", "metadata": map[string]any{"prompt": "p", "model": "beeftv::vid-reserve", "vquality": "720p", "seconds": "6"}},
		"v-app": {"id": "v-app", "type": "video", "title": "估算视频", "metadata": map[string]any{"prompt": "p", "model": "beeftv::vid-approx", "vquality": "720p", "seconds": "6"}},
		"v-unb": {"id": "v-unb", "type": "video", "title": "纯Token视频", "metadata": map[string]any{"prompt": "p", "model": "beeftv::vid-unbounded", "vquality": "720p", "seconds": "6"}},
	}
	dom := &mandateCanvasDomain{
		doc:     map[string]any{"id": "c-var", "revision": 1, "nodes": []any{nodes["v-res"], nodes["v-app"], nodes["v-unb"]}},
		catalog: &catResp,
		estimateFn: func(_ context.Context, req beeftv.PricingEstimateRequest) (beeftv.PricingEstimateResponse, error) {
			resAmount, approxAmount := 12.5, 4.8
			items := make([]pricing.Estimate, len(req.Targets))
			for i, target := range req.Targets {
				switch target.Model {
				case "vid-reserve":
					items[i] = pricing.Estimate{Reserve: &resAmount, Label: "先扣 ¥12.5", Basis: "先扣 ¥12.5", Text: "先扣 ¥12.5"}
				case "vid-approx":
					items[i] = pricing.Estimate{Amount: &approxAmount, Approx: true, Label: "约 ¥4.8", Basis: "720p", Text: "约 ¥4.8"}
				default:
					items[i] = pricing.Estimate{Variable: true, Label: "按量结算", Basis: "token", Text: "按实际用量结算"}
				}
			}
			return beeftv.PricingEstimateResponse{Items: items, Summary: pricing.Summarize(items)}, nil
		},
	}
	targets, err := GenerationTargetsForUser(dom, "", dom.doc, []string{"v-res", "v-app", "v-unb"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	items, quotedCNY, unquoted, _ := buildGenerationReserveItems(dom, nodes, targets, "var-test")
	// v-res reserves ¥12.50 (invoice_billing Reserve), v-app reserves ¥4.80 (approx Amount), v-unb stays unquoted (1)!
	if len(items) != 3 || items[0].Unquoted || items[0].AmountCNY != 12.5 || items[1].Unquoted || items[1].AmountCNY != 4.8 || !items[2].Unquoted {
		t.Fatalf("unexpected reserve breakdown: quoted=%.2f unquoted=%d items=%+v", quotedCNY, unquoted, items)
	}
	if quotedCNY != 17.3 || unquoted != 1 {
		t.Fatalf("expected quoted=17.30 unquoted=1, got quoted=%.2f unquoted=%d", quotedCNY, unquoted)
	}
}

func TestProductionMandateUnavailableFailsClosedEvenWithUnquotedSlots(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, sessionID, turnID := "u-unavail", "c-unavail", "durable:00000000-0000-0000-0000-000000000199", "turn-unavail"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, DurableSessionID: sessionID, State: "open",
	}).Error; err != nil {
		t.Fatal(err)
	}
	mandate, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:         canvasID,
		SessionID:        sessionID,
		MaxAmountCNY:     50.0,
		MaxUnquotedCount: 4,
		AllowedKinds:     []string{model.MandateKindImage},
		ApprovedBy:       "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	dom := &mandateCanvasDomain{
		doc:     makeMandateCanvasDoc(1, "beeftv::img-fixed"),
		catalog: makeMandateTestCatalog(t),
		estimateFn: func(context.Context, beeftv.PricingEstimateRequest) (beeftv.PricingEstimateResponse, error) {
			return beeftv.PricingEstimateResponse{}, errors.New("server offline")
		},
	}
	preParams, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"shot-1"}})
	preRes, err := EvaluatePaidToolPrecheckInTx(db, dom, userID, ToolPrecheckRequest{
		CanvasID: canvasID, SessionID: sessionID, TurnID: turnID,
		ToolName: "canvas_generation_submit", OpName: "canvas.generation.submit",
		CallID: "call-unavail-1", Params: preParams,
	})
	if err != nil || preRes.Decision != "approval_required" || preRes.Reason != "mandate_quote_unavailable" {
		t.Fatalf("expected precheck fail-closed mandate_quote_unavailable, got err=%v res=%+v", err, preRes)
	}
	reg := NewRegistry(dom, NewStore(db))
	RegisterDefaultOps(reg)
	_, execErr := reg.Execute(Request{
		OpID: "call-unavail-1", Op: "canvas.generation.submit", UserID: userID, TurnID: turnID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}}, Params: preParams,
	})
	if execErr == nil || AsError(execErr).Reason != "approval_required" {
		t.Fatalf("expected execute fail-closed approval_required when quote unavailable, got %v", execErr)
	}
	after, _ := GetProductionMandateInTx(db, userID, mandate.ID)
	if after.UsedUnquotedCount != 0 {
		t.Fatalf("unavailable quote must not consume BYOK unquoted slot, got %+v", after)
	}
}

func TestProductionMandateStrictApprovalBindingAndConcurrentReuse(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, turnID := "u-item5", "c-item5", "turn-item5"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, State: "open", PermissionMode: "canvas",
	}).Error; err != nil {
		t.Fatal(err)
	}
	// 1. Cross-call / wrong-node hijack must be rejected.
	digestA := ComputeApprovalTargetDigest("canvas.generation.submit", canvasID, []string{"node-a"}, nil)
	rec := ToolApprovalRecord{
		ProposalID:   DeterministicApprovalProposalID(turnID, "call-a"),
		CanvasID:     canvasID,
		TurnID:       turnID,
		ToolName:     "canvas_generation_submit",
		OpName:       "canvas.generation.submit",
		CallID:       "call-a",
		NodeIDs:      []string{"node-a"},
		TargetDigest: digestA,
		Status:       ToolApprovalStatusApproved,
	}
	if err := UpsertToolApprovalInTx(db, userID, rec); err != nil {
		t.Fatal(err)
	}
	if got, _ := LookupApprovedToolApprovalForCallInTx(db, userID, canvasID, turnID, "call-b", "canvas.generation.submit", []string{"node-a"}, digestA); got != nil {
		t.Fatalf("different callID must NOT match single-call approval: %+v", got)
	}
	digestB := ComputeApprovalTargetDigest("canvas.generation.submit", canvasID, []string{"node-b"}, nil)
	if got, _ := LookupApprovedToolApprovalForCallInTx(db, userID, canvasID, turnID, "call-a", "canvas.generation.submit", []string{"node-b"}, digestB); got != nil {
		t.Fatalf("different nodeIDs must NOT match single-call approval: %+v", got)
	}
	if got, _ := LookupApprovedToolApprovalForCallInTx(db, userID, canvasID, turnID, "call-a", "canvas.generation.regenerate", []string{"node-a"}, digestA); got != nil {
		t.Fatalf("different opName must NOT match single-call approval: %+v", got)
	}

	// 2. Concurrent acquirePaidSyncPermit on ONE single-use media.transcribe approval -> strictly 1 succeeds, 1 fails!
	transDigest := mediaTranscribeTargetDigest(canvasID, "node", "", "", "v1", "whisper-1")
	transRec := ToolApprovalRecord{
		ProposalID:   DeterministicApprovalProposalID(turnID, "trans-call-1"),
		CanvasID:     canvasID,
		TurnID:       turnID,
		ToolName:     "media_transcribe",
		OpName:       "media.transcribe",
		CallID:       "trans-call-1",
		TargetDigest: transDigest,
		Status:       ToolApprovalStatusApproved,
	}
	if err := UpsertToolApprovalInTx(db, userID, transRec); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	succeeded, failed := 0, 0
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ctx := &Context{
				Context: context.Background(),
				UserID:  userID,
				TurnID:  turnID,
				Caller:  Caller{Kind: CallerAssistant},
				Store:   NewStore(db),
			}
			_, err := acquirePaidSyncPermit(ctx, canvasID, model.MandateKindMediaTranscribe, "media.transcribe", transDigest)
			mu.Lock()
			if err == nil {
				succeeded++
			} else {
				failed++
			}
			mu.Unlock()
		}()
	}
	wg.Wait()
	if succeeded != 1 || failed != 1 {
		t.Fatalf("expected exactly 1 permit success and 1 failure under concurrent single-use approval, got succeeded=%d failed=%d", succeeded, failed)
	}
}

func TestProductionMandateClosedTurnClearsPendingApprovals(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, turnID := "u-item9", "c-item9", "turn-item9"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, State: "open", PermissionMode: "canvas",
	}).Error; err != nil {
		t.Fatal(err)
	}
	rec := ToolApprovalRecord{
		ProposalID: DeterministicApprovalProposalID(turnID, "call-z"),
		CanvasID:   canvasID,
		TurnID:     turnID,
		ToolName:   "media_transcribe",
		OpName:     "media.transcribe",
		CallID:     "call-z",
		Status:     ToolApprovalStatusPending,
	}
	if err := UpsertToolApprovalInTx(db, userID, rec); err != nil {
		t.Fatal(err)
	}
	listBefore, err := ListPendingToolApprovalsInTx(db, userID, canvasID, "")
	if err != nil || len(listBefore) != 1 {
		t.Fatalf("expected 1 live pending approval, got err=%v len=%d", err, len(listBefore))
	}
	// Close the turn -> pending approval must disappear from list and Decide must return approval_stale!
	if err := db.Model(&model.AssistantTurn{}).Where("turn_id = ?", turnID).Update("state", "settled").Error; err != nil {
		t.Fatal(err)
	}
	listAfter, err := ListPendingToolApprovalsInTx(db, userID, canvasID, "")
	if err != nil || len(listAfter) != 0 {
		t.Fatalf("expected 0 pending approvals after turn settled, got err=%v len=%d", err, len(listAfter))
	}
	if _, _, err := DecideToolApprovalInTx(db, userID, rec.ProposalID, "approve", "ui", "", nil); err == nil || AsError(err).Reason != "approval_stale" {
		t.Fatalf("expected approval_stale on settled turn, got %v", err)
	}
}

func TestProductionMandateCancelledUnconfirmedDoesNotReleaseAndFastFailSettles(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID := "u-item10", "c-item10"
	mandate, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID: canvasID, MaxAmountCNY: 20.0, MaxUnquotedCount: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	res, _, err := ReserveMandateInTx(db, userID, mandate.ID, MandateReserveItem{
		CallID: "cancel-unconfirmed-call", Kind: model.MandateKindImage, AmountCNY: 5.0,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	// Cancelled task with accepted RouteAttempt -> ComputeOutcome yields
	// Phase=failed, Regenerate=confirm, Reason=cancelled_result_unconfirmed -> MUST NOT release!
	cancelledTask := model.Task{
		ID: "task-cancel-unconfirmed", UserID: userID, Type: "image",
		Status: model.TaskStatusCancelled, Provider: "beeftv",
	}
	if err := db.Create(&cancelledTask).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.RouteAttempt{
		ID: "ra-cancel-unconfirmed", TaskID: cancelledTask.ID, RouteRun: 1, AttemptNumber: 1,
		Status: "cancelled", DispatchState: "accepted",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := BindMandateReservationTaskInTx(db, res.ID, cancelledTask.ID); err != nil {
		t.Fatal(err)
	}
	if err := ReconcileTaskMandateReservations(db, cancelledTask.ID); err != nil {
		t.Fatal(err)
	}
	after, _ := GetProductionMandateInTx(db, userID, mandate.ID)
	if after.ReservedAmountCNY != 5.0 {
		t.Fatalf("cancelled_result_unconfirmed MUST NOT release reserved budget, got reserved=%.2f", after.ReservedAmountCNY)
	}

	// Fast-fail cloud transcription task (never sent upstream -> Stage = 请求尚未提交 -> Regenerate=allowed):
	// paidSyncPermit.Settle(failedTaskID) must reconcile & release immediately in the same tx!
	fastRes, _, err := ReserveMandateInTx(db, userID, mandate.ID, MandateReserveItem{
		CallID: "fast-fail-transcribe", Kind: model.MandateKindMediaTranscribe, Unquoted: true,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	fastFailTask := model.Task{
		ID: "task-fast-fail", UserID: userID, Type: "audio",
		Status: model.TaskStatusFailed, Stage: "请求尚未提交", Error: "bad audio format",
	}
	if err := db.Create(&fastFailTask).Error; err != nil {
		t.Fatal(err)
	}
	permit := &paidSyncPermit{db: db, userID: userID, reservationID: fastRes.ID, mandateID: mandate.ID}
	permit.Settle(fastFailTask.ID)
	afterFast, _ := GetProductionMandateInTx(db, userID, mandate.ID)
	if afterFast.UsedUnquotedCount != 0 {
		t.Fatalf("fast-fail cloud transcribe Settle must reconcile and release unquoted slot, got used=%d", afterFast.UsedUnquotedCount)
	}
	// result_unrecoverable (without refund) has Regenerate=confirm -> MUST NOT release!
	unrecRes, _, err := ReserveMandateInTx(db, userID, mandate.ID, MandateReserveItem{
		CallID: "unrec-call", Kind: model.MandateKindImage, AmountCNY: 4.0,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	unrec := localtask.RecoveryUnrecoverable
	unrecTask := model.Task{
		ID: "task-unrec", UserID: userID, Type: "canvas_image",
		Status: model.TaskStatusFailed, RecoveryOutcome: &unrec,
	}
	if err := db.Create(&unrecTask).Error; err != nil {
		t.Fatal(err)
	}
	if err := BindMandateReservationTaskInTx(db, unrecRes.ID, unrecTask.ID); err != nil {
		t.Fatal(err)
	}
	if err := ReconcileTaskMandateReservations(db, unrecTask.ID); err != nil {
		t.Fatal(err)
	}
	afterUnrec, _ := GetProductionMandateInTx(db, userID, mandate.ID)
	if afterUnrec.ReservedAmountCNY != 9.0 {
		t.Fatalf("result_unrecoverable without refund MUST NOT release reserved budget, got reserved=%.2f", afterUnrec.ReservedAmountCNY)
	}
}

func TestCanvasGetIncludesActiveMandateDigestOnlyWhenActive(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID := "u1", "canvas-1"
	binder := &mandateCanvasDomain{doc: makeMandateCanvasDoc(1, "beeftv::img-fixed"), catalog: makeMandateTestCatalog(t)}
	reg := NewRegistry(binder, NewStore(db))
	RegisterDefaultOps(reg)

	params, _ := json.Marshal(map[string]any{"canvasId": canvasID})
	// 1. No active mandate -> activeMandateDigest must be omitted.
	resNoMandate, err := reg.Execute(Request{
		Op:     "canvas.get",
		UserID: userID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}},
		Params: params,
	})
	if err != nil {
		t.Fatalf("canvas.get without mandate failed: %v", err)
	}
	map1, _ := resNoMandate.Result.(map[string]any)
	if _, exists := map1["activeMandateDigest"]; exists {
		t.Fatalf("expected activeMandateDigest omitted when no mandate exists, got %#v", map1["activeMandateDigest"])
	}

	// 2. Active mandate created -> canvas.get surfaces activeMandateDigest with remaining/cap and direct-submit instruction.
	mandate, err := CreateProductionMandateInTx(db, userID, CreateProductionMandateInput{
		CanvasID:         canvasID,
		MaxAmountCNY:     50.0,
		MaxUnquotedCount: 4,
		AllowedKinds:     []string{model.MandateKindImage, model.MandateKindVideo},
		ApprovedBy:       "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	resWithMandate, err := reg.Execute(Request{
		Op:     "canvas.get",
		UserID: userID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}},
		Params: params,
	})
	if err != nil {
		t.Fatalf("canvas.get with active mandate failed: %v", err)
	}
	map2, _ := resWithMandate.Result.(map[string]any)
	digest, _ := map2["activeMandateDigest"].(string)
	for _, want := range []string{"本片制作预算包已生效", "剩余 ¥50.00 / 上限 ¥50.00", "无报价剩余 4/4 次", "canvas_generation_submit"} {
		if !strings.Contains(digest, want) {
			t.Fatalf("expected activeMandateDigest to contain %q, got %q", want, digest)
		}
	}

	// 2b. Read-only assistant caller must NEVER receive activeMandateDigest even when an active mandate exists.
	resReadOnly, err := reg.Execute(Request{
		Op:     "canvas.get",
		UserID: userID,
		Caller: Caller{Kind: CallerAssistant, ReadOnly: true, Scope: allowAllScope{}},
		Params: params,
	})
	if err != nil {
		t.Fatalf("read-only canvas.get with active mandate failed: %v", err)
	}
	mapRO, _ := resReadOnly.Result.(map[string]any)
	if _, exists := mapRO["activeMandateDigest"]; exists {
		t.Fatalf("expected activeMandateDigest omitted for read-only assistant caller, got %#v", mapRO["activeMandateDigest"])
	}

	// 3. Revoked mandate -> activeMandateDigest omitted again.
	if _, err := RevokeProductionMandateInTx(db, userID, mandate.ID); err != nil {
		t.Fatal(err)
	}
	resRevoked, err := reg.Execute(Request{
		Op:     "canvas.get",
		UserID: userID,
		Caller: Caller{Kind: CallerAssistant, Scope: allowAllScope{}},
		Params: params,
	})
	if err != nil {
		t.Fatalf("canvas.get after revoke failed: %v", err)
	}
	map3, _ := resRevoked.Result.(map[string]any)
	if _, exists := map3["activeMandateDigest"]; exists {
		t.Fatalf("expected activeMandateDigest omitted after revoke, got %#v", map3["activeMandateDigest"])
	}
}

func TestActiveMandateDigestCreditsMode(t *testing.T) {
	now := time.Now().UTC()
	expires := now.Add(time.Hour)
	m := &model.AssistantProductionMandate{
		ID:                "m-biz",
		Status:            model.MandateStatusActive,
		MaxAmountCNY:      100,
		SpentAmountCNY:    0.12,
		ReservedAmountCNY: 0,
		ExpiresAt:         &expires,
	}
	digest := FormatActiveMandateDigestWithBillingAndLocale(m, now, BillingDisplay{Unit: "credits", CreditsPerCNY: 100}, "")
	for _, want := range []string{"本片制作预算包已生效", "本画布免确认上限剩余 9988 积分 / 上限 10000 积分", "1 元 = 100 积分", "不等于用户账户余额", "不要写人民币 ¥"} {
		if !strings.Contains(digest, want) {
			t.Fatalf("credits digest missing %q: %s", want, digest)
		}
	}
	if strings.Contains(digest, "不含助手对话模型消耗") {
		t.Fatalf("credits digest must not include verbose disclaimer: %s", digest)
	}
	if strings.Contains(digest, "¥99") || strings.Contains(digest, "¥100") {
		t.Fatalf("credits digest must not quote CNY amounts: %s", digest)
	}
	if got := formatBillingAmount(0.1221, BillingDisplay{Unit: "credits", CreditsPerCNY: 100}); got != "12.21 积分" {
		t.Fatalf("formatBillingAmount(0.1221) = %q, want 12.21 积分", got)
	}
	if got := formatBillingAmount(100, BillingDisplay{Unit: "credits", CreditsPerCNY: 100}); got != "10000 积分" {
		t.Fatalf("formatBillingAmount(100) = %q, want 10000 积分", got)
	}
}

func TestPrecheckDeniesSubmitBeforeApprovalWhenNodeAlreadyCompletedOrRunning(t *testing.T) {
	db := openMandateTestDB(t)
	const (
		userID   = "owner"
		canvasID = "canvas-precheck-task-exists"
		turnID   = "turn-precheck-1"
	)
	opDone := "op-img-done"
	opRun := "op-img-run"
	if err := db.Create(&model.Task{
		ID:                "task-img-done",
		UserID:            userID,
		ProjectID:         canvasID,
		Type:              "canvas_image",
		Prompt:            "当铺内景",
		Status:            model.TaskStatusSucceeded,
		ClientOperationID: &opDone,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Task{
		ID:                "task-img-run",
		UserID:            userID,
		ProjectID:         canvasID,
		Type:              "canvas_image",
		Prompt:            "雨夜招牌",
		Status:            model.TaskStatusRunning,
		ClientOperationID: &opRun,
	}).Error; err != nil {
		t.Fatal(err)
	}
	dom := &mandateCanvasDomain{
		tx: db,
		doc: map[string]any{
			"nodes": []any{
				map[string]any{
					"id": "img-done", "type": "image", "title": "已完成首帧",
					"metadata": map[string]any{
						"prompt": "当铺内景", "model": "beeftv::img-fixed", "size": "9:16", "count": 1,
						"status": "success", "taskId": "task-img-done", "taskClientOperationId": opDone,
						"generationSubmissionState": "accepted",
					},
				},
				map[string]any{
					"id": "img-run", "type": "image", "title": "运行中首帧",
					"metadata": map[string]any{
						"prompt": "雨夜招牌", "model": "beeftv::img-fixed", "size": "9:16", "count": 1,
						"status": "loading", "taskId": "task-img-run", "taskClientOperationId": opRun,
						"generationSubmissionState": "accepted",
					},
				},
			},
			"connections": []any{},
		},
	}

	// 1. submit on already-completed node must deny BEFORE asking user approval, recommending regenerate.
	resSubmitDone, err := EvaluatePaidToolPrecheckInTx(db, dom, userID, ToolPrecheckRequest{
		CanvasID: canvasID, TurnID: turnID, OpName: "canvas.generation.submit", CallID: "c1",
		Params: json.RawMessage(`{"canvasId":"` + canvasID + `","nodeIds":["img-done"]}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if resSubmitDone.Decision != "deny" || resSubmitDone.Reason != "generation_task_exists" || !strings.Contains(resSubmitDone.Message, "canvas.generation.regenerate") {
		t.Fatalf("submit on completed node = %+v, want deny generation_task_exists advising regenerate", resSubmitDone)
	}

	// 2. regenerate on that same completed node proceeds to approval_required (no false deny).
	resRegenDone, err := EvaluatePaidToolPrecheckInTx(db, dom, userID, ToolPrecheckRequest{
		CanvasID: canvasID, TurnID: turnID, OpName: "canvas.generation.regenerate", CallID: "c2",
		Params: json.RawMessage(`{"canvasId":"` + canvasID + `","nodeIds":["img-done"]}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if resRegenDone.Decision != "approval_required" {
		t.Fatalf("regenerate on completed node = %+v, want approval_required", resRegenDone)
	}

	// 3. Both submit and regenerate on a currently-running node deny immediately before approval popup.
	for _, op := range []string{"canvas.generation.submit", "canvas.generation.regenerate"} {
		resRun, err := EvaluatePaidToolPrecheckInTx(db, dom, userID, ToolPrecheckRequest{
			CanvasID: canvasID, TurnID: turnID, OpName: op, CallID: "c-run-" + op,
			Params: json.RawMessage(`{"canvasId":"` + canvasID + `","nodeIds":["img-run"]}`),
		})
		if err != nil {
			t.Fatal(err)
		}
		if resRun.Decision != "deny" || resRun.Reason != "generation_task_exists" {
			t.Fatalf("%s on running node = %+v, want deny generation_task_exists", op, resRun)
		}
	}
}

type readyResourceMandateDomain struct {
	*mandateCanvasDomain
	resources map[string]*model.Resource
	assets    map[string]*model.Asset
	drawings  map[string]canvas.CanvasDrawingDocument
}

func (d *readyResourceMandateDomain) OwnedReadyResource(userID, resourceID string) (*model.Resource, error) {
	if res, ok := d.resources[resourceID]; ok && res.UserID == userID && res.Status == model.ResourceStatusReady {
		return res, nil
	}
	return nil, PreconditionFailed("resource_missing", "资源不存在或未就绪", nil)
}

func (d *readyResourceMandateDomain) OwnedAsset(userID, assetID string) (*model.Asset, error) {
	if a, ok := d.assets[assetID]; ok && a.UserID == userID {
		return a, nil
	}
	return nil, NotFound("asset_not_found", "素材不存在")
}

func (d *readyResourceMandateDomain) UserCanvasDrawing(_, _, drawingID string) (canvas.CanvasDrawingDocument, error) {
	if doc, ok := d.drawings[drawingID]; ok {
		return doc, nil
	}
	return canvas.CanvasDrawingDocument{}, NotFound("drawing_not_found", "画板不存在")
}

func (d *readyResourceMandateDomain) UserCanvasDrawings(_, _ string) ([]canvas.CanvasDrawingDocument, error) {
	out := make([]canvas.CanvasDrawingDocument, 0, len(d.drawings))
	for _, doc := range d.drawings {
		out = append(out, doc)
	}
	return out, nil
}

func TestPrecheckDeniesUnreadyDependenciesAndUnifiesReferenceReadiness(t *testing.T) {
	db := openMandateTestDB(t)
	userID, canvasID, turnID := "u-dep", "c-dep", "turn-dep"
	if err := db.Create(&model.AssistantTurn{
		TurnID: turnID, UserID: userID, CanvasID: canvasID, State: "open", PermissionMode: "canvas",
	}).Error; err != nil {
		t.Fatal(err)
	}
	base := &mandateCanvasDomain{
		tx: db,
		doc: map[string]any{
			"id": canvasID, "revision": 1,
			"nodes": []any{
				map[string]any{"id": "img-empty", "type": "image", "title": "首帧占位", "metadata": map[string]any{"prompt": "雨夜首帧", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "vid-dep", "type": "video", "title": "镜1视频", "metadata": map[string]any{"prompt": "镜头推进", "model": "beeftv::img-fixed", "videoStartFrameNodeId": "img-empty"}},
				map[string]any{"id": "img-url-only", "type": "image", "title": "仅URL参考", "metadata": map[string]any{"content": "/api/resources/res-url/file"}},
				map[string]any{"id": "img-unsaved", "type": "image", "title": "未存外链", "metadata": map[string]any{"content": "https://example.com/unsaved.png"}},
				map[string]any{"id": "conv-ok", "type": "media-conversion", "title": "线稿图", "metadata": map[string]any{"mediaConversion": map[string]any{"operation": "lineart", "status": "completed", "outputKind": "image", "resultStorageKey": "resource:res-conv"}}},
				map[string]any{"id": "draw-canonical", "type": "drawing", "title": "真实画板", "metadata": map[string]any{"drawingId": "d-canonical", "drawingEngine": "excalidraw", "drawingShapeCount": 5}},
				map[string]any{"id": "draw-nopreview", "type": "drawing", "title": "空画板无渲染", "metadata": map[string]any{"drawingId": "d-empty"}},
				map[string]any{"id": "cg-live", "type": "colorgrade", "title": "实时调色", "metadata": map[string]any{"colorGrade": map[string]any{"brightness": 110}}},
				map[string]any{"id": "cg-baked", "type": "colorgrade", "title": "静态调色", "metadata": map[string]any{"storageKey": "resource:res-cg"}},
				map[string]any{"id": "char-missing-asset", "type": "text", "title": "删掉的角色", "metadata": map[string]any{"workflowKind": "character", "characterAssetId": "ent-missing"}},
				map[string]any{"id": "char-stale-img", "type": "text", "title": "坏图角色", "metadata": map[string]any{"workflowKind": "character", "characterAssetId": "ent-stale-img"}},
				map[string]any{"id": "char-stale-voice", "type": "text", "title": "坏音色角色", "metadata": map[string]any{"workflowKind": "character", "characterAssetId": "ent-stale-voice"}},
				map[string]any{"id": "char-url-ok", "type": "text", "title": "URL定妆角色", "metadata": map[string]any{"workflowKind": "character", "characterAssetId": "ent-url-ok"}},
				map[string]any{"id": "shot-url", "type": "image", "title": "用URL参考生图", "metadata": map[string]any{"prompt": "参考 @[node:img-url-only]", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "shot-unsaved", "type": "image", "title": "用外链生图", "metadata": map[string]any{"prompt": "参考 @[node:img-unsaved]", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "shot-special", "type": "image", "title": "用特殊节点生图", "metadata": map[string]any{"prompt": "参考 @[node:conv-ok] @[node:draw-canonical] @[node:cg-baked]", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "shot-draw-nopreview", "type": "image", "title": "空画板生图", "metadata": map[string]any{"prompt": "参考 @[node:draw-nopreview]", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "shot-cg-live", "type": "image", "title": "调色无成图生图", "metadata": map[string]any{"prompt": "参考 @[node:cg-live]", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "shot-char-missing", "type": "image", "title": "缺资产角色生图", "metadata": map[string]any{"prompt": "参考 @[node:char-missing-asset]", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "shot-char-stale-img", "type": "image", "title": "缺图资源角色生图", "metadata": map[string]any{"prompt": "参考 @[node:char-stale-img]", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "aud-char-stale-voice", "type": "audio", "title": "坏音色配音", "metadata": map[string]any{"prompt": "你好世界", "model": "beeftv::img-fixed"}},
				map[string]any{"id": "shot-char-url-ok", "type": "image", "title": "URL角色生图", "metadata": map[string]any{"prompt": "参考 @[node:char-url-ok]", "model": "beeftv::img-fixed"}},
			},
			"connections": []any{
				map[string]any{"fromNodeId": "img-empty", "toNodeId": "vid-dep"},
				map[string]any{"fromNodeId": "img-url-only", "toNodeId": "shot-url"},
				map[string]any{"fromNodeId": "img-unsaved", "toNodeId": "shot-unsaved"},
				map[string]any{"fromNodeId": "conv-ok", "toNodeId": "shot-special"},
				map[string]any{"fromNodeId": "draw-canonical", "toNodeId": "shot-special"},
				map[string]any{"fromNodeId": "cg-baked", "toNodeId": "shot-special"},
				map[string]any{"fromNodeId": "draw-nopreview", "toNodeId": "shot-draw-nopreview"},
				map[string]any{"fromNodeId": "img-url-only", "toNodeId": "cg-live"},
				map[string]any{"fromNodeId": "cg-live", "toNodeId": "shot-cg-live"},
				map[string]any{"fromNodeId": "char-missing-asset", "toNodeId": "shot-char-missing"},
				map[string]any{"fromNodeId": "char-stale-img", "toNodeId": "shot-char-stale-img"},
				map[string]any{"fromNodeId": "char-stale-voice", "toNodeId": "aud-char-stale-voice"},
				map[string]any{"fromNodeId": "char-url-ok", "toNodeId": "shot-char-url-ok"},
			},
		},
		catalog: makeMandateTestCatalog(t),
	}
	dom := &readyResourceMandateDomain{
		mandateCanvasDomain: base,
		resources: map[string]*model.Resource{
			"res-url":  {ID: "res-url", UserID: userID, Status: model.ResourceStatusReady, MimeType: "image/png", Width: 512, Height: 512},
			"res-conv": {ID: "res-conv", UserID: userID, Status: model.ResourceStatusReady, MimeType: "image/png", Width: 512, Height: 512},
			"res-draw": {ID: "res-draw", UserID: userID, Status: model.ResourceStatusReady, MimeType: "image/png", Width: 512, Height: 512},
			"res-cg":   {ID: "res-cg", UserID: userID, Status: model.ResourceStatusReady, MimeType: "image/png", Width: 512, Height: 512},
		},
		assets: map[string]*model.Asset{
			"ent-stale-img": {
				ID: "ent-stale-img", UserID: userID, Kind: "entity", Category: "character", Title: "坏图角色",
				PayloadJSON: `{"id":"ent-stale-img","kind":"entity","category":"character","title":"坏图角色","data":{"representations":[{"role":"primary","resourceId":"res-deleted"}]}}`,
			},
			"ent-stale-voice": {
				ID: "ent-stale-voice", UserID: userID, Kind: "entity", Category: "character", Title: "坏音色角色",
				PayloadJSON: `{"id":"ent-stale-voice","kind":"entity","category":"character","title":"坏音色角色","data":{"voice":{"sampleResourceId":"res-deleted-audio"}}}`,
			},
			"ent-url-ok": {
				ID: "ent-url-ok", UserID: userID, Kind: "entity", Category: "character", Title: "URL定妆角色",
				PayloadJSON: `{"id":"ent-url-ok","kind":"entity","category":"character","title":"URL定妆角色","data":{"representations":[{"role":"primary","url":"/api/resources/res-url/file"}]}}`,
			},
		},
		drawings: map[string]canvas.CanvasDrawingDocument{
			"d-canonical": {DrawingID: "d-canonical", PreviewResourceID: "res-draw"},
			"d-empty":     {DrawingID: "d-empty"},
		},
	}

	precheck := func(callID string, params map[string]any) ToolPrecheckResult {
		t.Helper()
		raw, _ := json.Marshal(params)
		res, err := EvaluatePaidToolPrecheckInTx(db, dom, userID, ToolPrecheckRequest{
			CanvasID: canvasID, TurnID: turnID, ToolName: "canvas_generation_submit", OpName: "canvas.generation.submit", CallID: callID, Params: raw,
		})
		if err != nil {
			t.Fatalf("precheck %s err: %v", callID, err)
		}
		return res
	}

	// 1. Chained [img-empty, vid-dep] in same batch denies BEFORE popping approval card.
	if res := precheck("c-chain", map[string]any{"canvasId": canvasID, "nodeIds": []string{"img-empty", "vid-dep"}}); res.Decision != "deny" || res.Reason != "generation_dependencies_not_ready" {
		t.Fatalf("chained unready batch = %+v, want deny generation_dependencies_not_ready", res)
	}
	// 2. Kind mismatch denies BEFORE approval card.
	if res := precheck("c-kind", map[string]any{"canvasId": canvasID, "kind": "image", "nodeIds": []string{"vid-dep"}}); res.Decision != "deny" || res.Reason != "generation_kind_mismatch" {
		t.Fatalf("kind mismatch = %+v, want deny generation_kind_mismatch", res)
	}
	// 3. Unsaved external URL, unrendered drawing, unbaked colorgrade, AND missing/stale entity card asset/image/voice ALL deny BEFORE approval card.
	for _, tc := range []struct {
		callID, nodeID string
	}{
		{"c-unsaved", "shot-unsaved"},
		{"c-draw-np", "shot-draw-nopreview"},
		{"c-cg-live", "shot-cg-live"},
		{"c-char-missing", "shot-char-missing"},
		{"c-char-stale-img", "shot-char-stale-img"},
		{"c-char-stale-voice", "aud-char-stale-voice"},
	} {
		if res := precheck(tc.callID, map[string]any{"canvasId": canvasID, "nodeIds": []string{tc.nodeID}}); res.Decision != "deny" || res.Reason != "generation_dependencies_not_ready" {
			t.Fatalf("%s = %+v, want deny generation_dependencies_not_ready", tc.nodeID, res)
		}
	}
	// Verify zero pending approval records were created for any denied precheck.
	approvals, err := ListPendingToolApprovalsInTx(db, userID, canvasID, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(approvals) != 0 {
		t.Fatalf("denied prechecks must not persist pending approvals, got %d: %+v", len(approvals), approvals)
	}

	// 4. URL-only image, canonical CanvasDrawing-backed drawing + media-conversion + baked-colorgrade, AND URL-only entity card pass BOTH precheck AND AppendProductionReferenceMediaForCanvas.
	for _, tc := range []struct {
		nodeID    string
		wantCount int
	}{
		{"shot-url", 1},
		{"shot-special", 3},
		{"shot-char-url-ok", 1},
	} {
		if res := precheck("c-ok-"+tc.nodeID, map[string]any{"canvasId": canvasID, "nodeIds": []string{tc.nodeID}}); res.Decision != "approval_required" {
			t.Fatalf("%s precheck = %+v, want approval_required", tc.nodeID, res)
		}
		targets, err := GenerationTargetsForUser(dom, userID, base.doc, []string{tc.nodeID}, nil)
		if err != nil || len(targets) != 1 {
			t.Fatalf("GenerationTargetsForUser(%s): targets=%+v err=%v", tc.nodeID, targets, err)
		}
		nodesByID := map[string]map[string]any{}
		for _, v := range canvasNodes(base.doc) {
			n := v.(map[string]any)
			nodesByID[n["id"].(string)] = n
		}
		input := map[string]any{"prompt": targets[0].Prompt}
		err = AppendProductionReferenceMedia(canvasID, input, userID, targets[0], nodesByID, func(rid string) (*model.Resource, error) {
			return dom.OwnedReadyResource(userID, rid)
		}, dom)
		if err != nil {
			t.Fatalf("AppendProductionReferenceMedia(%s) failed: %v", tc.nodeID, err)
		}
		refs, _ := input["referenceImages"].([]any)
		if len(refs) != tc.wantCount {
			t.Fatalf("AppendProductionReferenceMedia(%s) refs=%d, want %d: %+v", tc.nodeID, len(refs), tc.wantCount, refs)
		}
	}
}

func TestActiveMandateDigestUSDMode(t *testing.T) {
	now := time.Now().UTC()
	expires := now.Add(time.Hour)
	m := &model.AssistantProductionMandate{
		ID:                "m-usd",
		Status:            model.MandateStatusActive,
		MaxAmountCNY:      100,
		SpentAmountCNY:    12.5,
		ReservedAmountCNY: 0,
		ExpiresAt:         &expires,
	}
	digest := FormatActiveMandateDigestWithBillingAndLocale(m, now, BillingDisplay{Unit: "usd"}, "")
	for _, want := range []string{"本片制作预算包已生效", "剩余 $87.50 / 上限 $100.00", "美元 USD 计价", "不等于用户账户余额", "不要写人民币 ¥"} {
		if !strings.Contains(digest, want) {
			t.Fatalf("usd digest missing %q: %s", want, digest)
		}
	}
	if strings.Contains(digest, "¥87") || strings.Contains(digest, "¥100") {
		t.Fatalf("usd digest must not quote CNY amounts: %s", digest)
	}
	enDigest := FormatActiveMandateDigestWithBillingAndLocale(m, now, BillingDisplay{Unit: "usd"}, "en")
	for _, want := range []string{"Active production budget pack", "remaining $87.50 / cap $100.00", "billed in USD ($)", "never ¥"} {
		if !strings.Contains(enDigest, want) {
			t.Fatalf("en usd digest missing %q: %s", want, enDigest)
		}
	}
}

func TestDefaultEnvBillingDisplay(t *testing.T) {
	t.Run("default cny", func(t *testing.T) {
		t.Setenv(beeftv.EditionEnv, "")
		t.Setenv(beeftv.OfficialOriginEnv, "")
		if got := defaultEnvBillingDisplay(); got.Unit != "cny" {
			t.Fatalf("defaultEnvBillingDisplay() = %+v, want cny", got)
		}
	})
	t.Run("biz credits", func(t *testing.T) {
		t.Setenv(beeftv.EditionEnv, beeftv.EditionBiz)
		t.Setenv(beeftv.OfficialOriginEnv, "")
		if got := defaultEnvBillingDisplay(); got.Unit != "credits" || got.CreditsPerCNY != 100 {
			t.Fatalf("defaultEnvBillingDisplay() = %+v, want credits/100", got)
		}
	})
	for _, origin := range []string{"https://beeftv.ai", "https://api.beeftv.ai"} {
		t.Run("global usd "+origin, func(t *testing.T) {
			t.Setenv(beeftv.EditionEnv, "")
			t.Setenv(beeftv.OfficialOriginEnv, origin)
			if got := defaultEnvBillingDisplay(); got.Unit != "usd" {
				t.Fatalf("defaultEnvBillingDisplay(%q) = %+v, want usd", origin, got)
			}
		})
	}
}

func TestFormatBillingAmountUSD(t *testing.T) {
	if got := formatBillingAmount(3, BillingDisplay{Unit: "usd"}); got != "$3.00" {
		t.Fatalf("formatBillingAmount(3, usd) = %q, want $3.00", got)
	}
	if got := formatBillingAmount(0.375, BillingDisplay{Unit: "USD"}); got != "$0.38" {
		t.Fatalf("formatBillingAmount(0.375, USD) = %q, want $0.38", got)
	}
	if got := formatBillingAmount(3, BillingDisplay{Unit: "cny"}); got != "¥3.00" {
		t.Fatalf("formatBillingAmount(3, cny) = %q, want ¥3.00", got)
	}
}
