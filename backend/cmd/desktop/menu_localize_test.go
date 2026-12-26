//go:build darwin

package main

import "testing"

func TestTranslateDarwinMenuTitle(t *testing.T) {
	cases := map[string]string{
		"Edit":              "编辑",
		"Window":            "窗口",
		"About BeefTV":      "关于 BeefTV",
		"Hide BeefTV":       "隐藏 BeefTV",
		"Hide Others":       "隐藏其他",
		"Show All":          "全部显示",
		"Quit BeefTV":       "退出 BeefTV",
		"Undo":              "撤销",
		"Redo":              "重做",
		"Cut":               "剪切",
		"Copy":              "拷贝",
		"Paste":             "粘贴",
		"Select All":        "全选",
		"Minimize":          "最小化",
		"Zoom":              "缩放",
		"Close":             "关闭窗口",
		"Bring All to Front": "前置全部窗口",
		"文件":                "文件",
		"新建窗口":              "新建窗口",
	}
	for input, want := range cases {
		if got := translateDarwinMenuTitle(input); got != want {
			t.Errorf("translateDarwinMenuTitle(%q) = %q, want %q", input, got, want)
		}
	}
}
