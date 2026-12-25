package cloudmedia

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
)

type fakeSpaceStore struct {
	mu               sync.Mutex
	resources        map[string]*model.Resource
	byUploadKey      map[string]*model.Resource
	videoBytesByID   map[string][]byte
	adoptArtifactLog []string
	adoptBlobLog     []string
	playbackTeams    []string
	claimCount       atomic.Int32
	srvURL           string
	httpClient       *http.Client
	teamID           string
}

func (f *fakeSpaceStore) ResolveMediaCredential(ctx context.Context, userID, teamID string) (beeftv.Credential, string, error) {
	cred, ok := beeftv.RequestCredentialFromContext(ctx)
	if !ok {
		cred = beeftv.Credential{
			APIKey:       "sk-space",
			BaseURL:      f.srvURL,
			AccountID:    userID,
			ActiveTeamID: f.teamID,
		}
	}
	if cred.BaseURL == "" {
		cred.BaseURL = f.srvURL
	}
	space := "u:" + userID
	if cred.ActiveTeamID != "" {
		space = "t:" + cred.ActiveTeamID
	}
	return cred, space, nil
}

func (f *fakeSpaceStore) LookupResource(_ context.Context, _, resourceID string) (*model.Resource, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	res, ok := f.resources[resourceID]
	if !ok {
		return nil, localasset.ResourceMissing()
	}
	cp := *res
	return &cp, nil
}

func (f *fakeSpaceStore) LookupReadyByUploadKey(_ context.Context, _, uploadKey string) (*model.Resource, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if res, ok := f.byUploadKey[uploadKey]; ok && res != nil {
		cp := *res
		return &cp, nil
	}
	return nil, nil
}

func (f *fakeSpaceStore) PresignDownloadURL(_ context.Context, _, resourceID, _ string) (*model.Resource, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	res, ok := f.resources[resourceID]
	if !ok {
		return nil, "", localasset.ResourceMissing()
	}
	cp := *res
	return &cp, f.srvURL + "/blob/" + resourceID, nil
}

func (f *fakeSpaceStore) BlobHTTPClient() *http.Client { return f.httpClient }

func (f *fakeSpaceStore) AdoptRemoteArtifact(_ context.Context, userID, mediaType, artifactURL, fileName, identity string, _ int64, w, h int, durMs int64) (*model.Resource, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.adoptArtifactLog = append(f.adoptArtifactLog, fileName+"@"+artifactURL)
	id := fmt.Sprintf("adopted-%d", len(f.adoptArtifactLog))
	mime := "video/mp4"
	if mediaType == "audio" {
		mime = "audio/mpeg"
	}
	res := &model.Resource{
		ID:         id,
		UserID:     userID,
		Provider:   model.ResourceProviderCloudSync,
		Kind:       mediaType,
		Status:     model.ResourceStatusReady,
		ETag:       testSHA2,
		MimeType:   mime,
		Width:      w,
		Height:     h,
		DurationMs: durMs,
	}
	f.resources[id] = res
	if identity != "" {
		if uk := localasset.NormalizedUploadKey([]string{identity}); uk != nil {
			f.byUploadKey[*uk] = res
		}
	}
	cp := *res
	return &cp, nil
}

func (f *fakeSpaceStore) AdoptRemoteBlob(_ context.Context, _, artifactURL, fileName string, _ int64) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.adoptBlobLog = append(f.adoptBlobLog, fileName+"@"+artifactURL)
	return testSHA3, nil
}

func (f *fakeSpaceStore) AdoptMPSOutputArtifact(ctx context.Context, userID, mediaType, jobID, objectKey, fallbackURL, fileName, identity string, maxBytes int64, w, h int, durMs int64) (*model.Resource, error) {
	target := fallbackURL
	if strings.TrimSpace(objectKey) != "" {
		target = "mps://" + strings.TrimSpace(jobID) + "/" + strings.TrimPrefix(strings.TrimSpace(objectKey), "/")
	}
	return f.AdoptRemoteArtifact(ctx, userID, mediaType, target, fileName, identity, maxBytes, w, h, durMs)
}

