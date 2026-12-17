package prompts

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

type StyleProfileDocument struct {
	SchemaVersion   int               `json:"schemaVersion"`
	PresetID        string            `json:"presetId"`
	Title           string            `json:"title"`
	Description     string            `json:"description,omitempty"`
	Tags            []string          `json:"tags,omitempty"`
	Prompt          string            `json:"prompt"`
	CoverURL        string            `json:"coverUrl,omitempty"`
	SourceProfileID string            `json:"sourceProfileId,omitempty"`
	Source          string            `json:"source"`
	Revision        int               `json:"revision"`
	Selection       map[string]string `json:"selection,omitempty"`
}

func ValidateStyleProfileJSON(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", nil
	}
	if len([]byte(trimmed)) > 256*1024 {
		return "", errors.New("项目画风配置过大")
	}
	var profile StyleProfileDocument
	if err := json.Unmarshal([]byte(trimmed), &profile); err != nil {
		return "", errors.New("项目画风配置不是合法 JSON")
	}
	if profile.SchemaVersion != 1 || strings.TrimSpace(profile.PresetID) == "" || strings.TrimSpace(profile.Title) == "" || strings.TrimSpace(profile.Prompt) == "" || profile.Revision < 1 {
		return "", errors.New("项目画风配置缺少必要字段")
	}
	if utf8.RuneCountInString(strings.TrimSpace(profile.Title)) > 80 {
		return "", errors.New("风格名称最多 80 个字")
	}
	if utf8.RuneCountInString(strings.TrimSpace(profile.Description)) > 500 {
		return "", errors.New("风格简介最多 500 个字")
	}
	if profile.Source != "" && profile.Source != "builtin" && profile.Source != "user" && profile.Source != "external" {
		return "", errors.New("项目画风来源不支持")
	}
	return trimmed, nil
}

func ValidateStyleProfilePreset(presetID string, profileJSON string) error {
	if strings.TrimSpace(profileJSON) == "" {
		return nil
	}
	var profile StyleProfileDocument
	if err := json.Unmarshal([]byte(profileJSON), &profile); err != nil {
		return errors.New("项目画风配置解析失败")
	}
	if strings.TrimSpace(presetID) == "" || strings.TrimSpace(profile.PresetID) != strings.TrimSpace(presetID) {
		return errors.New("项目画风预设与结构化快照不一致")
	}
	return nil
}
