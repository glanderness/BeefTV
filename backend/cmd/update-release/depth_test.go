package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"infinite-canvas/backend/internal/depthruntime"
)

func TestDepthSigningRoundTripAndTamper(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(rand.Reader)
	t.Setenv(privateKeyEnv, base64.StdEncoding.EncodeToString(private))
	t.Setenv(publicKeyEnv, base64.StdEncoding.EncodeToString(public))
	root := t.TempDir()
	artifact := depthruntime.Artifact{URLs: []string{"https://example.com/runtime.zip"}, Size: 1, SHA256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", Files: 1, ExpandedSize: 1}
	for _, tc := range []struct {
		name     string
		manifest depthruntime.Manifest
	}{
		{
			name:     "v2",
			manifest: depthruntime.Manifest{Version: 2, Runtimes: map[string]depthruntime.Artifact{"windows-amd64/cpu": artifact, "windows-amd64/cuda": artifact}, Model: artifact},
		},
		{
			name:     "v3",
			manifest: depthruntime.Manifest{Version: 3, Runtimes: map[string]depthruntime.Artifact{"windows-amd64/directml": artifact}, Model: artifact},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(publicKeyEnv, base64.StdEncoding.EncodeToString(public))
			input, output := filepath.Join(root, tc.name+"-payload.json"), filepath.Join(root, tc.name+"-signed.json")
			raw, _ := json.Marshal(tc.manifest)
			if err := os.WriteFile(input, raw, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := cmdDepthManifest("sign-depth", []string{"--input", input, "--output", output}, io.Discard, io.Discard); err != nil {
				t.Fatal(err)
			}
			if err := cmdDepthManifest("verify-depth", []string{"--input", output}, io.Discard, io.Discard); err != nil {
				t.Fatal(err)
			}
			other, _, _ := ed25519.GenerateKey(rand.Reader)
			t.Setenv(publicKeyEnv, base64.StdEncoding.EncodeToString(other))
			if err := cmdDepthManifest("verify-depth", []string{"--input", output}, io.Discard, io.Discard); err == nil {
				t.Fatal("accepted wrong public key")
			}
		})
	}
}