func (f *fakeSpaceStore) AdoptMPSOutputBlob(ctx context.Context, userID, jobID, objectKey, fallbackURL, fileName string, maxBytes int64) (string, error) {
	target := fallbackURL
	if strings.TrimSpace(objectKey) != "" {
		target = "mps://" + strings.TrimSpace(jobID) + "/" + strings.TrimPrefix(strings.TrimSpace(objectKey), "/")
	}
	return f.AdoptRemoteBlob(ctx, userID, target, fileName, maxBytes)
}

func (f *fakeSpaceStore) ClaimCloudPlaybackTranscode(_ context.Context, userID, resourceID string) (*model.Resource, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	res := f.resources[resourceID]
	if res.PlaybackStatus == model.PlaybackStatusProcessing || res.PlaybackStatus == model.PlaybackStatusReady {
		cp := *res
		return &cp, false, nil
	}
	f.claimCount.Add(1)
	res.PlaybackStatus = model.PlaybackStatusProcessing
	cp := *res
	return &cp, true, nil
}

func (f *fakeSpaceStore) UpdatePlaybackState(ctx context.Context, _ string, resourceID, status, pbSHA, errText string) (*model.Resource, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if cred, ok := beeftv.RequestCredentialFromContext(ctx); ok {
		f.playbackTeams = append(f.playbackTeams, cred.ActiveTeamID)
	} else {
		f.playbackTeams = append(f.playbackTeams, "<none>")
	}
	res := f.resources[resourceID]
	res.PlaybackStatus = status
	res.PlaybackObjectKey = pbSHA
	res.PlaybackError = errText
	cp := *res
	return &cp, nil
}

func (f *fakeSpaceStore) UpdateMediaMetadata(_ context.Context, _ string, resourceID string, w, h int, durMs int64) (*model.Resource, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	res := f.resources[resourceID]
	if w > 0 {
		res.Width = w
	}
	if h > 0 {
		res.Height = h
	}
	if durMs > 0 {
		res.DurationMs = durMs
	}
	cp := *res
	return &cp, nil
}

func newCloudMediaHarness(t *testing.T, handler func(store *fakeSpaceStore, w http.ResponseWriter, r *http.Request)) (*Service, *fakeSpaceStore) {
	t.Helper()
	store := &fakeSpaceStore{
		resources:      map[string]*model.Resource{},
		byUploadKey:    map[string]*model.Resource{},
		videoBytesByID: map[string][]byte{},
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/blob/") {
			id := strings.TrimPrefix(r.URL.Path, "/blob/")
			store.mu.Lock()
			data := store.videoBytesByID[id]
			store.mu.Unlock()
			w.Header().Set("Content-Type", "video/mp4")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
			return
		}
		handler(store, w, r)
	}))
	t.Cleanup(srv.Close)
	store.srvURL = srv.URL
	store.httpClient = srv.Client()

	svc := New(Options{
		Space:               store,
		AllowUnsafeTestURLs: true,
		PollIntervals:       []time.Duration{2 * time.Millisecond},
	})
	t.Cleanup(func() { _ = svc.Close(context.Background()) })
	return svc, store
}

