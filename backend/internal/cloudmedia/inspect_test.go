package cloudmedia

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

type fakeInspectSpace struct {
	res  *model.Resource
	cred beeftv.Credential
}

func (f *fakeInspectSpace) ResolveMediaCredential(context.Context, string, string) (beeftv.Credential, string, error) {
	return f.cred, "u:1", nil
}
func (f *fakeInspectSpace) LookupResource(context.Context, string, string) (*model.Resource, error) {
	return f.res, nil
}
func (f *fakeInspectSpace) LookupReadyByUploadKey(context.Context, string, string) (*model.Resource, error) {
	return nil, nil
}
func (f *fakeInspectSpace) PresignDownloadURL(context.Context, string, string, string) (*model.Resource, string, error) {
	return f.res, "", nil
}
func (f *fakeInspectSpace) BlobHTTPClient() *http.Client { return http.DefaultClient }
func (f *fakeInspectSpace) AdoptMPSOutputArtifact(context.Context, string, string, string, string, string, string, int64, int, int, int64) (*model.Resource, error) {
	return nil, nil
}
func (f *fakeInspectSpace) AdoptMPSOutputBlob(context.Context, string, string, string, string, int64) (string, error) {
	return "", nil
}
func (f *fakeInspectSpace) ClaimCloudPlaybackTranscode(context.Context, string, string) (*model.Resource, bool, error) {
	return nil, false, nil
}
func (f *fakeInspectSpace) UpdatePlaybackState(context.Context, string, string, string, string, string) (*model.Resource, error) {
	return nil, nil
}
func (f *fakeInspectSpace) UpdateMediaMetadata(context.Context, string, string, int, int, int64) (*model.Resource, error) {
	return nil, nil
}

