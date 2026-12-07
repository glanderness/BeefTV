//go:build !windows

package main

import "github.com/wailsapp/wails/v2/pkg/options"

func checkStartupWebView2Version(*options.App) error {
	return nil
}
