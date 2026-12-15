package task

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	cw "infinite-canvas/backend/internal/canvasworkflow"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/transcription"
)

type stubCloudResourceStore struct {
	mu          sync.Mutex
	resources   map[string]*model.Resource
	byUploadKey map[string]*model.Resource
	blobs       map[string][]byte
}

func (s *stubCloudResourceStore) ListResources(_ context.Context, _ string, _ int) ([]model.Resource, error) {
	return nil, nil
}

func (s *stubCloudResourceStore) LookupResource(_ context.Context, _, resourceID string) (*model.Resource, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.resources[resourceID]
	if !ok {
		return nil, localasset.ResourceMissing()
	}
	cp := *r
	return &cp, nil
}

func (s *stubCloudResourceStore) LookupReadyByUploadKey(_ context.Context, _, uploadKey string) (*model.Resource, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r, ok := s.byUploadKey[uploadKey]; ok && r != nil {
		cp := *r
		return &cp, nil
	}
	return nil, nil
}

func (s *stubCloudResourceStore) StoreStream(_ context.Context, userID, kind, fileName, mimeType string, _ int64, w, h int, durMs int64, body io.Reader, uploadKey *string) (*model.Resource, bool, error) {
	data, err := io.ReadAll(body)
	if err != nil {
		return nil, false, err
	}
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.blobs == nil {
		s.blobs = map[string][]byte{}
	}
	id := "cloud-out-" + shaHex[:8]
	res := &model.Resource{
		ID:         id,
		UserID:     userID,
		Provider:   model.ResourceProviderCloudSync,
		Kind:       kind,
		MimeType:   mimeType,
		Status:     model.ResourceStatusReady,
		Size:       int64(len(data)),
		ETag:       shaHex,
		Width:      w,
		Height:     h,
		DurationMs: durMs,
	}
	s.resources[id] = res
	s.blobs[id] = data
	if uploadKey != nil && *uploadKey != "" {
		s.byUploadKey[*uploadKey] = res
	}
	cp := *res
	return &cp, true, nil
}

func (s *stubCloudResourceStore) StoreFile(context.Context, string, string, string, string, string, string, int, int, int64) (*model.Resource, error) {
	return nil, errors.New("unexpected StoreFile")
}

func (s *stubCloudResourceStore) PresignDownloadURL(context.Context, string, string, string) (*model.Resource, string, error) {
	return nil, "", errors.New("unused")
}

func (s *stubCloudResourceStore) OpenStream(_ context.Context, _, resourceID string, _ int64) (*model.Resource, io.ReadCloser, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, ok := s.resources[resourceID]
	if !ok {
		return nil, nil, 0, localasset.ResourceMissing()
	}
	data := s.blobs[resourceID]
	cp := *res
	return &cp, io.NopCloser(bytes.NewReader(data)), int64(len(data)), nil
}

func (s *stubCloudResourceStore) DeleteResourcesInSpace(context.Context, string, []string) error {
	return nil
}

type stubCloudMediaBackend struct {
	mu               sync.Mutex
	composeCalls     []string
	transcribeCalls  []string
	audioCalls       []string
	nextJobID        string
	failComposeOnce  bool
	composeAttempt   int
	store            *stubCloudResourceStore
}

func (m *stubCloudMediaBackend) GetQuota(context.Context, string) (*localasset.CloudMediaQuota, error) {
	return &localasset.CloudMediaQuota{Eligible: true}, nil
}

func (m *stubCloudMediaBackend) ComposeTimeline(_ context.Context, userID, requestID, existingJobID, artifactIdentity string, _ *editing.Plan, onJobAccepted func(string) error, onProgress func(string, int) error) (*model.Resource, error) {
	m.mu.Lock()
	m.composeCalls = append(m.composeCalls, requestID+"|existing="+existingJobID)
	m.composeAttempt++
	attempt := m.composeAttempt
	shouldFail := m.failComposeOnce && attempt == 1
	jobID := m.nextJobID
	m.mu.Unlock()

	if existingJobID == "" && onJobAccepted != nil {
		if err := onJobAccepted(jobID); err != nil {
			return nil, err
		}
	}
	if onProgress != nil {
		if err := onProgress("云端合成中…", 60); err != nil {
			return nil, err
		}
	}
	if shouldFail {
		return nil, errors.New("simulated mps failure")
	}
	res, _, err := m.store.StoreStream(context.Background(), userID, "video", "render.mp4", "video/mp4", 4, 1280, 720, 3000, bytes.NewReader([]byte("mp4!")), localasset.NormalizedUploadKey([]string{artifactIdentity}))
	return res, err
}

