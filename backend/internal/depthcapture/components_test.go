package depthcapture

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/depthruntime"
	"infinite-canvas/backend/internal/model"
)

func TestComponentManifestMirrorsRespectExplicitOverride(t *testing.T) {
	for _, platform := range []string{"darwin-arm64", "windows-amd64"} {
		for _, override := range []string{"", "https://custom.invalid/manifest"} {
			variant := "mps"
			if platform == "windows-amd64" {
				variant = "directml"
			}
			svc := New(Deps{DataDir: t.TempDir(), WindowsManifestPublicKeyBase64: base64.StdEncoding.EncodeToString(make([]byte, 32)), Getenv: func(key string) string {
				if key == manifestEnv {
					return override
				}
				return ""
			}})
			options, err := svc.componentOptions(platform, variant)
			if err != nil {
				t.Fatal(err)
			}
			if override != "" {
				if options.ManifestURL != override || len(options.ManifestMirrors) != 0 {
					t.Fatalf("override leaked mirrors: %+v", options)
				}
				continue
			}
			expectedURL := componentR2Base + "depth-runtime-manifest.json"
			expectedMirrors := []string{componentGHBase + "depth-runtime-manifest.json"}
			if platform == "windows-amd64" {
				expectedURL = componentV3R2Base + "depth-runtime-manifest.v3.json"
				expectedMirrors = []string{
					componentV3CNBBase + "depth-runtime-manifest.v3.json",
					componentV3GHBase + "depth-runtime-manifest.v3.json",
				}
			}
			if options.ManifestURL != expectedURL || !reflect.DeepEqual(options.ManifestMirrors, expectedMirrors) {
				t.Fatalf("default sources: %+v", options)
			}
			if platform == "darwin-arm64" && (options.FallbackManifest == nil || !strings.HasPrefix(options.FallbackManifest.Runtime.URLs[0], componentR2Base) || !strings.HasPrefix(options.FallbackManifest.Model.URLs[0], componentR2Base)) {
				t.Fatalf("fallback order: %+v", options.FallbackManifest)
			}
		}
	}
}

func TestCaptureDoesNotDownloadMissingComponents(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1); http.Error(w, "must not fetch", 500) }))
	defer server.Close()
	tasks := &fakeTasks{}
	svc := New(Deps{GOOS: "darwin", GOARCH: "arm64", DataDir: t.TempDir(), Media: &fakeMedia{resource: testVideo(), body: []byte("mp4")}, Tasks: tasks, Getenv: func(key string) string {
		if key == manifestEnv {
			return server.URL
		}
		return ""
	}})
	if err := svc.Process(context.Background(), &model.Task{ID: "depth", UserID: "user-1", InputJSON: `{"resourceId":"res-1"}`}); err != nil {
		t.Fatal(err)
	}
	if hits.Load() != 0 || !strings.Contains(tasks.failMsg, "设置") {
		t.Fatalf("implicit download: hits=%d failure=%s", hits.Load(), tasks.failMsg)
	}
}

type cancellableInstaller struct {
	started chan struct{}
	hits    atomic.Int32
}

func (i *cancellableInstaller) Ensure(ctx context.Context, _ depthruntime.EnsureOptions) (depthruntime.Installation, error) {
	i.hits.Add(1)
	close(i.started)
	<-ctx.Done()
	return depthruntime.Installation{}, ctx.Err()
}

