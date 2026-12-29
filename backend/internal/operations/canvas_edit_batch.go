package operations

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/canvas/capability"
)

func registerCanvasBatchEditOps(r *Registry) {
	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "canvas.edges.create",
		Summary:         "批量连接多个画布节点（单次推进画布版本，已存在的连线幂等跳过）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{
			"type": "object",
			"additionalProperties": false,
			"properties": {
				"canvasId": {"type": "string"},
				"expectedRevision": {"type": "integer", "minimum": 0},
				"edges": {
					"type": "array",
					"minItems": 1,
					"items": {
						"type": "object",
						"additionalProperties": false,
						"properties": {
							"fromNodeId": {"type": "string"},
							"toNodeId": {"type": "string"}
						},
						"required": ["fromNodeId", "toNodeId"]
					}
				}
			},
			"required": ["canvasId", "expectedRevision", "edges"]
		}`),
		Handler: opCanvasEdgesCreate,
	})

	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "canvas.edges.delete",
		Summary:         "批量移除多条指定连线（全部校验通过后单次推进画布版本）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{
			"type": "object",
			"additionalProperties": false,
			"properties": {
				"canvasId": {"type": "string"},
				"expectedRevision": {"type": "integer", "minimum": 0},
				"edgeIds": {
					"type": "array",
					"minItems": 1,
					"items": {"type": "string"}
				}
			},
			"required": ["canvasId", "expectedRevision", "edgeIds"]
		}`),
		Handler: opCanvasEdgesDelete,
	})

	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "canvas.nodes.move",
		Summary:         "批量移动多个画布节点位置（全部校验通过后单次推进画布版本）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{
			"type": "object",
			"additionalProperties": false,
			"properties": {
				"canvasId": {"type": "string"},
				"expectedRevision": {"type": "integer", "minimum": 0},
				"moves": {
					"type": "array",
					"minItems": 1,
					"items": {
						"type": "object",
						"additionalProperties": false,
						"properties": {
							"nodeId": {"type": "string"},
							"position": {
								"type": "object",
								"additionalProperties": false,
								"properties": {
									"x": {"type": "number"},
									"y": {"type": "number"}
								},
								"required": ["x", "y"]
							}
						},
						"required": ["nodeId", "position"]
					}
				}
			},
			"required": ["canvasId", "expectedRevision", "moves"]
		}`),
		Handler: opCanvasNodesMove,
	})
}

func newCanvasBatchEdgeID() (string, error) {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", AsError(err)
	}
	return "edge-" + hex.EncodeToString(raw[:]), nil
}

var canvasBatchCapabilityRegistry = capability.BuiltinRegistry

func batchCanvasNodeType(node map[string]any) string {
	if node == nil {
		return "text"
	}
	if kind, _ := node["type"].(string); strings.TrimSpace(kind) != "" {
		return strings.TrimSpace(kind)
	}
	return "text"
}

func batchEdgeError(index int, err error) error {
	opErr := AsError(err)
	return &Error{
		Code:    opErr.Code,
		Reason:  opErr.Reason,
		Message: fmt.Sprintf("第 %d 条连线：%s", index, opErr.Message),
		Details: opErr.Details,
	}
}

type canvasEdgePair struct {
	FromNodeID string
	ToNodeID   string
}

func appendValidatedCanvasEdgesInDoc(doc map[string]any, pairs []canvasEdgePair) ([]string, []map[string]any, int, error) {
	if len(pairs) == 0 {
		return nil, nil, 0, nil
	}
	for i, item := range pairs {
		from := strings.TrimSpace(item.FromNodeID)
		to := strings.TrimSpace(item.ToNodeID)
		if from == "" || to == "" {
			return nil, nil, 0, batchEdgeError(i+1, InvalidArg("invalid_params", "fromNodeId 和 toNodeId 必填"))
		}
		if from == to {
			return nil, nil, 0, batchEdgeError(i+1, InvalidArg("self_loop", "不能把节点连接到自身"))
		}
	}
	nodesByID := make(map[string]map[string]any)
	for _, item := range canvasNodes(doc) {
		if node, ok := item.(map[string]any); ok {
			if id, _ := node["id"].(string); id != "" {
				nodesByID[id] = node
			}
		}
	}
	connections, _ := doc["connections"].([]any)
	existingPairs := make(map[canvasEdgePair]string, len(connections))
	inputsByTarget := make(map[string]map[string]bool)
	for _, rawEdge := range connections {
		edge, ok := rawEdge.(map[string]any)
		if !ok {
			continue
		}
		from, _ := edge["fromNodeId"].(string)
		to, _ := edge["toNodeId"].(string)
		id, _ := edge["id"].(string)
		if from != "" && to != "" {
			existingPairs[canvasEdgePair{FromNodeID: from, ToNodeID: to}] = id
			if inputsByTarget[to] == nil {
				inputsByTarget[to] = map[string]bool{}
			}
			inputsByTarget[to][from] = true
		}
	}

	reg := canvasBatchCapabilityRegistry()
	plannedNew := make([]map[string]any, 0, len(pairs))
	createdEdgeIDs := make([]string, 0, len(pairs))
	edgeResults := make([]map[string]any, 0, len(pairs))
	duplicateCount := 0
	for i, item := range pairs {
		fromID := strings.TrimSpace(item.FromNodeID)
		toID := strings.TrimSpace(item.ToNodeID)
		fromNode := nodesByID[fromID]
		if fromNode == nil {
			return nil, nil, 0, batchEdgeError(i+1, NotFound("node_not_in_canvas", "起点节点不存在: "+fromID))
		}
		toNode := nodesByID[toID]
		if toNode == nil {
			return nil, nil, 0, batchEdgeError(i+1, NotFound("node_not_in_canvas", "终点节点不存在: "+toID))
		}
		fromType := batchCanvasNodeType(fromNode)
		toType := batchCanvasNodeType(toNode)
		if err := reg.ValidateReferenceConnection(fromType, toType); err != nil {
			return nil, nil, 0, batchEdgeError(i+1, InvalidArg("invalid_connection", err.Error()))
		}
		pair := canvasEdgePair{FromNodeID: fromID, ToNodeID: toID}
		if existingID, exists := existingPairs[pair]; exists {
			duplicateCount++
			edgeResults = append(edgeResults, map[string]any{
				"fromNodeId": fromID,
				"toNodeId":   toID,
				"edgeId":     existingID,
				"created":    false,
				"duplicate":  true,
			})
			continue
		}
		if maxInputs := reg.MaxReferenceInputCount(toType); maxInputs > 0 {
			if inputsByTarget[toID] == nil {
				inputsByTarget[toID] = map[string]bool{}
			}
			if !inputsByTarget[toID][fromID] && len(inputsByTarget[toID])+1 > maxInputs {
				label := reg.LabelFor(toType)
				return nil, nil, 0, batchEdgeError(i+1, InvalidArg("max_inputs_exceeded", label+"最多连接 "+strconv.Itoa(maxInputs)+" 个输入"))
			}
		}
		edgeID, err := newCanvasBatchEdgeID()
		if err != nil {
			return nil, nil, 0, err
		}
		existingPairs[pair] = edgeID
		if inputsByTarget[toID] == nil {
			inputsByTarget[toID] = map[string]bool{}
		}
		inputsByTarget[toID][fromID] = true
		plannedNew = append(plannedNew, map[string]any{
			"id":         edgeID,
			"fromNodeId": fromID,
			"toNodeId":   toID,
		})
		createdEdgeIDs = append(createdEdgeIDs, edgeID)
		edgeResults = append(edgeResults, map[string]any{
			"fromNodeId": fromID,
			"toNodeId":   toID,
			"edgeId":     edgeID,
			"created":    true,
			"duplicate":  false,
		})
	}
	if len(plannedNew) > 0 {
		updatedConnections := make([]any, 0, len(connections)+len(plannedNew))
		updatedConnections = append(updatedConnections, connections...)
		for _, edge := range plannedNew {
			updatedConnections = append(updatedConnections, edge)
		}
		doc["connections"] = updatedConnections
	}
	return createdEdgeIDs, edgeResults, duplicateCount, nil
}

func opCanvasEdgesCreate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string `json:"canvasId"`
		ExpectedRevision *int64 `json:"expectedRevision"`
		Edges            []struct {
			FromNodeID string `json:"fromNodeId"`
			ToNodeID   string `json:"toNodeId"`
		} `json:"edges"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "canvasId 和有效 expectedRevision 必填")
	}
	if len(args.Edges) == 0 {
		return nil, InvalidArg("invalid_batch", "edges 至少需要 1 项")
	}
	pairs := make([]canvasEdgePair, 0, len(args.Edges))
	for _, item := range args.Edges {
		pairs = append(pairs, canvasEdgePair{FromNodeID: item.FromNodeID, ToNodeID: item.ToNodeID})
	}
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, AsError(err)
	}
	currentRev := canvasRevision(doc)
	if currentRev != *args.ExpectedRevision {
		return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": currentRev})
	}
	createdEdgeIDs, edgeResults, duplicateCount, err := appendValidatedCanvasEdgesInDoc(doc, pairs)
	if err != nil {
		return nil, err
	}
	revision := currentRev
	if len(createdEdgeIDs) > 0 {
		encoded, err := json.Marshal(doc)
		if err != nil {
			return nil, AsError(err)
		}
		summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, *args.ExpectedRevision, encoded)
		if err != nil {
			return nil, mapDomainError(err)
		}
		revision = summary.Revision
	}
	return map[string]any{
		"canvasId":       args.CanvasID,
		"revision":       revision,
		"createdCount":   len(createdEdgeIDs),
		"duplicateCount": duplicateCount,
		"createdEdgeIds": createdEdgeIDs,
		"edges":          edgeResults,
	}, nil
}

