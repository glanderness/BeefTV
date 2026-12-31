package assistantturns

import (
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strings"

	"infinite-canvas/backend/internal/model"
)

func isNonCanvasMutationOp(op string) bool {
	switch op {
	case "task.cancel", "canvas.create", "business.call":
		return true
	default:
		return false
	}
}

func receiptRequiresCanvasID(op string, payload map[string]any) bool {
	if strings.HasPrefix(op, "canvas.") {
		return true
	}
	return op == "asset.entity.upsert" && payload["placedOnCanvas"] == true
}

func changeFromReceipts(record Record, receipts []model.AgentOpRecord) (*Change, error) {
	if strings.TrimSpace(record.TurnID) == "" {
		return nil, errors.New("助手操作回执不可用")
	}
	groups := map[string][]model.AgentOpRecord{}
	for _, receipt := range receipts {
		if isNonCanvasMutationOp(receipt.Op) {
			continue
		}
		var payload map[string]any
		if json.Unmarshal([]byte(receipt.ResultJSON), &payload) != nil {
			return nil, errors.New("助手操作回执损坏")
		}
		if receipt.Op == "asset.entity.upsert" && payload["placedOnCanvas"] != true {
			continue
		}
		got, _ := payload["canvasId"].(string)
		if got == "" {
			if !receiptRequiresCanvasID(receipt.Op, payload) {
				continue
			}
			return nil, errors.New("助手操作回执的画布归属不一致")
		}
		if got != record.CanvasID && Mode(record.PermissionMode) != PermissionFullAccess {
			return nil, errors.New("助手操作回执的画布归属不一致")
		}
		groups[got] = append(groups[got], receipt)
	}
	if len(groups) == 0 {
		return nil, nil
	}
	if len(groups) == 1 {
		if single, ok := groups[record.CanvasID]; ok {
			c, err := singleCanvasChange(record.CanvasID, record.RevisionBefore, single)
			if err != nil || c == nil {
				return nil, err
			}
			return c, nil
		}
	}
	ids := make([]string, 0, len(groups))
	for id := range groups {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	var combined *Change
	for _, id := range ids {
		// Secondary canvases in full-access turns have no pre-turn snapshot baseline.
		revBefore := int64(0)
		if id == record.CanvasID {
			revBefore = record.RevisionBefore
		}
		c, err := singleCanvasChange(id, revBefore, groups[id])
		if err != nil {
			return nil, err
		}
		if c == nil {
			continue
		}
		c.CanvasID = id
		if combined == nil {
			combined = &Change{RevisionBefore: record.RevisionBefore}
		}
		combined.CanvasChanges = append(combined.CanvasChanges, *c)
		if id == record.CanvasID {
			children := combined.CanvasChanges
			*combined = *c
			combined.CanvasChanges = children
		}
	}
	return combined, nil
}

func singleCanvasChange(canvasID string, revisionBefore int64, receipts []model.AgentOpRecord) (*Change, error) {
	type step struct {
		revision int64
		opID     string
		op       string
		payload  map[string]any
	}
	steps := make([]step, 0, len(receipts))
	for _, receipt := range receipts {
		var payload map[string]any
		if json.Unmarshal([]byte(receipt.ResultJSON), &payload) != nil {
			return nil, errors.New("助手操作回执损坏")
		}
		got, _ := payload["canvasId"].(string)
		if got != canvasID {
			return nil, errors.New("助手操作回执的画布归属不一致")
		}
		if receipt.Op == "canvas.edge.create" && payload["created"] != true {
			continue
		}
		if receipt.Op == "canvas.edges.create" && len(stringItems(payload["createdEdgeIds"])) == 0 {
			continue
		}
		revision, hasRevision := jsonWholeNumber(payload["revision"])
		if !hasRevision || revision <= revisionBefore {
			continue
		}
		steps = append(steps, step{revision: revision, opID: receipt.OpID, op: receipt.Op, payload: payload})
	}
	if len(steps) == 0 {
		return nil, nil
	}
	sort.Slice(steps, func(i, j int) bool { return steps[i].revision < steps[j].revision })
	change := &Change{RevisionBefore: revisionBefore}
	for _, item := range steps {
		if item.revision <= change.RevisionAfter {
			continue
		}
		change.RevisionAfter = item.revision
		change.OperationIDs = append(change.OperationIDs, item.opID)
		switch item.op {
		case "canvas.timeline.update":
			if item.payload["timelineUpdated"] == true {
				change.TimelineUpdated = true
			}
		case "canvas.nodes.create", "canvas.script.prepare":
			for _, raw := range docItems(item.payload["created"]) {
				id, _ := raw["id"].(string)
				change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
			}
			if item.op == "canvas.script.prepare" {
				if id, _ := item.payload["nodeId"].(string); id != "" {
					change.UpdatedNodeIDs = uniqueSorted(append(change.UpdatedNodeIDs, id))
				}
			}
			change.CreatedEdgeIDs = uniqueSorted(append(change.CreatedEdgeIDs, stringItems(item.payload["createdEdgeIds"])...))
		case "canvas.document.commit", "canvas.document.patch":
			change.DocumentUpdated = true
		case "canvas.video.extract_frames":
			for _, frame := range docItems(item.payload["frames"]) {
				id, _ := frame["nodeId"].(string)
				change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
			}
		case "canvas.image.split_grid":
			for _, cell := range docItems(item.payload["cells"]) {
				id, _ := cell["nodeId"].(string)
				change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
			}
		case "canvas.video.separate_audio":
			for _, key := range []string{"audioNodeId", "mutedVideoNodeId"} {
				id, _ := item.payload[key].(string)
				change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
			}
		case "canvas.media.upscale", "canvas.video.smart_erase":
			id, _ := item.payload["nodeId"].(string)
			edgeID, _ := item.payload["edgeId"].(string)
			change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
			change.CreatedEdgeIDs = appendUnique(change.CreatedEdgeIDs, edgeID)
		case "canvas.video.add_label", "canvas.video.proof_reel":
			id, _ := item.payload["nodeId"].(string)
			change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
		case "canvas.nodes.configure":
			for _, node := range docItems(item.payload["nodes"]) {
				id, _ := node["nodeId"].(string)
				change.UpdatedNodeIDs = appendUnique(change.UpdatedNodeIDs, id)
			}
			change.UpdatedNodeIDs = appendUnique(change.UpdatedNodeIDs, alsoChangedNodeIDs(item.payload)...)
		case "canvas.node.delete", "canvas.edge.delete", "canvas.edges.delete":
			change.DeletedNodeIDs = uniqueSorted(append(change.DeletedNodeIDs, stringItems(item.payload["deletedNodeIds"])...))
			change.DeletedEdgeIDs = uniqueSorted(append(change.DeletedEdgeIDs, stringItems(item.payload["deletedEdgeIds"])...))
		case "canvas.nodes.move":
			change.UpdatedNodeIDs = appendUnique(change.UpdatedNodeIDs, stringItems(item.payload["movedNodeIds"])...)
		case "canvas.node.update", "canvas.node.bind_asset", "canvas.node.configure", "canvas.node.move", "canvas.task.bind",
			"canvas.script.rows.append", "canvas.script.row.update", "canvas.script.row.remove":
			if item.op == "canvas.script.row.remove" || item.op == "canvas.script.row.update" || item.op == "canvas.script.rows.append" {
				change.DeletedEdgeIDs = uniqueSorted(append(change.DeletedEdgeIDs, stringItems(item.payload["deletedEdgeIds"])...))
			}
			if item.op == "canvas.script.row.update" || item.op == "canvas.script.rows.append" {
				change.CreatedEdgeIDs = appendUnique(change.CreatedEdgeIDs, stringItems(item.payload["createdEdgeIds"])...)
			}
			change.UpdatedNodeIDs = appendUnique(change.UpdatedNodeIDs, alsoChangedNodeIDs(item.payload)...)
			if item.op == "canvas.script.row.update" {
				// 旧回执只有 syncedNodeIds；新回执的 alsoChanged 带字段，两者都算本轮改过的节点。
				change.UpdatedNodeIDs = appendUnique(change.UpdatedNodeIDs, stringItems(item.payload["syncedNodeIds"])...)
			}
			id, _ := item.payload["nodeId"].(string)
			change.UpdatedNodeIDs = appendUnique(change.UpdatedNodeIDs, id)
		case "asset.entity.upsert":
			if id, _ := item.payload["nodeId"].(string); id != "" {
				if item.payload["nodeCreated"] == true {
					change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
				} else {
					change.UpdatedNodeIDs = appendUnique(change.UpdatedNodeIDs, id)
				}
			}
		case "canvas.video.split_shots":
			created := stringItems(item.payload["createdNodeIds"])
			if len(created) > 0 {
				change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, created...)
			} else {
				for _, shot := range docItems(item.payload["shots"]) {
					for _, key := range []string{"videoNodeId", "keyframeNodeId"} {
						id, _ := shot[key].(string)
						change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
					}
				}
				id, _ := item.payload["storyboardNodeId"].(string)
				change.CreatedNodeIDs = appendUnique(change.CreatedNodeIDs, id)
			}
		case "canvas.edge.create":
			if created, _ := item.payload["created"].(bool); created {
				id, _ := item.payload["edgeId"].(string)
				change.CreatedEdgeIDs = appendUnique(change.CreatedEdgeIDs, id)
			}
		case "canvas.edges.create":
			change.CreatedEdgeIDs = appendUnique(change.CreatedEdgeIDs, stringItems(item.payload["createdEdgeIds"])...)
		}
	}
	if change.RevisionAfter <= change.RevisionBefore {
		return nil, nil
	}
	return change, nil
}

func appendUnique(dst []string, values ...string) []string {
	for _, v := range values {
		if v != "" && !slices.Contains(dst, v) {
			dst = append(dst, v)
		}
	}
	return dst
}

func stringItems(raw any) []string {
	var result []string
	for _, item := range anyItems(raw) {
		if id, ok := item.(string); ok {
			result = append(result, id)
		}
	}
	return result
}

// alsoChangedNodeIDs reads the shared side-effect receipt shape. It is the one
// reader for every operation that reports indirectly changed nodes.
func alsoChangedNodeIDs(payload map[string]any) []string {
	var result []string
	for _, raw := range anyItems(payload["alsoChanged"]) {
		item, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := item["nodeId"].(string); id != "" {
			result = append(result, id)
		}
	}
	return result
}
func anyItems(raw any) []any {
	if value, ok := raw.([]any); ok {
		return value
	}
	return nil
}
