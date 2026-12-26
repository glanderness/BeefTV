package operations

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/model"
)

func newGenerationDependencyGraph(doc map[string]any, nodes map[string]map[string]any) generationDependencyGraph {
	graph := generationDependencyGraph{nodes: nodes, incoming: map[string][]string{}, config: map[string]string{}}
	connections, _ := doc["connections"].([]any)
	for _, raw := range connections {
		edge, _ := raw.(map[string]any)
		from, to := dependencyString(edge, "fromNodeId"), dependencyString(edge, "toNodeId")
		graph.incoming[to] = append(graph.incoming[to], from)
		if dependencyString(nodes[to], "type") == "config" && graph.config[from] == "" {
			graph.config[from] = to
		}
	}
	for to, list := range graph.incoming {
		graph.incoming[to] = uniqueOrderedIDs(list)
	}
	return graph
}

func classifyMediaLocator(raw string) (resourceID string, isExternalURL bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	if rid := assets.ResourceID(trimmed); rid != "" {
		return rid, false
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return "", true
	}
	return "", false
}

func nodeHasExternalURLMedia(node map[string]any) bool {
	meta := dependencyMetadata(node)
	if meta == nil {
		return false
	}
	for _, key := range []string{"storageKey", "content", "characterCoverUrl", "drawingPreviewStorageKey", "drawingPreviewUrl"} {
		if _, isExt := classifyMediaLocator(dependencyString(meta, key)); isExt {
			return true
		}
	}
	if conv, ok := meta["mediaConversion"].(map[string]any); ok {
		if _, isExt := classifyMediaLocator(dependencyString(conv, "resultStorageKey")); isExt {
			return true
		}
	}
	return false
}

// This is a proposal precondition, not a scheduler. The frontend submits every
// target independently, so a batch must never depend on another batch output.
// Keep input selection aligned with canvas-resource-references.ts and
// buildNodeGenerationContext; unlike resource lists, retain empty media nodes
// here so a connected prerequisite cannot silently disappear.
func validateGenerationDependenciesWithScope(doc map[string]any, nodes map[string]map[string]any, targets []string, kind string, scope ExternalAssetResolver) error {
	graph := newGenerationDependencyGraph(doc, nodes)
	batch := map[string]bool{}
	for _, id := range targets {
		batch[id] = true
	}
	unready, blocked := []string{}, []string{}
	seen := map[string]bool{}
	for _, target := range targets {
		if _, err := resolveNodeExternalAssets(nodes[target], scope); err != nil {
			return err
		}
		failed := false
		targetKind := kind
		if targetKind == "" {
			targetKind = nodeGenerationKind(nodes[target])
		}
		for _, id := range graph.references(target, targetKind) {
			if !graph.ready(id, map[string]bool{}) || (id != target && batch[id]) {
				failed = true
				if !seen[id] {
					seen[id] = true
					unready = append(unready, id)
				}
			}
		}
		if failed {
			blocked = append(blocked, target)
		}
	}
	if len(unready) == 0 {
		return nil
	}
	return PreconditionFailed("generation_dependencies_not_ready",
		"参考素材尚未就绪，不能与依赖它的节点一起生成。请先完成节点 "+strings.Join(unready, "、")+"，确认产物就绪后再提议节点 "+strings.Join(blocked, "、"),
		map[string]any{"unreadyNodeIds": unready, "blockedNodeIds": blocked})
}

type generationDependencyGraph struct {
	nodes    map[string]map[string]any
	incoming map[string][]string
	config   map[string]string
}

var generationDependencyMention = regexp.MustCompile(`(?i)@\[(node|asset|external):([^\]]+)\]|@\[(node-[^:\]]+)\]|@(图片|图|视频|音频|文本|角色|场景|道具|绘图|image|video|audio)(\d+)`)
var generationDependencyNodeMention = regexp.MustCompile(`@\[node:([^\]]+)\]|@\[(node-[^:\]]+)\]`)

