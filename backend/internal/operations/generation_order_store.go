package operations

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/model"
)

const generationOrderOpName = "canvas.generation.order"

func generationOrderOpID(proposalID string) string {
	return "generation-order:" + strings.TrimSpace(proposalID)
}

func UpsertGenerationOrderInTx(tx *gorm.DB, userID string, order GenerationOrder) error {
	proposalID := strings.TrimSpace(order.ProposalID)
	if proposalID == "" {
		proposalID = strings.TrimSpace(order.OrderID)
	}
	if proposalID == "" {
		return nil
	}
	order.ProposalID = proposalID
	if strings.TrimSpace(order.OrderID) == "" {
		order.OrderID = proposalID
	}
	encoded, err := json.Marshal(order)
	if err != nil {
		return err
	}
	opID := generationOrderOpID(proposalID)
	status := "order:" + string(order.Status)
	turnID := strings.TrimSpace(order.SourceTurnID)
	var existing model.AgentOpRecord
	findErr := tx.Where("user_id = ? AND op_id = ?", userID, opID).First(&existing).Error
	if errors.Is(findErr, gorm.ErrRecordNotFound) {
		return tx.Create(&model.AgentOpRecord{
			OpID:        opID,
			UserID:      userID,
			Op:          generationOrderOpName,
			PayloadHash: strings.TrimSpace(order.CanvasID),
			Status:      status,
			ResultJSON:  string(encoded),
			TurnID:      turnID,
		}).Error
	}
	if findErr != nil {
		return findErr
	}
	return tx.Model(&model.AgentOpRecord{}).Where("user_id = ? AND op_id = ?", userID, opID).Updates(map[string]any{
		"payload_hash": strings.TrimSpace(order.CanvasID),
		"status":       status,
		"result_json":  string(encoded),
		"turn_id":      turnID,
	}).Error
}

func LookupGenerationOrderInTx(tx *gorm.DB, userID, proposalID string) (*GenerationOrder, error) {
	proposalID = strings.TrimSpace(proposalID)
	if proposalID == "" {
		return nil, nil
	}
	var record model.AgentOpRecord
	err := tx.Where("user_id = ? AND op_id = ?", userID, generationOrderOpID(proposalID)).First(&record).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var order GenerationOrder
	if err := json.Unmarshal([]byte(record.ResultJSON), &order); err != nil {
		return nil, err
	}
	return &order, nil
}

type GenerationOrderQuery struct {
	CanvasID string
	Status   string
	Page     int
	PageSize int
}

type GenerationOrderPage struct {
	Orders   []GenerationOrder `json:"orders"`
	Page     int               `json:"page"`
	PageSize int               `json:"pageSize"`
	Total    int64             `json:"total"`
}

func generationOrdersQuery(db *gorm.DB, userID string, filter GenerationOrderQuery) *gorm.DB {
	query := db.Model(&model.AgentOpRecord{}).Where("user_id = ? AND op = ?", userID, generationOrderOpName)
	if trimmed := strings.TrimSpace(filter.CanvasID); trimmed != "" {
		query = query.Where("payload_hash = ?", trimmed)
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		query = query.Where("status = ?", "order:"+status)
	}
	return query
}

// listGenerationOrdersPageInDB 是生成单列表的唯一查询实现：按画布、状态过滤后分页。
func listGenerationOrdersPageInDB(db *gorm.DB, userID string, filter GenerationOrderQuery) (GenerationOrderPage, error) {
	page, pageSize := filter.Page, filter.PageSize
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	var total int64
	if err := generationOrdersQuery(db, userID, filter).Count(&total).Error; err != nil {
		return GenerationOrderPage{}, err
	}
	var records []model.AgentOpRecord
	// created_at 相同时用 op_id 做稳定次排序，避免翻页重复或漏行。
	if err := generationOrdersQuery(db, userID, filter).Order("created_at DESC").Order("op_id DESC").
		Offset((page - 1) * pageSize).Limit(pageSize).Find(&records).Error; err != nil {
		return GenerationOrderPage{}, err
	}
	orders := make([]GenerationOrder, 0, len(records))
	for _, rec := range records {
		var order GenerationOrder
		if err := json.Unmarshal([]byte(rec.ResultJSON), &order); err != nil {
			// 损坏的历史记录无法投影成生成单；跳过它，total 仍按原始记录计数。
			continue
		}
		orders = append(orders, order)
	}
	return GenerationOrderPage{Orders: orders, Page: page, PageSize: pageSize, Total: total}, nil
}

