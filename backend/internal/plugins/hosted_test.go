package plugins

import (
	"context"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/outbound"
)

func TestPluginsFailClosedAndScrubEnvInHostedMode(t *testing.T) {
	deny := false
	outbound.SetAllowPrivateUpstreams(&deny)
	t.Cleanup(func() { outbound.SetAllowPrivateUpstreams(nil) })

	scrubbed := strings.Join(scrubPackageFetchEnv([]string{
		"PATH=/usr/bin",
		"CANVAS_HOSTED_GATEWAY_SECRET=super-secret-0123456789abcdef0123456789",
		"CANVAS_HOSTED_API_KEY=sk-hosted-key",
		"DATABASE_URL=postgres://user:pass@db.internal/beeftv",
		"CANVAS_ALLOW_PRIVATE_UPSTREAMS=true",
	}), "\n")
	for _, forbidden := range []string{"CANVAS_HOSTED_", "DATABASE_URL=", "super-secret", "sk-hosted-key"} {
		if strings.Contains(scrubbed, forbidden) {
			t.Fatalf("scrubPackageFetchEnv leaked %q:\n%s", forbidden, scrubbed)
		}
	}
	if !strings.Contains(scrubbed, "CANVAS_ALLOW_PRIVATE_UPSTREAMS=false") {
		t.Fatalf("scrubPackageFetchEnv must enforce CANVAS_ALLOW_PRIVATE_UPSTREAMS=false:\n%s", scrubbed)
	}

	SetHostedMode(true)
	t.Cleanup(func() { SetHostedMode(false) })

	fetcher := NpmPackageFetcher([]string{"/bin/false"})
	if _, err := fetcher(context.Background(), "demo-plugin", NpmjsRegistry, t.TempDir()); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("NpmPackageFetcher in hosted mode = %v, want hosted_mode_disabled error", err)
	}

	rt, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := New(rt, nil)
	if _, err := svc.InstallPackageContext(context.Background(), "demo-plugin", ""); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("InstallPackageContext in hosted mode = %v, want hosted_mode_disabled error", err)
	}
	if _, err := svc.InstallPackageArchive([]byte("not-a-tgz"), ""); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("InstallPackageArchive in hosted mode = %v, want hosted_mode_disabled error", err)
	}
	if _, err := svc.UpdatePackage("demo-plugin", ""); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("UpdatePackage in hosted mode = %v, want hosted_mode_disabled error", err)
	}
	if _, err := svc.InstallUploaded("admin", []byte("zip"), "demo.beeftv-plugin"); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("InstallUploaded in hosted mode = %v, want hosted_mode_disabled error", err)
	}
	if _, err := svc.Install([]byte("zip"), "demo.beeftv-plugin"); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("Service.Install in hosted mode = %v, want hosted_mode_disabled error", err)
	}
	if _, err := rt.Install([]byte("zip"), "demo.beeftv-plugin"); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("Runtime.Install in hosted mode = %v, want hosted_mode_disabled error", err)
	}
}
