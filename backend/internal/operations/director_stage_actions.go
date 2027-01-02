package operations

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/director"
	"infinite-canvas/backend/internal/model"
)

type castMoveInput struct {
	Slot        string         `json:"slot"`
	Position    *director.Vec3 `json:"position"`
	StartSec    float64        `json:"startSec"`
	EndSec      float64        `json:"endSec"`
	Style       string         `json:"style"`
	PeakHeightM float64        `json:"peakHeightM"`
	ElevationM  float64        `json:"elevationM"`
}

func resolveCastMoveInput(in castMoveInput, fallbackPos director.Vec3, cast []director.CastMember) (director.CastMove, error) {
	mPos := fallbackPos
	if in.Position != nil {
		mPos = *in.Position
	} else if strings.TrimSpace(in.Slot) != "" {
		slotPos, ok := director.ResolvePlacementSlot(in.Slot, cast)
		if !ok {
			return director.CastMove{}, InvalidArg("invalid_slot", "未知目标移动站位槽: "+in.Slot)
		}
		mPos = slotPos
	}
	mPos[1] = in.ElevationM
	return director.CastMove{
		Position:    mPos,
		StartSec:    in.StartSec,
		EndSec:      in.EndSec,
		Style:       in.Style,
		PeakHeightM: in.PeakHeightM,
		ElevationM:  in.ElevationM,
	}, nil
}

