package bootstrap

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudmedia"
	"infinite-canvas/backend/internal/desktopnet"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/webauth"
)

func buildPGMPSVideoMP4(width, height int, durationMs int64, fourcc string) []byte {
	box := func(typ string, payload []byte) []byte {
		out := make([]byte, 8+len(payload))
		binary.BigEndian.PutUint32(out[0:4], uint32(len(out)))
		copy(out[4:8], typ)
		copy(out[8:], payload)
		return out
	}
	ftypPayload := make([]byte, 8)
	copy(ftypPayload[:4], "isom")

	tkhd := make([]byte, 84)
	binary.BigEndian.PutUint32(tkhd[12:16], 1)
	binary.BigEndian.PutUint32(tkhd[76:80], uint32(width)<<16)
	binary.BigEndian.PutUint32(tkhd[80:84], uint32(height)<<16)

	mdhd := make([]byte, 24)
	binary.BigEndian.PutUint32(mdhd[12:16], 1000)
	binary.BigEndian.PutUint32(mdhd[16:20], uint32(durationMs))

	hdlr := make([]byte, 21)
	copy(hdlr[8:12], "vide")

	stsd := make([]byte, 16)
	binary.BigEndian.PutUint32(stsd[4:8], 1)
	binary.BigEndian.PutUint32(stsd[8:12], 8)
	copy(stsd[12:16], fourcc)

	minf := box("minf", box("stbl", box("stsd", stsd)))
	mdia := append(append(box("hdlr", hdlr), box("mdhd", mdhd)...), minf...)
	trak := box("trak", append(box("tkhd", tkhd), box("mdia", mdia)...))
	return append(box("ftyp", ftypPayload), box("moov", trak)...)
}

func buildPGMPS2x2GridPNG() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 120, 120))
	for y := 0; y < 120; y++ {
		for x := 0; x < 120; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x * 2), G: uint8(y * 2), B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

type pgMPSMockState struct {
	mu           sync.Mutex
	cosURL       string
	syncMock     *pgMockSyncState
	blobsBySpace map[string]map[string][]byte
	jobs         map[string]*cloudmedia.JobResponse
	jobTeams     map[string]string
	playbackGate chan struct{}
	seq          atomic.Int32
}

func newPGMPSMockState(syncMock *pgMockSyncState) *pgMPSMockState {
	return &pgMPSMockState{
		syncMock:     syncMock,
		blobsBySpace: map[string]map[string][]byte{},
		jobs:         map[string]*cloudmedia.JobResponse{},
		jobTeams:     map[string]string{},
		playbackGate: make(chan struct{}),
	}
}

func (m *pgMPSMockState) seedBlob(space, contentTag string, data []byte) (string, string) {
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])
	m.syncMock.mu.Lock()
	if m.syncMock.blobs[space] == nil {
		m.syncMock.blobs[space] = map[string][]byte{}
	}
	m.syncMock.blobs[space][shaHex] = data
	m.syncMock.mu.Unlock()
	return shaHex, m.cosURL + "/cos/" + shaHex + "?space=" + url.QueryEscape(space) + "&tag=" + contentTag
}

func (m *pgMPSMockState) handleCOSRange(w http.ResponseWriter, r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/cos/") || r.Method != http.MethodGet {
		return false
	}
	hdr := r.Header.Get("Range")
	if !strings.HasPrefix(hdr, "bytes=") {
		return false
	}
	space := strings.TrimSpace(r.URL.Query().Get("space"))
	sha := strings.TrimPrefix(r.URL.Path, "/cos/")
	m.syncMock.mu.Lock()
	data, ok := m.syncMock.blobs[space][sha]
	m.syncMock.mu.Unlock()
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		return true
	}
	parts := strings.SplitN(strings.TrimPrefix(hdr, "bytes="), "-", 2)
	start, _ := strconv.Atoi(parts[0])
	end, _ := strconv.Atoi(parts[1])
	if start < 0 || start >= len(data) {
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return true
	}
	if end >= len(data) {
		end = len(data) - 1
	}
	w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(data)))
	w.WriteHeader(http.StatusPartialContent)
	_, _ = w.Write(data[start : end+1])
	return true
}

