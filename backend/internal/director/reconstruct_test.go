package director

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/depthcapture"
	"infinite-canvas/backend/internal/model"
)

type memResourceStore struct {
	files map[string][]byte
	seq   int
}

func makeSamplePNG(w, h int) []byte {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 120, G: 40, B: 0, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func (m *memResourceStore) Open(userID, resourceID string) (*model.Resource, io.ReadCloser, error) {
	raw, ok := m.files[resourceID]
	if !ok {
		return nil, nil, os.ErrNotExist
	}
	return &model.Resource{ID: resourceID, UserID: userID, MimeType: "image/png"}, io.NopCloser(bytes.NewReader(raw)), nil
}

func (m *memResourceStore) UploadLocalFile(userID, _ string, size int64, kind string, width, height int, _ int64, file io.ReadSeeker, _ ...string) (*model.Resource, error) {
	raw, err := io.ReadAll(file)
	if err != nil {
		return nil, err
	}
	m.seq++
	id := "res-out-" + string(rune('0'+m.seq))
	m.files[id] = raw
	return &model.Resource{ID: id, UserID: userID, MimeType: "image/png", Width: width, Height: height, Size: size, Kind: kind}, nil
}

type fakeCloudCred struct {
	connected bool
	baseURL   string
	apiKey    string
}

func (c fakeCloudCred) HasManagedCredential() bool { return c.connected }
func (c fakeCloudCred) ManagedSearchCredential() (string, string, error) {
	return c.baseURL, c.apiKey, nil
}

type fakeLocalDepth struct {
	pngBytes []byte
}

func (l fakeLocalDepth) CaptureImageDepth(_ context.Context, _, outPath string) (depthcapture.ImageDepthResult, error) {
	if err := os.WriteFile(outPath, l.pngBytes, 0o600); err != nil {
		return depthcapture.ImageDepthResult{}, err
	}
	return depthcapture.ImageDepthResult{OutputPath: outPath, Width: 64, Height: 48, Backend: "pytorch", Device: "mps"}, nil
}

func TestReconstructorCloudDefaultAndLocalFallbackOption(t *testing.T) {
	srcPNG := makeSamplePNG(64, 48)
	depthPNG := makeSamplePNG(64, 48)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/images/edits" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer sk-test" {
			t.Fatalf("missing bearer token: %q", r.Header.Get("Authorization"))
		}
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			t.Fatal(err)
		}
		if r.FormValue("model") != CloudScene3DModel {
			t.Fatalf("unexpected model: %q", r.FormValue("model"))
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{{"b64_json": base64.StdEncoding.EncodeToString(depthPNG)}},
			"scene_3d": map[string]any{
				"encoding":    DepthEncodingDA3Metric16,
				"depth_min_m": 0.2,
				"depth_max_m": 80.0,
				"fov_y_deg":   54.5,
				"width":       64,
				"height":      48,
			},
		})
	}))
	defer srv.Close()

	store := &memResourceStore{files: map[string][]byte{"src-1": srcPNG}}
	rec := &Reconstructor{
		Resources:   store,
		Credentials: fakeCloudCred{connected: true, baseURL: srv.URL + "/v1", apiKey: "sk-test"},
		LocalDepth:  fakeLocalDepth{pngBytes: depthPNG},
		HTTPClient:  srv.Client(),
		LocalURLFn:  func() string { return "" },
	}

	// Default mode is cloud
	cloudRes, err := rec.Reconstruct(context.Background(), ReconstructRequest{
		UserID:          "u1",
		ImageResourceID: "src-1",
	})
	if err != nil {
		t.Fatalf("cloud Reconstruct error = %v", err)
	}
	if cloudRes.Mode != ReconstructCloud || cloudRes.StageKind != StageKindMetric3D || cloudRes.DepthEncoding != DepthEncodingDA3Metric16 {
		t.Fatalf("unexpected cloud result: %+v", cloudRes)
	}
	if cloudRes.FOVDeg != 54.5 || cloudRes.Width != 64 || cloudRes.Height != 48 {
		t.Fatalf("unexpected cloud geometry: %+v", cloudRes)
	}

	// User explicitly switches to local free depth
	localRes, err := rec.Reconstruct(context.Background(), ReconstructRequest{
		UserID:          "u1",
		Mode:            ReconstructLocal,
		ImageResourceID: "src-1",
	})
	if err != nil {
		t.Fatalf("local Reconstruct error = %v", err)
	}
	if localRes.Mode != ReconstructLocal || localRes.StageKind != StageKindDepthMesh || localRes.DepthEncoding != DepthEncodingGray8 {
		t.Fatalf("unexpected local result: %+v", localRes)
	}

	// Unconnected cloud returns actionable guidance instead of silent fake success
	recNoAuth := &Reconstructor{
		Resources:   store,
		Credentials: fakeCloudCred{connected: false},
		LocalDepth:  fakeLocalDepth{pngBytes: depthPNG},
		LocalURLFn:  func() string { return "" },
	}
	_, err = recNoAuth.Reconstruct(context.Background(), ReconstructRequest{UserID: "u1", ImageResourceID: "src-1"})
	if err == nil || !strings.Contains(err.Error(), "本地免费深度") {
		t.Fatalf("expected clear fallback guidance error, got %v", err)
	}
}
