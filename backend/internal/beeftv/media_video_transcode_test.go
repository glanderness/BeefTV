package beeftv

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/playback"
)

func TestIsTranscodableVideoMime(t *testing.T) {
	transcodable := []string{
		"video/webm",
		"video/x-matroska",
		"video/matroska",
		"video/x-msvideo",
		"video/avi",
		"video/ogg",
		"video/x-m4v",
	}
	for _, mime := range transcodable {
		if !isTranscodableVideoMime(mime) {
			t.Fatalf("isTranscodableVideoMime(%q) = false, want true", mime)
		}
	}
	passthrough := []string{"video/mp4", "video/quicktime", "image/png", "audio/wav", ""}
	for _, mime := range passthrough {
		if isTranscodableVideoMime(mime) {
			t.Fatalf("isTranscodableVideoMime(%q) = true, want false", mime)
		}
	}
}

func makeTestWebMFixture(t *testing.T, withAudio bool) []byte {
	return makeTestWebMFixtureSized(t, withAudio, 320, 180)
}

func makeTestWebMFixtureSized(t *testing.T, withAudio bool, width, height int) []byte {
	t.Helper()
	ffmpeg, err := mediatools.ResolveFFmpeg()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	dir := t.TempDir()
	out := filepath.Join(dir, "clay.webm")
	args := []string{
		"-y", "-hide_banner", "-v", "error",
		"-f", "lavfi", "-i", fmt.Sprintf("testsrc=duration=2:size=%dx%d:rate=12", width, height),
	}
	if withAudio {
		args = append(args, "-f", "lavfi", "-i", "sine=frequency=440:duration=2")
	}
	args = append(args, "-c:v", "libvpx", "-b:v", "300k", "-pix_fmt", "yuv420p")
	if withAudio {
		if mediatools.SupportsFFmpegEncoder(ffmpeg, "libopus") {
			args = append(args, "-c:a", "libopus", "-b:a", "48k")
		} else if mediatools.SupportsFFmpegEncoder(ffmpeg, "libvorbis") {
			args = append(args, "-c:a", "libvorbis", "-q:a", "3")
		} else {
			t.Skip("neither libopus nor libvorbis encoder available")
		}
	}
	args = append(args, out)
	cmd := exec.Command(ffmpeg, args...)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("failed to generate webm fixture: %v (%s)", err, string(output))
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestUploadReferenceTranscodesWebMVideoToMP4(t *testing.T) {
	for _, tc := range []struct {
		name      string
		withAudio bool
		width     int
		height    int
		wantW     int
		wantH     int
	}{
		{name: "silent-clay-webm", withAudio: false, width: 320, height: 180, wantW: 320, wantH: 180},
		{name: "audio-webm", withAudio: true, width: 320, height: 180, wantW: 320, wantH: 180},
		{name: "odd-dimensions-webm", withAudio: false, width: 321, height: 181, wantW: 320, wantH: 180},
	} {
		t.Run(tc.name, func(t *testing.T) {
			webmBytes := makeTestWebMFixtureSized(t, tc.withAudio, tc.width, tc.height)
			var (
				createReq   UploadRequest
				putBytes    []byte
				inspectedW  int
				inspectedH  int
				inspectedMs int64
				inspectMime string
			)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads":
					if err := json.NewDecoder(r.Body).Decode(&createReq); err != nil {
						http.Error(w, err.Error(), http.StatusBadRequest)
						return
					}
					if createReq.Mime != "video/mp4" {
						w.WriteHeader(http.StatusBadRequest)
						_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "video_reference_upload_format_invalid", "message": "video reference upload format is invalid"}})
						return
					}
					_ = json.NewEncoder(w).Encode(UploadSession{
						Ticket:       "ticket-1",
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

			var tempPath string
			client := &MediaClient{
				BaseURL:       srv.URL,
				APIKey:        "sk-test",
				AllowHTTPTest: true,
				Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
					return io.NopCloser(bytes.NewReader(webmBytes)), "video/webm", int64(len(webmBytes)), nil
				},
				InspectReference: func(_ context.Context, _ LocalMediaReference, src io.ReaderAt, sz int64, mime string) error {
					inspectMime = mime
					if f, ok := src.(*os.File); ok {
						tempPath = f.Name()
					}
					inspectedW, inspectedH, inspectedMs = playback.ProbeVideoReader(src, sz)
					return nil
				},
			}

			gotURL, err := client.UploadReference(context.Background(), LocalMediaReference{
				MediaReference: MediaReference{Kind: "video", Role: "reference_video"},
				StorageKey:     "resource:clay-1",
				MIME:           "video/webm",
			})
			if err != nil {
				t.Fatalf("UploadReference failed: %v", err)
			}
			if !strings.HasSuffix(gotURL, "/media/out.mp4") {
				t.Fatalf("unexpected uploaded URL: %q", gotURL)
			}
			if inspectMime != "video/mp4" || createReq.Mime != "video/mp4" {
				t.Fatalf("mime mismatch: inspect=%q create=%q, want video/mp4", inspectMime, createReq.Mime)
			}
			if inspectedW != tc.wantW || inspectedH != tc.wantH || inspectedMs < 1500 {
				t.Fatalf("ProbeVideoReader on transcoded MP4 got %dx%d %dms, want %dx%d ~2000ms", inspectedW, inspectedH, inspectedMs, tc.wantW, tc.wantH)
			}
			if len(putBytes) < 12 || string(putBytes[4:8]) != "ftyp" {
				t.Fatalf("uploaded payload is not MP4 (len=%d)", len(putBytes))
			}
			sum := sha256.Sum256(putBytes)
			if createReq.Bytes != int64(len(putBytes)) || createReq.SHA256 != hex.EncodeToString(sum[:]) {
				t.Fatalf("create metadata mismatch: bytes=%d/%d sha=%s/%s", createReq.Bytes, len(putBytes), createReq.SHA256, hex.EncodeToString(sum[:]))
			}
			if tempPath == "" {
				t.Fatal("expected InspectReference to receive transcoded *os.File")
			}
			if _, statErr := os.Stat(tempPath); !os.IsNotExist(statErr) {
				t.Fatalf("expected temp transcoded MP4 %q to be cleaned up, statErr=%v", tempPath, statErr)
			}
		})
	}
}

