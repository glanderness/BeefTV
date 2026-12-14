package depthcapture

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/desktopnet"
)

func TestWorkerFindsBundledMediaToolsWithoutShellPath(t *testing.T) {
	t.Setenv("PATH", "/usr/bin:/bin")
	t.Setenv("CANVAS_FFPROBE_PATH", "/Applications/BeefTV.app/Contents/Resources/agent-host/media-runtime/ffprobe")
	t.Setenv("CANVAS_FFMPEG_PATH", "/Applications/BeefTV.app/Contents/Resources/agent-host/media-runtime/ffmpeg")
	for _, platform := range []string{"darwin", "windows"} {
		env := WorkerEnvForPlatform("/depth/worker", platform)
		count := 0
		for _, entry := range env {
			if !strings.HasPrefix(entry, "PATH=") {
				continue
			}
			count++
			path := strings.TrimPrefix(entry, "PATH=")
			if !strings.HasPrefix(path, filepath.Dir(os.Getenv("CANVAS_FFPROBE_PATH"))+string(os.PathListSeparator)) || !strings.HasSuffix(path, "/usr/bin:/bin") {
				t.Fatalf("%s media PATH = %q", platform, path)
			}
			if platform == "windows" && !strings.Contains(path, filepath.Join("/depth", "bin")) {
				t.Fatalf("Windows component tools lost: %q", path)
			}
		}
		if count != 1 {
			t.Fatalf("%s has %d PATH entries", platform, count)
		}
	}
}

func TestWindowsWorkerUsesUTF8ForChineseProgressAndSkipsPyTorchEnvWhenNoVDADir(t *testing.T) {
	env := WorkerEnvForPlatform("C:/depth/worker", "windows")
	joined := strings.Join(env, "\n")
	if !strings.Contains(joined, "PYTHONIOENCODING=utf-8") {
		t.Fatal("Windows worker does not force UTF-8 for its progress output")
	}
	if strings.Contains(joined, "BEEFTV_VDA_SOURCE=") {
		t.Fatalf("Windows ONNX worker leaked BEEFTV_VDA_SOURCE without vda dir: %s", joined)
	}
}

func TestWorkerCheckpointDownloadUsesResolvedDesktopProxy(t *testing.T) {
	t.Cleanup(func() { _ = desktopnet.SetMode(desktopnet.DefaultMode) })
	_ = desktopnet.SetMode(desktopnet.ModeSystem)
	// Windows env vars are case-insensitive; set lowercase first so uppercase stays active on Windows while testing uppercase precedence on Unix.
	t.Setenv("https_proxy", "http://127.0.0.1:9999")
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:7890")
	t.Setenv("NO_PROXY", "")
	t.Setenv("no_proxy", "")
	env := WorkerEnvForPlatform("C:/depth/worker", "windows")
	joined := strings.Join(env, "\n")
	if !strings.Contains(joined, "HTTPS_PROXY=http://127.0.0.1:7890\nhttps_proxy=http://127.0.0.1:7890\nNO_PROXY=") {
		t.Fatal("worker curl does not share the component downloader's proxy selection")
	}
	t.Setenv("ALL_PROXY", "http://127.0.0.1:8888")
	t.Setenv("NO_PROXY", "cdn.example.com")
	command := exec.Command(os.Args[0], "-test.run=^TestDepthProxyChildProcess$")
	command.Env = append(WorkerEnvForPlatform("C:/depth/worker", "windows"), "BEEFTV_PROXY_TEST_HELPER=1")
	output, err := command.Output()
	if err != nil {
		t.Fatal(err)
	}
	var actual map[string]string
	if err := json.Unmarshal(output, &actual); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"HTTPS_PROXY", "https_proxy"} {
		if actual[key] != "http://127.0.0.1:7890" {
			t.Fatalf("child %s = %q", key, actual[key])
		}
	}
	if actual["NO_PROXY"] != "cdn.example.com" || actual["no_proxy"] != "cdn.example.com" || actual["ALL_PROXY"] != "" || actual["all_proxy"] != "" {
		t.Fatalf("child proxy exclusions = %+v", actual)
	}
}

func TestDepthProxyChildProcess(t *testing.T) {
	if os.Getenv("BEEFTV_PROXY_TEST_HELPER") != "1" {
		return
	}
	actual := map[string]string{}
	for _, key := range []string{"HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "ALL_PROXY", "all_proxy"} {
		actual[key] = os.Getenv(key)
	}
	_ = json.NewEncoder(os.Stdout).Encode(actual)
	os.Exit(0)
}

func TestChooseDeviceSelectsMacMPSAndWindowsDirectML(t *testing.T) {
	mac, err := ChooseDevice("darwin", "arm64")
	if err != nil || mac.Variant != "mps" || mac.Device != "mps" {
		t.Fatalf("Mac choice=%+v err=%v", mac, err)
	}
	windows, err := ChooseDevice("windows", "amd64")
	if err != nil || windows.Variant != "directml" || windows.Device != "directml" {
		t.Fatalf("Windows choice=%+v err=%v", windows, err)
	}
}

func TestSupportedPlatform(t *testing.T) {
	if !Supported("darwin", "arm64") || !Supported("windows", "amd64") {
		t.Fatal("supported platforms rejected")
	}
	if Supported("linux", "amd64") || Supported("darwin", "amd64") {
		t.Fatal("unsupported platform accepted")
	}
}
