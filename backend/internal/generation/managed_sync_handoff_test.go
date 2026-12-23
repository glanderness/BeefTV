package generation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
)

type syncBlobTestResources struct {
	info      ResourceInfo
	lookupErr error
	openCalls atomic.Int32
}

func (s *syncBlobTestResources) Lookup(userID, resourceID string) (ResourceInfo, error) {
	if s.lookupErr != nil {
		return ResourceInfo{}, s.lookupErr
	}
	if userID != "user-1" || resourceID != s.info.ID {
		return ResourceInfo{}, errors.New("not owned")
	}
	return s.info, nil
}

func (s *syncBlobTestResources) Open(string, string) (ResourceInfo, io.ReadCloser, error) {
	s.openCalls.Add(1)
	return ResourceInfo{}, nil, errors.New("Open must not be called")
}

func (s *syncBlobTestResources) PublicURL(ResourceInfo, time.Time) (string, error) {
	return "", errors.New("unused")
}

func (s *syncBlobTestResources) HTTPSPublicURL(ResourceInfo, time.Time) (string, error) {
	return "", errors.New("unused")
}

func (s *syncBlobTestResources) LocalMode() bool { return false }

func TestManagedMediaClientWiresResolveSyncBlobOnlyForOfficialAuth(t *testing.T) {
	sum := sha256.Sum256([]byte("cloud-sync-bytes"))
	sha := hex.EncodeToString(sum[:])

	resPort := &syncBlobTestResources{
		info: ResourceInfoFromModel("user-1", &model.Resource{
			ID:       "res-1",
			Status:   model.ResourceStatusReady,
			Provider: model.ResourceProviderCloudSync,
			Bucket:   "team_alpha",
			ETag:     strings.ToUpper(sha),
			MimeType: "image/png",
			Size:     1024,
			Width:    1024,
			Height:   768,
		}),
	}
	if resPort.info.SHA256 != sha || resPort.info.TeamID != "team_alpha" {
		t.Fatalf("ResourceInfoFromModel did not normalize cloud sync metadata: %+v", resPort.info)
	}

	officialRuntime := Runtime{
		Call:      CallMeta{UserID: "user-1"},
		Endpoints: Endpoints{BeefTVVideoBaseURL: "https://beeftv.cn"},
		Resources: resPort,
	}
	ctx := WithRuntime(context.Background(), officialRuntime)

	// Custom / third-party gateway must NOT receive ResolveSyncBlob.
	customClient := envelopeMediaClient(ctx, Config{
		BaseURL:       "https://custom.example.com",
		APIKey:        "sk-custom",
		CredentialRef: "custom-ref",
	})
	if customClient.ResolveSyncBlob != nil || customClient.ValidateSyncBlob != nil {
		t.Fatalf("custom gateway must not receive sync-blob hooks")
	}

	// Official managed BeefTV channel wires ResolveSyncBlob and enforces team match.
	officialClient := envelopeMediaClient(ctx, Config{
		BaseURL:       "https://beeftv.cn",
		APIKey:        "sk-official",
		CredentialRef: beeftv.CredentialRef,
		ManagedTeamID: "team_alpha",
	})
	if officialClient.ResolveSyncBlob == nil {
		t.Fatalf("expected ResolveSyncBlob on official managed client")
	}
	blob, ok := officialClient.ResolveSyncBlob(ctx, "resource:res-1")
	if !ok || blob.SHA256 != sha || blob.Bytes != 1024 || blob.Mime != "image/png" {
		t.Fatalf("unexpected resolved blob: ok=%v blob=%+v", ok, blob)
	}

	// Mismatched team ID must return false.
	otherTeamClient := managedMediaClient(ctx, Config{
		BaseURL:       "https://beeftv.cn",
		APIKey:        "sk-official",
		CredentialRef: beeftv.CredentialRef,
		ManagedTeamID: "team_beta",
	})
	if _, ok := otherTeamClient.ResolveSyncBlob(ctx, "resource:res-1"); ok {
		t.Fatalf("mismatched team must not resolve sync blob")
	}

	// Local provider, non-ready status, and invalid SHA256 must return false.
	for name, r := range map[string]*model.Resource{
		"local":      {ID: "res-1", Status: model.ResourceStatusReady, Provider: "local", ETag: sha, Size: 1024},
		"not-ready":  {ID: "res-1", Status: model.ResourceStatusPending, Provider: model.ResourceProviderCloudSync, Bucket: "team_alpha", ETag: sha, Size: 1024},
		"bad-sha":    {ID: "res-1", Status: model.ResourceStatusReady, Provider: model.ResourceProviderCloudSync, Bucket: "team_alpha", ETag: "not-hex", Size: 1024},
		"zero-bytes": {ID: "res-1", Status: model.ResourceStatusReady, Provider: model.ResourceProviderCloudSync, Bucket: "team_alpha", ETag: sha, Size: 0},
	} {
		t.Run("skip-"+name, func(t *testing.T) {
			rp := &syncBlobTestResources{info: ResourceInfoFromModel("user-1", r)}
			c := managedMediaClient(WithRuntime(context.Background(), Runtime{
				Call:      CallMeta{UserID: "user-1"},
				Endpoints: Endpoints{BeefTVVideoBaseURL: "https://beeftv.cn"},
				Resources: rp,
			}), Config{
				BaseURL:       "https://beeftv.cn",
				APIKey:        "sk-official",
				CredentialRef: beeftv.CredentialRef,
				ManagedTeamID: "team_alpha",
			})
			if _, ok := c.ResolveSyncBlob(context.Background(), "resource:res-1"); ok {
				t.Fatalf("expected ResolveSyncBlob=false for %s", name)
			}
		})
	}
}