func TestUploadReferenceTranscodeWebMCanceledPreservesError(t *testing.T) {
	if _, err := mediatools.ResolveFFmpeg(); err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	webmBytes := makeTestWebMFixture(t, false)
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	client := &MediaClient{
		BaseURL:       "http://127.0.0.1:1",
		APIKey:        "sk-test",
		AllowHTTPTest: true,
		Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
			return io.NopCloser(bytes.NewReader(webmBytes)), "video/webm", int64(len(webmBytes)), nil
		},
	}
	_, err := client.UploadReference(canceledCtx, LocalMediaReference{
		MediaReference: MediaReference{Kind: "video", Role: "reference_video"},
		StorageKey:     "resource:canceled-webm",
		MIME:           "video/webm",
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got: %v", err)
	}
}

func TestUploadReferenceTranscodeWebMFailureReturnsUserError(t *testing.T) {
	if _, err := mediatools.ResolveFFmpeg(); err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	corruptWebM := []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00}
	createCalled := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		createCalled = true
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	client := &MediaClient{
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		AllowHTTPTest: true,
		Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
			return io.NopCloser(bytes.NewReader(corruptWebM)), "video/webm", int64(len(corruptWebM)), nil
		},
	}
	_, err := client.UploadReference(context.Background(), LocalMediaReference{
		MediaReference: MediaReference{Kind: "video", Role: "reference_video"},
		StorageKey:     "resource:bad-webm",
		MIME:           "video/webm",
	})
	if err == nil {
		t.Fatal("expected transcode failure error")
	}
	if !strings.Contains(err.Error(), "暂不支持的格式") {
		t.Fatalf("expected user-facing format error, got: %v", err)
	}
	if createCalled {
		t.Fatal("must not call CreateUpload when WebM transcode fails")
	}
}