func (g generationDependencyGraph) references(target, kind string) []string {
	inputs := g.inputs(target, "")
	if config := g.config[target]; config != "" {
		if configured := g.inputs(config, target); len(configured) > 0 {
			inputs = configured
		}
	}
	meta := dependencyMetadata(g.nodes[target])
	prompt := effectiveGenerationPrompt(meta)
	mentions := inputs
	if len(mentions) == 0 && g.label(target) != "" {
		mentions = []string{target}
	}
	slots, counts := map[string]string{}, map[string]int{}
	nodeSlots := map[string]string{}
	for _, id := range mentions {
		label := g.label(id)
		// Empty placeholders are not numbered by the frontend. Pending nodes with
		// an old result still occupy their original slot, but fail readiness below.
		if label == "" || !g.materialized(id) {
			continue
		}
		counts[label]++
		token := "@" + label + strconv.Itoa(counts[label])
		slots[token] = id
		nodeSlots[id] = token
	}
	// Bracketed node mentions are self-delimiting; insert a single space when normalizing
	// @[node:ready]suffix -> @图片1 suffix so the numbered token preserves a valid boundary.
	if matches := generationDependencyNodeMention.FindAllStringSubmatchIndex(prompt, -1); len(matches) > 0 {
		var b strings.Builder
		last := 0
		for _, match := range matches {
			b.WriteString(prompt[last:match[0]])
			idStart, idEnd := match[2], match[3]
			if idStart < 0 {
				idStart, idEnd = match[4], match[5]
			}
			if normalized := nodeSlots[prompt[idStart:idEnd]]; normalized != "" {
				b.WriteString(normalized)
				if !dependencyMentionBoundary(prompt[match[1]:]) {
					b.WriteByte(' ')
				}
			} else {
				b.WriteString(prompt[match[0]:match[1]])
			}
			last = match[1]
		}
		b.WriteString(prompt[last:])
		prompt = b.String()
	}
	selected := []string{}
	explicit := false
	for _, match := range generationDependencyMention.FindAllStringSubmatchIndex(prompt, -1) {
		if match[2] >= 0 {
			explicit = true
			if prompt[match[2]:match[3]] == "node" {
				selected = append(selected, prompt[match[4]:match[5]])
			}
		} else if match[6] >= 0 {
			id := prompt[match[6]:match[7]]
			if g.nodes[id] != nil {
				selected = append(selected, id)
				explicit = true
			}
		} else if dependencyMentionBoundary(prompt[match[1]:]) {
			rawTok := prompt[match[0]:match[1]]
			if id := slots[normalizeDependencyMentionAlias(rawTok)]; id != "" {
				selected = append(selected, id)
				explicit = true
			}
		}
	}
	// Ordinary video inputs include all connected media. Image
	// prompts with explicit references select only those references.
	// Audio video_dubbing forbids @视频 in the prompt while allowing @音频N voice refs,
	// so connected video inputs must stay attached to audio targets.
	composerOnly := dependencyString(g.nodes[target], "type") == "config" && strings.TrimSpace(dependencyString(meta, "composerContent")) != ""
	if (!explicit && !composerOnly) || kind == "video" {
		selected = append(selected, inputs...)
	} else if kind == "audio" {
		for _, id := range inputs {
			if g.label(id) == "视频" {
				selected = append(selected, id)
			}
		}
	}
	if kind == "video" {
		for _, field := range []string{"videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId"} {
			if id := dependencyString(meta, field); id != "" {
				selected = append(selected, id)
			}
		}
	}
	media := []string{}
	for _, id := range selected {
		if label := g.label(id); label != "文本" && (label != "" || g.nodes[id] == nil) {
			media = append(media, id)
		}
	}
	return uniqueOrderedIDs(media)
}

func dependencyMentionBoundary(suffix string) bool {
	if suffix == "" {
		return true
	}
	// ECMAScript \s (including FEFF, excluding NEL/0085), followed by the
	// punctuation accepted by hasMentionBoundary in canvas-node-generation.ts.
	return strings.ContainsRune(" \t\r\n\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff,.!?;:，。！？；：、)]}】）", []rune(suffix)[0])
}