func (m *stubCloudMediaBackend) TranscribeResource(_ context.Context, _ string, _ string, _ string, requestID, existingJobID string, onJobAccepted func(string) error, _ func(string, int) error) (transcription.Result, error) {
	m.mu.Lock()
	m.transcribeCalls = append(m.transcribeCalls, requestID+"|existing="+existingJobID)
	m.mu.Unlock()
	if existingJobID == "" && onJobAccepted != nil {
		if err := onJobAccepted("mjob_asr_1"); err != nil {
			return transcription.Result{}, err
		}
	}
	return transcription.Result{
		Language: "zh",
		Segments: []transcription.Segment{{StartMs: 0, EndMs: 1200, Text: "云端字幕"}},
		SRT:      "1\n00:00:00,000 --> 00:00:01,200\n云端字幕\n",
	}, nil
}

func (m *stubCloudMediaBackend) ExtractVideoAudioOnly(_ context.Context, userID, _, requestID, existingJobID, artifactIdentity string, onJobAccepted func(string) error, _ func(string, int) error) (*model.Resource, error) {
	m.mu.Lock()
	m.audioCalls = append(m.audioCalls, requestID+"|existing="+existingJobID)
	m.mu.Unlock()
	if existingJobID == "" && onJobAccepted != nil {
		if err := onJobAccepted("mjob_aud_1"); err != nil {
			return nil, err
		}
	}
	res, _, err := m.store.StoreStream(context.Background(), userID, "audio", "out.mp3", "audio/mpeg", 3, 0, 0, 2000, bytes.NewReader([]byte("mp3")), localasset.NormalizedUploadKey([]string{artifactIdentity}))
	return res, err
}

func (m *stubCloudMediaBackend) SeparateVideoAudio(context.Context, string, string, string) (*localasset.SeparateVideoAudioResult, error) {
	return nil, nil
}
func (m *stubCloudMediaBackend) AddVideoLabel(context.Context, string, string, mediatools.VideoLabelOptions, string) (*localasset.DerivedVideoResult, error) {
	return nil, nil
}
func (m *stubCloudMediaBackend) TrimVideo(context.Context, string, string, localasset.TrimVideoRequest, string) (*localasset.TrimVideoResult, error) {
	return nil, nil
}
func (m *stubCloudMediaBackend) MergeVideos(context.Context, string, localasset.MergeVideosRequest, string) (*localasset.DerivedVideoResult, error) {
	return nil, nil
}
func (m *stubCloudMediaBackend) SplitVideoShots(context.Context, string, string, mediatools.VideoShotSplitOptions, string) (*localasset.SplitVideoShotsResult, error) {
	return nil, nil
}
func (m *stubCloudMediaBackend) PreparePlayback(context.Context, string, string) (*model.Resource, error) {
	return nil, nil
}
func (m *stubCloudMediaBackend) ProbeMediaMetadata(context.Context, string, string) (*model.Resource, error) {
	return nil, nil
}