// ListGenerationOrdersPage 是操作层读取生成单的入口，和撤销、外部改动共用同一个操作记录存储。
func (s *Store) ListGenerationOrdersPage(userID string, filter GenerationOrderQuery) (GenerationOrderPage, error) {
	if !s.Available() {
		return GenerationOrderPage{}, newError(CodeInternal, "op_store_unavailable", "操作记录存储不可用", nil)
	}
	return listGenerationOrdersPageInDB(s.db, userID, filter)
}

func ListGenerationOrdersInDB(db *gorm.DB, userID, canvasID string) ([]GenerationOrder, error) {
	page, err := listGenerationOrdersPageInDB(db, userID, GenerationOrderQuery{CanvasID: canvasID, PageSize: 100})
	if err != nil {
		return nil, err
	}
	return page.Orders, nil
}

func MarkGenerationOrderSubmittedInTx(
	tx *gorm.DB,
	domain Domain,
	userID, canvasID, turnID, proposalID, kind string,
	nodeIDs []string,
	targets []GenerationTarget,
	admitResult any,
	approvedBy string,
	regenerate bool,
) error {
	if strings.TrimSpace(proposalID) == "" {
		return nil
	}
	now := time.Now().UTC().Format(time.RFC3339)
	existing, err := LookupGenerationOrderInTx(tx, userID, proposalID)
	if err != nil {
		return err
	}
	var taskIDs []string
	if resultMap, ok := admitResult.(map[string]any); ok {
		if ids, ok := resultMap["taskIds"].([]string); ok {
			taskIDs = ids
		}
	}
	var order GenerationOrder
	if existing != nil {
		order = *existing
		order.Status = GenerationOrderSubmitted
		order.ApprovedBy = approvedBy
		order.ApprovedAt = now
		order.TaskIDs = taskIDs
		if strings.TrimSpace(order.SourceTurnID) == "" {
			order.SourceTurnID = turnID
		}
		if resultMap, ok := admitResult.(map[string]any); ok {
			if sid, _ := resultMap["sessionId"].(string); strings.TrimSpace(sid) != "" {
				order.SessionID = strings.TrimSpace(sid)
			}
			if est, ok := resultMap["estimatedCny"].(float64); ok && est >= 0 {
				cp := roundCNY(est)
				order.EstimatedCNY = &cp
			}
		}
		if len(targets) > 0 {
			order.Targets = targets
		}
		order.UpdatedAt = now
	} else {
		modelDisplay := ""
		modelKey := ""
		if len(targets) > 0 {
			modelKey = targets[0].ModelKey
			modelDisplay = modelKey
			if i := strings.LastIndex(modelDisplay, "::"); i >= 0 {
				modelDisplay = modelDisplay[i+2:]
			}
			if choice, resolveErr := domain.ResolveAssistantGenerationModel(targets[0].Kind, modelKey); resolveErr == nil && choice.Display != "" {
				modelDisplay = choice.Display
			}
		}
		order = GenerationOrder{
			OrderID:        proposalID,
			ProposalID:     proposalID,
			CanvasID:       canvasID,
			CallerKind:     CallerAssistant,
			CallerClient:   "assistant-host",
			ApprovalMode:   ApprovalModeAsk,
			Status:         GenerationOrderSubmitted,
			ApprovedBy:     approvedBy,
			ApprovedAt:     now,
			Kind:           kind,
			Model:          modelDisplay,
			ModelKey:       modelKey,
			Pricing:        ResolveModelPricing(domain, modelKey),
			NodeIDs:        nodeIDs,
			Targets:        targets,
			TargetViews:    BuildGenerationOrderTargetViews(domain, targets),
			SourceTurnID:   turnID,
			Regenerate:     regenerate,
			TaskIDs:        taskIDs,
			CreatedAt:      now,
			UpdatedAt:      now,
		}
		if resultMap, ok := admitResult.(map[string]any); ok {
			if sid, _ := resultMap["sessionId"].(string); strings.TrimSpace(sid) != "" {
				order.SessionID = strings.TrimSpace(sid)
			}
			if est, ok := resultMap["estimatedCny"].(float64); ok && est >= 0 {
				cp := roundCNY(est)
				order.EstimatedCNY = &cp
			}
		}
	}
	if err := UpsertGenerationOrderInTx(tx, userID, order); err != nil {
		return err
	}
	if resultMap, ok := admitResult.(map[string]any); ok {
		resultMap["orderId"] = order.OrderID
		resultMap["proposalId"] = order.ProposalID
		resultMap["order"] = order
	}
	return nil
}

