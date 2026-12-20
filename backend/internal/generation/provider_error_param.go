package generation

import (
	"fmt"
	"regexp"
	"strings"
)

var unsupportedParameterPattern = regexp.MustCompile(`(?i)\bunsupported\s+(?:video|image|audio)?\s*parameter[\s:："'` + "`" + `]+([a-z][a-z0-9_.-]{1,63})\b`)

var unsupportedParameterLabels = map[string]string{
	"prompt_expansion_mode": "提示词增强",
	"damage_level":          "画面风格强度",
	"enable_safety_checker": "安全审核开关",
	"middle_frame_time":     "中间帧时间",
	"scene_preset":          "场景预设",
	"dynamic_range":         "HDR 动态范围",
	"return_last_frame":     "返回尾帧",
	"web_search":            "联网搜索",
	"draft":                 "草稿模式",
	"seed":                  "随机种子",
}

func specializeUnsupportedParameter(failure *Failure, fields extractedFields) {
	if failure.Category != CategoryInvalidParams || strings.TrimSpace(failure.Reason) != "" {
		return
	}
	message := promptEchoPattern.ReplaceAllString(fields.Message, "")
	match := unsupportedParameterPattern.FindStringSubmatch(message)
	if len(match) != 2 {
		return
	}
	param := strings.TrimSpace(match[1])
	if param == "" {
		return
	}
	if label, ok := unsupportedParameterLabels[strings.ToLower(param)]; ok {
		failure.Reason = fmt.Sprintf("当前模型不支持「%s」参数", label)
		failure.Action = "该参数可能来自其他模型残留，请先切换到其他模型再切回当前模型以自动重置不兼容参数；如仍报错，请新建节点后重试"
		return
	}
	failure.Reason = fmt.Sprintf("当前模型不支持该节点附带的参数「%s」", param)
	failure.Action = "该参数可能来自其他模型、旧模板或外部工具残留，请先切换一次模型再切回当前模型以重置参数；如仍无法生成，请新建节点后重试"
}
