package depthcapture

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestCaptureImageDepthUsesResolvedRuntimeAndReturnsDimensions(t *testing.T) {
	tmp := t.TempDir()
	imgPath := filepath.Join(tmp, "scene.jpg")
	outPath := filepath.Join(tmp, "out", "depth.png")
	if err := os.WriteFile(imgPath, []byte("fake-jpg"), 0o600); err != nil {
		t.Fatal(err)
	}

	var seenDevice, seenPython string
	svc := New(Deps{
		DataDir: tmp,
		GOOS:    "darwin",
		GOARCH:  "arm64",
		Getenv: func(key string) string {
			switch key {
			case pythonEnv:
				return "/custom/python"
			case toolDirEnv:
				return "/custom/tool"
			case runtimeEnv:
				return "/custom/runtime"
			default:
				return ""
			}
		},
		Stat: func(name string) error {
			if name == "/custom/python" || name == imgPath {
				return nil
			}
			return os.ErrNotExist
		},
		RunImage: func(_ context.Context, python, toolDir, modelRuntime, device, src, dst string) (ImageDepthResult, error) {
			seenPython = python
			seenDevice = device
			if toolDir != "/custom/tool" || modelRuntime != "/custom/runtime" {
				t.Fatalf("unexpected tool=%q runtime=%q", toolDir, modelRuntime)
			}
			if src != imgPath || dst != outPath {
				t.Fatalf("unexpected src=%q dst=%q", src, dst)
			}
			return ImageDepthResult{
				OutputPath:   dst,
				Width:        1024,
				Height:       576,
				Backend:      "pytorch",
				Device:       "mps",
				ProcessingMs: 420,
			}, nil
		},
	})

	res, err := svc.CaptureImageDepth(context.Background(), imgPath, outPath)
	if err != nil {
		t.Fatalf("CaptureImageDepth() error = %v", err)
	}
	if seenPython != "/custom/python" || seenDevice != "mps" {
		t.Fatalf("unexpected python=%q device=%q", seenPython, seenDevice)
	}
	if res.Width != 1024 || res.Height != 576 || res.Backend != "pytorch" {
		t.Fatalf("unexpected result = %+v", res)
	}
}