func (g generationDependencyGraph) inputs(target, exclude string) []string {
	ids := []string{}
	for _, id := range g.incoming[target] {
		if id != exclude && g.label(id) != "" {
			ids = append(ids, id)
		}
	}
	return ids
}

func normalizeDependencyMentionAlias(token string) string {
	if !strings.HasPrefix(token, "@") {
		return token
	}
	body := token[1:]
	lower := strings.ToLower(body)
	switch {
	case strings.HasPrefix(lower, "image"):
		return "@图片" + body[5:]
	case strings.HasPrefix(lower, "video"):
		return "@视频" + body[5:]
	case strings.HasPrefix(lower, "audio"):
		return "@音频" + body[5:]
	case strings.HasPrefix(body, "图") && !strings.HasPrefix(body, "图片"):
		return "@图片" + strings.TrimPrefix(body, "图")
	default:
		return token
	}
}

func (g generationDependencyGraph) label(id string) string {
	node := g.nodes[id]
	meta := dependencyMetadata(node)
	if dependencyString(meta, "workflowKind") == "character" && dependencyString(meta, "characterAssetId") != "" {
		return entityRoleLabelForCategory(dependencyString(meta, "entityCategory"))
	}
	switch dependencyString(node, "type") {
	case "image", "colorgrade":
		return "图片"
	case "video":
		return "视频"
	case "audio":
		return "音频"
	case "drawing":
		return "绘图"
	case "media-conversion":
		state, _ := meta["mediaConversion"].(map[string]any)
		if dependencyString(state, "outputKind") == "video" {
			return "视频"
		}
		return "图片"
	case "text":
		if dependencyString(meta, "content") != "" || dependencyString(meta, "prompt") != "" {
			return "文本"
		}
	case "skill":
		if dependencyString(meta, "content") != "" || meta["skillSnapshot"] != nil {
			return "文本"
		}
	case "markdown", "html", "svg":
		if dependencyString(meta, "content") != "" {
			return "文本"
		}
	}
	return ""
}

func (g generationDependencyGraph) materialized(id string) bool {
	meta := dependencyMetadata(g.nodes[id])
	if lbl := g.label(id); lbl == "角色" || lbl == "场景" || lbl == "道具" {
		return true
	} // Character/environment/prop asset versions are hydrated by the existing asset boundary.
	switch dependencyString(g.nodes[id], "type") {
	case "drawing":
		return dependencyString(meta, "drawingId") != "" || dependencyString(meta, "drawingPreviewStorageKey") != "" || dependencyString(meta, "drawingPreviewUrl") != "" || dependencyString(meta, "storageKey") != ""
	case "media-conversion":
		state, _ := meta["mediaConversion"].(map[string]any)
		return dependencyString(state, "status") == "completed" && (dependencyString(state, "resultStorageKey") != "" || dependencyString(meta, "storageKey") != "")
	case "colorgrade":
		return dependencyString(meta, "storageKey") != "" || dependencyString(meta, "content") != "" || g.colorGradeSource(id) != ""
	case "audio":
		return dependencyString(meta, "content") != "" || dependencyString(meta, "storageKey") != "" || hasNodeProviderAssetURI(meta)
	default:
		return dependencyString(meta, "content") != "" || dependencyString(meta, "storageKey") != "" || hasNodeProviderAssetURI(meta) || g.label(id) == "文本"
	}
}