func TestCloudMediaTaskPipelineZeroDiskAndIdempotentResume(t *testing.T) {
	dataDir := t.TempDir()
	_, db, _ := specializedSQLite(t, nil)
	repo := repository.New(db)

	cloudStore := &stubCloudResourceStore{
		resources:   map[string]*model.Resource{},
		byUploadKey: map[string]*model.Resource{},
		blobs:       map[string][]byte{},
	}
	// Seed a tiny PNG in cloudStore for image.crop and image.resize
	img := image.NewRGBA(image.Rect(0, 0, 80, 40))
	for y := 0; y < 40; y++ {
		for x := 0; x < 80; x++ {
			img.Set(x, y, color.RGBA{R: 120, G: 200, B: 80, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}
	cloudStore.resources["img-src"] = &model.Resource{ID: "img-src", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "image", MimeType: "image/png", Status: model.ResourceStatusReady, Width: 80, Height: 40}
	cloudStore.blobs["img-src"] = pngBuf.Bytes()
	// Minimal PNG signature + IHDR declaring 8000x8000 (> 32M maxCloudDecodedImagePixels)
	cloudStore.resources["img-oversized"] = &model.Resource{ID: "img-oversized", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "image", MimeType: "image/png", Status: model.ResourceStatusReady, Width: 8000, Height: 8000}
	cloudStore.blobs["img-oversized"] = []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 'I', 'H', 'D', 'R',
		0x00, 0x00, 0x1f, 0x40, // width = 8000
		0x00, 0x00, 0x1f, 0x40, // height = 8000
		0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
	}
	cloudStore.resources["vid-src"] = &model.Resource{ID: "vid-src", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "video", MimeType: "video/mp4", Status: model.ResourceStatusReady, DurationMs: 3000}

	backend := &stubCloudMediaBackend{nextJobID: "mjob_rnd_1", store: cloudStore}
	resources := localasset.NewService(localasset.Dependencies{
		Repository:   localasset.NewRepository(repo),
		Blobs:        localasset.NewFileStore(filepath.Join(dataDir, "resources")),
		DataDir:      dataDir,
		LocalStorage: false,
	})
	resources.SetCloudResourceStore(cloudStore)
	resources.SetCloudMedia(backend)

	lease := time.Now().Add(time.Minute)
	renderInputJSON, _ := json.Marshal(TimelineRenderInput{
		Timeline: renderableTimeline("resource:vid-src"),
	})

	// 1. Fail first attempt after onJobAccepted persists ProviderRequestID, then resume on restart with ProviderRequestID set.
	backend.failComposeOnce = true
	rt := &model.Task{
		ID: "rnd-task-1", UserID: "u1", Type: model.TaskTypeTimelineRender, Status: model.TaskStatusRunning,
		LeaseOwner: "w1", LeaseExpiresAt: &lease, Attempts: 1, InputJSON: string(renderInputJSON),
	}
	if err := db.Create(rt).Error; err != nil {
		t.Fatal(err)
	}
	if err := ProcessTimelineRender(context.Background(), repo, resources, nil, nil, nil, rt); err != nil {
		t.Fatalf("ProcessTimelineRender attempt 1: %v", err)
	}
	storedAfterFail, _ := repo.Task("rnd-task-1")
	if storedAfterFail.ProviderRequestID != "mjob_rnd_1" || storedAfterFail.Status != model.TaskStatusFailed {
		t.Fatalf("expected ProviderRequestID mjob_rnd_1 preserved on failure, got %+v", storedAfterFail)
	}

	// Simulate worker reclaim with Attempts=2 carrying ProviderRequestID
	if err := db.Model(&model.Task{}).Where("id = ?", "rnd-task-1").Updates(map[string]any{
		"status": model.TaskStatusRunning, "attempts": 2, "lease_owner": "w1", "lease_expires_at": &lease,
	}).Error; err != nil {
		t.Fatal(err)
	}
	resumed, _ := repo.Task("rnd-task-1")
	if err := ProcessTimelineRender(context.Background(), repo, resources, nil, nil, nil, resumed); err != nil {
		t.Fatalf("ProcessTimelineRender resume: %v", err)
	}
	doneTask, _ := repo.Task("rnd-task-1")
	if doneTask.Status != model.TaskStatusSucceeded || len(backend.composeCalls) != 2 {
		t.Fatalf("expected resumed render succeeded, got %+v calls=%v", doneTask, backend.composeCalls)
	}
	if !strings.Contains(backend.composeCalls[1], ":a2|existing=mjob_rnd_1") {
		t.Fatalf("expected retry to carry :a2 and existing=mjob_rnd_1, got %v", backend.composeCalls)
	}

	// 2. ProcessTimelineTranscription (Model == "") -> MPS ASR + ProviderRequestID
	beef, err := beeftv.NewWebService(beeftv.WebOptions{
		Origin: "https://beeftv.cn",
		ResolveUserCredential: func(context.Context, string, string) (beeftv.Credential, error) {
			return beeftv.Credential{APIKey: "sk-1", BaseURL: "https://beeftv.cn"}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer beef.Close()

	asrTask := &model.Task{
		ID: "asr-task-1", UserID: "u1", Type: model.TaskTypeTimelineTranscription, Status: model.TaskStatusRunning,
		LeaseOwner: "w1", LeaseExpiresAt: &lease, Attempts: 1, InputJSON: `{"resourceId":"vid-src","language":"zh"}`,
	}
	if err := db.Create(asrTask).Error; err != nil {
		t.Fatal(err)
	}
	if err := ProcessTimelineTranscription(context.Background(), repo, beef, nil, nil, func() error { return nil }, nil, nil, asrTask, resources); err != nil {
		t.Fatalf("ProcessTimelineTranscription cloud: %v", err)
	}
	storedASR, _ := repo.Task("asr-task-1")
	if storedASR.Status != model.TaskStatusSucceeded || storedASR.ProviderRequestID != "mjob_asr_1" || !strings.Contains(storedASR.ResultJSON, "云端字幕") {
		t.Fatalf("unexpected cloud ASR result: %+v", storedASR)
	}

	// 3. ProcessCanvasMedia: video.audio, image.crop, image.resize (high/nearest) succeed; video.crop/frame/replacement fail closed.
	for _, tc := range []struct {
		id       string
		node     cw.Node
		resID    string
		wantStat model.TaskStatus
	}{
		{
			id:       "cm-aud",
			resID:    "vid-src",
			wantStat: model.TaskStatusSucceeded,
			node:     cw.Node{ID: "n1", Role: "operation", OperationID: "video.audio", MediaType: "audio"},
		},
		{
			id:       "cm-crop",
			resID:    "img-src",
			wantStat: model.TaskStatusSucceeded,
			node:     cw.Node{ID: "n2", Role: "operation", OperationID: "image.crop", MediaType: "image", Config: map[string]any{"x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5}},
		},
		{
			id:       "cm-resize-high",
			resID:    "img-src",
			wantStat: model.TaskStatusSucceeded,
			node:     cw.Node{ID: "n3", Role: "operation", OperationID: "image.resize", MediaType: "image", Config: map[string]any{"longEdge": 40, "algorithm": "high"}},
		},
		{
			id:       "cm-resize-nearest",
			resID:    "img-src",
			wantStat: model.TaskStatusSucceeded,
			node:     cw.Node{ID: "n4", Role: "operation", OperationID: "image.resize", MediaType: "image", Config: map[string]any{"longEdge": 20, "algorithm": "nearest"}},
		},
		{
			id:       "cm-vid-crop",
			resID:    "vid-src",
			wantStat: model.TaskStatusFailed,
			node:     cw.Node{ID: "n5", Role: "operation", OperationID: "video.crop", MediaType: "video"},
		},
		{
			id:       "cm-vid-frame",
			resID:    "vid-src",
			wantStat: model.TaskStatusFailed,
			node:     cw.Node{ID: "n6", Role: "operation", OperationID: "video.frame", MediaType: "image"},
		},
		{
			id:       "cm-replace",
			resID:    "vid-src",
			wantStat: model.TaskStatusFailed,
			node:     cw.Node{ID: "n7", Role: "operation", OperationID: cw.ReplacementPrepareOperation, MediaType: "text"},
		},
		{
			id:       "cm-oversized-img",
			resID:    "img-oversized",
			wantStat: model.TaskStatusFailed,
			node:     cw.Node{ID: "n8", Role: "operation", OperationID: "image.crop", MediaType: "image", Config: map[string]any{"x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5}},
		},
	} {
		rawIn, _ := json.Marshal(CanvasMediaInput{Node: tc.node, ResourceID: tc.resID})
		taskRow := &model.Task{
			ID: tc.id, UserID: "u1", Type: model.TaskTypeCanvasMediaTransform, Status: model.TaskStatusRunning,
			LeaseOwner: "w1", LeaseExpiresAt: &lease, Attempts: 1, InputJSON: string(rawIn),
		}
		if err := db.Create(taskRow).Error; err != nil {
			t.Fatal(err)
		}
		if err := ProcessCanvasMedia(context.Background(), repo, resources, nil, nil, nil, nil, taskRow); err != nil {
			t.Fatalf("%s ProcessCanvasMedia err: %v", tc.id, err)
		}
		got, _ := repo.Task(tc.id)
		if got.Status != tc.wantStat {
			t.Fatalf("%s status = %q, want %q (err=%q)", tc.id, got.Status, tc.wantStat, got.Error)
		}
	}

	// Verify ZERO files created under <dataDir>/resources/
	if _, err := os.Stat(filepath.Join(dataDir, "resources")); !os.IsNotExist(err) {
		var files []string
		_ = filepath.Walk(filepath.Join(dataDir, "resources"), func(p string, info os.FileInfo, walkErr error) error {
			if walkErr == nil && info != nil && !info.IsDir() {
				files = append(files, p)
			}
			return nil
		})
		if len(files) > 0 {
			t.Fatalf("expected ZERO local files under dataDir/resources, got %v", files)
		}
	}
}