func opDirectorCastBlock(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string `json:"canvasId"`
		NodeID           string `json:"nodeId"`
		ExpectedRevision int64  `json:"expectedRevision"`
		Actions          []struct {
			Op              string          `json:"op"`
			ActorID         string          `json:"actorId"`
			Name            string          `json:"name"`
			CharacterNodeID string          `json:"characterNodeId"`
			ColorTag        string          `json:"colorTag"`
			BodyPreset      string          `json:"bodyPreset"`
			Pose            string          `json:"pose"`
			Slot            string          `json:"slot"`
			Position        *director.Vec3  `json:"position"`
			ElevationM      *float64        `json:"elevationM"`
			Facing          string          `json:"facing"`
			MoveTo          *castMoveInput  `json:"moveTo"`
			Waypoints       []castMoveInput `json:"waypoints"`
			PropID          string          `json:"propId"`
			Preset          string          `json:"preset"`
			Shape           string          `json:"shape"`
			Color           string          `json:"color"`
			Scale           *director.Vec3  `json:"scale"`
			GLBResourceID   string          `json:"glbResourceId"`
			ClearProps      bool            `json:"clearProps"`
			RotationY       float64         `json:"rotationY"`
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
	if err := validateEditableDirectorNode(node); err != nil {
		return nil, err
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
				slotPos, ok := director.ResolvePlacementSlot(act.Slot, spec.Cast)
				if !ok {
					return nil, InvalidArg("invalid_slot", "未知站位槽: "+act.Slot)
				}
				pos = slotPos
			}
			elev := 0.0
			if act.ElevationM != nil {
				elev = *act.ElevationM
			}
			pos[1] = elev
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
				ElevationM:      elev,
				Facing:          strings.TrimSpace(act.Facing),
				Pose:            strings.TrimSpace(act.Pose),
			}
			if act.MoveTo != nil {
				mv, mvErr := resolveCastMoveInput(*act.MoveTo, pos, spec.Cast)
				if mvErr != nil {
					return nil, mvErr
				}
				member.MoveTo = &mv
			}
			if len(act.Waypoints) > 0 {
				wps := make([]director.CastMove, 0, len(act.Waypoints))
				prev := pos
				for _, wpIn := range act.Waypoints {
					mv, mvErr := resolveCastMoveInput(wpIn, prev, spec.Cast)
					if mvErr != nil {
						return nil, mvErr
					}
					wps = append(wps, mv)
					prev = mv.Position
				}
				member.Waypoints = wps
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
			if strings.TrimSpace(act.BodyPreset) != "" {
				m.BodyPreset = strings.TrimSpace(act.BodyPreset)
			}
			if strings.TrimSpace(act.CharacterNodeID) != "" {
				m.CharacterNodeID = strings.TrimSpace(act.CharacterNodeID)
			}
			if act.ElevationM != nil {
				m.ElevationM = *act.ElevationM
			}
			if act.Position != nil {
				m.Position = director.Vec3{act.Position[0], m.ElevationM, act.Position[2]}
			} else if strings.TrimSpace(act.Slot) != "" {
				p, ok := director.ResolvePlacementSlot(act.Slot, spec.Cast)
				if !ok {
					return nil, InvalidArg("invalid_slot", "未知站位槽: "+act.Slot)
				}
				m.Position = director.Vec3{p[0], m.ElevationM, p[2]}
			} else if act.ElevationM != nil {
				m.Position[1] = m.ElevationM
			}
			if act.MoveTo != nil {
				mv, mvErr := resolveCastMoveInput(*act.MoveTo, m.Position, spec.Cast)
				if mvErr != nil {
					return nil, mvErr
				}
				m.MoveTo = &mv
			}
			if act.Waypoints != nil {
				wps := make([]director.CastMove, 0, len(act.Waypoints))
				prev := m.Position
				for _, wpIn := range act.Waypoints {
					mv, mvErr := resolveCastMoveInput(wpIn, prev, spec.Cast)
					if mvErr != nil {
						return nil, mvErr
					}
					wps = append(wps, mv)
					prev = mv.Position
				}
				m.Waypoints = wps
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
				slotPos, ok := director.ResolvePlacementSlot(act.Slot, spec.Cast)
				if !ok {
					return nil, InvalidArg("invalid_slot", "未知道具站位槽: "+act.Slot)
				}
				pos = slotPos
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
		FollowSubject       *bool                     `json:"followSubject"`
		CameraOverride      *director.CameraOverride  `json:"cameraOverride"`
		CameraKeyframes     []director.CameraKeyframe `json:"cameraKeyframes"`
		Notes               string                    `json:"notes"`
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
	if err := validateEditableDirectorNode(node); err != nil {
		return nil, err
	}
	spec := decodeNodeDirectorSpec(node, "")

	shotID := strings.TrimSpace(args.ShotID)
	if shotID == "" {
		shotID = spec.ActiveShotID
	}
	if shotID == "" {
		shotID = "shot-1"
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
	if args.CameraKeyframes != nil {
		shot.CameraKeyframes = args.CameraKeyframes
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
	if err := validateEditableDirectorNode(node); err != nil {
		return nil, err
	}
	spec := decodeNodeDirectorSpec(node, "")
	shotID := strings.TrimSpace(args.ShotID)
	if shotID == "" {
		shotID = spec.ActiveShotID
	}
	compiled := director.Compile(spec, shotID)
	if len(spec.Shots) >= 2 {
		seqCompiled := director.CompileSequence(spec, nil)
		seen := make(map[string]bool, len(compiled.Warnings))
		for _, w := range compiled.Warnings {
			seen[w.Code+"|"+w.ActorID+"|"+w.Message] = true
		}
		for _, w := range seqCompiled.Warnings {
			if w.Code != "axis_180_crossed" && w.Code != "subject_head_cropped" {
				continue
			}
			key := w.Code + "|" + w.ActorID + "|" + w.Message
			if !seen[key] {
				seen[key] = true
				compiled.Warnings = append(compiled.Warnings, w)
			}
		}
	}
	prompts := director.BuildShotPrompts(spec, shotID)

	if ctx.CanvasUIBridge != nil {
		specRaw, _ := json.Marshal(spec)
		srcResID, srcURL := extractNodeResourceRef(findMapNode(doc, spec.Stage.SourceImageNodeID))
		if srcResID != "" {
			srcURL = "/api/resources/" + url.PathEscape(srcResID) + "/file"
		}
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
		GeometryQuality   string         `json:"geometryQuality"`
		TextureResolution string         `json:"textureResolution"`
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
	if args.ExpectedRevision == nil {
		return nil, InvalidArg("invalid_params", "expectedRevision 必填")
	}
	if ctx.DirectorReconstructor == nil {
		return nil, errors.New("片场云端 3D 道具服务未初始化")
	}
	doc, rev, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	if *args.ExpectedRevision != rev {
		return nil, Conflict("revision_conflict", "画布版本已变化，请重新读取后再操作", map[string]any{"currentRevision": rev})
	}
	node := findMapNode(doc, args.NodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "找不到目标 3D 导演片场节点")
	}
	if err := validateEditableDirectorNode(node); err != nil {
		return nil, err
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

	modelName := strings.TrimSpace(args.Model)
	if modelName == "" {
		modelName = director.Cloud3DFlashModel
	}
	var permit *paidSyncPermit
	if ctx.Caller.Kind == CallerAssistant {
		if ctx.DB() == nil {
			return nil, PreconditionFailed("approval_required", "云端 3D 道具生成需要用户批准或有效制作预算包授权", map[string]any{
				"kind":   model.MandateKindImage,
				"reason": "no_active_mandate",
			})
		}
		digest := directorPropGenerate3DTargetDigest(args.CanvasID, args.NodeID, modelName, args.Prompt, args.SourceImageNodeID, args.ImageResourceID, args.EnablePBR, args.GeometryQuality, args.TextureResolution)
		var permitErr error
		permit, permitErr = acquirePaidSyncPermit(ctx, args.CanvasID, model.MandateKindImage, "director.prop.generate_3d", digest)
		if permitErr != nil {
			return nil, permitErr
		}
	}

	genRes, err := ctx.DirectorReconstructor.GenerateCloud3DProp(ctx.Context, director.GenerateCloud3DPropRequest{
		UserID:            ctx.UserID,
		IdempotencyKey:    strings.TrimSpace(ctx.OperationID),
		Model:             modelName,
		Prompt:            args.Prompt,
		PropName:          propName,
		ImageResourceID:   imgResID,
		ImageURL:          imgURL,
		EnablePBR:         args.EnablePBR,
		GeometryQuality:   args.GeometryQuality,
		TextureResolution: args.TextureResolution,
	})
	if err != nil {
		if permit != nil {
			permit.Release()
		}
		return nil, err
	}
	if permit != nil {
		permit.Settle(genRes.TaskID)
	}

	// Reload latest canvas revision after the multi-minute cloud 3D call so concurrent edits are never overwritten.
	latestDoc, latestRev, reloadErr := loadCanvasMapForDirector(ctx, args.CanvasID)
	if reloadErr != nil {
		return nil, reloadErr
	}
	latestNode := findMapNode(latestDoc, args.NodeID)
	if latestNode == nil {
		return nil, NotFound("node_not_found", "3D 道具已生成但目标片场节点已不存在（已保留资源 "+genRes.ResourceID+"）")
	}
	if err := validateEditableDirectorNode(latestNode); err != nil {
		return nil, err
	}
	latestSpec := decodeNodeDirectorSpec(latestNode, "")

	pos := director.Vec3{0, 0, 0}
	if args.Position != nil {
		pos = *args.Position
	} else {
		pos = director.Vec3{float64(len(latestSpec.Props)%4)*1.4 - 1.5, 0, -2.0}
	}
	if pos[1] < 0 {
		pos[1] = 0
	}
	sc := director.Vec3{1, 1, 1}
	if args.Scale != nil {
		sc = *args.Scale
	}
	prop := director.StageProp{
		ID:            fmt.Sprintf("prop_%d", len(latestSpec.Props)+1),
		Name:          propName,
		Preset:        "crate",
		Shape:         "box",
		Position:      pos,
		RotationY:     args.RotationY,
		Scale:         sc,
		GLBResourceID: genRes.ResourceID,
	}
	latestSpec.Props = append(latestSpec.Props, prop)
	setNodeDirectorSpec(latestNode, latestSpec)

	saved, err := ctx.Domain.PatchUserCanvasDocument(ctx.UserID, args.CanvasID, canvas.DocumentPatch{
		BaseRevision: latestRev,
		UpsertNodes:  []map[string]any{latestNode},
	})
	if err != nil {
		return nil, mapDomainError(err)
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
		"geometryTokens":    genRes.GeometryTokens,
		"textureTokens":     genRes.TextureTokens,
		"totalTokens":       genRes.TotalTokens,
		"costCny":           genRes.CostCNY,
		"directorStage":     latestSpec,
	}, nil
}