func (g generationDependencyGraph) ready(id string, visited map[string]bool) bool {
	if visited[id] || !g.materialized(id) {
		return false
	}
	visited[id] = true
	meta := dependencyMetadata(g.nodes[id])
	status, submission := dependencyString(meta, "taskStatus"), dependencyString(meta, "generationSubmissionState")
	if dependencyString(meta, "status") == "loading" || status == "queued" || status == "running" || submission == "submitting" || submission == "unknown" {
		return false
	}
	if submission == "accepted" && status != "succeeded" && status != "failed" && status != "cancelled" {
		return false
	}
	taskStage := dependencyString(meta, "taskStage")
	if meta["resourceReloadAvailable"] == true || taskStage == "submission_unknown" || taskStage == model.TaskStageRecoveryStopped {
		return false
	}
	switch dependencyString(meta, "generationErrorCode") {
	case "submission_uncertain", "results_missing", "canvas_conflict", "download_failed", "result_apply_failed":
		return false // A retained old result is not the new task's delivered output.
	}
	if dependencyString(g.nodes[id], "type") == "colorgrade" && dependencyString(meta, "storageKey") == "" && dependencyString(meta, "content") == "" {
		return g.ready(g.colorGradeSource(id), visited)
	}
	return true
}

func (g generationDependencyGraph) colorGradeSource(id string) string {
	for _, source := range g.incoming[id] {
		srcMeta := dependencyMetadata(g.nodes[source])
		if g.label(source) == "图片" && (dependencyString(srcMeta, "content") != "" || dependencyString(srcMeta, "storageKey") != "") {
			return source
		}
	}
	return ""
}

// resolveProductionReferenceMediaNode is the single source of truth mapping a
// local reference canvas node (image, video, audio, media-conversion, drawing,
// colorgrade) to its task input field and canonical owned resource ID.
func resolveProductionReferenceMediaNode(domain Domain, userID, canvasID string, node map[string]any) (string, string, error) {
	meta := dependencyMetadata(node)
	nodeType := strings.ToLower(strings.TrimSpace(dependencyString(node, "type")))
	firstResourceID := func(keys ...string) string {
		for _, k := range keys {
			if rid := assets.ResourceID(dependencyString(meta, k)); rid != "" {
				return rid
			}
		}
		return ""
	}
	switch nodeType {
	case "image", "video", "audio":
		rid := firstResourceID("storageKey", "content")
		if rid == "" {
			label := dependencyNodeLabel(dependencyString(node, "id"), node)
			if nodeHasExternalURLMedia(node) {
				return "", "", PreconditionFailed("generation_dependencies_not_ready", fmt.Sprintf("上游节点%s是未入库的外部链接，请先上传或保存到工作区资源后再生成", label), nil)
			}
			return "", "", PreconditionFailed("generation_dependencies_not_ready", fmt.Sprintf("上游参考节点%s尚未保存可用素材，请先生成或绑定本地资源后再生成", label), nil)
		}
		return mediaInputFieldForKind(nodeType), rid, nil
	case "media-conversion":
		state, _ := meta["mediaConversion"].(map[string]any)
		if dependencyString(state, "status") != "completed" {
			return "", "", PreconditionFailed("generation_dependencies_not_ready", fmt.Sprintf("媒体转换参考节点%s尚未完成", dependencyNodeLabel(dependencyString(node, "id"), node)), nil)
		}
		rid := assets.ResourceID(dependencyString(state, "resultStorageKey"))
		if rid == "" {
			rid = firstResourceID("storageKey", "content")
		}
		if rid == "" {
			return "", "", PreconditionFailed("generation_dependencies_not_ready", fmt.Sprintf("媒体转换参考节点%s尚未保存结果素材", dependencyNodeLabel(dependencyString(node, "id"), node)), nil)
		}
		if strings.EqualFold(strings.TrimSpace(dependencyString(state, "outputKind")), "video") {
			return "referenceVideos", rid, nil
		}
		return "referenceImages", rid, nil
	case "drawing":
		rid := ""
		if canvasID != "" {
			if drawingID := strings.TrimSpace(dependencyString(meta, "drawingId")); drawingID != "" {
				if reader, ok := domain.(CanvasDrawingReader); ok && reader != nil {
					if drawDoc, err := reader.UserCanvasDrawing(userID, canvasID, drawingID); err == nil {
						rid, _ = drawingDocumentResourceIDs(drawDoc)
					}
				}
			}
		}
		if rid == "" {
			rid = firstResourceID("drawingPreviewStorageKey", "drawingPreviewUrl", "storageKey", "content")
		}
		if rid == "" {
			return "", "", PreconditionFailed("generation_dependencies_not_ready", fmt.Sprintf("画板草图节点%s尚未保存预览图，请先在画布编辑并保存画板内容后再生成", dependencyNodeLabel(dependencyString(node, "id"), node)), nil)
		}
		return "referenceImages", rid, nil
	case "colorgrade":
		rid := firstResourceID("storageKey", "content")
		if rid == "" {
			return "", "", PreconditionFailed("generation_dependencies_not_ready", fmt.Sprintf("调色节点%s尚未保存为静态成图，请先在画布保存调色结果后再由助手提交生成", dependencyNodeLabel(dependencyString(node, "id"), node)), nil)
		}
		return "referenceImages", rid, nil
	default:
		return "", "", InvalidArg("unsupported_reference", "本次制作只支持已保存的图片、视频和声音参考")
	}
}

