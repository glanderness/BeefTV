package operations

import (
	"bytes"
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
		Summary:         "创建或重置 3D 导演片场节点（支持 6 套内置片场模板，或传参考图用云端 DA3 / 本地免费深度重建 3D 空间）",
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
			`"slot":{"type":"string","description":"语义站位槽，如 center、left_foreground、right_background、behind:actor_1"},` +
			`"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},` +
			`"facing":{"type":"string","description":"朝向：camera、left、right 或 actor:<id>"},` +
			`"moveTo":{"type":"object","properties":{"slot":{"type":"string"},"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"startSec":{"type":"number"},"endSec":{"type":"number"},"style":{"type":"string"}}},` +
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
			`"cameraMove":{"type":"string","enum":["static","dolly_in","dolly_out","truck_left","truck_right","orbit_left","orbit_right","orbit_180","crane_up","crane_down","handheld","push_to_closeup","rear_chase","low_side_track"]},` +
			`"followSubject":{"type":"boolean"},` +
			`"cameraOverride":{"type":"object","properties":{"position":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"target":{"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3},"fovDeg":{"type":"number"}}},` +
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
		Summary:         "从 3D 导演片场导出首帧与 24fps 白模运镜参考，并自动在画布创建「精修高清首帧」与「电影成片」草稿连线（不自动发起付费生成）",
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
		AssistantCanvas: true,
		ReplaySafe:      false,
		ID:              "director.prop.generate_3d",
		Category:        "canvas",
		Summary:         "调用云端混元 3D（默认 hy-3d-3.6-flash ¥1.20–¥3.60/次，可选 hy-3d-3.6 ¥3.00–¥7.80/次）生成高精度 3D GLB 道具并挂载到导演片场",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string"},` +
			`"nodeId":{"type":"string"},` +
			`"propName":{"type":"string","description":"道具显示名称"},` +
			`"model":{"type":"string","enum":["hy-3d-3.6-flash","hy-3d-3.6"],"description":"混元 3D 模型，默认 hy-3d-3.6-flash"},` +
			`"prompt":{"type":"string","description":"道具文字描述（与 sourceImageNodeId / imageResourceId 至少提供一项）"},` +
			`"sourceImageNodeId":{"type":"string","description":"可选；引用画布上的图片节点作为参考图"},` +
			`"imageResourceId":{"type":"string","description":"可选；直接指定参考图片资源 ID"},` +
			`"enablePbr":{"type":"boolean","description":"是否开启 PBR 材质（默认 false）"},` +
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
	expectedRev := int64(0)
	if args.ExpectedRevision != nil {
		expectedRev = *args.ExpectedRevision
	}

	doc, docRev, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	if args.ExpectedRevision != nil && expectedRev != docRev {
		return nil, Conflict("revision_conflict", "画布已更新，请重新读取 revision 后重试", map[string]any{"currentRevision": docRev})
	}

	targetNodeID := strings.TrimSpace(args.NodeID)
	var spec director.DirectorStageSpec
	if targetNodeID != "" {
		node := findMapNode(doc, targetNodeID)
		if node == nil {
			return nil, NotFound("node_not_found", "找不到目标 3D 导演片场节点: "+targetNodeID)
		}
		if nt, _ := node["type"].(string); nt != "director" {
			return nil, InvalidArg("invalid_node_type", "目标节点不是 3D 导演片场节点")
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

	if sourceResID != "" || sourceURL != "" {
		if ctx.DirectorReconstructor == nil {
			return nil, newError(CodeInternal, "reconstructor_unavailable", "片场 3D 重建服务未挂载", nil)
		}
		mode := strings.TrimSpace(args.Engine)
		if mode == "" {
			mode = director.ReconstructCloud
		}
		recRes, recErr := ctx.DirectorReconstructor.Reconstruct(ctx.Context, director.ReconstructRequest{
			UserID:          ctx.UserID,
			Mode:            mode,
			ImageResourceID: sourceResID,
			ImageURL:        sourceURL,
		})
		if recErr != nil {
			return nil, InvalidArg("director_reconstruct_failed", recErr.Error())
		}
		spec.Stage.ApplyReconstruction(recRes)
	}
	spec.Normalize()

	if targetNodeID == "" {
		title := spec.Title
		if title == "" {
			title = "3D 导演片场"
		}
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

func opDirectorCastBlock(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string `json:"canvasId"`
		NodeID           string `json:"nodeId"`
		ExpectedRevision int64  `json:"expectedRevision"`
		Actions          []struct {
			Op              string         `json:"op"`
			ActorID         string         `json:"actorId"`
			Name            string         `json:"name"`
			CharacterNodeID string         `json:"characterNodeId"`
			ColorTag        string         `json:"colorTag"`
			BodyPreset      string         `json:"bodyPreset"`
			Pose            string         `json:"pose"`
			Slot            string         `json:"slot"`
			Position        *director.Vec3 `json:"position"`
			Facing          string         `json:"facing"`
			MoveTo          *struct {
				Slot     string         `json:"slot"`
				Position *director.Vec3 `json:"position"`
				StartSec float64        `json:"startSec"`
				EndSec   float64        `json:"endSec"`
				Style    string         `json:"style"`
			} `json:"moveTo"`
			PropID        string         `json:"propId"`
			Preset        string         `json:"preset"`
			Shape         string         `json:"shape"`
			Color         string         `json:"color"`
			Scale         *director.Vec3 `json:"scale"`
			GLBResourceID string         `json:"glbResourceId"`
			ClearProps    bool           `json:"clearProps"`
			RotationY     float64        `json:"rotationY"`
		} `json:"actions"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" || len(args.Actions) == 0 {
		return nil, InvalidArg("invalid_params", "canvasId、nodeId 与 actions 必填")
	}
	doc, docRev, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	if args.ExpectedRevision != docRev {
		return nil, Conflict("revision_conflict", "画布已更新，请刷新 revision", map[string]any{"currentRevision": docRev})
	}
	node := findMapNode(doc, args.NodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "找不到目标 3D 导演片场节点")
	}
	spec := decodeNodeDirectorSpec(node, "")

	for _, act := range args.Actions {
		switch act.Op {
		case "add_actor":
			id := strings.TrimSpace(act.ActorID)
			if id == "" {
				id = fmt.Sprintf("actor_%d", len(spec.Cast)+1)
			}
			pos := director.Vec3{0, 0, 0}
			if act.Position != nil {
				pos = *act.Position
			} else if strings.TrimSpace(act.Slot) != "" {
				if slotPos, ok := director.ResolvePlacementSlot(act.Slot, spec.Cast); ok {
					pos = slotPos
				}
			}
			pos[1] = 0
			colorTag := strings.TrimSpace(act.ColorTag)
			if colorTag == "" {
				colorTag = director.ValidColorTags[len(spec.Cast)%len(director.ValidColorTags)]
			}
			member := director.CastMember{
				ID:              id,
				Name:            strings.TrimSpace(act.Name),
				CharacterNodeID: strings.TrimSpace(act.CharacterNodeID),
				ColorTag:        colorTag,
				BodyPreset:      strings.TrimSpace(act.BodyPreset),
				Position:        pos,
				Facing:          strings.TrimSpace(act.Facing),
				Pose:            strings.TrimSpace(act.Pose),
			}
			if act.MoveTo != nil {
				mPos := pos
				if act.MoveTo.Position != nil {
					mPos = *act.MoveTo.Position
				} else if act.MoveTo.Slot != "" {
					if slotPos, ok := director.ResolvePlacementSlot(act.MoveTo.Slot, spec.Cast); ok {
						mPos = slotPos
					}
				}
				mPos[1] = 0
				member.MoveTo = &director.CastMove{
					Position: mPos, StartSec: act.MoveTo.StartSec, EndSec: act.MoveTo.EndSec, Style: act.MoveTo.Style,
				}
			}
			spec.Cast = append(spec.Cast, member)
		case "update_actor":
			idx := findCastIndex(spec.Cast, act.ActorID)
			if idx < 0 {
				return nil, NotFound("actor_not_found", "找不到角色: "+act.ActorID)
			}
			m := spec.Cast[idx]
			if strings.TrimSpace(act.Name) != "" {
				m.Name = strings.TrimSpace(act.Name)
			}
			if strings.TrimSpace(act.Pose) != "" {
				m.Pose = strings.TrimSpace(act.Pose)
			}
			if strings.TrimSpace(act.Facing) != "" {
				m.Facing = strings.TrimSpace(act.Facing)
			}
			if strings.TrimSpace(act.ColorTag) != "" {
				m.ColorTag = strings.TrimSpace(act.ColorTag)
			}
			if act.Position != nil {
				m.Position = director.Vec3{act.Position[0], 0, act.Position[2]}
			} else if strings.TrimSpace(act.Slot) != "" {
				if p, ok := director.ResolvePlacementSlot(act.Slot, spec.Cast); ok {
					m.Position = director.Vec3{p[0], 0, p[2]}
				}
			}
			if act.MoveTo != nil {
				mPos := m.Position
				if act.MoveTo.Position != nil {
					mPos = *act.MoveTo.Position
				} else if act.MoveTo.Slot != "" {
					if slotPos, ok := director.ResolvePlacementSlot(act.MoveTo.Slot, spec.Cast); ok {
						mPos = slotPos
					}
				}
				mPos[1] = 0
				m.MoveTo = &director.CastMove{
					Position: mPos, StartSec: act.MoveTo.StartSec, EndSec: act.MoveTo.EndSec, Style: act.MoveTo.Style,
				}
			}
			spec.Cast[idx] = m
		case "remove_actor":
			idx := findCastIndex(spec.Cast, act.ActorID)
			if idx >= 0 {
				spec.Cast = append(spec.Cast[:idx], spec.Cast[idx+1:]...)
			}
		case "add_prop":
			if act.ClearProps {
				spec.Props = nil
			}
			id := strings.TrimSpace(act.PropID)
			if id == "" {
				id = fmt.Sprintf("prop_%d", len(spec.Props)+1)
			}
			pos := director.Vec3{0, 0, 0}
			if act.Position != nil {
				pos = *act.Position
			} else if strings.TrimSpace(act.Slot) != "" {
				if slotPos, ok := director.ResolvePlacementSlot(act.Slot, spec.Cast); ok {
					pos = slotPos
				}
			}
			if pos[1] < 0 {
				pos[1] = 0
			}
			sc := director.Vec3{1, 1, 1}
			if act.Scale != nil {
				sc = *act.Scale
			}
			spec.Props = append(spec.Props, director.StageProp{
				ID: id, Name: strings.TrimSpace(act.Name), Preset: strings.TrimSpace(act.Preset),
				Shape: strings.TrimSpace(act.Shape), Color: strings.TrimSpace(act.Color),
				Position: pos, RotationY: act.RotationY, Scale: sc, GLBResourceID: strings.TrimSpace(act.GLBResourceID),
			})
		case "remove_prop":
			for i, p := range spec.Props {
				if p.ID == strings.TrimSpace(act.PropID) {
					spec.Props = append(spec.Props[:i], spec.Props[i+1:]...)
					break
				}
			}
		default:
			return nil, InvalidArg("invalid_op", "不支持的走位操作: "+act.Op)
		}
	}

	spec.Normalize()
	compiled := director.Compile(spec, spec.ActiveShotID)
	setNodeDirectorSpec(node, spec)
	saved, err := ctx.Domain.PatchUserCanvasDocument(ctx.UserID, args.CanvasID, canvas.DocumentPatch{
		BaseRevision: docRev,
		UpsertNodes:  []map[string]any{node},
	})
	if err != nil {
		return nil, mapDomainError(err)
	}
	return map[string]any{
		"canvasId":     args.CanvasID,
		"nodeId":       args.NodeID,
		"revision":     saved.Summary.Revision,
		"cast":         spec.Cast,
		"compiledCast": compiled.Cast,
		"warnings":     compiled.Warnings,
	}, nil
}

func opDirectorCameraDirect(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID            string                   `json:"canvasId"`
		NodeID              string                   `json:"nodeId"`
		ExpectedRevision    int64                    `json:"expectedRevision"`
		ShotID              string                   `json:"shotId"`
		Name                string                   `json:"name"`
		ShotSize            string                   `json:"shotSize"`
		Angle               string                   `json:"angle"`
		CameraMove          string                   `json:"cameraMove"`
		FocalLengthMm       *float64                 `json:"focalLengthMm"`
		DurationSec         *float64                 `json:"durationSec"`
		SubjectID           string                   `json:"subjectId"`
		OverShoulderActorID string                   `json:"overShoulderActorId"`
		FollowSubject       *bool                    `json:"followSubject"`
		CameraOverride      *director.CameraOverride `json:"cameraOverride"`
		Notes               string                   `json:"notes"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 与 nodeId 必填")
	}
	doc, docRev, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	if args.ExpectedRevision != docRev {
		return nil, Conflict("revision_conflict", "画布已更新，请刷新 revision", map[string]any{"currentRevision": docRev})
	}
	node := findMapNode(doc, args.NodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "找不到目标 3D 导演片场节点")
	}
	spec := decodeNodeDirectorSpec(node, "")

	shotID := strings.TrimSpace(args.ShotID)
	if shotID == "" {
		shotID = spec.ActiveShotID
	}
	if shotID == "" {
		shotID = "shot_1"
	}
	targetIdx := -1
	for i := range spec.Shots {
		if spec.Shots[i].ID == shotID {
			targetIdx = i
			break
		}
	}
	var shot director.DirectorShot
	if targetIdx >= 0 {
		shot = spec.Shots[targetIdx]
	} else {
		shot = director.DirectorShot{
			ID: shotID, Name: fmt.Sprintf("镜头 %d", len(spec.Shots)+1),
			DurationSec: director.DefaultDurationSec, FPS: director.DefaultFPS,
			ShotSize: "medium", Angle: "eye_level", CameraMove: "static", FocalLengthMm: director.DefaultFocalMM,
		}
	}
	if strings.TrimSpace(args.Name) != "" {
		shot.Name = strings.TrimSpace(args.Name)
	}
	if strings.TrimSpace(args.ShotSize) != "" {
		shot.ShotSize = strings.TrimSpace(args.ShotSize)
	}
	if strings.TrimSpace(args.Angle) != "" {
		shot.Angle = strings.TrimSpace(args.Angle)
	}
	if strings.TrimSpace(args.CameraMove) != "" {
		shot.CameraMove = strings.TrimSpace(args.CameraMove)
	}
	if args.FocalLengthMm != nil && *args.FocalLengthMm > 0 {
		shot.FocalLengthMm = *args.FocalLengthMm
	}
	if args.DurationSec != nil && *args.DurationSec > 0 {
		shot.DurationSec = *args.DurationSec
	}
	if strings.TrimSpace(args.SubjectID) != "" {
		shot.SubjectID = strings.TrimSpace(args.SubjectID)
	}
	if strings.TrimSpace(args.OverShoulderActorID) != "" {
		shot.OverShoulderActorID = strings.TrimSpace(args.OverShoulderActorID)
	}
	if args.FollowSubject != nil {
		shot.FollowSubject = *args.FollowSubject
	}
	if args.CameraOverride != nil {
		shot.CameraOverride = args.CameraOverride
	}
	if strings.TrimSpace(args.Notes) != "" {
		shot.Notes = strings.TrimSpace(args.Notes)
	}
	if targetIdx >= 0 {
		spec.Shots[targetIdx] = shot
	} else {
		spec.Shots = append(spec.Shots, shot)
	}
	spec.ActiveShotID = shot.ID
	spec.Normalize()

	compiled := director.Compile(spec, shot.ID)
	prompts := director.BuildShotPrompts(spec, shot.ID)
	setNodeDirectorSpec(node, spec)
	saved, err := ctx.Domain.PatchUserCanvasDocument(ctx.UserID, args.CanvasID, canvas.DocumentPatch{
		BaseRevision: docRev,
		UpsertNodes:  []map[string]any{node},
	})
	if err != nil {
		return nil, mapDomainError(err)
	}
	return map[string]any{
		"canvasId":     args.CanvasID,
		"nodeId":       args.NodeID,
		"revision":     saved.Summary.Revision,
		"activeShotId": spec.ActiveShotID,
		"shot":         spec.FindShot(shot.ID),
		"compiledShot": compiled.ActiveShot,
		"prompts":      prompts,
		"warnings":     compiled.Warnings,
	}, nil
}

func opDirectorStageInspect(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID string `json:"canvasId"`
		NodeID   string `json:"nodeId"`
		ShotID   string `json:"shotId"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 与 nodeId 必填")
	}
	doc, _, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	node := findMapNode(doc, args.NodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "找不到目标 3D 导演片场节点")
	}
	spec := decodeNodeDirectorSpec(node, "")
	shotID := strings.TrimSpace(args.ShotID)
	if shotID == "" {
		shotID = spec.ActiveShotID
	}
	compiled := director.Compile(spec, shotID)
	prompts := director.BuildShotPrompts(spec, shotID)

	if ctx.CanvasUIBridge != nil {
		specRaw, _ := json.Marshal(spec)
		_, srcURL := extractNodeResourceRef(findMapNode(doc, spec.Stage.SourceImageNodeID))
		depthURL := ""
		if spec.Stage.DepthMapResourceID != "" {
			depthURL = "/api/resources/" + spec.Stage.DepthMapResourceID + "/file"
		}
		renderRes, renderErr := ctx.CanvasUIBridge.RequestDirectorRender(ctx.Context, ctx.UserID, args.CanvasID, DirectorRenderRequest{
			CanvasID:    args.CanvasID,
			NodeID:      args.NodeID,
			Kind:        "inspect_contact_sheet",
			ShotID:      compiled.ActiveShot.ShotID,
			Spec:        specRaw,
			SourceImage: srcURL,
			DepthMapURL: depthURL,
			Resolution:  "1280x720",
		})
		if renderErr == nil && renderRes.InspectImageURL != "" {
			return map[string]any{
				"canvasId":   args.CanvasID,
				"nodeId":     args.NodeID,
				"shotId":     compiled.ActiveShot.ShotID,
				"mode":       "webgl_contact_sheet",
				"imageUrl":   renderRes.InspectImageURL,
				"resourceId": renderRes.InspectResourceID,
				"compiled":   compiled,
				"prompts":    prompts,
				"warnings":   compiled.Warnings,
			}, nil
		}
	}

	svgContent := director.RenderTopDownInspectSVG(compiled)
	var svgURL, svgResID string
	if ctx.DirectorResources != nil {
		svgBytes := []byte(svgContent)
		if res, saveErr := ctx.DirectorResources.UploadLocalFile(
			ctx.UserID, "director-stage-topdown.svg", int64(len(svgBytes)), "image", 960, 540, 0, bytes.NewReader(svgBytes),
		); saveErr == nil && res != nil {
			svgResID = res.ID
			svgURL = "/api/resources/" + res.ID + "/file"
		}
	}
	return map[string]any{
		"canvasId":   args.CanvasID,
		"nodeId":     args.NodeID,
		"shotId":     compiled.ActiveShot.ShotID,
		"mode":       "svg_topdown",
		"imageUrl":   svgURL,
		"resourceId": svgResID,
		"svg":        svgContent,
		"compiled":   compiled,
		"prompts":    prompts,
		"warnings":   compiled.Warnings,
	}, nil
}

func opDirectorPropGenerate3D(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID          string         `json:"canvasId"`
		NodeID            string         `json:"nodeId"`
		PropName          string         `json:"propName"`
		Model             string         `json:"model"`
		Prompt            string         `json:"prompt"`
		SourceImageNodeID string         `json:"sourceImageNodeId"`
		ImageResourceID   string         `json:"imageResourceId"`
		EnablePBR         *bool          `json:"enablePbr"`
		Position          *director.Vec3 `json:"position"`
		Scale             *director.Vec3 `json:"scale"`
		RotationY         float64        `json:"rotationY"`
		ExpectedRevision  *int64         `json:"expectedRevision"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	if strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "nodeId 必填")
	}
	if ctx.DirectorReconstructor == nil {
		return nil, errors.New("片场云端 3D 道具服务未初始化")
	}
	doc, rev, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	if args.ExpectedRevision != nil && *args.ExpectedRevision != rev {
		return nil, Conflict("revision_conflict", "画布版本已变化，请重新读取后再操作", map[string]any{"currentRevision": rev})
	}
	node := findMapNode(doc, args.NodeID)
	if node == nil {
		return nil, InvalidArg("node_not_found", "找不到目标 3D 导演片场节点")
	}
	spec := decodeNodeDirectorSpec(node, "")

	imgResID := strings.TrimSpace(args.ImageResourceID)
	imgURL := ""
	if srcID := strings.TrimSpace(args.SourceImageNodeID); srcID != "" && imgResID == "" {
		if srcNode := findMapNode(doc, srcID); srcNode != nil {
			imgResID, imgURL = extractNodeResourceRef(srcNode)
		}
	}
	propName := strings.TrimSpace(args.PropName)
	if propName == "" {
		propName = strings.TrimSpace(args.Prompt)
		if len([]rune(propName)) > 16 {
			propName = string([]rune(propName)[:16])
		}
		if propName == "" {
			propName = fmt.Sprintf("3D道具%d", len(spec.Props)+1)
		}
	}

	genRes, err := ctx.DirectorReconstructor.GenerateCloud3DProp(ctx.Context, director.GenerateCloud3DPropRequest{
		UserID:          ctx.UserID,
		Model:           args.Model,
		Prompt:          args.Prompt,
		PropName:        propName,
		ImageResourceID: imgResID,
		ImageURL:        imgURL,
		EnablePBR:       args.EnablePBR,
	})
	if err != nil {
		return nil, err
	}

	pos := director.Vec3{0, 0, 0}
	if args.Position != nil {
		pos = *args.Position
	} else {
		pos = director.Vec3{float64(len(spec.Props)%4)*1.4 - 1.5, 0, -2.0}
	}
	if pos[1] < 0 {
		pos[1] = 0
	}
	sc := director.Vec3{1, 1, 1}
	if args.Scale != nil {
		sc = *args.Scale
	}
	prop := director.StageProp{
		ID:            fmt.Sprintf("prop_%d", len(spec.Props)+1),
		Name:          propName,
		Preset:        "crate",
		Shape:         "box",
		Position:      pos,
		RotationY:     args.RotationY,
		Scale:         sc,
		GLBResourceID: genRes.ResourceID,
	}
	spec.Props = append(spec.Props, prop)
	setNodeDirectorSpec(node, spec)

	saved, err := ctx.Domain.PatchUserCanvasDocument(ctx.UserID, args.CanvasID, canvas.DocumentPatch{
		BaseRevision: rev,
		UpsertNodes:  []map[string]any{node},
	})
	if err != nil {
		return nil, mapDomainError(err)
	}
	if ctx.CanvasUIBridge != nil {
		ctx.CanvasUIBridge.PublishRevision(ctx.UserID, args.CanvasID, saved.Summary.Revision)
	}
	return map[string]any{
		"canvasId":          args.CanvasID,
		"nodeId":            args.NodeID,
		"revision":          saved.Summary.Revision,
		"prop":              prop,
		"glbResourceId":     genRes.ResourceID,
		"previewResourceId": genRes.PreviewResourceID,
		"model":             genRes.Model,
		"creditsConsumed":   genRes.CreditsConsumed,
		"costCny":           genRes.CostCNY,
		"directorStage":     spec,
	}, nil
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