func TestServiceOperationsAndComposeIdempotency(t *testing.T) {
	var composeSubmits atomic.Int32
	var lastEditOp string
	var mu sync.Mutex
	svc, store := newCloudMediaHarness(t, func(store *fakeSpaceStore, w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/beeftv/media/compose":
			composeSubmits.Add(1)
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_comp", Status: JobStatusQueued}})
		case "/v1/beeftv/media/edit":
			var req EditRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			mu.Lock()
			lastEditOp = req.Operation
			mu.Unlock()
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_edit_" + req.Operation, Status: JobStatusQueued}})
		case "/v1/beeftv/media/transcribe":
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_asr", Status: JobStatusQueued}})
		case "/v1/beeftv/media/jobs/mjob_comp":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:   "mjob_comp",
					Status:  JobStatusSucceeded,
					Outputs: []OutputBlob{{ObjectKey: "sync/mps-out/v1/u1/mjob_comp/out.mp4", DownloadURL: store.srvURL + "/out.mp4"}},
				},
			})
		case "/v1/beeftv/media/jobs/mjob_edit_separate_audio":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:  "mjob_edit_separate_audio",
					Status: JobStatusSucceeded,
					Outputs: []OutputBlob{
						{ObjectKey: "sync/mps-out/v1/u1/mjob_edit/audio.mp3", MimeType: "audio/mpeg", DownloadURL: store.srvURL + "/aud.mp3"},
						{ObjectKey: "sync/mps-out/v1/u1/mjob_edit/muted.mp4", MimeType: "video/mp4", DownloadURL: store.srvURL + "/muted.mp4"},
					},
				},
			})
		case "/v1/beeftv/media/jobs/mjob_edit_trim_batch":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:  "mjob_edit_trim_batch",
					Status: JobStatusSucceeded,
					Outputs: []OutputBlob{
						{ObjectKey: "sync/mps-out/v1/u1/mjob_edit/seg_01.mp4", DownloadURL: store.srvURL + "/seg1.mp4"},
						{ObjectKey: "sync/mps-out/v1/u1/mjob_edit/seg_02.mp4", DownloadURL: store.srvURL + "/seg2.mp4"},
					},
				},
			})
		case "/v1/beeftv/media/jobs/mjob_edit_merge", "/v1/beeftv/media/jobs/mjob_edit_label":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:   strings.TrimPrefix(r.URL.Path, "/v1/beeftv/media/jobs/"),
					Status:  JobStatusSucceeded,
					Outputs: []OutputBlob{{ObjectKey: "sync/mps-out/v1/u1/out.mp4", DownloadURL: store.srvURL + "/out.mp4"}},
				},
			})
		case "/v1/beeftv/media/jobs/mjob_asr":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:  "mjob_asr",
					Status: JobStatusSucceeded,
					Transcript: &TranscriptPayload{
						Language: "zh",
						Segments: []TranscriptSegment{{Index: 1, StartMs: 0, EndMs: 1200, Text: "云端测试"}},
					},
				},
			})
		}
	})

	store.resources["vid-1"] = &model.Resource{ID: "vid-1", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "video", Status: model.ResourceStatusReady, ETag: testSHA1, MimeType: "video/mp4", Width: 1280, Height: 720, DurationMs: 6000}
	store.resources["vid-2"] = &model.Resource{ID: "vid-2", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "video", Status: model.ResourceStatusReady, ETag: testSHA2, MimeType: "video/mp4", Width: 1280, Height: 720, DurationMs: 4000}

	// ComposeTimeline resumes existingJobID without submitting again
	accepted := ""
	res, err := svc.ComposeTimeline(context.Background(), "u1", "req-1", "mjob_comp", "render:t1", nil, func(id string) error {
		accepted = id
		return nil
	}, nil)
	if err != nil {
		t.Fatalf("ComposeTimeline resume existingJobID: %v", err)
	}
	if composeSubmits.Load() != 0 || accepted != "" || res.Status != model.ResourceStatusReady {
		t.Fatalf("expected 0 compose submits on existingJobID resume, got submits=%d accepted=%q", composeSubmits.Load(), accepted)
	}
	// Second ComposeTimeline with same artifactIdentity hits uploadKey cache
	cachedRes, err := svc.ComposeTimeline(context.Background(), "u1", "req-2", "", "render:t1", nil, nil, nil)
	if err != nil || cachedRes.ID != res.ID {
		t.Fatalf("expected cached resource %q, got %+v err=%v", res.ID, cachedRes, err)
	}

	// Fresh ComposeTimeline submits once and invokes onJobAccepted
	freshPlan := &editing.Plan{
		DurationMs: 6000,
		Output:     editing.Output{Width: 1280, Height: 720, FPS: 30},
		Segments:   []editing.Segment{{Kind: editing.KindVideo, SourceID: "vid-1", DurationMs: 6000}},
	}
	resFresh, err := svc.ComposeTimeline(context.Background(), "u1", "req-3", "", "render:t2", freshPlan, func(id string) error {
		accepted = id
		return nil
	}, nil)
	if err != nil || composeSubmits.Load() != 1 || accepted != "mjob_comp" || resFresh.DurationMs != 6000 {
		t.Fatalf("fresh ComposeTimeline failed: submits=%d accepted=%q res=%+v err=%v", composeSubmits.Load(), accepted, resFresh, err)
	}

	// SeparateVideoAudio, AddVideoLabel, MergeVideos, SplitVideoShots, TranscribeResource
	sep, err := svc.SeparateVideoAudio(context.Background(), "u1", "vid-1", "idem-sep")
	if err != nil || sep.Audio.Kind != "audio" || sep.MutedVideo.Kind != "video" {
		t.Fatalf("SeparateVideoAudio: %+v err=%v", sep, err)
	}
	lbl, err := svc.AddVideoLabel(context.Background(), "u1", "vid-1", mediatools.VideoLabelOptions{Text: "镜头 1"}, "idem-lbl")
	if err != nil || lbl.Video.Status != model.ResourceStatusReady {
		t.Fatalf("AddVideoLabel: %+v err=%v", lbl, err)
	}
	mrg, err := svc.MergeVideos(context.Background(), "u1", localasset.MergeVideosRequest{ResourceIDs: []string{"vid-1", "vid-2"}}, "idem-mrg")
	if err != nil || mrg.Video.Status != model.ResourceStatusReady {
		t.Fatalf("MergeVideos: %+v err=%v", mrg, err)
	}
	// SplitVideoShots validation & happy path
	if _, err := svc.SplitVideoShots(context.Background(), "u1", "vid-1", mediatools.VideoShotSplitOptions{CreateVideoClips: true}, "k1"); err == nil {
		t.Fatal("expected error when cutsMs is empty")
	}
	if _, err := svc.SplitVideoShots(context.Background(), "u1", "vid-1", mediatools.VideoShotSplitOptions{CutsMs: []int64{3000}, CreateVideoClips: false}, "k2"); err == nil {
		t.Fatal("expected error when CreateVideoClips=false")
	}
	shots, err := svc.SplitVideoShots(context.Background(), "u1", "vid-1", mediatools.VideoShotSplitOptions{CutsMs: []int64{3000}, CreateVideoClips: true}, "k3")
	if err != nil || len(shots.Shots) != 2 || shots.DetectionMode != "explicit" {
		t.Fatalf("SplitVideoShots: %+v err=%v", shots, err)
	}
	tr, err := svc.TranscribeResource(context.Background(), "u1", "vid-1", "", "req-asr", "", nil, nil)
	if err != nil || len(tr.Segments) != 1 || tr.SRT == "" {
		t.Fatalf("TranscribeResource: %+v err=%v", tr, err)
	}
	mu.Lock()
	_ = lastEditOp
	mu.Unlock()
}