func dependencyNodeLabel(id string, node map[string]any) string {
	title := strings.TrimSpace(dependencyString(node, "title"))
	id = strings.TrimSpace(id)
	switch {
	case title != "" && id != "":
		return fmt.Sprintf("「%s」(%s)", title, id)
	case title != "":
		return fmt.Sprintf("「%s」", title)
	case id != "":
		return "(" + id + ")"
	default:
		return ""
	}
}

func withUnreadyDependencyDetails(err error, blockedNodeID, unreadyNodeID string) error {
	if err == nil {
		return nil
	}
	opErr := AsError(err)
	if opErr == nil || opErr.Reason != "generation_dependencies_not_ready" || opErr.Details != nil {
		return err
	}
	opErr.Details = map[string]any{
		"blockedNodeIds": []string{blockedNodeID},
		"unreadyNodeIds": []string{unreadyNodeID},
	}
	return opErr
}

// validateProductionReferenceMediaReady verifies before paid approval/submission
// that every reference node (including entity cards, providerAsset nodes, and
// CanvasDrawing-backed drawings) resolves to owned, ready media using the same
// resolution rules as AppendProductionReferenceMedia.
func validateProductionReferenceMediaReady(domain Domain, userID, canvasID string, targets []GenerationTarget, nodes map[string]map[string]any) error {
	for _, target := range targets {
		for _, refID := range target.ReferenceNodeIDs {
			node := nodes[refID]
			meta := dependencyMetadata(node)
			if dependencyString(meta, "workflowKind") == "character" && strings.TrimSpace(dependencyString(meta, "characterAssetId")) != "" {
				if err := validateEntityCardReferenceReady(domain, userID, target, node); err != nil {
					return withUnreadyDependencyDetails(err, target.NodeID, refID)
				}
				continue
			}
			if _, _, matched, err := BuildNodeProviderAssetMediaItem(refID, node); matched {
				if err != nil {
					return withUnreadyDependencyDetails(err, target.NodeID, refID)
				}
				continue
			}
			_, resourceID, err := resolveProductionReferenceMediaNode(domain, userID, canvasID, node)
			if err != nil {
				return withUnreadyDependencyDetails(err, target.NodeID, refID)
			}
			if domain != nil {
				resource, resErr := domain.OwnedReadyResource(userID, resourceID)
				if resErr != nil || resource == nil || resource.UserID != userID || resource.Status != model.ResourceStatusReady {
					return withUnreadyDependencyDetails(PreconditionFailed("generation_dependencies_not_ready", fmt.Sprintf("上游参考节点%s的素材尚未就绪或不属于当前工作区", dependencyNodeLabel(refID, node)), nil), target.NodeID, refID)
				}
			}
		}
	}
	return nil
}

func dependencyMetadata(node map[string]any) map[string]any {
	meta, _ := node["metadata"].(map[string]any)
	return meta
}
func dependencyString(object map[string]any, key string) string {
	value, _ := object[key].(string)
	return value
}
