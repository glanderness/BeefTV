//go:build !windows

package main

import "github.com/wailsapp/wails/v2/pkg/options"

func configureStartupWindow(*options.App) {}

func prepareStartupWebView(_ *DesktopApp, opts *options.App) (func(), error) {
	return func() {}, checkStartupWebView2Version(opts)
}
