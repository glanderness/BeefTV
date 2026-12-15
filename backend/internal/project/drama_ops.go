package project

import (
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func (s *Service) resolveDramaProjectID(userID, projectID, canvasID string) (string, error) {
	if cleanProject := strings.TrimSpace(projectID); cleanProject != "" {
		return cleanProject, nil
	}
	cleanCanvas := strings.TrimSpace(canvasID)
	if cleanCanvas == "" {
		return "", kernel.BadAuthRequest("projectId 或 canvasId 至少填写一项")
	}
	canvas, err := s.repo.CanvasProjectForUser(userID, cleanCanvas)
	if err != nil {
		return "", err
	}
	linked := strings.TrimSpace(canvas.ProjectID)
	if linked == "" {
		return "", kernel.BadAuthRequest("当前画布尚未关联短剧项目，请先调用 project.drama.upsert")
	}
	return linked, nil
}

func (s *Service) ProjectDramaUpsert(userID string, input operations.ProjectDramaUpsertInput) (map[string]any, error) {
	projectID := strings.TrimSpace(input.ProjectID)
	name := strings.TrimSpace(input.Name)
	aspectRatio := strings.TrimSpace(input.AspectRatio)
	if aspectRatio == "" {
		aspectRatio = "9:16"
	}

	var currentProject model.Project
	if projectID == "" {
		if name == "" {
			name = "未命名短剧"
		}
		created, err := s.CreateProject(userID, CreateProjectRequest{
			Name:        name,
			Type:        "short-drama",
			AspectRatio: aspectRatio,
			SourceType:  "blank",
			Description: strings.TrimSpace(input.Description),
		})
		if err != nil {
			return nil, err
		}
		currentProject = created
		projectID = created.ID
	} else {
		core, err := s.ProjectCore(userID, projectID)
		if err != nil {
			return nil, err
		}
		currentProject = core.Project
		if name != "" || strings.TrimSpace(input.AspectRatio) != "" || strings.TrimSpace(input.Description) != "" {
			req := UpdateProjectRequest{
				Name:        name,
				AspectRatio: strings.TrimSpace(input.AspectRatio),
			}
			if desc := strings.TrimSpace(input.Description); desc != "" {
				req.Description = &desc
			}
			updated, updateErr := s.UpdateProject(userID, projectID, req)
			if updateErr != nil {
				return nil, updateErr
			}
			currentProject = updated
		}
	}

	unitID := strings.TrimSpace(input.UnitID)
	unitTitle := strings.TrimSpace(input.UnitTitle)
	var activeUnit *model.ProjectUnit

	if unitID != "" {
		existing, err := s.GetProjectUnit(userID, projectID, unitID)
		if err != nil {
			return nil, err
		}
		nextTitle := existing.Title
		if unitTitle != "" {
			nextTitle = unitTitle
		}
		nextText := existing.SourceText
		if strings.TrimSpace(input.SourceText) != "" {
			nextText = input.SourceText
		}
		nextStatus := string(existing.Status)
		if st := strings.TrimSpace(input.UnitStatus); st != "" {
			nextStatus = st
		}
		updatedUnit, err := s.UpdateProjectUnit(userID, projectID, unitID, UpdateProjectUnitRequest{
			Title:      nextTitle,
			SourceText: nextText,
			Status:     nextStatus,
		})
		if err != nil {
			return nil, err
		}
		activeUnit = &updatedUnit
	} else if unitTitle != "" || strings.TrimSpace(input.SourceText) != "" {
		if unitTitle == "" {
			unitTitle = "第 1 集"
		}
		createdUnit, err := s.CreateProjectUnit(userID, projectID, CreateProjectUnitRequest{
			Kind:       "episode",
			Title:      unitTitle,
			SourceText: input.SourceText,
		})
		if err != nil {
			return nil, err
		}
		activeUnit = &createdUnit
	}

	summaries, err := s.ProjectUnitSummaries(userID, projectID)
	if err != nil {
		return nil, err
	}
	if activeUnit == nil && len(summaries.Units) > 0 {
		first := summaries.Units[0]
		activeUnit = &first
	}

	cleanCanvas := strings.TrimSpace(input.CanvasID)
	if activeUnit == nil && cleanCanvas != "" {
		createdUnit, err := s.CreateProjectUnit(userID, projectID, CreateProjectUnitRequest{
			Kind:  "episode",
			Title: "第 1 集",
		})
		if err != nil {
			return nil, err
		}
		activeUnit = &createdUnit
		summaries, err = s.ProjectUnitSummaries(userID, projectID)
		if err != nil {
			return nil, err
		}
	}

	var linkedCanvas bool
	if cleanCanvas != "" && activeUnit != nil {
		if _, err := s.LinkCanvasUnit(userID, projectID, LinkCanvasUnitRequest{
			CanvasID: cleanCanvas,
			UnitID:   activeUnit.ID,
			Role:     "storyboard",
		}); err != nil {
			return nil, err
		}
		linkedCanvas = true
	}

	return map[string]any{
		"projectId":    currentProject.ID,
		"canvasId":     cleanCanvas,
		"project":      currentProject,
		"unit":         activeUnit,
		"units":        summaries.Units,
		"linkedCanvas": linkedCanvas,
	}, nil
}

func (s *Service) ProjectUnitShotsUpsert(userID string, input operations.ProjectUnitShotsUpsertInput) (map[string]any, error) {
	projectID, err := s.resolveDramaProjectID(userID, input.ProjectID, input.CanvasID)
	if err != nil {
		return nil, err
	}
	unitID := strings.TrimSpace(input.UnitID)

	core, err := s.ProjectCore(userID, projectID)
	if err != nil {
		return nil, err
	}
	ws, err := s.ProjectUnitWorkspace(userID, projectID, unitID)
	if err != nil {
		return nil, err
	}
	expectedShotIDs := make([]string, 0, len(ws.Shots))
	for _, shot := range ws.Shots {
		expectedShotIDs = append(expectedShotIDs, shot.ID)
	}

	shots := make([]ReplaceProjectUnitShotInput, 0, len(input.Shots))
	for index, item := range input.Shots {
		durationMs := item.DurationMs
		if durationMs <= 0 {
			durationMs = 5000
		}
		plot := strings.TrimSpace(item.PlotDescription)
		if plot == "" {
			plot = strings.TrimSpace(item.Description)
		}
		shots = append(shots, ReplaceProjectUnitShotInput{
			CreateProjectShotRequest: CreateProjectShotRequest{
				UnitID:      unitID,
				Title:       strings.TrimSpace(item.Title),
				Description: strings.TrimSpace(item.Description),
				Position:    index,
				DurationMs:  durationMs,
				Status:      "draft",
				Revision: ShotRevisionInput{
					PlotDescription: plot,
					Action:          strings.TrimSpace(item.Action),
					Dialogue:        strings.TrimSpace(item.Dialogue),
					ShotSize:        strings.TrimSpace(item.ShotSize),
					CameraAngle:     strings.TrimSpace(item.CameraAngle),
					CameraMovement:  strings.TrimSpace(item.CameraMovement),
					DurationMs:      durationMs,
					ImagePrompt:     strings.TrimSpace(item.ImagePrompt),
					VideoPrompt:     strings.TrimSpace(item.VideoPrompt),
				},
			},
		})
	}

	stored, err := s.ReplaceProjectUnitShots(userID, projectID, unitID, ReplaceProjectUnitShotsRequest{
		ExpectedShotIDs:  expectedShotIDs,
		ExpectedRevision: core.Project.Revision,
		Shots:            shots,
	})
	if err != nil {
		return nil, err
	}

	if strings.TrimSpace(ws.Unit.SourceText) != "" {
		workflows, wfErr := s.ProjectWorkflows(userID, projectID)
		if wfErr == nil {
			var unitWF *WorkflowDetail
			for index := range workflows {
				if workflows[index].Instance.UnitID == unitID {
					unitWF = &workflows[index]
					break
				}
			}
			if unitWF == nil {
				if createdWF, createErr := s.CreateUnitWorkflow(userID, projectID, unitID); createErr == nil {
					unitWF = &createdWF
				}
			}
			if unitWF != nil {
				for _, step := range unitWF.Steps {
					if step.StepKey == "story" {
						if advErr := advanceDramaStoryWorkflowStep(s, userID, projectID, step, len(stored)); advErr != nil {
							return nil, advErr
						}
						break
					}
				}
			}
		}
	}

	return map[string]any{
		"projectId": projectID,
		"canvasId":  strings.TrimSpace(input.CanvasID),
		"unitId":    unitID,
		"shotCount": len(stored),
		"shots":     stored,
	}, nil
}

func advanceDramaStoryWorkflowStep(svc *Service, userID, projectID string, step model.WorkflowStepInstance, shotCount int) error {
	var sequence []model.WorkflowStepStatus
	switch step.Status {
	case model.WorkflowStepStatusPending, model.WorkflowStepStatusSkipped:
		sequence = []model.WorkflowStepStatus{model.WorkflowStepStatusReady, model.WorkflowStepStatusRunning, model.WorkflowStepStatusCompleted}
	case model.WorkflowStepStatusReady, model.WorkflowStepStatusFailed:
		sequence = []model.WorkflowStepStatus{model.WorkflowStepStatusRunning, model.WorkflowStepStatusCompleted}
	case model.WorkflowStepStatusRunning, model.WorkflowStepStatusReview:
		sequence = []model.WorkflowStepStatus{model.WorkflowStepStatusCompleted}
	default:
		return nil
	}
	outBytes, _ := json.Marshal(map[string]int{"shotCount": shotCount})
	for _, nextStatus := range sequence {
		req := UpdateWorkflowStepRequest{Status: string(nextStatus)}
		if nextStatus == model.WorkflowStepStatusCompleted {
			req.OutputJSON = string(outBytes)
		}
		if _, err := svc.UpdateWorkflowStep(userID, projectID, step.ID, req); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) ProjectCharacterLock(userID string, input operations.ProjectCharacterLockInput) (map[string]any, error) {
	projectID, err := s.resolveDramaProjectID(userID, input.ProjectID, input.CanvasID)
	if err != nil {
		return nil, err
	}
	assetID := strings.TrimSpace(input.AssetID)
	name := strings.TrimSpace(input.Name)

	var detail CharacterDetail
	if assetID == "" {
		def := map[string]any{}
		if v := strings.TrimSpace(input.WardrobeAnchor); v != "" {
			def["wardrobeAnchor"] = v
		}
		if v := strings.TrimSpace(input.AppearanceNotes); v != "" {
			def["appearanceNotes"] = v
		}
		created, err := s.CreateProjectCharacter(userID, projectID, CreateProjectCharacterRequest{
			Name:       name,
			Definition: def,
		})
		if err != nil {
			return nil, err
		}
		detail = created
		assetID = created.Asset.ID
	} else {
		existing, err := s.ProjectCharacter(userID, projectID, assetID)
		if err != nil {
			return nil, err
		}
		def := map[string]any{}
		for k, v := range existing.Character.Definition {
			def[k] = v
		}
		if v := strings.TrimSpace(input.WardrobeAnchor); v != "" {
			def["wardrobeAnchor"] = v
		}
		if v := strings.TrimSpace(input.AppearanceNotes); v != "" {
			def["appearanceNotes"] = v
		}
		nextName := existing.Asset.Title
		if name != "" {
			nextName = name
		}
		updated, err := s.UpdateProjectCharacter(userID, projectID, assetID, UpdateProjectCharacterRequest{
			Name:       nextName,
			Definition: def,
		})
		if err != nil {
			return nil, err
		}
		detail = updated
	}

	if resID := strings.TrimSpace(input.PrimaryResourceID); resID != "" {
		nextReps := make([]CharacterRepresentationInput, 0, len(detail.Character.Representations)+1)
		replacedPrimary := false
		for _, rep := range detail.Character.Representations {
			rid := rep.ResourceID
			if rep.Role == "primary" {
				rid = resID
				replacedPrimary = true
			}
			nextReps = append(nextReps, CharacterRepresentationInput{
				Role:       rep.Role,
				ResourceID: rid,
			})
		}
		if !replacedPrimary {
			nextReps = append(nextReps, CharacterRepresentationInput{
				Role:       "primary",
				ResourceID: resID,
			})
		}
		updated, err := s.ReplaceProjectCharacterRepresentations(userID, projectID, assetID, ReplaceCharacterRepresentationsRequest{
			Representations: nextReps,
		})
		if err != nil {
			return nil, err
		}
		detail = updated
	}

	if voiceID := strings.TrimSpace(input.VoiceProfileID); voiceID != "" {
		updated, err := s.BindProjectCharacterVoice(userID, projectID, assetID, BindCharacterVoiceRequest{
			VoiceProfileID: voiceID,
			Instructions:   strings.TrimSpace(input.VoiceInstruction),
		})
		if err != nil {
			return nil, err
		}
		detail = updated
	}

	return map[string]any{
		"projectId": projectID,
		"canvasId":  strings.TrimSpace(input.CanvasID),
		"character": detail,
	}, nil
}

func (s *Service) ProjectDeliveryPrecheck(userID string, input operations.ProjectDeliveryPrecheckInput) (map[string]any, error) {
	projectID, err := s.resolveDramaProjectID(userID, input.ProjectID, input.CanvasID)
	if err != nil {
		return nil, err
	}

	core, err := s.ProjectCore(userID, projectID)
	if err != nil {
		return nil, err
	}
	summaries, err := s.ProjectUnitSummaries(userID, projectID)
	if err != nil {
		return nil, err
	}
	unitID := strings.TrimSpace(input.UnitID)
	if unitID == "" && len(summaries.Units) > 0 {
		unitID = summaries.Units[0].ID
	}

	assets, err := s.ProjectAssets(userID, projectID)
	if err != nil {
		return nil, err
	}
	characterCount := 0
	lockedCharacters := 0
	for _, asset := range assets {
		if asset.Category == model.AssetCategoryCharacter || asset.Character != nil {
			characterCount++
			if asset.Character != nil && len(asset.Character.Representations) > 0 {
				lockedCharacters++
			}
		}
	}

	var unitTitle string
	var scriptWordCount int
	var shotCount int
	var keyframeReadyCount int
	var videoReadyCount int
	if unitID != "" {
		ws, wsErr := s.ProjectUnitWorkspace(userID, projectID, unitID)
		if wsErr != nil {
			return nil, wsErr
		}
		unitTitle = ws.Unit.Title
		scriptWordCount = len([]rune(strings.TrimSpace(ws.Unit.SourceText)))
		shotCount = len(ws.Shots)
		seenKey := map[string]struct{}{}
		seenVid := map[string]struct{}{}
		for _, art := range ws.ShotArtifacts {
			if art.Status != "ready" {
				continue
			}
			if art.Type == "start_frame" || art.Type == "image" {
				seenKey[art.ShotID] = struct{}{}
			}
			if art.Type == "video" {
				seenVid[art.ShotID] = struct{}{}
			}
		}
		keyframeReadyCount = len(seenKey)
		videoReadyCount = len(seenVid)
	}

	checklist := []map[string]any{
		{"key": "script", "label": "剧本文本就绪", "passed": scriptWordCount > 0},
		{"key": "characters", "label": "主角定妆图锁定", "passed": characterCount == 0 || lockedCharacters > 0},
		{"key": "shots", "label": "分镜拆解就绪", "passed": shotCount > 0},
		{"key": "video", "label": "分镜成片就绪", "passed": shotCount > 0 && videoReadyCount >= shotCount},
	}

	return map[string]any{
		"projectId":          projectID,
		"projectName":        core.Project.Name,
		"aspectRatio":        core.Project.AspectRatio,
		"unitId":             unitID,
		"unitTitle":          unitTitle,
		"scriptWordCount":    scriptWordCount,
		"characterCount":     characterCount,
		"lockedCharacters":   lockedCharacters,
		"shotCount":          shotCount,
		"keyframeReadyCount": keyframeReadyCount,
		"videoReadyCount":    videoReadyCount,
		"checklist":          checklist,
		"nextHint":           "请结合 media.review（黑场/静音/-14 LUFS）、media.transcribe（台词红线）与 canvas.video.add_label（「AI生成」角标）完成 0 元出片体检，并可用 canvas.timeline.update + canvas.timeline.render 自动合成多轨成片。",
	}, nil
}