func TestPreparePlaybackTeamSpaceDedupAndBlobOnly(t *testing.T) {
	var transcodeCalls atomic.Int32
	jobReady := make(chan struct{})
	svc, store := newCloudMediaHarness(t, func(store *fakeSpaceStore, w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/beeftv/media/edit":
			if got := r.Header.Get(beeftv.TeamIDHeader); got != "team_studio_8" {
				t.Errorf("edit missing team header, got %q", got)
			}
			transcodeCalls.Add(1)
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_pb", Status: JobStatusQueued}})
		case "/v1/beeftv/media/jobs/mjob_pb":
			<-jobReady
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": JobResponse{
					JobID:   "mjob_pb",
					Status:  JobStatusSucceeded,
					Outputs: []OutputBlob{{ObjectKey: "sync/mps-out/v1/t8/mjob_pb/playback.mp4", DownloadURL: "https://cos.example/pb.mp4"}},
				},
			})
		}
	})
	store.teamID = "team_studio_8"
	store.resources["vid-h264"] = &model.Resource{ID: "vid-h264", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "video", Status: model.ResourceStatusReady, ETag: testSHA1, MimeType: "video/mp4"}
	store.videoBytesByID["vid-h264"] = buildSyntheticVideoWithFourCC(1280, 720, 3000, "avc1", 0)

	store.resources["vid-h265"] = &model.Resource{ID: "vid-h265", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "video", Status: model.ResourceStatusReady, ETag: testSHA2, MimeType: "video/mp4"}
	store.videoBytesByID["vid-h265"] = buildSyntheticVideoWithFourCC(1920, 1080, 5000, "hvc1", 0)

	ctx := beeftv.WithRequestCredential(context.Background(), beeftv.Credential{
		APIKey:       "sk-team",
		BaseURL:      store.srvURL,
		AccountID:    "u1",
		ActiveTeamID: "team_studio_8",
	})

	// H.264 skips MPS transcode
	h264Res, err := svc.PreparePlayback(ctx, "u1", "vid-h264")
	if err != nil || h264Res.PlaybackStatus != model.PlaybackStatusNone || transcodeCalls.Load() != 0 {
		t.Fatalf("H.264 should skip transcode: res=%+v err=%v calls=%d", h264Res, err, transcodeCalls.Load())
	}

	// H.265 triggers exactly 1 MPS claim across concurrent PreparePlayback calls
	r1, err := svc.PreparePlayback(ctx, "u1", "vid-h265")
	if err != nil || r1.PlaybackStatus != model.PlaybackStatusProcessing {
		t.Fatalf("first PreparePlayback H.265: res=%+v err=%v", r1, err)
	}
	r2, err := svc.PreparePlayback(ctx, "u1", "vid-h265")
	if err != nil || r2.PlaybackStatus != model.PlaybackStatusProcessing {
		t.Fatalf("second PreparePlayback H.265: res=%+v err=%v", r2, err)
	}
	if store.claimCount.Load() != 1 {
		t.Fatalf("expected atomic claim dedup = 1, got %d", store.claimCount.Load())
	}

	close(jobReady)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		cur, _ := store.LookupResource(ctx, "u1", "vid-h265")
		if cur.PlaybackStatus == model.PlaybackStatusReady {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	finalRes, _ := store.LookupResource(ctx, "u1", "vid-h265")
	if finalRes.PlaybackStatus != model.PlaybackStatusReady || finalRes.PlaybackObjectKey != testSHA3 {
		t.Fatalf("expected ready playback blob %q, got %+v", testSHA3, finalRes)
	}
	if transcodeCalls.Load() != 1 {
		t.Fatalf("expected 1 MPS transcode job, got %d", transcodeCalls.Load())
	}
	store.mu.Lock()
	artifactCount := len(store.adoptArtifactLog)
	blobCount := len(store.adoptBlobLog)
	teams := append([]string(nil), store.playbackTeams...)
	store.mu.Unlock()
	if artifactCount != 0 || blobCount != 1 {
		t.Fatalf("playback must adopt blob-only without creating web_cloud_resources row: artifacts=%d blobs=%d", artifactCount, blobCount)
	}
	for _, tm := range teams {
		if tm != "team_studio_8" {
			t.Fatalf("Studio team credential lost on UpdatePlaybackState: %v", teams)
		}
	}
}