func (m *pgMPSMockState) handleMediaHTTP(w http.ResponseWriter, r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/v1/beeftv/media/") {
		return false
	}
	token := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	team := strings.TrimSpace(r.Header.Get(beeftv.TeamIDHeader))
	space := token
	if team != "" {
		space = token + "#team:" + team
	}
	writeJSON := func(status int, data any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": data})
	}

	switch {
	case r.URL.Path == "/v1/beeftv/media/quota" && r.Method == http.MethodGet:
		spaceType := "personal"
		planCode := "pro"
		limit := 60.0
		used := 5.0
		if team != "" {
			spaceType = "team"
			planCode = "studio"
			limit = 300.0
			used = 12.5
		}
		writeJSON(http.StatusOK, map[string]any{
			"eligible":                   true,
			"plan_code":                  planCode,
			"plan_name":                  strings.Title(planCode),
			"plan_status":                "active",
			"space_type":                 spaceType,
			"team_id":                    team,
			"usage_month":                "2026-12",
			"included_minutes_limit":     limit,
			"included_minutes_used":      used,
			"included_minutes_remaining": limit - used,
			"overage_minutes_used":       0,
			"pricing": map[string]any{
				"compose_standard_cny_per_min":  0.25,
				"compose_top_speed_cny_per_min": 0.65,
				"edit_cny_per_min":              0.15,
				"transcribe_cny_per_min":        0.15,
			},
		})
		return true

	case r.URL.Path == "/v1/beeftv/media/compose" && r.Method == http.MethodPost:
		var req cloudmedia.ComposeRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		outBytes := buildPGMPSVideoMP4(1280, 720, 4000, "avc1")
		_, dlURL := m.seedBlob(space, "compose", outBytes)
		jobID := fmt.Sprintf("mjob_cmp_%d", m.seq.Add(1))
		m.mu.Lock()
		m.jobs[jobID] = &cloudmedia.JobResponse{
			JobID:     jobID,
			Operation: "compose",
			Status:    cloudmedia.JobStatusSucceeded,
			ScopeType: func() string { if team != "" { return "team" }; return "personal" }(),
			TeamID:    team,
			Outputs:   []cloudmedia.OutputBlob{{ObjectKey: "sync/mps-out/v1/u1/" + jobID + "/timeline.mp4", MimeType: "video/mp4", DownloadURL: dlURL}},
		}
		m.jobTeams[jobID] = team
		m.mu.Unlock()
		writeJSON(http.StatusAccepted, m.jobs[jobID])
		return true

	case r.URL.Path == "/v1/beeftv/media/transcribe" && r.Method == http.MethodPost:
		var req cloudmedia.TranscribeRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		jobID := fmt.Sprintf("mjob_asr_%d", m.seq.Add(1))
		m.mu.Lock()
		m.jobs[jobID] = &cloudmedia.JobResponse{
			JobID:     jobID,
			Operation: "transcribe",
			Status:    cloudmedia.JobStatusSucceeded,
			TeamID:    team,
			Transcript: &cloudmedia.TranscriptPayload{
				Format:   "srt",
				Language: "zh",
				Segments: []cloudmedia.TranscriptSegment{{Index: 1, StartMs: 0, EndMs: 1500, Text: "PG 端到端云端字幕"}},
			},
		}
		m.jobTeams[jobID] = team
		m.mu.Unlock()
		writeJSON(http.StatusAccepted, m.jobs[jobID])
		return true

	case r.URL.Path == "/v1/beeftv/media/edit" && r.Method == http.MethodPost:
		var req cloudmedia.EditRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		jobID := fmt.Sprintf("mjob_%s_%d", req.Operation, m.seq.Add(1))
		var outputs []cloudmedia.OutputBlob
		switch req.Operation {
		case cloudmedia.OpSeparateAudio:
			_, aURL := m.seedBlob(space, "audio", []byte("ID3\x03\x00\x00\x00\x00\x00\x00mp3data"))
			_, vURL := m.seedBlob(space, "muted", buildPGMPSVideoMP4(1280, 720, 4000, "avc1"))
			outputs = []cloudmedia.OutputBlob{
				{ObjectKey: "sync/mps-out/v1/u1/" + jobID + "/audio.mp3", MimeType: "audio/mpeg", DownloadURL: aURL},
				{ObjectKey: "sync/mps-out/v1/u1/" + jobID + "/muted.mp4", MimeType: "video/mp4", DownloadURL: vURL},
			}
		case cloudmedia.OpTrimBatch:
			for _, seg := range req.Segments {
				_, segURL := m.seedBlob(space, seg.OutputName, buildPGMPSVideoMP4(1280, 720, int64((seg.EndTime-seg.StartTime)*1000), "avc1"))
				outputs = append(outputs, cloudmedia.OutputBlob{
					ObjectKey: "sync/mps-out/v1/u1/" + jobID + "/" + seg.OutputName + ".mp4", MimeType: "video/mp4", DownloadURL: segURL,
				})
			}
		case cloudmedia.OpTranscodePlayback:
			_, pbURL := m.seedBlob(space, "playback-h264", buildPGMPSVideoMP4(1920, 1080, 5000, "avc1"))
			outputs = []cloudmedia.OutputBlob{{
				ObjectKey: "sync/mps-out/v1/u1/" + jobID + "/playback.mp4", MimeType: "video/mp4", DownloadURL: pbURL,
			}}
		default:
			_, outURL := m.seedBlob(space, req.Operation, buildPGMPSVideoMP4(1280, 720, 4000, "avc1"))
			outputs = []cloudmedia.OutputBlob{{
				ObjectKey: "sync/mps-out/v1/u1/" + jobID + "/out.mp4", MimeType: "video/mp4", DownloadURL: outURL,
			}}
		}
		m.mu.Lock()
		m.jobs[jobID] = &cloudmedia.JobResponse{
			JobID:     jobID,
			Operation: req.Operation,
			Status:    cloudmedia.JobStatusSucceeded,
			TeamID:    team,
			Outputs:   outputs,
		}
		m.jobTeams[jobID] = team
		m.mu.Unlock()
		writeJSON(http.StatusAccepted, m.jobs[jobID])
		return true

	case r.URL.Path == "/v1/beeftv/media/inspect" && r.Method == http.MethodPost:
		var req cloudmedia.InspectRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		mean := -18.0
		lufs := -14.2
		res := cloudmedia.InspectResult{
			DurationMs:   4000,
			HasVideo:     true,
			HasAudio:     true,
			StartMs:      req.StartMs,
			EndMs:        4000,
			MeanDB:       &mean,
			LoudnessLUFS: &lufs,
			Content: []cloudmedia.InspectPart{{
				Type:          "image",
				MimeType:      "image/jpeg",
				Data:          "ZmFrZWpwZWc=",
				SHA256:        req.SHA256,
				StartMs:       req.StartMs,
				EndMs:         2000,
				TimestampKind: "source_time",
			}},
		}
		if req.DetectScenes {
			res.SceneCutsMs = []int64{2000}
			res.SceneDetection = &cloudmedia.InspectSceneMeta{Threshold: 0.15, TimestampKind: "source_time"}
		}
		writeJSON(http.StatusOK, res)
		return true

	case strings.HasPrefix(r.URL.Path, "/v1/beeftv/media/jobs/") && r.Method == http.MethodGet:
		jobID := strings.TrimPrefix(r.URL.Path, "/v1/beeftv/media/jobs/")
		m.mu.Lock()
		job := m.jobs[jobID]
		jobTeam := m.jobTeams[jobID]
		m.mu.Unlock()
		if job == nil || jobTeam != team {
			w.WriteHeader(http.StatusNotFound)
			return true
		}
		if job.Operation == cloudmedia.OpTranscodePlayback {
			<-m.playbackGate
		}
		writeJSON(http.StatusOK, job)
		return true
	}
	return false
}