func opCanvasEdgesDelete(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string   `json:"canvasId"`
		ExpectedRevision *int64   `json:"expectedRevision"`
		EdgeIDs          []string `json:"edgeIds"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "canvasId 和有效 expectedRevision 必填")
	}
	if len(args.EdgeIDs) == 0 {
		return nil, InvalidArg("invalid_batch", "edgeIds 至少需要 1 项")
	}
	targetSet := make(map[string]bool, len(args.EdgeIDs))
	orderedIDs := make([]string, 0, len(args.EdgeIDs))
	for i, rawID := range args.EdgeIDs {
		id := strings.TrimSpace(rawID)
		if id == "" {
			return nil, batchEdgeError(i+1, InvalidArg("invalid_params", "edgeId 不能为空"))
		}
		if targetSet[id] {
			return nil, batchEdgeError(i+1, InvalidArg("duplicate_edge_id", "与前面重复: "+id))
		}
		targetSet[id] = true
		orderedIDs = append(orderedIDs, id)
	}
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, AsError(err)
	}
	currentRev := canvasRevision(doc)
	if currentRev != *args.ExpectedRevision {
		return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": currentRev})
	}
	items, _ := doc["connections"].([]any)
	foundSet := make(map[string]bool, len(targetSet))
	kept := make([]any, 0, len(items))
	for _, item := range items {
		edge, ok := item.(map[string]any)
		if ok {
			if id, _ := edge["id"].(string); targetSet[id] {
				foundSet[id] = true
				continue
			}
		}
		kept = append(kept, item)
	}
	for i, id := range orderedIDs {
		if !foundSet[id] {
			return nil, batchEdgeError(i+1, NotFound("edge_not_found", "连接不属于这个画布: "+id))
		}
	}
	doc["connections"] = kept
	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, *args.ExpectedRevision, encoded)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return map[string]any{
		"canvasId":       args.CanvasID,
		"revision":       summary.Revision,
		"deletedEdgeIds": orderedIDs,
	}, nil
}

func opCanvasNodesMove(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string `json:"canvasId"`
		ExpectedRevision *int64 `json:"expectedRevision"`
		Moves            []struct {
			NodeID   string `json:"nodeId"`
			Position *struct {
				X *float64 `json:"x"`
				Y *float64 `json:"y"`
			} `json:"position"`
		} `json:"moves"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "canvasId 和有效 expectedRevision 必填")
	}
	if len(args.Moves) == 0 {
		return nil, InvalidArg("invalid_batch", "moves 至少需要 1 项")
	}
	type movePos struct{ x, y float64 }
	moveMap := make(map[string]movePos, len(args.Moves))
	movedNodeIDs := make([]string, 0, len(args.Moves))
	for i, item := range args.Moves {
		nodeID := strings.TrimSpace(item.NodeID)
		if nodeID == "" {
			return nil, batchNodeError(i+1, "", InvalidArg("invalid_params", "nodeId 必填"))
		}
		if _, duplicate := moveMap[nodeID]; duplicate {
			return nil, batchNodeError(i+1, nodeID, InvalidArg("duplicate_node_id", "与前面的移动目标重复"))
		}
		if item.Position == nil || item.Position.X == nil || item.Position.Y == nil || !finitePosition(*item.Position.X) || !finitePosition(*item.Position.Y) {
			return nil, batchNodeError(i+1, nodeID, InvalidArg("invalid_position", "position.x 和 position.y 必须是有效坐标"))
		}
		moveMap[nodeID] = movePos{x: *item.Position.X, y: *item.Position.Y}
		movedNodeIDs = append(movedNodeIDs, nodeID)
	}
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, AsError(err)
	}
	currentRev := canvasRevision(doc)
	if currentRev != *args.ExpectedRevision {
		return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": currentRev})
	}
	nodes := canvasNodes(doc)
	foundSet := make(map[string]bool, len(moveMap))
	for _, item := range nodes {
		node, ok := item.(map[string]any)
		if !ok {
			continue
		}
		id, _ := node["id"].(string)
		if pos, ok := moveMap[id]; ok {
			foundSet[id] = true
			node["position"] = map[string]any{"x": pos.x, "y": pos.y}
		}
	}
	for i, id := range movedNodeIDs {
		if !foundSet[id] {
			return nil, batchNodeError(i+1, id, NotFound("node_not_in_canvas", "节点不属于这个画布"))
		}
	}
	doc["nodes"] = nodes
	for _, id := range movedNodeIDs {
		canvas.ExpandParentRegionForNode(doc, id)
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, *args.ExpectedRevision, encoded)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return map[string]any{
		"canvasId":     args.CanvasID,
		"revision":     summary.Revision,
		"movedNodeIds": movedNodeIDs,
	}, nil
}