func SubmittedOrderResponse(order *GenerationOrder) map[string]any {
	return map[string]any{
		"canvasId":   order.CanvasID,
		"orderId":    order.OrderID,
		"proposalId": order.ProposalID,
		"status":     string(order.Status),
		"taskIds":    order.TaskIDs,
		"nodeIds":    order.NodeIDs,
		"order":      order,
	}
}

func LookupOrderForApprovalInDB(db *gorm.DB, userID, proposalID string) (*GenerationOrder, error) {
	if strings.TrimSpace(proposalID) == "" {
		return nil, InvalidArg("missing_proposal_id", "proposalId 必填")
	}
	existing, err := LookupGenerationOrderInTx(db, userID, proposalID)
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, NotFound("generation_order_not_found", "生成单不存在: "+proposalID)
	}
	if existing.Status == GenerationOrderDismissed {
		return nil, Conflict("generation_order_dismissed", "该生成方案已取消，请让助手重新提出方案", nil)
	}
	return existing, nil
}

// SupersedePendingGenerationOrdersInTx marks older pending generation orders on
// the same canvas and caller kind as dismissed when a newer proposal replaces them.
func SupersedePendingGenerationOrdersInTx(tx *gorm.DB, userID, canvasID string, callerKind CallerKind, excludeProposalID string) error {
	cleanUser := strings.TrimSpace(userID)
	cleanCanvas := strings.TrimSpace(canvasID)
	if tx == nil || cleanUser == "" || cleanCanvas == "" {
		return nil
	}
	var rows []model.AgentOpRecord
	if err := tx.Where("user_id = ? AND op = ? AND payload_hash = ? AND status = ?",
		cleanUser, generationOrderOpName, cleanCanvas, "order:"+string(GenerationOrderPending)).
		Find(&rows).Error; err != nil {
		return AsError(err)
	}
	excludeOpID := ""
	if trimmed := strings.TrimSpace(excludeProposalID); trimmed != "" {
		excludeOpID = generationOrderOpID(trimmed)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	for _, row := range rows {
		if excludeOpID != "" && row.OpID == excludeOpID {
			continue
		}
		var order GenerationOrder
		if json.Unmarshal([]byte(row.ResultJSON), &order) != nil {
			continue
		}
		if callerKind != "" && order.CallerKind != "" && order.CallerKind != callerKind {
			continue
		}
		order.Status = GenerationOrderDismissed
		order.DismissedReason = "superseded"
		order.UpdatedAt = now
		encoded, err := json.Marshal(order)
		if err != nil {
			continue
		}
		if err := tx.Model(&model.AgentOpRecord{}).
			Where("user_id = ? AND op_id = ? AND status = ?", row.UserID, row.OpID, "order:"+string(GenerationOrderPending)).
			Updates(map[string]any{
				"status":      "order:" + string(GenerationOrderDismissed),
				"result_json": string(encoded),
			}).Error; err != nil {
			return AsError(err)
		}
	}
	return nil
}

// DismissGenerationOrderInTx persists owner rejection/dismissal of a pending
// generation order so it no longer appears across windows or after reload.
func DismissGenerationOrderInTx(tx *gorm.DB, userID, proposalID, reason string) (*GenerationOrder, error) {
	if tx == nil || strings.TrimSpace(proposalID) == "" {
		return nil, InvalidArg("missing_proposal_id", "proposalId 必填")
	}
	existing, err := LookupGenerationOrderInTx(tx, userID, proposalID)
	if err != nil {
		return nil, AsError(err)
	}
	if existing == nil {
		return nil, NotFound("generation_order_not_found", "生成单不存在: "+proposalID)
	}
	if existing.Status == GenerationOrderSubmitted {
		return nil, Conflict("generation_order_already_submitted", "该生成方案已提交，无法取消", nil)
	}
	if existing.Status == GenerationOrderDismissed {
		return existing, nil
	}
	now := time.Now().UTC().Format(time.RFC3339)
	existing.Status = GenerationOrderDismissed
	existing.DismissedReason = strings.TrimSpace(reason)
	existing.UpdatedAt = now
	if err := UpsertGenerationOrderInTx(tx, userID, *existing); err != nil {
		return nil, AsError(err)
	}
	return existing, nil
}

func generationOrderIsExpired(order *GenerationOrder, now time.Time) bool {
	if order == nil || strings.TrimSpace(order.CreatedAt) == "" {
		return false
	}
	created, err := time.Parse(time.RFC3339, strings.TrimSpace(order.CreatedAt))
	if err != nil {
		return false
	}
	return now.Sub(created) > defaultApprovalTTL
}

// ListPendingGenerationOrdersInTx returns live, non-expired external pending
// generation orders. Pre-ToolPark built-in assistant orders are read-only
// archived and excluded.
func ListPendingGenerationOrdersInTx(db *gorm.DB, userID, canvasID string) ([]GenerationOrder, error) {
	cleanUser := strings.TrimSpace(userID)
	if db == nil || cleanUser == "" {
		return []GenerationOrder{}, nil
	}
	q := db.Where("user_id = ? AND op = ? AND status = ?", cleanUser, generationOrderOpName, "order:"+string(GenerationOrderPending))
	if c := strings.TrimSpace(canvasID); c != "" {
		q = q.Where("payload_hash = ?", c)
	}
	var rows []model.AgentOpRecord
	if err := q.Order("created_at DESC").Order("op_id DESC").Find(&rows).Error; err != nil {
		return nil, AsError(err)
	}
	if len(rows) == 0 {
		return []GenerationOrder{}, nil
	}
	now := time.Now().UTC()
	out := make([]GenerationOrder, 0, len(rows))
	for _, row := range rows {
		var order GenerationOrder
		if json.Unmarshal([]byte(row.ResultJSON), &order) != nil {
			continue
		}
		if order.Status != GenerationOrderPending || generationOrderIsExpired(&order, now) {
			continue
		}
		// Pre-ToolPark built-in assistant proposals are read-only archived and must
		// never be projected as actionable approvals or routed through external approval.
		if order.CallerKind == CallerAssistant || strings.TrimSpace(order.SourceTurnID) != "" {
			continue
		}
		out = append(out, order)
	}
	return out, nil
}

func generationOrderSummaryText(order GenerationOrder) string {
	if note := strings.TrimSpace(order.Note); note != "" {
		return note
	}
	if len(order.ProductionNodeIDs) > 0 {
		return fmt.Sprintf("确认并制作整片（共 %d 项素材）", len(order.ProductionNodeIDs))
	}
	count := len(order.NodeIDs)
	if count == 0 {
		count = len(order.Targets)
	}
	modelSuffix := ""
	if m := strings.TrimSpace(order.Model); m != "" {
		modelSuffix = " · " + m
	}
	switch strings.ToLower(strings.TrimSpace(order.Kind)) {
	case "image":
		return fmt.Sprintf("生成 %d 张图片%s", max(count, 1), modelSuffix)
	case "video":
		return fmt.Sprintf("生成 %d 段视频%s", max(count, 1), modelSuffix)
	case "audio":
		return fmt.Sprintf("生成 %d 段音频%s", max(count, 1), modelSuffix)
	default:
		return fmt.Sprintf("生成 %d 项素材%s", max(count, 1), modelSuffix)
	}
}

// ProjectGenerationOrderAsToolApproval projects a GenerationOrder into the
// shared ToolApprovalRecord view consumed by active-summary and global approval triage.
func ProjectGenerationOrderAsToolApproval(order GenerationOrder) ToolApprovalRecord {
	kinds := make([]string, 0, 3)
	seenKind := map[string]bool{}
	for _, t := range order.Targets {
		k := strings.ToLower(strings.TrimSpace(t.Kind))
		if k != "" && k != "mixed" && !seenKind[k] {
			seenKind[k] = true
			kinds = append(kinds, k)
		}
	}
	if len(kinds) == 0 {
		if k := strings.ToLower(strings.TrimSpace(order.Kind)); k != "" && k != "mixed" {
			kinds = append(kinds, k)
		}
	}
	status := ToolApprovalStatusPending
	decision := ""
	switch order.Status {
	case GenerationOrderSubmitted, GenerationOrderApproved:
		status = ToolApprovalStatusApproved
		decision = "approve"
	case GenerationOrderDismissed:
		status = ToolApprovalStatusRejected
		decision = "reject"
	}
	nodeIDs := order.NodeIDs
	if len(order.ProductionNodeIDs) > 0 {
		nodeIDs = order.ProductionNodeIDs
	}
	kind := order.Kind
	if len(kinds) == 1 {
		kind = kinds[0]
	}
	return ToolApprovalRecord{
		ProposalID:    order.ProposalID,
		CanvasID:      order.CanvasID,
		SessionID:     order.SessionID,
		TurnID:        order.SourceTurnID,
		ToolName:      "canvas.generation.propose",
		OpName:        generationOrderOpName,
		Kind:          kind,
		Kinds:         kinds,
		NodeIDs:       sortedUniqueStrings(nodeIDs),
		Summary:       generationOrderSummaryText(order),
		EstimatedCNY:  order.EstimatedCNY,
		UnquotedCount: order.UnquotedCount,
		Status:        status,
		Decision:      decision,
		ApprovedBy:    order.ApprovedBy,
		RejectReason:  order.DismissedReason,
		CreatedAt:     order.CreatedAt,
		UpdatedAt:     order.UpdatedAt,
	}
}

func ApproveExternalGenerationOrderInTx(tx *gorm.DB, domain Domain, userID, proposalID, approvedBy string) (any, error) {
	order, err := LookupGenerationOrderInTx(tx, userID, proposalID)
	if err != nil {
		return nil, err
	}
	if order == nil {
		return nil, NotFound("generation_order_not_found", "生成单不存在: "+proposalID)
	}
	if order.Status == GenerationOrderDismissed {
		return nil, Conflict("generation_order_dismissed", "该生成方案已取消，请重新提出提议后再批准", nil)
	}
	if order.Status == GenerationOrderSubmitted {
		return SubmittedOrderResponse(order), nil
	}
	if order.CallerKind == CallerAssistant || strings.TrimSpace(order.SourceTurnID) != "" {
		return nil, Conflict("generation_order_legacy_archived", "旧版助手生成提案已归档，请让助手重新发起。", nil)
	}
	raw, err := domain.UserCanvasProject(userID, order.CanvasID)
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	if err = json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	if order.CanvasRevision > 0 && canvasRevision(doc) != order.CanvasRevision {
		expected := order.CanvasRevision
		opErr := Conflict("revision_conflict", "画布已变化，请重新生成提议后再批准", nil)
		EnrichCanvasConflictErrorInTx(tx, domain, userID, order.CanvasID, &expected, raw, opErr)
		return nil, opErr
	}
	batchTargets, err := GenerationTargetsForUser(domain, userID, doc, order.NodeIDs, nil)
	if err != nil {
		return nil, err
	}
	for _, target := range batchTargets {
		choice, resolveErr := domain.ResolveAssistantGenerationModel(target.Kind, target.ModelKey)
		if resolveErr != nil {
			return nil, resolveErr
		}
		if order.ModelConfigRevision > 0 && choice.Revision != order.ModelConfigRevision {
			return nil, Conflict("generation_config_changed", "模型配置已变化，请重新生成提议后再批准", nil)
		}
	}
	if len(order.Targets) > 0 && !generationTargetsContainBatch(order.Targets, batchTargets) {
		return nil, Conflict("production_changed", "制作方案已变化，请重新确认", nil)
	}
	port, ok := domain.(ExternalGenerationAdmission)
	if !ok {
		return nil, Unsupported("generation_unavailable", "当前工作区不能提交生成")
	}
	admitted, err := port.SubmitExternalGeneration(userID, "approve:"+order.ProposalID, order.CanvasID, batchTargets, order.Regenerate)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	order.Status = GenerationOrderSubmitted
	order.ApprovedBy = approvedBy
	order.ApprovedAt = now
	order.UpdatedAt = now
	if resultMap, ok := admitted.(map[string]any); ok {
		if ids, ok := resultMap["taskIds"].([]string); ok {
			order.TaskIDs = ids
		}
		resultMap["orderId"] = order.OrderID
		resultMap["proposalId"] = order.ProposalID
		resultMap["order"] = order
	}
	if err := UpsertGenerationOrderInTx(tx, userID, *order); err != nil {
		return nil, err
	}
	return admitted, nil
}

func ProductionTaskKey(plan GenerationAuthorization, nodeID string) string {
	return "proposal:" + plan.ProposalID + ":" + nodeID
}

func ProductionTaskKeys(plan GenerationAuthorization, targets []GenerationTarget) []string {
	keys := make([]string, len(targets))
	for i, target := range targets {
		keys[i] = ProductionTaskKey(plan, target.NodeID)
	}
	return keys
}

func ProductionTargetHash(target GenerationTarget) string {
	encoded, _ := json.Marshal(NormalizeGenerationTarget(target))
	return fmt.Sprintf("%x", sha256.Sum256(encoded))
}

func productionTargetHashMatches(recorded any, target GenerationTarget) bool {
	got, ok := recorded.(string)
	if !ok || got == "" {
		return false
	}
	canonical := NormalizeGenerationTarget(target)
	if got == ProductionTargetHash(canonical) {
		return true
	}
	if len(canonical.ReferenceNodeIDs) == 0 {
		legacy := canonical
		legacy.ReferenceNodeIDs = nil
		encoded, _ := json.Marshal(legacy)
		if got == fmt.Sprintf("%x", sha256.Sum256(encoded)) {
			return true
		}
	}
	return false
}

func ValidateProductionTask(task *model.Task, canvasID string, target GenerationTarget) error {
	var original struct {
		Metadata map[string]any `json:"metadata"`
	}
	if err := json.Unmarshal([]byte(task.InputJSON), &original); err != nil {
		return err
	}
	if task.ProjectID != canvasID || task.Type != "canvas_"+target.Kind || task.Prompt != target.Prompt || !productionTargetHashMatches(original.Metadata["assistantProductionTargetHash"], target) {
		return Conflict("production_task_changed", "原制作任务与确认记录不一致，请先检查原任务", nil)
	}
	return nil
}