func loginPGSession(t *testing.T, baseURL string, stateCode string) (*http.Client, http.CookieJar) {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	client := &http.Client{
		Jar: jar,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	reqStart, _ := http.NewRequest(http.MethodPost, baseURL+"/api/web-auth/login", bytes.NewReader([]byte(`{"returnTo":"/"}`)))
	reqStart.Header.Set("Origin", "http://127.0.0.1:5173")
	reqStart.Header.Set("Content-Type", "application/json")
	resStart, err := client.Do(reqStart)
	if err != nil || resStart.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/web-auth/login: err=%v status=%v", err, resStart)
	}
	var startBody struct {
		Data struct {
			State string `json:"state"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resStart.Body).Decode(&startBody)
	_ = resStart.Body.Close()

	cbPayload, _ := json.Marshal(map[string]string{"code": stateCode, "state": startBody.Data.State})
	reqCB, _ := http.NewRequest(http.MethodPost, baseURL+"/api/web-auth/callback", bytes.NewReader(cbPayload))
	reqCB.Header.Set("Origin", "http://127.0.0.1:5173")
	reqCB.Header.Set("Content-Type", "application/json")
	resCB, err := client.Do(reqCB)
	if err != nil || resCB.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/web-auth/callback: err=%v status=%v", err, resCB)
	}
	_ = resCB.Body.Close()
	return client, jar
}

func uploadCloudResourcePG(t *testing.T, client *http.Client, baseURL, teamID, kind, mime string, data []byte) model.Resource {
	t.Helper()
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])

	presignBody, _ := json.Marshal(map[string]any{"sha256": shaHex, "sizeBytes": len(data), "mimeType": mime, "kind": kind})
	reqPre, _ := http.NewRequest(http.MethodPost, baseURL+"/api/resources/cloud/presign-upload", bytes.NewReader(presignBody))
	reqPre.Header.Set("Origin", "http://127.0.0.1:5173")
	if teamID != "" {
		reqPre.Header.Set(webauth.TeamIDHeader, teamID)
	}
	resPre, err := client.Do(reqPre)
	if err != nil || resPre.StatusCode != http.StatusOK {
		t.Fatalf("presign-upload err=%v res=%v", err, resPre)
	}
	var preOut struct {
		Data struct {
			Resource  model.Resource `json:"resource"`
			Exists    bool           `json:"exists"`
			UploadURL string         `json:"uploadUrl"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resPre.Body).Decode(&preOut)
	_ = resPre.Body.Close()
	if !preOut.Data.Exists {
		reqPut, _ := http.NewRequest(http.MethodPut, preOut.Data.UploadURL, bytes.NewReader(data))
		resPut, putErr := http.DefaultClient.Do(reqPut)
		if putErr != nil || resPut.StatusCode != http.StatusOK {
			t.Fatalf("COS PUT err=%v res=%v", putErr, resPut)
		}
		_ = resPut.Body.Close()

		confBody, _ := json.Marshal(map[string]any{"resourceId": preOut.Data.Resource.ID})
		reqConf, _ := http.NewRequest(http.MethodPost, baseURL+"/api/resources/cloud/confirm", bytes.NewReader(confBody))
		reqConf.Header.Set("Origin", "http://127.0.0.1:5173")
		if teamID != "" {
			reqConf.Header.Set(webauth.TeamIDHeader, teamID)
		}
		resConf, confErr := client.Do(reqConf)
		var confOut struct {
			Data struct {
				Resource model.Resource `json:"resource"`
			} `json:"data"`
		}
		_ = json.NewDecoder(resConf.Body).Decode(&confOut)
		_ = resConf.Body.Close()
		if confErr != nil || resConf.StatusCode != http.StatusOK {
			t.Fatalf("confirm err=%v res=%v", confErr, resConf)
		}
		return confOut.Data.Resource
	}
	return preOut.Data.Resource
}

func TestProfileWebPGMPSMediaEndToEnd(t *testing.T) {
	// Strictly forbid any local ffmpeg/ffprobe execution or PATH fallback.
	t.Setenv("PATH", "")
	t.Setenv("CANVAS_FFMPEG_BIN", "/nonexistent/ffmpeg")
	t.Setenv("CANVAS_FFPROBE_BIN", "/nonexistent/ffprobe")

	pgDSN := createTempPostgresDB(t)
	t.Cleanup(func() {
		outbound.SetStrictWebMode(false)
		desktopnet.SetDirectOnly(false)
		operations.SetWebMode(false)
	})

	syncMock := newPGMockSyncState()
	mpsMock := newPGMPSMockState(syncMock)
	cosSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mpsMock.handleCOSRange(w, r) {
			return
		}
		syncMock.handleCOS(w, r)
	}))
	defer cosSrv.Close()
	syncMock.cosURL = cosSrv.URL
	mpsMock.cosURL = cosSrv.URL

	agentSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/health" {
			_, _ = w.Write([]byte(`{"ok":true,"multiTenant":true,"postgres":true}`))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"sessions":[]}`))
	}))
	defer agentSrv.Close()

	mockBeef := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mpsMock.handleMediaHTTP(w, r) || syncMock.handleSyncHTTP(w, r) {
			return
		}
		switch r.URL.Path {
		case "/api/oauth/web/token":
			var body struct {
				Code string `json:"code"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			w.Header().Set("Content-Type", "application/json")
			if body.Code == "user-b" {
				_ = json.NewEncoder(w).Encode(webauth.OAuthTokenExchangeResult{
					AccessToken: "sk-user-b",
					TokenID:     2,
					User:        webauth.OAuthUser{ID: 402, Username: "user_b", DisplayName: "User B", Email: "b@beeftv.cn"},
					Membership:  webauth.MembershipSummary{PlanCode: "pro", PlanName: "Pro", Status: "active", WebAccessEnabled: true},
					Spaces:      []webauth.SpaceSummary{{SpaceType: "personal", PlanCode: "pro", WebAccessEnabled: true, CanWrite: true}},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(webauth.OAuthTokenExchangeResult{
				AccessToken: "sk-user-a",
				TokenID:     1,
				User:        webauth.OAuthUser{ID: 401, Username: "user_a", DisplayName: "User A", Email: "a@beeftv.cn"},
				Membership:  webauth.MembershipSummary{PlanCode: "studio", PlanName: "Studio", Status: "active", WebAccessEnabled: true},
				Spaces: []webauth.SpaceSummary{
					{SpaceType: "personal", PlanCode: "studio", WebAccessEnabled: true, CanWrite: true},
					{SpaceType: "team", TeamID: "team_a", PlanCode: "studio", WebAccessEnabled: true, CanWrite: true},
				},
			})
		case "/v1/beeftv/connection":
			token := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
			w.Header().Set("Content-Type", "application/json")
			if token == "sk-user-b" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"market":  "cn",
					"account": map[string]any{"id": 402, "username": "user_b", "display_name": "User B"},
					"teams":   []any{},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"market":  "cn",
				"account": map[string]any{"id": 401, "username": "user_a", "display_name": "User A"},
				"teams":   []any{map[string]any{"id": "team_a", "name": "Team A", "role": "owner", "balance_cny": "100.00"}},
			})
		case "/v1/beeftv/sync/status":
			token := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
			w.Header().Set("Content-Type", "application/json")
			spaces := []webauth.SpaceSummary{{SpaceType: "personal", PlanCode: "pro", WebAccessEnabled: true, CanWrite: true}}
			if token == "sk-user-a" {
				spaces = []webauth.SpaceSummary{
					{SpaceType: "personal", PlanCode: "studio", WebAccessEnabled: true, CanWrite: true},
					{SpaceType: "team", TeamID: "team_a", PlanCode: "studio", WebAccessEnabled: true, CanWrite: true},
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data":    map[string]any{"plan_code": "studio", "plan_status": "active", "web_access_enabled": true, "spaces": spaces},
			})
		case "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"object": "list", "data": []any{}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer mockBeef.Close()

	dataDir := t.TempDir()
	rt, err := Open(context.Background(), Config{
		Profile:        ProfileWeb,
		DataDir:        dataDir,
		DatabaseDriver: "postgres",
		DatabaseURL:    pgDSN,
		ListenAddr:     "127.0.0.1:0",
		AutoMigrate:    true,
		Web:            validTestWebConfig(mockBeef.URL, agentSrv.URL),
	})
	if err != nil {
		t.Fatalf("Open ProfileWeb: %v", err)
	}
	if err := rt.Start(); err != nil {
		t.Fatalf("Start ProfileWeb: %v", err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = rt.Close(ctx)
	}()

	baseURL := "http://" + rt.listener.Addr().String()
	clientA, jarA := loginPGSession(t, baseURL, "user-a")
	clientB, _ := loginPGSession(t, baseURL, "user-b")

	// 1. GET /api/features -> cloudMediaEnabled: true
	resFeat, err := clientA.Get(baseURL + "/api/features")
	rawFeat, _ := io.ReadAll(resFeat.Body)
	_ = resFeat.Body.Close()
	if err != nil || resFeat.StatusCode != http.StatusOK || !strings.Contains(string(rawFeat), `"cloudMediaEnabled":true`) {
		t.Fatalf("GET /api/features: %d %s err=%v", resFeat.StatusCode, rawFeat, err)
	}

	// 2. GET /api/web/media/quota for personal vs Studio team space
	resQuotaP, _ := clientA.Get(baseURL + "/api/web/media/quota")
	rawQP, _ := io.ReadAll(resQuotaP.Body)
	_ = resQuotaP.Body.Close()
	if resQuotaP.StatusCode != http.StatusOK || !strings.Contains(string(rawQP), `"space_type":"personal"`) {
		t.Fatalf("personal quota: %d %s", resQuotaP.StatusCode, rawQP)
	}
	reqQT, _ := http.NewRequest(http.MethodGet, baseURL+"/api/web/media/quota", nil)
	reqQT.Header.Set(webauth.TeamIDHeader, "team_a")
	resQT, _ := clientA.Do(reqQT)
	rawQT, _ := io.ReadAll(resQT.Body)
	_ = resQT.Body.Close()
	if resQT.StatusCode != http.StatusOK || !strings.Contains(string(rawQT), `"team_id":"team_a"`) || !strings.Contains(string(rawQT), `"space_type":"team"`) {
		t.Fatalf("team quota: %d %s", resQT.StatusCode, rawQT)
	}

	// Upload 2 videos (H.264 & H.265) + 1 2x2 PNG into User A's Studio team space
	v1 := uploadCloudResourcePG(t, clientA, baseURL, "team_a", "video", "video/mp4", buildPGMPSVideoMP4(1280, 720, 4000, "avc1"))
	v2 := uploadCloudResourcePG(t, clientA, baseURL, "team_a", "video", "video/mp4", buildPGMPSVideoMP4(1920, 1080, 5000, "hvc1"))
	imgGrid := uploadCloudResourcePG(t, clientA, baseURL, "team_a", "image", "image/png", buildPGMPS2x2GridPNG())

	// 3. Cross-user & cross-space isolation: User B and User A's personal space cannot access v1
	resIsoB, _ := clientB.Get(baseURL + "/api/resources/" + v1.ID + "/file")
	_ = resIsoB.Body.Close()
	if resIsoB.StatusCode == http.StatusOK || resIsoB.StatusCode == http.StatusTemporaryRedirect {
		t.Fatalf("User B accessed User A team resource: %d", resIsoB.StatusCode)
	}
	resIsoP, _ := clientA.Get(baseURL + "/api/resources/" + v1.ID + "/file")
	_ = resIsoP.Body.Close()
	if resIsoP.StatusCode == http.StatusOK || resIsoP.StatusCode == http.StatusTemporaryRedirect {
		t.Fatalf("User A personal space accessed team_a resource: %d", resIsoP.StatusCode)
	}

	// 4. POST /api/resources/:id/playback + variant=playback fallback then ready redirect + no duplicate resource
	// First check variant=playback fallback before transcode completes -> 307 to original inline URL (NOT 400)
	reqPBPre, _ := http.NewRequest(http.MethodGet, baseURL+"/api/resources/"+v2.ID+"/file?variant=playback", nil)
	reqPBPre.Header.Set(webauth.TeamIDHeader, "team_a")
	resPBPre, _ := clientA.Do(reqPBPre)
	_ = resPBPre.Body.Close()
	if resPBPre.StatusCode != http.StatusTemporaryRedirect {
		t.Fatalf("pre-transcode playback variant should redirect 307 to inline, got %d", resPBPre.StatusCode)
	}

	reqPBStart, _ := http.NewRequest(http.MethodPost, baseURL+"/api/resources/"+v2.ID+"/playback", nil)
	reqPBStart.Header.Set("Origin", "http://127.0.0.1:5173")
	reqPBStart.Header.Set(webauth.TeamIDHeader, "team_a")
	resPBStart, _ := clientA.Do(reqPBStart)
	rawPBS, _ := io.ReadAll(resPBStart.Body)
	_ = resPBStart.Body.Close()
	if resPBStart.StatusCode != http.StatusOK || !strings.Contains(string(rawPBS), `"processing"`) {
		t.Fatalf("POST /api/resources/:id/playback = %d %s", resPBStart.StatusCode, rawPBS)
	}
	close(mpsMock.playbackGate)

	deadline := time.Now().Add(4 * time.Second)
	pbReady := false
	for time.Now().Before(deadline) {
		var row model.WebCloudResource
		if err := rt.db.Where("resource_id = ?", v2.ID).First(&row).Error; err == nil && row.PlaybackStatus == model.PlaybackStatusReady {
			pbReady = true
			reqPBRedir, _ := http.NewRequest(http.MethodGet, baseURL+"/api/resources/"+v2.ID+"/file?variant=playback", nil)
			reqPBRedir.Header.Set(webauth.TeamIDHeader, "team_a")
			resPBRedir, _ := clientA.Do(reqPBRedir)
			_ = resPBRedir.Body.Close()
			if resPBRedir.StatusCode != http.StatusTemporaryRedirect || !strings.Contains(resPBRedir.Header.Get("Location"), row.PlaybackObjectKey) {
				t.Fatalf("expected 307 redirect to playback sha %q, got %d loc=%q", row.PlaybackObjectKey, resPBRedir.StatusCode, resPBRedir.Header.Get("Location"))
			}
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !pbReady {
		t.Fatal("timed out waiting for H.265 background playback transcode ready")
	}

	// Verify GET /api/resources has ONLY the 3 uploaded resources (playback transcode added no duplicate row)
	reqListPre, _ := http.NewRequest(http.MethodGet, baseURL+"/api/resources", nil)
	reqListPre.Header.Set(webauth.TeamIDHeader, "team_a")
	resListPre, _ := clientA.Do(reqListPre)
	var listPre struct {
		Data struct {
			Resources []model.Resource `json:"resources"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resListPre.Body).Decode(&listPre)
	_ = resListPre.Body.Close()
	if len(listPre.Data.Resources) != 3 {
		t.Fatalf("playback transcode polluted resources list: got %d, want 3", len(listPre.Data.Resources))
	}

	// 5. Resource derive endpoints: separate-audio, trim, merge succeed; crop & frames return 403 web_mode_disabled
	doJSON := func(method, path, bodyStr string) (int, []byte) {
		var rBody io.Reader
		if bodyStr != "" {
			rBody = strings.NewReader(bodyStr)
		}
		req, _ := http.NewRequest(method, baseURL+path, rBody)
		req.Header.Set("Origin", "http://127.0.0.1:5173")
		req.Header.Set(webauth.TeamIDHeader, "team_a")
		if bodyStr != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		res, doErr := clientA.Do(req)
		if doErr != nil {
			t.Fatalf("%s %s: %v", method, path, doErr)
		}
		raw, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		return res.StatusCode, raw
	}

	if st, raw := doJSON(http.MethodPost, "/api/resources/"+v1.ID+"/separate-audio", ""); st != http.StatusOK || !strings.Contains(string(raw), `"mutedVideo"`) {
		t.Fatalf("separate-audio failed: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/resources/"+v1.ID+"/trim", `{"ranges":[{"startMs":0,"endMs":1500},{"startMs":1500,"endMs":3000}]}`); st != http.StatusOK || !strings.Contains(string(raw), `"videos"`) {
		t.Fatalf("trim failed: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/resources/merge", fmt.Sprintf(`{"resourceIds":[%q,%q]}`, v1.ID, v2.ID)); st != http.StatusOK || !strings.Contains(string(raw), `"video"`) {
		t.Fatalf("merge failed: %d %s", st, raw)
	}
	for _, blockedPath := range []string{"/api/resources/" + v1.ID + "/crop", "/api/resources/" + v1.ID + "/frames"} {
		st, raw := doJSON(http.MethodPost, blockedPath, `{}`)
		if st != http.StatusForbidden || !strings.Contains(string(raw), `"web_mode_disabled"`) {
			t.Fatalf("%s expected 403 web_mode_disabled, got %d %s", blockedPath, st, raw)
		}
	}

	// 6. POST /api/timeline/renders & POST /api/timeline/transcriptions run via worker against MPS + PG16
	renderBody, _ := json.Marshal(map[string]any{
		"timeline": map[string]any{
			"version":    2,
			"durationMs": 4000,
			"tracks":     []any{map[string]any{"id": "track-v1", "kind": "video", "visible": true}},
			"clips": []any{map[string]any{
				"id":            "clip-v1",
				"kind":          "video",
				"trackId":       "track-v1",
				"nodeId":        "clip-v1",
				"startMs":       0,
				"durationMs":    4000,
				"sourceStartMs": 0,
				"volume":        1,
				"directMedia":   map[string]any{"id": "dm-1", "kind": "video", "storageKey": "resource:" + v1.ID},
			}},
		},
	})
	stR, rawR := doJSON(http.MethodPost, "/api/timeline/renders", string(renderBody))
	if stR != http.StatusOK {
		t.Fatalf("POST /api/timeline/renders = %d %s", stR, rawR)
	}
	var rTaskOut struct {
		Data model.Task `json:"data"`
	}
	_ = json.Unmarshal(rawR, &rTaskOut)

	stT, rawT := doJSON(http.MethodPost, "/api/timeline/transcriptions", fmt.Sprintf(`{"resourceId":%q,"language":"zh"}`, v1.ID))
	if stT != http.StatusOK {
		t.Fatalf("POST /api/timeline/transcriptions = %d %s", stT, rawT)
	}
	var tTaskOut struct {
		Data model.Task `json:"data"`
	}
	_ = json.Unmarshal(rawT, &tTaskOut)

	waitTaskDone := func(taskID string) model.Task {
		dl := time.Now().Add(6 * time.Second)
		for time.Now().Before(dl) {
			cur, gErr := rt.repo.Task(taskID)
			if gErr == nil && cur != nil && (cur.Status == model.TaskStatusSucceeded || cur.Status == model.TaskStatusFailed) {
				return *cur
			}
			time.Sleep(30 * time.Millisecond)
		}
		t.Fatalf("task %s did not finish in time", taskID)
		return model.Task{}
	}
	doneR := waitTaskDone(rTaskOut.Data.ID)
	doneT := waitTaskDone(tTaskOut.Data.ID)
	if doneR.Status != model.TaskStatusSucceeded || doneT.Status != model.TaskStatusSucceeded {
		t.Fatalf("timeline tasks failed: render=%+v asr=%+v", doneR, doneT)
	}
	if !strings.Contains(doneT.ResultJSON, "PG 端到端云端字幕") {
		t.Fatalf("ASR ResultJSON missing transcript: %s", doneT.ResultJSON)
	}

	// 7. Operations parity: seed Cloud-Space canvas with video + grid image nodes, then run media.quota,
	//    canvas.video.add_label, canvas.video.split_shots, canvas.image.split_grid, media.transcribe.
	canvasDoc, _ := json.Marshal(map[string]any{
		"project": map[string]any{
			"id":       "mps-canvas-1",
			"title":    "MPS Ops Canvas",
			"revision": 0,
			"nodes": []any{
				map[string]any{
					"id": "vid-node", "type": "video", "title": "源视频",
					"position": map[string]any{"x": 0, "y": 0}, "size": map[string]any{"width": 320, "height": 180},
					"metadata": map[string]any{"storageKey": "resource:" + v1.ID, "durationMs": 4000, "width": 1280, "height": 720},
				},
				map[string]any{
					"id": "img-node", "type": "image", "title": "四宫格",
					"position": map[string]any{"x": 400, "y": 0}, "size": map[string]any{"width": 200, "height": 200},
					"metadata": map[string]any{"storageKey": "resource:" + imgGrid.ID, "width": 120, "height": 120},
				},
			},
			"connections": []any{},
		},
	})
	if st, raw := doJSON(http.MethodPut, "/api/canvas-projects/mps-canvas-1", string(canvasDoc)); st != http.StatusOK {
		t.Fatalf("PUT cloud canvas failed: %d %s", st, raw)
	}

	if st, raw := doJSON(http.MethodGet, "/api/web/model-config", ""); st != http.StatusOK || !strings.Contains(string(raw), `"credentialRef":"beeftv"`) || !strings.Contains(string(raw), `"source":"beeftv-web"`) {
		t.Fatalf("GET /api/web/model-config: %d %s", st, raw)
	}

	if st, raw := doJSON(http.MethodPost, "/api/ops/media.quota", `{"params":{}}`); st != http.StatusOK || !strings.Contains(string(raw), `"team_a"`) {
		t.Fatalf("op media.quota: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/ops/canvas.video.add_label", `{"opId":"op-lbl","params":{"canvasId":"mps-canvas-1","nodeId":"vid-node","expectedRevision":1,"text":"AI生成"}}`); st != http.StatusOK || !strings.Contains(string(raw), `"cloudMedia":true`) {
		t.Fatalf("op add_label: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/ops/canvas.video.split_shots", `{"opId":"op-shots","params":{"canvasId":"mps-canvas-1","nodeId":"vid-node","expectedRevision":2,"cutsMs":[2000],"createStoryboard":false}}`); st != http.StatusOK || !strings.Contains(string(raw), `"detectionMode":"explicit"`) {
		t.Fatalf("op split_shots: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/ops/canvas.image.split_grid", `{"opId":"op-grid","params":{"canvasId":"mps-canvas-1","nodeId":"img-node","expectedRevision":3,"rows":2,"columns":2}}`); st != http.StatusOK || !strings.Contains(string(raw), `"cells"`) || !strings.Contains(string(raw), `"charged":false`) {
		t.Fatalf("op split_grid pure-go: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/ops/media.transcribe", fmt.Sprintf(`{"params":{"canvasId":"mps-canvas-1","resourceId":%q}}`, v1.ID)); st != http.StatusOK || !strings.Contains(string(raw), `"tencent-mps"`) {
		t.Fatalf("op media.transcribe UI: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/ops/media.overview", fmt.Sprintf(`{"params":{"canvasId":"mps-canvas-1","resourceId":%q}}`, v1.ID)); st != http.StatusOK || !strings.Contains(string(raw), `"durationMs":4000`) {
		t.Fatalf("op media.overview via remote SCF: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/ops/media.check", fmt.Sprintf(`{"params":{"canvasId":"mps-canvas-1","resourceId":%q,"detectScenes":true}}`, v1.ID)); st != http.StatusOK || !strings.Contains(string(raw), `"sceneCutsMs":[2000]`) {
		t.Fatalf("op media.check via remote SCF: %d %s", st, raw)
	}
	if st, raw := doJSON(http.MethodPost, "/api/ops/media.inspect", fmt.Sprintf(`{"params":{"canvasId":"mps-canvas-1","resourceId":%q,"startMs":0,"endMs":2000,"mode":"frames"}}`, v1.ID)); st != http.StatusOK || !strings.Contains(string(raw), `"mimeType":"image/jpeg"`) {
		t.Fatalf("op media.inspect via remote SCF: %d %s", st, raw)
	}

	// Verify CallerAssistant ReadOnly & Mandate enforcement on media.transcribe over HTTP assistant callback.
	var cookieA string
	parsedBase, _ := url.Parse(baseURL)
	for _, ck := range jarA.Cookies(parsedBase) {
		if ck.Name == webauth.SessionCookieName {
			cookieA = ck.Value
		}
	}
	for _, tc := range []struct {
		turnID     string
		permMode   string
		wantReason string
	}{
		{"aaaaaaaaaaaaaaaaaaaaaaaa", "read-only", `"read_only_client"`},
		{"bbbbbbbbbbbbbbbbbbbbbbbb", "canvas", `"approval_required"`},
	} {
		if err := rt.db.Create(&model.AssistantTurn{
			TurnID: tc.turnID, UserID: "beeftv:401", CanvasID: "mps-canvas-1", State: "open", PermissionMode: tc.permMode,
		}).Error; err != nil {
			t.Fatalf("seed turn %s: %v", tc.turnID, err)
		}
		reqAssist, _ := http.NewRequest(http.MethodPost, baseURL+"/api/ops/media.transcribe", bytes.NewReader([]byte(`{"params":{"canvasId":"mps-canvas-1","nodeId":"vid-node"}}`)))
		reqAssist.Header.Set("Content-Type", "application/json")
		reqAssist.Header.Set("X-Beeftv-Agent-Token", "pg-test-agent-host-secret-1234")
		reqAssist.Header.Set("X-Beeftv-Agent-Turn", tc.turnID)
		reqAssist.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:401")
		reqAssist.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, cookieA)
		reqAssist.Header.Set(assistantruntime.ForwardTeamIDHeader, "team_a")
		resAssist, aErr := http.DefaultClient.Do(reqAssist)
		if aErr != nil {
			t.Fatalf("assistant media.transcribe request err (%s): %v", tc.permMode, aErr)
		}
		rawAssist, _ := io.ReadAll(resAssist.Body)
		_ = resAssist.Body.Close()
		if resAssist.StatusCode == http.StatusOK || !strings.Contains(string(rawAssist), tc.wantReason) {
			t.Fatalf("expected %s for assistant %s cloud media.transcribe, got %d %s", tc.wantReason, tc.permMode, resAssist.StatusCode, rawAssist)
		}
		if tc.permMode == "canvas" {
			for _, opPath := range []string{"/api/ops/canvas.video.add_label", "/api/ops/canvas.video.separate_audio"} {
				reqPaid, _ := http.NewRequest(http.MethodPost, baseURL+opPath, bytes.NewReader([]byte(`{"opId":"op-paid-gate-`+opPath+`","params":{"canvasId":"mps-canvas-1","nodeId":"vid-node","expectedRevision":4}}`)))
				reqPaid.Header.Set("Content-Type", "application/json")
				reqPaid.Header.Set("X-Beeftv-Agent-Token", "pg-test-agent-host-secret-1234")
				reqPaid.Header.Set("X-Beeftv-Agent-Turn", tc.turnID)
				reqPaid.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:401")
				reqPaid.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, cookieA)
				reqPaid.Header.Set(assistantruntime.ForwardTeamIDHeader, "team_a")
				resPaid, pErr := http.DefaultClient.Do(reqPaid)
				rawPaid, _ := io.ReadAll(resPaid.Body)
				_ = resPaid.Body.Close()
				if pErr != nil || resPaid.StatusCode == http.StatusOK || !strings.Contains(string(rawPaid), `"approval_required"`) {
					t.Fatalf("expected approval_required for unmandated assistant %s, got (%d %s, %v)", opPath, resPaid.StatusCode, rawPaid, pErr)
				}
			}
		}
	}

	// 8. Invariant: ZERO files under <dataDir>/resources/
	resDir := filepath.Join(dataDir, "resources")
	if _, statErr := os.Stat(resDir); !os.IsNotExist(statErr) {
		var files []string
		_ = filepath.Walk(resDir, func(p string, info os.FileInfo, walkErr error) error {
			if walkErr == nil && info != nil && !info.IsDir() {
				files = append(files, p)
			}
			return nil
		})
		if len(files) > 0 {
			t.Fatalf("expected ZERO local files under %s, found %v", resDir, files)
		}
	}
}
