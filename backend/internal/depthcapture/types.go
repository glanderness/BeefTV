package depthcapture

import (
	"context"
	"io"
	"os/exec"

	"infinite-canvas/backend/internal/depthruntime"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
)

const (
	StandardProfile = "vda-small-mps-standard-v1"
	Prompt          = "深度动作捕捉"
	InitialStage    = "检查深度处理组件"
	Provider        = "local"
	ModelID         = "video-depth-anything-small"
	MaxDurationMs   = int64(15_100)
	OutputName      = "depth-action-reference.mp4"

	pythonEnv   = "BEEFTV_DEPTH_PYTHON"
	toolDirEnv  = "BEEFTV_DEPTH_TOOL_DIR"
	runtimeEnv  = "BEEFTV_DEPTH_RUNTIME"
	manifestEnv = "BEEFTV_DEPTH_MANIFEST_URL"

	componentR2Base           = "https://updates.beeftv.app/beeftv/components/depth-runtime-v2/"
	componentGHBase           = "https://github.com/glanderness/BeefTV/releases/download/depth-runtime-mirrors-v1/"
	componentV3R2Base         = "https://updates.beeftv.app/beeftv/components/depth-runtime-v3/"
	componentV3CNBBase        = "https://cnb.cool/beeftv-downloads/desktop/-/releases/download/depth-runtime-v3/"
	componentV3GHBase         = "https://github.com/glanderness/BeefTV/releases/download/depth-runtime-v3/"
	defaultManifestURL        = componentR2Base + "depth-runtime-manifest.json"
	defaultWindowsManifestURL = componentV3R2Base + "depth-runtime-manifest.v3.json"
)

// CreateRequest is the HTTP create body. Handler keeps the app alias.
type CreateRequest struct {
	ProjectID  string `json:"projectId"`
	ResourceID string `json:"resourceId"`
}

type Input struct {
	ResourceID string `json:"resourceId"`
	Profile    string `json:"profile"`
}

type Result struct {
	ResourceID     string  `json:"resourceId"`
	FileName       string  `json:"fileName"`
	Size           int64   `json:"size"`
	DurationMs     int64   `json:"durationMs"`
	Width          int     `json:"width"`
	Height         int     `json:"height"`
	FPS            float64 `json:"fps,omitempty"`
	Device         string  `json:"device,omitempty"`
	FallbackReason string  `json:"fallbackReason,omitempty"`
	RuntimeVersion string  `json:"runtimeVersion,omitempty"`
	ProcessingMs   int64   `json:"processingMs,omitempty"`
}

type DeviceChoice struct {
	Variant        string
	Device         string
	FallbackReason string
}

type Media interface {
	Open(userID, resourceID string) (*model.Resource, io.ReadCloser, error)
	SaveVideo(userID, fileName string, size int64, width, height int, durationMs int64, body io.ReadSeeker, sourceKey string) (*model.Resource, error)
}

type Tasks interface {
	Progress(task *model.Task, stage string, percent int) error
	Fail(task *model.Task, stage, message string) error
	Complete(task *model.Task, result Result) error
}

type Installer interface {
	Ensure(ctx context.Context, opts depthruntime.EnsureOptions) (depthruntime.Installation, error)
}

type CommandRun func(ctx context.Context, python, toolDir, modelRuntime, device, inputPath, outputDir string, onLine func(string)) error

type ImageDepthResult struct {
	OutputPath   string `json:"outputPath"`
	Width        int    `json:"width"`
	Height       int    `json:"height"`
	Backend      string `json:"backend"`
	Device       string `json:"device"`
	ProcessingMs int64  `json:"processingMs"`
}

type ImageRunFunc func(ctx context.Context, python, toolDir, modelRuntime, device, imagePath, outPath string) (ImageDepthResult, error)

type Deps struct {
	ProbeOutput                    func(context.Context, string) (mediatools.MediaMetadata, error)
	DataDir                        string
	Media                          Media
	Tasks                          Tasks
	Installer                      Installer
	WindowsManifestPublicKeyBase64 string
	GOOS                           string
	GOARCH                         string
	Run                            CommandRun
	RunImage                       ImageRunFunc
	Getenv                         func(key string) string
	Stat                           func(name string) error
	MkdirTemp                      func(dir, pattern string) (string, error)
	Configure                      func(*exec.Cmd)
}