func TestExplicitComponentDownloadIsSingleAndPausesWithoutRestarting(t *testing.T) {
	installer := &cancellableInstaller{started: make(chan struct{})}
	svc := New(Deps{GOOS: "darwin", GOARCH: "arm64", DataDir: t.TempDir(), Installer: installer})
	// State represents a completed metadata-only check before user confirmation.
	svc.componentState = ComponentState{Status: "not_installed", Variant: "mps", DataDir: svc.dataDir, DownloadBytes: 100, RequiredBytes: 200, FreeBytes: 1000}
	if installer.hits.Load() != 0 {
		t.Fatal("status started download")
	}
	if _, err := svc.StartComponentDownload(context.Background()); err != nil {
		t.Fatal(err)
	}
	<-installer.started
	if _, err := svc.StartComponentDownload(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := svc.PauseComponentDownload(ctx); err != nil {
		t.Fatal(err)
	}
	state, err := svc.ComponentStatus(ctx)
	if err != nil || state.Status != "paused" || installer.hits.Load() != 1 {
		t.Fatalf("state=%+v hits=%d err=%v", state, installer.hits.Load(), err)
	}
}

type committedInstaller struct{ started chan struct{} }

func (i committedInstaller) Ensure(ctx context.Context, _ depthruntime.EnsureOptions) (depthruntime.Installation, error) {
	close(i.started)
	<-ctx.Done()
	// Installation committed just before the cancellation was observed.
	return depthruntime.Installation{Python: "installed"}, nil
}

func TestCancellationDoesNotRelabelCommittedInstallation(t *testing.T) {
	installer := committedInstaller{started: make(chan struct{})}
	svc := New(Deps{GOOS: "darwin", GOARCH: "arm64", DataDir: t.TempDir(), Installer: installer})
	svc.componentState = ComponentState{Status: "not_installed", Variant: "mps", DataDir: svc.dataDir, DownloadBytes: 100, RequiredBytes: 200, FreeBytes: 1}
	state, err := svc.ComponentStatus(context.Background())
	if err != nil || state.FreeBytes <= 1 {
		t.Fatalf("space was not refreshed: %+v %v", state, err)
	}
	if _, err := svc.StartComponentDownload(context.Background()); err != nil {
		t.Fatal(err)
	}
	<-installer.started
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := svc.PauseComponentDownload(ctx); err != nil {
		t.Fatal(err)
	}
	state, err = svc.ComponentStatus(ctx)
	if err != nil || state.Status != "ready" || state.Error != "" {
		t.Fatalf("committed install misreported: %+v %v", state, err)
	}
}

func TestFailedConcurrentRefreshCannotEraseConfirmedDownloadPlan(t *testing.T) {
	installer := &cancellableInstaller{started: make(chan struct{})}
	var svc *Service
	var refresh atomic.Bool
	svc = New(Deps{GOOS: "darwin", GOARCH: "arm64", DataDir: t.TempDir(), Installer: installer, Getenv: func(key string) string {
		if key == manifestEnv && !refresh.Swap(true) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			_, _ = svc.ComponentStatus(ctx, true)
		}
		return ""
	}})
	svc.componentState = ComponentState{Status: "not_installed", Variant: "mps", DataDir: svc.dataDir, DownloadBytes: 100, RequiredBytes: 200, FreeBytes: 1000}
	state, err := svc.StartComponentDownload(context.Background())
	if err != nil || state.DataDir != svc.dataDir || state.DownloadBytes != 100 || state.Variant != "mps" {
		t.Fatalf("lost confirmed plan: %+v %v", state, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := svc.PauseComponentDownload(ctx); err != nil {
		t.Fatal(err)
	}
}

type speedReportingInstaller struct {
	done chan struct{}
}

func (i speedReportingInstaller) Ensure(_ context.Context, opts depthruntime.EnsureOptions) (depthruntime.Installation, error) {
	opts.Progress("runtime", depthruntime.Progress{Downloaded: 1 << 20, Total: 10 << 20})
	time.Sleep(550 * time.Millisecond)
	opts.Progress("runtime", depthruntime.Progress{Downloaded: 6 << 20, Total: 10 << 20})
	close(i.done)
	time.Sleep(100 * time.Millisecond)
	return depthruntime.Installation{Python: "python"}, nil
}

func TestDownloadTracksRollingBytesPerSecondAndResetsOnReady(t *testing.T) {
	done := make(chan struct{})
	svc := New(Deps{
		GOOS:                           "windows",
		GOARCH:                         "amd64",
		DataDir:                        t.TempDir(),
		WindowsManifestPublicKeyBase64: base64.StdEncoding.EncodeToString(make([]byte, 32)),
		Installer:                      speedReportingInstaller{done: done},
	})
	svc.componentState = ComponentState{Status: "not_installed", Variant: "directml", DataDir: svc.dataDir, DownloadBytes: 10 << 20, RequiredBytes: 20 << 20, FreeBytes: 100 << 20}
	if _, err := svc.StartComponentDownload(context.Background()); err != nil {
		t.Fatal(err)
	}
	<-done
	mid, err := svc.ComponentStatus(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if mid.BytesPerSecond <= 0 || mid.Variant != "directml" {
		t.Fatalf("expected positive speed and directml variant, got %+v", mid)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		endState, _ := svc.ComponentStatus(context.Background())
		if endState.Status == "ready" {
			if endState.BytesPerSecond != 0 {
				t.Fatalf("expected speed reset to 0 on ready, got %d", endState.BytesPerSecond)
			}
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("download did not finish within timeout")
}

type resumeSpeedInstaller struct {
	done chan struct{}
}

func (i resumeSpeedInstaller) Ensure(_ context.Context, opts depthruntime.EnsureOptions) (depthruntime.Installation, error) {
	// Resuming from 100 MiB already on disk must not compute a 100 MiB spike on the first tick.
	opts.Progress("runtime", depthruntime.Progress{Downloaded: 100 << 20, Total: 200 << 20})
	time.Sleep(550 * time.Millisecond)
	opts.Progress("runtime", depthruntime.Progress{Downloaded: 101 << 20, Total: 200 << 20})
	close(i.done)
	time.Sleep(100 * time.Millisecond)
	return depthruntime.Installation{Python: "python"}, nil
}

func TestDownloadResumeAvoidsInitialOffsetSpeedSpike(t *testing.T) {
	done := make(chan struct{})
	svc := New(Deps{
		GOOS:                           "windows",
		GOARCH:                         "amd64",
		DataDir:                        t.TempDir(),
		WindowsManifestPublicKeyBase64: base64.StdEncoding.EncodeToString(make([]byte, 32)),
		Installer:                      resumeSpeedInstaller{done: done},
	})
	svc.componentState = ComponentState{Status: "not_installed", Variant: "directml", DataDir: svc.dataDir, DownloadBytes: 200 << 20, RequiredBytes: 400 << 20, FreeBytes: 800 << 20}
	if _, err := svc.StartComponentDownload(context.Background()); err != nil {
		t.Fatal(err)
	}
	<-done
	mid, err := svc.ComponentStatus(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if mid.BytesPerSecond <= 0 || mid.BytesPerSecond > 10<<20 {
		t.Fatalf("expected delta-only resume speed <= 10 MiB/s, got %d", mid.BytesPerSecond)
	}
}
