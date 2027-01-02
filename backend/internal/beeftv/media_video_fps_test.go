package beeftv

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/playback"
)

func makeTestMP4WithRate(t *testing.T, rate string) []byte {
	t.Helper()
	ffmpeg, err := mediatools.ResolveFFmpeg()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	out := filepath.Join(t.TempDir(), "clip.mp4")
	cmd := exec.Command(
		ffmpeg, "-y", "-hide_banner", "-v", "error",
		"-f", "lavfi", "-i", "testsrc=duration=2:size=320x180:rate="+rate,
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
		out,
	)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg failed: %v (%s)", err, string(output))
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestUploadReferenceNormalizesSubMinVideoFPS(t *testing.T) {
	cases := []struct {
		name              string
		inputRate         string
		minVideoFPS       float64
		wantNormalizedFPS float64
		expectChanged     bool
	}{
		{
			name:              "ntsc_23976_normalized_to_24",
			inputRate:         "24000/1001",
			minVideoFPS:       24,
			wantNormalizedFPS: 24,
			expectChanged:     true,
		},
		{
			name:              "cfr_24_passthrough",
			inputRate:         "24",
			minVideoFPS:       24,
			wantNormalizedFPS: 24,
			expectChanged:     false,
		},
		{
			name:              "cfr_30_passthrough",
			inputRate:         "30",
			minVideoFPS:       24,
			wantNormalizedFPS: 30,
			expectChanged:     false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rawMP4 := makeTestMP4WithRate(t, tc.inputRate)
			var putBytes []byte
			var inspectedFPS float64

			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads":
					_ = json.NewEncoder(w).Encode(UploadSession{
						Ticket:       "ticket-fps",
						UploadMethod: http.MethodPut,
						UploadURL:    "http://" + r.Host + "/put/object",
					})
				case r.Method == http.MethodPut && r.URL.Path == "/put/object":
					var err error
					putBytes, err = io.ReadAll(r.Body)
					if err != nil {
						http.Error(w, err.Error(), http.StatusInternalServerError)
						return
					}
					w.WriteHeader(http.StatusOK)
				case r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads/complete":
					sum := sha256.Sum256(putBytes)
					_ = json.NewEncoder(w).Encode(UploadedMedia{
						URL:    "http://" + r.Host + "/media/out.mp4",
						Kind:   "video",
						Mime:   "video/mp4",
						Bytes:  int64(len(putBytes)),
						SHA256: hex.EncodeToString(sum[:]),
					})
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			client := &MediaClient{
				BaseURL:       srv.URL,
				APIKey:        "sk-test",
				AllowHTTPTest: true,
				Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
					return io.NopCloser(bytes.NewReader(rawMP4)), "video/mp4", int64(len(rawMP4)), nil
				},
				InspectReference: func(_ context.Context, _ LocalMediaReference, src io.ReaderAt, sz int64, _ string) error {
					inspectedFPS = playback.ProbeVideoFPSReader(src, sz)
					return nil
				},
			}

			_, err := client.UploadReference(context.Background(), LocalMediaReference{
				MediaReference: MediaReference{Kind: "video", Role: "reference_video"},
				StorageKey:     "resource:" + tc.name,
				MIME:           "video/mp4",
				MinVideoFPS:    tc.minVideoFPS,
			})
			if err != nil {
				t.Fatalf("UploadReference failed: %v", err)
			}
			if inspectedFPS < tc.wantNormalizedFPS-0.05 {
				t.Fatalf("inspected FPS = %.4f, want >= %.2f", inspectedFPS, tc.wantNormalizedFPS)
			}
			changed := !bytes.Equal(putBytes, rawMP4)
			if changed != tc.expectChanged {
				t.Fatalf("payload changed=%v, want %v (inspectedFPS=%.4f)", changed, tc.expectChanged, inspectedFPS)
			}
		})
	}
}

func TestUploadReferenceMinVideoFPSBypassesCloudSyncHandoff(t *testing.T) {
	rawMP4 := makeTestMP4WithRate(t, "24000/1001")
	syncBlobCalled := false
	var putBytes []byte
	var inspectedFPS float64

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads/from-sync-blob":
			syncBlobCalled = true
			http.Error(w, "sync blob handoff must be bypassed when MinVideoFPS > 0", http.StatusInternalServerError)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads":
			_ = json.NewEncoder(w).Encode(UploadSession{
				Ticket:       "ticket-fps-nosync",
				UploadMethod: http.MethodPut,
				UploadURL:    "http://" + r.Host + "/put/object",
			})
		case r.Method == http.MethodPut && r.URL.Path == "/put/object":
			var err error
			putBytes, err = io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads/complete":
			sum := sha256.Sum256(putBytes)
			_ = json.NewEncoder(w).Encode(UploadedMedia{
				URL:    "http://" + r.Host + "/media/out.mp4",
				Kind:   "video",
				Mime:   "video/mp4",
				Bytes:  int64(len(putBytes)),
				SHA256: hex.EncodeToString(sum[:]),
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := &MediaClient{
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		AllowHTTPTest: true,
		ResolveSyncBlob: func(context.Context, string) (SyncBlobSource, bool) {
			syncBlobCalled = true
			return SyncBlobSource{
				SHA256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
				Mime:   "video/mp4",
				Bytes:  int64(len(rawMP4)),
			}, true
		},
		Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
			return io.NopCloser(bytes.NewReader(rawMP4)), "video/mp4", int64(len(rawMP4)), nil
		},
		InspectReference: func(_ context.Context, _ LocalMediaReference, src io.ReaderAt, sz int64, _ string) error {
			inspectedFPS = playback.ProbeVideoFPSReader(src, sz)
			return nil
		},
	}

	_, err := client.UploadReference(context.Background(), LocalMediaReference{
		MediaReference: MediaReference{Kind: "video", Role: "reference_video"},
		StorageKey:     "resource:sync-bypass-23976",
		MIME:           "video/mp4",
		MinVideoFPS:    24,
	})
	if err != nil {
		t.Fatalf("UploadReference failed: %v", err)
	}
	if syncBlobCalled {
		t.Fatal("expected ResolveSyncBlob/from-sync-blob to be bypassed when MinVideoFPS > 0")
	}
	if inspectedFPS < 23.99 {
		t.Fatalf("expected normalized >= 24fps, got %.4f", inspectedFPS)
	}
}
