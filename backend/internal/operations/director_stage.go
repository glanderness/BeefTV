package operations

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/director"
)

func registerDirectorStageOps(r *Registry) {
	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "director.stage.create",
		Category:        "canvas",
		Summary:         "创建或重置 3D 导演片场节点（支持 7 套内置片场模板，或传参考图用云端 DA3 / 本地免费深度重建 3D 空间）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string","description":"目标画布 ID"},` +
			`"nodeId":{"type":"string","description":"可选；传入已有 director 节点 ID 则原地更新/重建，省略则新建节点"},` +
			`"title":{"type":"string","description":"片场名称（默认：3D 导演片场）"},` +
			`"templateId":{"type":"string","enum":["empty_studio","living_room","street_alley","city_crosswalk","cafe_interior","corridor","rooftop_plaza"],"description":"内置 3D 片场模板"},` +
			`"sourceImageNodeId":{"type":"string","description":"可选；引用画布上的图片节点作为实景参考并自动重建 3D 空间"},` +
			`"imageResourceId":{"type":"string","description":"可选；直接指定参考图片资源 ID 重建 3D 空间"},` +
			`"engine":{"type":"string","enum":["cloud","local"],"description":"3D 重建引擎：cloud（默认 BeefTV 云端 DA3）或 local（本机免费深度网格）"},` +
			`"actorStyle":{"type":"string","enum":["capsule","mannequin"],"description":"角色白模形态：capsule（默认，中性浅灰头球+分色胶囊，运镜/追逐/群戏/常规预演推荐，不干扰真人肢体力学）或 mannequin（分色高幅人形，需固定手脚肢体轮廓时可选）"},` +
			`"aspectRatio":{"type":"string","description":"画幅比例，如 16:9 或 9:16"},` +
			`"lightingMood":{"type":"string","description":"灯光氛围描述"},` +
			`"expectedRevision":{"type":"integer","description":"当前画布 revision"}` +
			`},"required":["canvasId","expectedRevision"]}`),
		Handler: opDirectorStageCreate,
	})

	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "director.cast.block",
		Category:        "canvas",
		Summary:         "在 3D 导演片场内声明式增删/调整角色站位、朝向、动作姿态与道具，自动贴地并防止穿模重叠",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string"},` +
			`"nodeId":{"type":"string","description":"目标 3D 导演片场节点 ID"},` +
			`"expectedRevision":{"type":"integer"},` +
			`"actions":{"type":"array","minItems":1,"items":{"type":"object","properties":{` +
			`"op":{"type":"string","enum":["add_actor","update_actor","remove_actor","add_prop","remove_prop"]},` +
			`"actorId":{"type":"string"},` +
			`"name":{"type":"string"},` +
			`"characterNodeId":{"type":"string"},` +
			`"colorTag":{"type":"string","enum":["red","blue","amber","emerald","violet","slate"]},` +
			`"bodyPreset":{"type":"string"},` +
			`"pose":{"type":"string"},` +
			`"slot":{"type":"string","description":"语义站位槽：center、left、right、foreground/front_center、left_foreground/front_left、right_foreground/front_right、background/back_center、left_background/back_left、right_background/back_right、over_shoulder_left、over_shoulder_right、left_of:<id>、right_of:<id>、beside:<id>、behind:<id>、in_front_of:<id>、opposite:<id>"},` +
			`"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},` +
			`"elevationM":{"type":"number"},` +
			`"facing":{"type":"string","description":"朝向：camera、left、right 或 actor:<id>"},` +
			`"moveTo":{"type":"object","properties":{"slot":{"type":"string"},"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"startSec":{"type":"number"},"endSec":{"type":"number"},"style":{"type":"string"},"peakHeightM":{"type":"number"},"elevationM":{"type":"number"}}},` +
			`"waypoints":{"type":"array","items":{"type":"object","properties":{"slot":{"type":"string"},"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"startSec":{"type":"number"},"endSec":{"type":"number"},"style":{"type":"string"},"peakHeightM":{"type":"number"},"elevationM":{"type":"number"}}}},` +
			`"propId":{"type":"string"},` +
			`"preset":{"type":"string"},` +
			`"shape":{"type":"string","enum":["box","cylinder","sphere","cone","plane"]},` +
			`"color":{"type":"string"},` +
			`"scale":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},` +
			`"glbResourceId":{"type":"string"},` +
			`"clearProps":{"type":"boolean"},` +
			`"rotationY":{"type":"number"}` +
			`},"required":["op"]}}` +
			`},"required":["canvasId","nodeId","actions","expectedRevision"]}`),
		Handler: opDirectorCastBlock,
	})

	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "director.camera.direct",
		Category:        "canvas",
		Summary:         "在 3D 导演片场中设置/新增镜头机位、景别、焦段与 24fps 运镜轨迹，并编译首帧与视频提示词",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string"},` +
			`"nodeId":{"type":"string"},` +
			`"expectedRevision":{"type":"integer"},` +
			`"shotId":{"type":"string","description":"镜头 ID（已有则更新，新 ID 则新增；省略则更新当前镜头）"},` +
			`"name":{"type":"string"},` +
			`"shotSize":{"type":"string","enum":["extreme_wide","wide","full","medium","medium_close","close_up","extreme_close_up"]},` +
			`"angle":{"type":"string","enum":["eye_level","low_angle","high_angle","over_shoulder","dutch","bird_eye","rear_chase","low_side_track"]},` +
			`"cameraMove":{"type":"string","enum":["static","dolly_in","dolly_out","truck_left","truck_right","orbit_left","orbit_right","orbit_180","orbit_360","crane_up","crane_down","handheld","push_to_closeup","rear_chase","low_side_track","dolly_zoom","whip_pan","fpv_dive"]},` +
			`"followSubject":{"type":"boolean"},` +
			`"cameraOverride":{"type":"object","properties":{"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"target":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"fovDeg":{"type":"number"}}},` +
			`"cameraKeyframes":{"type":"array","items":{"type":"object","properties":{"timeSec":{"type":"number"},"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"target":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"fovDeg":{"type":"number"},"rollDeg":{"type":"number"},"easing":{"type":"string","enum":["linear","ease_in_out","ease_in","ease_out","snap"]}}}},` +
			`"focalLengthMm":{"type":"number"},` +
			`"durationSec":{"type":"number"},` +
			`"subjectId":{"type":"string"},` +
			`"overShoulderActorId":{"type":"string"},` +
			`"notes":{"type":"string"}` +
			`},"required":["canvasId","nodeId","expectedRevision"]}`),
		Handler: opDirectorCameraDirect,
	})

	r.Register(Op{
		AssistantCanvas: true,
		ReadOnly:        true,
		ReplaySafe:      true,
		ID:              "director.stage.inspect",
		Category:        "canvas",
		Summary:         "检视 3D 导演片场当前构图与穿模风险，返回 4 宫格视口接触图（无界面时回退俯视 SVG 走位图）与机位自检",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string"},` +
			`"nodeId":{"type":"string"},` +
			`"shotId":{"type":"string"}` +
			`},"required":["canvasId","nodeId"]}`),
		Handler: opDirectorStageInspect,
	})

	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "director.export.pack",
		Category:        "canvas",
		Summary:         "从 3D 导演片场分列导出首帧图、尾帧图与 24fps 白模参考，自动创建「精修首帧 → 电影成片」草稿并套入带标题分组框（不自动发起付费生成）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string"},` +
			`"nodeId":{"type":"string"},` +
			`"shotId":{"type":"string","description":"镜头 ID，传 all 或配合 sequence=true 可导出多镜头连贯长片"},` +
			`"sequence":{"type":"boolean"},` +
			`"expectedRevision":{"type":"integer"}` +
			`},"required":["canvasId","nodeId","expectedRevision"]}`),
		Handler: opDirectorExportPack,
	})

	r.Register(Op{
		AssistantCanvas:   true,
		ReplaySafe:        false,
		SubmitsGeneration: true,
		ID:                "director.prop.generate_3d",
		Category:          "canvas",
		Summary:           "调用云端 3D 生成高精度 GLB 道具并自动归一化贴地挂载到导演片场（支持混元 hy-3d-3.6-flash / hy-3d-3.6 文生或图生，以及豆包 doubao-seed3d-3.0 图生专精与低价白模）",
		Scope:             ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string"},` +
			`"nodeId":{"type":"string"},` +
			`"propName":{"type":"string","description":"道具显示名称"},` +
			`"model":{"type":"string","enum":["hy-3d-3.6-flash","hy-3d-3.6","doubao-seed3d-3.0"],"description":"云端 3D 模型：hy-3d-3.6-flash（默认，文生/图生）、hy-3d-3.6（高精文生/图生）或 doubao-seed3d-3.0（图生 3D 专精，支持白模与 4K/8K PBR）"},` +
			`"prompt":{"type":"string","description":"道具文字描述（仅混元 3D 支持；doubao-seed3d-3.0 须传参考图）"},` +
			`"sourceImageNodeId":{"type":"string","description":"可选；引用画布上的图片节点作为参考图"},` +
			`"imageResourceId":{"type":"string","description":"可选；直接指定参考图片资源 ID"},` +
			`"enablePbr":{"type":"boolean","description":"是否开启 PBR 材质贴图（混元默认 false；Seed3D 3.0 设为 false 仅生成低价白模）"},` +
			`"geometryQuality":{"type":"string","enum":["low","medium","high","xhigh","ultra"],"description":"doubao-seed3d-3.0 专用几何精细度（默认 low）"},` +
			`"textureResolution":{"type":"string","enum":["4k","8k"],"description":"doubao-seed3d-3.0 专用 PBR 贴图分辨率（默认 4k）"},` +
			`"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3,"description":"道具落地坐标 [x, y, z]，y 默认贴地"},` +
			`"scale":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3,"description":"缩放比例 [sx, sy, sz]"},` +
			`"rotationY":{"type":"number","description":"绕 Y 轴旋转角度（度）"},` +
			`"expectedRevision":{"type":"integer"}` +
			`},"required":["canvasId","nodeId","expectedRevision"]}`),
		Handler: opDirectorPropGenerate3D,
	})
}

