package operations

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// UITourStep 描述助手通过 canvas.ui.control(action="start_tour") 推送的单步交互式动画引导。
type UITourStep struct {
	Target    string `json:"target"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	Gesture   string `json:"gesture,omitempty"`
	Placement string `json:"placement,omitempty"`
}

var validCanvasUITourIDs = map[string]bool{
	"director_3d":      true,
	"canvas_basics":    true,
	"first_video":      true,
	"cloud_sync":       true,
	"timeline_deliver": true,
}

var validTourTargetPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

const (
	maxTourTitleRunes = 80
	maxTourStepTitle  = 80
	maxTourStepBody   = 300
)

func validateAndNormalizeStartTour(rawTourID, rawTitle string, rawSteps []UITourStep) (string, string, []UITourStep, error) {
	tourID := strings.TrimSpace(rawTourID)
	if tourID != "" && !validCanvasUITourIDs[tourID] {
		return "", "", nil, InvalidArg("invalid_params", "不支持的动画教程 ID: "+tourID)
	}
	tourTitle := strings.TrimSpace(rawTitle)
	if utf8.RuneCountInString(tourTitle) > maxTourTitleRunes {
		return "", "", nil, InvalidArg("invalid_params", "tourTitle 长度不能超过 80 个字符")
	}
	if len(rawSteps) > 8 {
		return "", "", nil, InvalidArg("invalid_params", "tourSteps 最多 8 步")
	}
	cleanSteps := make([]UITourStep, 0, len(rawSteps))
	for _, step := range rawSteps {
		target := strings.TrimSpace(step.Target)
		title := strings.TrimSpace(step.Title)
		body := strings.TrimSpace(step.Body)
		if target == "" || title == "" || body == "" {
			return "", "", nil, InvalidArg("invalid_params", "tourSteps 每一步都必须包含 target、title 和 body")
		}
		if !validTourTargetPattern.MatchString(target) {
			return "", "", nil, InvalidArg("invalid_params", "tourSteps.target 仅允许 1–64 位字母、数字、下划线或连字符")
		}
		if utf8.RuneCountInString(title) > maxTourStepTitle {
			return "", "", nil, InvalidArg("invalid_params", "tourSteps.title 长度不能超过 80 个字符")
		}
		if utf8.RuneCountInString(body) > maxTourStepBody {
			return "", "", nil, InvalidArg("invalid_params", "tourSteps.body 长度不能超过 300 个字符")
		}
		gesture := strings.TrimSpace(step.Gesture)
		switch gesture {
		case "", "click", "drag", "type", "spotlight":
		default:
			return "", "", nil, InvalidArg("invalid_params", "不支持的引导手势类型: "+gesture)
		}
		placement := strings.TrimSpace(step.Placement)
		switch placement {
		case "", "auto", "top", "bottom", "left", "right":
		default:
			return "", "", nil, InvalidArg("invalid_params", "不支持的气泡方位: "+placement)
		}
		cleanSteps = append(cleanSteps, UITourStep{
			Target:    target,
			Title:     title,
			Body:      body,
			Gesture:   gesture,
			Placement: placement,
		})
	}
	if tourID == "" && len(cleanSteps) == 0 {
		return "", "", nil, InvalidArg("invalid_params", "start_tour 必须提供 tourId 或非空 tourSteps")
	}
	return tourID, tourTitle, cleanSteps, nil
}
