package asset

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"testing"

	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
)

func makeTestGridPNGBytes(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x % 256), G: uint8(y % 256), B: 120, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func TestServiceSplitImageGridLifecycleAndIdempotency(t *testing.T) {
	svc, _, _ := newTestDomain(t)
	raw := makeTestGridPNGBytes(t, 240, 160)
	source, _, err := svc.Store("owner", "image", "sheet.png", "image/png", int64(len(raw)), 240, 160, 0, bytes.NewReader(raw), nil)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := svc.SplitImageGrid(context.Background(), "intruder", source.ID, mediatools.ImageGridSplitOptions{Rows: 2, Columns: 2}, ""); err == nil {
		t.Fatal("foreign user must not split image grid")
	}

	res, err := svc.SplitImageGrid(context.Background(), "owner", source.ID, mediatools.ImageGridSplitOptions{
		Rows:         2,
		Columns:      2,
		Cells:        []int{1, 3},
		TrimBorderPx: 4,
	}, "idem-grid-1")
	if err != nil {
		t.Fatalf("SplitImageGrid: %v", err)
	}
	if len(res.Cells) != 2 {
		t.Fatalf("expected 2 cells, got %d", len(res.Cells))
	}
	if res.Cells[0].Index != 1 || res.Cells[0].Resource.Kind != "image" || res.Cells[0].Resource.Width != 112 || res.Cells[0].Resource.Height != 72 {
		t.Fatalf("unexpected cell 1 resource: %+v", res.Cells[0])
	}
	if res.Cells[1].Index != 3 || res.Cells[1].Row != 1 || res.Cells[1].Column != 0 {
		t.Fatalf("unexpected cell 3 metadata: %+v", res.Cells[1])
	}

	retry, err := svc.SplitImageGrid(context.Background(), "owner", source.ID, mediatools.ImageGridSplitOptions{
		Rows:         2,
		Columns:      2,
		Cells:        []int{1, 3},
		TrimBorderPx: 4,
	}, "idem-grid-1")
	if err != nil || retry.Cells[0].Resource.ID != res.Cells[0].Resource.ID || retry.Cells[1].Resource.ID != res.Cells[1].Resource.ID {
		t.Fatalf("idempotency broken: %+v vs %+v (%v)", retry, res, err)
	}

	// Same idempotencyKey with different split options produces distinct resources
	diffOpts, err := svc.SplitImageGrid(context.Background(), "owner", source.ID, mediatools.ImageGridSplitOptions{
		Rows:    2,
		Columns: 2,
		Cells:   []int{2},
	}, "idem-grid-1")
	if err != nil || len(diffOpts.Cells) != 1 || diffOpts.Cells[0].Resource.ID == res.Cells[0].Resource.ID {
		t.Fatalf("expected distinct resource for different split options, got %+v (%v)", diffOpts, err)
	}

	// Reject non-image resource
	videoBytes := makeVideoFixtureBytes(t, false, "0.5")
	videoRes, _, err := svc.Store("owner", "video", "clip.mp4", "video/mp4", int64(len(videoBytes)), 80, 60, 0, bytes.NewReader(videoBytes), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SplitImageGrid(context.Background(), "owner", videoRes.ID, mediatools.ImageGridSplitOptions{Rows: 2, Columns: 2}, ""); err == nil {
		t.Fatal("video resource must be rejected by SplitImageGrid")
	}
}

type fakeCloudGridStore struct {
	src        model.Resource
	data       []byte
	cached     map[string]model.Resource
	openCalls  int
	storeCalls int
}

func (f *fakeCloudGridStore) ListResources(context.Context, string, int) ([]model.Resource, error) {
	return nil, nil
}
func (f *fakeCloudGridStore) LookupResource(_ context.Context, _, id string) (*model.Resource, error) {
	if id == f.src.ID {
		cp := f.src
		return &cp, nil
	}
	return nil, ResourceMissing()
}
func (f *fakeCloudGridStore) LookupReadyByUploadKey(_ context.Context, _, key string) (*model.Resource, error) {
	if r, ok := f.cached[key]; ok {
		cp := r
		return &cp, nil
	}
	return nil, nil
}
func (f *fakeCloudGridStore) StoreStream(context.Context, string, string, string, string, int64, int, int, int64, io.Reader, *string) (*model.Resource, bool, error) {
	return nil, false, nil
}
func (f *fakeCloudGridStore) StoreFile(context.Context, string, string, string, string, string, string, int, int, int64) (*model.Resource, error) {
	f.storeCalls++
	return &f.src, nil
}
func (f *fakeCloudGridStore) PresignDownloadURL(context.Context, string, string, string) (*model.Resource, string, error) {
	return nil, "", nil
}
func (f *fakeCloudGridStore) OpenStream(context.Context, string, string, int64) (*model.Resource, io.ReadCloser, int64, error) {
	f.openCalls++
	cp := f.src
	return &cp, io.NopCloser(bytes.NewReader(f.data)), int64(len(f.data)), nil
}
func (f *fakeCloudGridStore) DeleteResourcesInSpace(context.Context, string, []string) error {
	return nil
}

func TestSplitCloudImageGridPreDownloadCacheAndPixelCap(t *testing.T) {
	svc, _, _ := newTestDomain(t)
	oversizedPNGHeader := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 'I', 'H', 'D', 'R',
		0x00, 0x00, 0x1f, 0x40,
		0x00, 0x00, 0x1f, 0x40,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
	}
	store := &fakeCloudGridStore{
		src:    model.Resource{ID: "img-big", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "image", MimeType: "image/png", Status: model.ResourceStatusReady, ETag: "etag1", Width: 8000, Height: 8000},
		data:   oversizedPNGHeader,
		cached: map[string]model.Resource{},
	}
	svc.SetCloudResourceStore(store)
	if _, err := svc.SplitImageGrid(context.Background(), "u1", "img-big", mediatools.ImageGridSplitOptions{Rows: 2, Columns: 2}, "k1"); err == nil {
		t.Fatal("expected oversized pixel dimension rejection before full decode")
	}

	norm, _, err := mediatools.NormalizeImageGridSplitOptions(mediatools.ImageGridSplitOptions{Rows: 2, Columns: 2})
	if err != nil {
		t.Fatalf("normalize grid options: %v", err)
	}
	baseKey := scopedDeriveBaseKey("u1", &store.src, "image-grid-split", imageGridSplitFingerprint(norm), "k-cached")
	for _, idx := range norm.Cells {
		uk := NormalizedUploadKey([]string{fmt.Sprintf("%s:cell:%d", baseKey, idx)})
		store.cached[*uk] = model.Resource{ID: fmt.Sprintf("cached-%d", idx), UserID: "u1", Kind: "image", Status: model.ResourceStatusReady}
	}
	beforeOpen := store.openCalls
	cachedRes, err := svc.SplitImageGrid(context.Background(), "u1", "img-big", mediatools.ImageGridSplitOptions{Rows: 2, Columns: 2}, "k-cached")
	if err != nil || len(cachedRes.Cells) != 4 || store.openCalls != beforeOpen {
		t.Fatalf("expected pre-download idempotency hit without OpenStream: res=%+v err=%v openCalls=%d vs %d", cachedRes, err, store.openCalls, beforeOpen)
	}
}