func opDirectorStageCreate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID          string `json:"canvasId"`
		NodeID            string `json:"nodeId"`
		Title             string `json:"title"`
		TemplateID        string `json:"templateId"`
		SourceImageNodeID string `json:"sourceImageNodeId"`
		ImageResourceID   string `json:"imageResourceId"`
		Engine            string `json:"engine"`
		ActorStyle        string `json:"actorStyle"`
		AspectRatio       string `json:"aspectRatio"`
		LightingMood      string `json:"lightingMood"`
		ExpectedRevision  *int64 `json:"expectedRevision"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	if args.ExpectedRevision == nil {
		return nil, InvalidArg("invalid_params", "expectedRevision 必填")
	}
	expectedRev := *args.ExpectedRevision

	doc, docRev, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	if expectedRev != docRev {
		return nil, Conflict("revision_conflict", "画布已更新，请重新读取 revision 后重试", map[string]any{"currentRevision": docRev})
	}

	targetNodeID := strings.TrimSpace(args.NodeID)
	var spec director.DirectorStageSpec
	if targetNodeID != "" {
		node := findMapNode(doc, targetNodeID)
		if node == nil {
			return nil, NotFound("node_not_found", "找不到目标 3D 导演片场节点: "+targetNodeID)
		}
		if err := validateEditableDirectorNode(node); err != nil {
			return nil, err
		}
		spec = decodeNodeDirectorSpec(node, args.Title)
	} else {
		spec = director.DefaultStageSpec(args.Title)
	}
	if strings.TrimSpace(args.Title) != "" {
		spec.Title = strings.TrimSpace(args.Title)
	}
	if strings.TrimSpace(args.AspectRatio) != "" {
		spec.AspectRatio = strings.TrimSpace(args.AspectRatio)
	}
	if strings.TrimSpace(args.LightingMood) != "" {
		spec.Stage.LightingMood = strings.TrimSpace(args.LightingMood)
	}
	if strings.TrimSpace(args.ActorStyle) != "" {
		spec.Stage.ActorStyle = strings.TrimSpace(args.ActorStyle)
	}
	sourceResID := strings.TrimSpace(args.ImageResourceID)
	sourceURL := ""
	sourceTitle := ""
	if srcNodeID := strings.TrimSpace(args.SourceImageNodeID); srcNodeID != "" {
		srcNode := findMapNode(doc, srcNodeID)
		if srcNode == nil {
			return nil, NotFound("source_node_not_found", "找不到参考图片节点: "+srcNodeID)
		}
		sourceResID, sourceURL = extractNodeResourceRef(srcNode)
		sourceTitle, _ = srcNode["title"].(string)
		spec.Stage.SourceImageNodeID = srcNodeID
		spec.Stage.SourceImageTitle = sourceTitle
	}
	if strings.TrimSpace(args.TemplateID) != "" {
		spec.Stage.TemplateID = strings.TrimSpace(args.TemplateID)
		if sourceResID == "" && sourceURL == "" {
			spec.Stage.Kind = director.StageKindTemplate
			spec.ApplyTemplateProps(args.TemplateID)
		}
	}

	var recRes *director.ReconstructResult
	if sourceResID != "" || sourceURL != "" {
		if ctx.DirectorReconstructor == nil {
			return nil, newError(CodeInternal, "reconstructor_unavailable", "片场 3D 重建服务未挂载", nil)
		}
		mode := strings.TrimSpace(args.Engine)
		if mode == "" {
			mode = director.ReconstructCloud
		}
		res, recErr := ctx.DirectorReconstructor.Reconstruct(ctx.Context, director.ReconstructRequest{
			UserID:          ctx.UserID,
			Mode:            mode,
			ImageResourceID: sourceResID,
			ImageURL:        sourceURL,
		})
		if recErr != nil {
			return nil, InvalidArg("director_reconstruct_failed", recErr.Error())
		}
		recRes = &res
		spec.Stage.ApplyReconstruction(res)
	}
	spec.Normalize()

	// Reload latest canvas revision after potentially slow cloud 3D reconstruction so concurrent edits are preserved.
	if recRes != nil {
		var reloadErr error
		doc, docRev, reloadErr = loadCanvasMapForDirector(ctx, args.CanvasID)
		if reloadErr != nil {
			return nil, reloadErr
		}
		if targetNodeID != "" {
			latestNode := findMapNode(doc, targetNodeID)
			if latestNode == nil {
				return nil, NotFound("node_not_found", "重建完成时目标 3D 导演片场节点已不存在: "+targetNodeID)
			}
			if err := validateEditableDirectorNode(latestNode); err != nil {
				return nil, err
			}
			merged := decodeNodeDirectorSpec(latestNode, args.Title)
			if strings.TrimSpace(args.Title) != "" {
				merged.Title = strings.TrimSpace(args.Title)
			}
			if strings.TrimSpace(args.AspectRatio) != "" {
				merged.AspectRatio = strings.TrimSpace(args.AspectRatio)
			}
			if strings.TrimSpace(args.LightingMood) != "" {
				merged.Stage.LightingMood = strings.TrimSpace(args.LightingMood)
			}
			if strings.TrimSpace(args.ActorStyle) != "" {
				merged.Stage.ActorStyle = strings.TrimSpace(args.ActorStyle)
			}
			if strings.TrimSpace(args.SourceImageNodeID) != "" {
				merged.Stage.SourceImageNodeID = strings.TrimSpace(args.SourceImageNodeID)
				merged.Stage.SourceImageTitle = sourceTitle
			}
			merged.Stage.ApplyReconstruction(*recRes)
			merged.Normalize()
			spec = merged
		}
	}

	if targetNodeID == "" {
		baseTitle := spec.Title
		if baseTitle == "" {
			baseTitle = "3D 导演片场"
		}
		title := uniqueCanvasNodeTitle(doc, baseTitle)
		spec.Title = title
		sum, created, err := ctx.Domain.CreateUserCanvasNodes(ctx.UserID, args.CanvasID, []canvas.NodeDraft{{Title: title, Type: "director"}}, docRev)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if len(created) == 0 {
			return nil, newError(CodeInternal, "create_failed", "未能创建 3D 导演片场节点", nil)
		}
		targetNodeID = created[0].ID
		docRev = sum.Revision
		doc, docRev, err = loadCanvasMapForDirector(ctx, args.CanvasID)
		if err != nil {
			return nil, err
		}
	}

	node := findMapNode(doc, targetNodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "创建后未找到片场节点")
	}
	if strings.TrimSpace(args.NodeID) == "" {
		node["width"] = 340
		node["height"] = 280
		if srcNode := findMapNode(doc, args.SourceImageNodeID); srcNode != nil {
			if posMap, ok := srcNode["position"].(map[string]any); ok {
				srcX, _ := posMap["x"].(float64)
				srcY, _ := posMap["y"].(float64)
				srcW, _ := srcNode["width"].(float64)
				if srcW <= 0 {
					srcW = 320
				}
				node["position"] = map[string]any{"x": srcX + srcW + 100, "y": srcY}
			}
		}
	}
	setNodeDirectorSpec(node, spec)
	patch := canvas.DocumentPatch{
		BaseRevision: docRev,
		UpsertNodes:  []map[string]any{node},
	}
	if srcID := strings.TrimSpace(args.SourceImageNodeID); srcID != "" {
		patch.UpsertConnections = []map[string]any{{
			"id":         fmt.Sprintf("edge-%s-%s", srcID, targetNodeID),
			"fromNodeId": srcID,
			"toNodeId":   targetNodeID,
		}}
	}
	saved, err := ctx.Domain.PatchUserCanvasDocument(ctx.UserID, args.CanvasID, patch)
	if err != nil {
		return nil, mapDomainError(err)
	}
	compiled := director.Compile(spec, spec.ActiveShotID)
	return map[string]any{
		"canvasId": args.CanvasID,
		"nodeId":   targetNodeID,
		"revision": saved.Summary.Revision,
		"stage":    spec.Stage,
		"spec":     spec,
		"compiled": compiled,
	}, nil
}

func validateEditableDirectorNode(node map[string]any) error {
	if err := director.ValidateDirectorNodeMap(node); err != nil {
		if errors.Is(err, director.ErrLegacyDirectorNode) {
			return InvalidArg("legacy_director_readonly", err.Error())
		}
		return InvalidArg("invalid_node_type", err.Error())
	}
	return nil
}

func uniqueCanvasNodeTitle(doc map[string]any, base string) string {
	trimmed := strings.TrimSpace(base)
	if trimmed == "" {
		trimmed = "节点"
	}
	used := map[string]struct{}{}
	if rawNodes, ok := doc["nodes"].([]any); ok {
		for _, item := range rawNodes {
			if n, ok := item.(map[string]any); ok {
				if title, _ := n["title"].(string); strings.TrimSpace(title) != "" {
					used[strings.TrimSpace(title)] = struct{}{}
				}
			}
		}
	}
	if _, exists := used[trimmed]; !exists {
		return trimmed
	}
	for i := 2; i < 1000; i++ {
		cand := fmt.Sprintf("%s %d", trimmed, i)
		if _, exists := used[cand]; !exists {
			return cand
		}
	}
	return fmt.Sprintf("%s-%d", trimmed, len(used)+1)
}

func loadCanvasMapForDirector(ctx *Context, canvasID string) (map[string]any, int64, error) {
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
	if err != nil {
		return nil, 0, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil || doc == nil {
		return nil, 0, errors.New("画布数据格式无效")
	}
	return doc, canvasRevision(doc), nil
}

func findMapNode(doc map[string]any, nodeID string) map[string]any {
	target := strings.TrimSpace(nodeID)
	if doc == nil || target == "" {
		return nil
	}
	for _, item := range canvasNodes(doc) {
		node, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := node["id"].(string); id == target {
			return node
		}
	}
	return nil
}

func findCastIndex(cast []director.CastMember, id string) int {
	target := strings.TrimSpace(id)
	for i, m := range cast {
		if m.ID == target {
			return i
		}
	}
	return -1
}

func decodeNodeDirectorSpec(node map[string]any, fallbackTitle string) director.DirectorStageSpec {
	return director.SpecFromNodeMap(node, fallbackTitle)
}

func setNodeDirectorSpec(node map[string]any, spec director.DirectorStageSpec) {
	director.WriteSpecToNodeMap(node, spec)
}

func extractNodeResourceRef(node map[string]any) (resourceID string, url string) {
	return director.ExtractNodeResourceRef(node)
}