func TestPreparePlaybackCloseResetsStateWithTeamCredential(t *testing.T) {
	pollStarted := make(chan struct{})
	var closePollOnce sync.Once
	svc, store := newCloudMediaHarness(t, func(store *fakeSpaceStore, w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/beeftv/media/edit":
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_cancel", Status: JobStatusQueued}})
		case "/v1/beeftv/media/jobs/mjob_cancel":
			closePollOnce.Do(func() { close(pollStarted) })
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_cancel", Status: JobStatusProcessing, Progress: 10}})
		}
	})
	store.teamID = "team_close_1"
	store.resources["vid-h265"] = &model.Resource{ID: "vid-h265", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "video", Status: model.ResourceStatusReady, ETag: testSHA2, MimeType: "video/mp4"}
	store.videoBytesByID["vid-h265"] = buildSyntheticVideoWithFourCC(1280, 720, 4000, "hvc1", 0)

	ctx := beeftv.WithRequestCredential(context.Background(), beeftv.Credential{
		APIKey:       "sk-team",
		BaseURL:      store.srvURL,
		AccountID:    "u1",
		ActiveTeamID: "team_close_1",
	})
	res, err := svc.PreparePlayback(ctx, "u1", "vid-h265")
	if err != nil || res.PlaybackStatus != model.PlaybackStatusProcessing {
		t.Fatalf("PreparePlayback failed: res=%+v err=%v", res, err)
	}
	<-pollStarted
	if err := svc.Close(context.Background()); err != nil {
		t.Fatalf("Close failed: %v", err)
	}
	after, _ := store.LookupResource(ctx, "u1", "vid-h265")
	if after.PlaybackStatus != model.PlaybackStatusNone {
		t.Fatalf("expected PlaybackStatusNone after Close cancel, got %+v", after)
	}
	store.mu.Lock()
	teams := append([]string(nil), store.playbackTeams...)
	store.mu.Unlock()
	if len(teams) == 0 || teams[len(teams)-1] != "team_close_1" {
		t.Fatalf("Close path lost Studio team credential: %v", teams)
	}
}

