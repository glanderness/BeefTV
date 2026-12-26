//go:build darwin

package main

import "strings"

var darwinMenuTitleMap = map[string]string{
	"Edit":                        "编辑",
	"Window":                      "窗口",
	"Services":                    "服务",
	"Hide Others":                 "隐藏其他",
	"Show All":                    "全部显示",
	"Undo":                        "撤销",
	"Redo":                        "重做",
	"Cut":                         "剪切",
	"Copy":                        "拷贝",
	"Paste":                       "粘贴",
	"Paste and Match Style":       "粘贴并匹配样式",
	"Delete":                      "删除",
	"Select All":                  "全选",
	"Speech":                      "语音",
	"Start Speaking":              "开始朗读",
	"Stop Speaking":               "停止朗读",
	"Spelling and Grammar":        "拼写和语法",
	"Show Spelling and Grammar":   "显示拼写和语法",
	"Check Document Now":          "立即检查文稿",
	"Check Spelling While Typing": "键入时检查拼写",
	"Check Grammar With Spelling": "检查拼写和语法",
	"Correct Spelling Automatically": "自动纠正拼写",
	"Substitutions":               "替换",
	"Show Substitutions":          "显示替换",
	"Smart Copy/Paste":            "智能拷贝/粘贴",
	"Smart Quotes":                "智能引号",
	"Smart Dashes":                "智能破折号",
	"Smart Links":                 "智能链接",
	"Data Detectors":              "数据检测器",
	"Text Replacement":            "文本替换",
	"Transformations":             "转换",
	"Make Upper Case":             "变为大写",
	"Make Lower Case":             "变为小写",
	"Capitalize":                  "首字母大写",
	"Minimize":                    "最小化",
	"Zoom":                        "缩放",
	"Close":                       "关闭窗口",
	"Bring All to Front":          "前置全部窗口",
	"Enter Full Screen":           "进入全屏幕",
	"Exit Full Screen":            "退出全屏幕",
}

func translateDarwinMenuTitle(title string) string {
	trimmed := strings.TrimSpace(title)
	if trimmed == "" {
		return title
	}
	if translated, ok := darwinMenuTitleMap[trimmed]; ok {
		return translated
	}
	switch {
	case strings.HasPrefix(trimmed, "About "):
		return "关于 " + strings.TrimPrefix(trimmed, "About ")
	case strings.HasPrefix(trimmed, "Hide "):
		return "隐藏 " + strings.TrimPrefix(trimmed, "Hide ")
	case strings.HasPrefix(trimmed, "Quit "):
		return "退出 " + strings.TrimPrefix(trimmed, "Quit ")
	}
	return title
}