func TestInspectRemoteMediaFlowAndErrors(t *testing.T) {
	const sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	var seenReq InspectRequest
	var failStatus int
	var failCode, failMsg string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/beeftv/media/inspect" || r.Method != http.MethodPost {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&seenReq)
		w.Header().Set("Content-Type", "application/json")
		if failStatus != 0 {
			w.WriteHeader(failStatus)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": false,
				"code":    failCode,
				"message": failMsg,
			})
			return
		}
		mean := -16.5
		lufs := -14.0
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data": InspectResult{
				DurationMs:       4000,
				HasVideo:         true,
				HasAudio:         true,
				StartMs:          0,
				EndMs:            4000,
				MeanDB:           &mean,
				LoudnessLUFS:     &lufs,
				BlackIntervals:   []InspectInterval{{StartMs: 0, EndMs: 200}},
				SilenceIntervals: []InspectInterval{{StartMs: 1000, EndMs: 1500}},
				SilenceDetection: &InspectSilenceMeta{NoiseDB: -35, MinimumDurationMs: 120, TimestampKind: "source_time"},
				SceneCutsMs:      []int64{2000},
				SceneDetection:   &InspectSceneMeta{Threshold: 0.15, TimestampKind: "source_time"},
				Evidence:         []string{"frames", "check"},
				Content: []InspectPart{{
					Type:          "image",
					MimeType:      "image/jpeg",
					Data:          "ZmFrZQ==",
					SHA256:        sha,
					StartMs:       0,
					EndMs:         2000,
					TimestampKind: "source_time",
				}},
			},
		})
	}))
	defer srv.Close()

	shortCli := &http.Client{Timeout: 5 * time.Second}
	svc := New(Options{
		Space: &fakeInspectSpace{
			res:  &model.Resource{ID: "res_1", Kind: "video", MimeType: "video/mp4", ETag: sha, Status: model.ResourceStatusReady},
			cred: beeftv.Credential{BaseURL: srv.URL, APIKey: "sk-test", ActiveTeamID: "team_1"},
		},
		APIClient:           shortCli,
		AllowUnsafeTestURLs: true,
	})

	// Ensure inspectHTTPClient extends short timeout without mutating caller client.
	if got := svc.client.inspectHTTPClient(); got.Timeout != inspectAPITimeout || shortCli.Timeout != 5*time.Second {
		t.Fatalf("expected cloned 120s timeout client without mutating original: got=%v orig=%v", got.Timeout, shortCli.Timeout)
	}

	// 1. media.overview with evidence
	res, handled, err := svc.InspectRemoteMedia(context.Background(), "u1", operations.RemoteMediaInspectRequest{
		CanvasID:   "c1",
		NodeID:     "n1",
		ResourceID: "res_1",
		Operation:  "media.overview",
		Evidence:   &operations.RemoteMediaInspectEvidence{StartMs: 0, EndMs: 2000, Modes: []string{"frames"}, Checks: true},
	})
	if err != nil || !handled {
		t.Fatalf("media.overview failed: handled=%v err=%v", handled, err)
	}
	if seenReq.SHA256 != sha || seenReq.TeamID != "team_1" || seenReq.Evidence == nil || !seenReq.Evidence.Checks {
		t.Fatalf("unexpected request body: %+v", seenReq)
	}
	if res.Source.Version != sha || res.DurationMs != 4000 || !res.HasVideo || !res.HasAudio || len(res.Content) != 1 || res.Content[0].Source.ResourceID != "res_1" {
		t.Fatalf("unexpected mapped overview result: %+v", res)
	}

	// 2. media.check with options
	noise := -40.0
	res, handled, err = svc.InspectRemoteMedia(context.Background(), "u1", operations.RemoteMediaInspectRequest{
		CanvasID:       "c1",
		ResourceID:     "res_1",
		Operation:      "media.check",
		DetectScenes:   true,
		SilenceNoiseDB: &noise,
	})
	if err != nil || !handled || !seenReq.DetectScenes || seenReq.SilenceNoiseDB == nil || *seenReq.SilenceNoiseDB != -40.0 || len(res.SceneCutsMs) != 1 {
		t.Fatalf("media.check mismatch: handled=%v err=%v seen=%+v res=%+v", handled, err, seenReq, res)
	}

	// 3. media.inspect stale_media_version conflict
	_, handled, err = svc.InspectRemoteMedia(context.Background(), "u1", operations.RemoteMediaInspectRequest{
		CanvasID:        "c1",
		ResourceID:      "res_1",
		Operation:       "media.inspect",
		ExpectedVersion: strings.Repeat("a", 64),
		StartMs:         0,
		EndMs:           2000,
		Mode:            "frames",
	})
	if !handled || err == nil {
		t.Fatalf("expected stale_media_version conflict, got handled=%v err=%v", handled, err)
	}
	opErr := operations.AsError(err)
	if opErr.Code != operations.CodeConflict || opErr.Reason != "stale_media_version" || opErr.Details["currentVersion"] != sha {
		t.Fatalf("unexpected stale_media_version error: %+v", opErr)
	}

	// 4. Empty content marshals as [] rather than null.
	emptyRes := operations.MediaResult{Content: make([]operations.MediaPart, 0)}
	if rawJSON, mErr := json.Marshal(emptyRes); mErr != nil || !strings.Contains(string(rawJSON), `"content":[]`) {
		t.Fatalf("expected empty content JSON array, got %s err=%v", string(rawJSON), mErr)
	}

	// 5. Remote 4xx error mapping
	failStatus = http.StatusBadRequest
	failCode = "media_interval_too_long"
	failMsg = "每次查看或听取最多 15 秒"
	_, handled, err = svc.InspectRemoteMedia(context.Background(), "u1", operations.RemoteMediaInspectRequest{
		CanvasID:   "c1",
		ResourceID: "res_1",
		Operation:  "media.inspect",
		StartMs:    0,
		EndMs:      16000,
		Mode:       "frames",
	})
	if !handled || err == nil || !strings.Contains(err.Error(), "15 秒") {
		t.Fatalf("expected mapped remote error, got handled=%v err=%v", handled, err)
	}
}
