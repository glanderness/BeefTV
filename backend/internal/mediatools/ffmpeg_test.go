package mediatools

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBundledFFmpegRelocationAndCLI(t *testing.T) {
	root := filepath.Join(t.TempDir(), "中文 install with spaces")
	want := filepath.Join(root, "media-runtime", "ffmpeg.exe")
	if err := os.MkdirAll(filepath.Dir(want), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(want, []byte("fixture"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, executable := range []string{filepath.Join(root, "BeefTV.exe"), filepath.Join(root, "cli", "beeftv.exe")} {
		if got := bundledFFmpeg(executable); got != want {
			t.Fatalf("bundle resolution: %q != %q", got, want)
		}
	}
}

func TestExplicitFFmpegOverrideDoesNotFallBack(t *testing.T) {
	want := filepath.Join(t.TempDir(), "missing.exe")
	t.Setenv(FFmpegPathEnv, want)
	got, err := ResolveFFmpeg()
	if err != nil || got != want {
		t.Fatalf("override = %q, %v", got, err)
	}
}

func TestNestedFFmpegWinsOverPreservedStandaloneRuntime(t *testing.T) {
	root := filepath.Join(t.TempDir(), "中文 install with spaces")
	legacy := filepath.Join(root, "media-runtime", "ffmpeg.exe")
	want := filepath.Join(root, "agent-host", "media-runtime", "ffmpeg.exe")
	for _, file := range []string{legacy, want} {
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("fixture"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, executable := range []string{filepath.Join(root, "BeefTV.exe"), filepath.Join(root, "cli", "beeftv.exe")} {
		if got := bundledFFmpeg(executable); got != want {
			t.Fatalf("preserved runtime won over update: %q != %q", got, want)
		}
	}
}

func TestFilterComplexScriptFlagFromHelp(t *testing.T) {
	cases := []struct {
		name string
		help string
		want string
	}{
		{
			name: "ffmpeg7_or_8_deprecated_script",
			help: "-filter_complex <graph_description>\n-filter_complex_script <filename>  deprecated, use -/filter_complex instead\n",
			want: "-/filter_complex",
		},
		{
			name: "ffmpeg9_removed_script",
			help: "-filter_complex <graph_description>  create a complex filtergraph\n",
			want: "-/filter_complex",
		},
		{
			name: "ffmpeg4_to_6_legacy_script",
			help: "-filter_complex <graph_description>\n-filter_complex_script <filename>  read complex filtergraph description from a file\n",
			want: "-filter_complex_script",
		},
		{
			name: "empty_or_unknown",
			help: "usage: custom-tool\n",
			want: "",
		},
	}
	for _, tc := range cases {
		if got := filterComplexScriptFlagFromHelp(tc.help); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}