func TestAddVideoLabelRejectsNonDefaultOptions(t *testing.T) {
	svc, store := newCloudMediaHarness(t, func(store *fakeSpaceStore, w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": JobResponse{JobID: "mjob_lbl", Status: JobStatusQueued}})
	})
	store.resources["vid-1"] = &model.Resource{ID: "vid-1", UserID: "u1", Provider: model.ResourceProviderCloudSync, Kind: "video", Status: model.ResourceStatusReady, ETag: testSHA1, MimeType: "video/mp4"}

	for _, bad := range []mediatools.VideoLabelOptions{
		{Text: "AI生成", Position: "bottom-left"},
		{Text: "AI生成", Style: "minimal"},
		{Text: "AI生成", Opacity: 0.5},
		{Text: "AI生成", Scale: "lg"},
	} {
		if _, err := svc.AddVideoLabel(context.Background(), "u1", "vid-1", bad, "k"); err == nil {
			t.Fatalf("expected AddVideoLabel to reject non-default options %+v in cloud mode", bad)
		}
	}
}

func TestWaitForJobSeedsMissingJobID(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data":    map[string]any{"status": JobStatusSucceeded, "progress": 100},
		})
	}))
	defer srv.Close()
	c := NewClient(srv.Client(), WithAllowUnsafeTestURLs(true), WithPollIntervals(time.Millisecond))
	job, err := c.WaitForJob(context.Background(), beeftv.Credential{APIKey: "sk-t", BaseURL: srv.URL}, "mjob_seed_9", nil)
	if err != nil {
		t.Fatalf("WaitForJob failed: %v", err)
	}
	if job.JobID != "mjob_seed_9" {
		t.Fatalf("expected seeded JobID=mjob_seed_9, got %q", job.JobID)
	}
}