func TestPrepareBeefTVVideoReferencesHydratesCloudSyncDimensionsWithoutOpen(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	sum := sha256.Sum256([]byte("image-bytes"))
	sha := hex.EncodeToString(sum[:])

	var handoffCalls atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads/from-sync-blob" {
			handoffCalls.Add(1)
			var req beeftv.SyncBlobUploadRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(beeftv.UploadedMedia{
				URL:    srv.URL + "/v1/media/refs/hydrated.k1.sig",
				Kind:   req.Kind,
				Mime:   req.Mime,
				Bytes:  req.Bytes,
				SHA256: req.SHA256,
			})
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	resPort := &syncBlobTestResources{
		info: ResourceInfoFromModel("user-1", &model.Resource{
			ID:       "img-1",
			Status:   model.ResourceStatusReady,
			Provider: model.ResourceProviderCloudSync,
			ETag:     sha,
			MimeType: "image/png",
			Size:     2048,
			Width:    1024,
			Height:   768,
		}),
	}
	cfg := Config{
		BaseURL:       srv.URL,
		APIKey:        "sk-official",
		CredentialRef: beeftv.CredentialRef,
	}
	ctx := WithRuntime(context.Background(), Runtime{
		Call:      CallMeta{UserID: "user-1"},
		Endpoints: Endpoints{BeefTVVideoBaseURL: srv.URL},
		Resources: resPort,
	})
	input := &Input{
		Mode: "video",
		// Media omits Width/Height intentionally to verify hydration from ResourceInfo.
		ReferenceImages: []Media{{ID: "img-1", StorageKey: "resource:img-1", MimeType: "image/png"}},
	}
	if err := PrepareBeefTVVideoReferences(ctx, cfg, input, nil); err != nil {
		t.Fatalf("PrepareBeefTVVideoReferences failed: %v", err)
	}
	if resPort.openCalls.Load() != 0 {
		t.Fatalf("expected 0 Open calls, got %d", resPort.openCalls.Load())
	}
	if handoffCalls.Load() != 1 {
		t.Fatalf("expected 1 from-sync-blob call, got %d", handoffCalls.Load())
	}
	if !strings.HasSuffix(input.ReferenceImages[0].URL, "/v1/media/refs/hydrated.k1.sig") {
		t.Fatalf("unexpected rewritten url: %s", input.ReferenceImages[0].URL)
	}
	if input.ReferenceImages[0].Width != 1024 || input.ReferenceImages[0].Height != 768 {
		t.Fatalf("expected hydrated dimensions, got %dx%d", input.ReferenceImages[0].Width, input.ReferenceImages[0].Height)
	}
}
